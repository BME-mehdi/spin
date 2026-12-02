// Bloch equations in the rotating frame, dM/dt = gamma M x B - (Mx x + My y)/T2 - (Mz - M0) z/T1.
// gamma > 0, so M turns left-handed about B: B1 along +x tips +z toward +y, and positive dBz
// gives Mx + iMy ~ exp(-i gamma dBz t).
import { GAMMA } from './constants';

export type Vec3 = [number, number, number];

export interface FieldsRot {
  b1x?: number;
  b1y?: number;
  dBz?: number;
  gx?: number;
  gy?: number;
  gz?: number;
}

const NO_FIELDS: FieldsRot = {};

/**
 * Exact operator with Strang splitting: half relax, Rodrigues rotation about B_eff, half relax.
 * Exact for any dt when b1 = 0, second order in dt under RF.
 * A lone spin has no position, so gx, gy, gz have no effect here; use Ensemble for gradients.
 */
export function stepSpin(m: Vec3, dt: number, f: FieldsRot, T1: number, T2: number, M0 = 1): void {
  const bx = f.b1x ?? 0;
  const by = f.b1y ?? 0;
  const bz = f.dBz ?? 0;
  const e1 = Math.exp((-0.5 * dt) / T1);
  const e2 = Math.exp((-0.5 * dt) / T2);
  const b = Math.sqrt(bx * bx + by * by + bz * bz);
  const inv = b > 0 ? 1 / b : 0;
  const nx = bx * inv;
  const ny = by * inv;
  const nz = bz * inv;
  const c = Math.cos(GAMMA * b * dt);
  const s = Math.sin(GAMMA * b * dt);
  const ux = m[0] * e2;
  const uy = m[1] * e2;
  const uz = M0 + (m[2] - M0) * e1;
  const d = (ux * nx + uy * ny + uz * nz) * (1 - c);
  m[0] = (ux * c + (uy * nz - uz * ny) * s + nx * d) * e2;
  m[1] = (uy * c + (uz * nx - ux * nz) * s + ny * d) * e2;
  m[2] = M0 + (uz * c + (ux * ny - uy * nx) * s + nz * d - M0) * e1;
}

/** Classical RK4 on the raw Bloch equations. Independent reference for stepSpin, needs small dt. */
export function rk4Spin(m: Vec3, dt: number, f: FieldsRot, T1: number, T2: number, M0 = 1): void {
  const bx = f.b1x ?? 0;
  const by = f.b1y ?? 0;
  const bz = f.dBz ?? 0;
  const rhs = (x: number, y: number, z: number): Vec3 => [
    GAMMA * (y * bz - z * by) - x / T2,
    GAMMA * (z * bx - x * bz) - y / T2,
    GAMMA * (x * by - y * bx) - (z - M0) / T1,
  ];
  const k1 = rhs(m[0], m[1], m[2]);
  const k2 = rhs(m[0] + 0.5 * dt * k1[0], m[1] + 0.5 * dt * k1[1], m[2] + 0.5 * dt * k1[2]);
  const k3 = rhs(m[0] + 0.5 * dt * k2[0], m[1] + 0.5 * dt * k2[1], m[2] + 0.5 * dt * k2[2]);
  const k4 = rhs(m[0] + dt * k3[0], m[1] + dt * k3[1], m[2] + dt * k3[2]);
  for (let i = 0; i < 3; i++) m[i] += (dt / 6) * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]);
}

export class Ensemble {
  readonly n: number;
  mx: Float64Array;
  my: Float64Array;
  mz: Float64Array;
  dBz: Float64Array;
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  m0: Float64Array;
  T1: number;
  T2: number;

  /** Starts at equilibrium. T1 and T2 default to Infinity (no relaxation), m0 to 1. */
  constructor(n: number, opts: { T1?: number; T2?: number; m0?: number } = {}) {
    this.n = n;
    this.mx = new Float64Array(n);
    this.my = new Float64Array(n);
    this.mz = new Float64Array(n);
    this.dBz = new Float64Array(n);
    this.x = new Float64Array(n);
    this.y = new Float64Array(n);
    this.z = new Float64Array(n);
    this.m0 = new Float64Array(n).fill(opts.m0 ?? 1);
    this.T1 = opts.T1 ?? Infinity;
    this.T2 = opts.T2 ?? Infinity;
    this.setEquilibrium();
  }

  /**
   * Lorentzian dBz at the quantile midpoints (i+0.5)/n, HWHM (1/T2star - 1/T2)/gamma, sorted by
   * index. T2star >= T2 means no spread. T2 itself is applied by step(), from this.T2.
   *
   * Valid range: with T' = 1/(gamma HWHM) and a = t/T', the net phase factor is exp(-a) plus a
   * ripple from the sampled tails, about 0.25% of the initial amplitude at n = 5000 and 0.03% at
   * n = 50000. Relative error stays under 1% for a <= 1.5 at n = 5000 and a <= 3 at n = 50000
   * (pinned in tests/physics.test.ts). Later the net signal is that ripple, not a further decay.
   * The true recurrence, a = 2n, is never reached in practice.
   */
  setLorentzian(T2star: number, T2: number): void {
    const hwhm = Math.max(0, (1 / T2star - 1 / T2) / GAMMA);
    for (let i = 0; i < this.n; i++) {
      this.dBz[i] = hwhm * Math.tan(Math.PI * ((i + 0.5) / this.n - 0.5));
    }
  }

  setEquilibrium(): void {
    this.mx.fill(0);
    this.my.fill(0);
    this.mz.set(this.m0);
  }

  /** Same operator as stepSpin, inlined. Allocation free. dBz total = dBz[i] + f.dBz + G . r. */
  step(dt: number, f: FieldsRot = NO_FIELDS): void {
    const { mx, my, mz, dBz, x, y, z, m0, n } = this;
    const bx = f.b1x ?? 0;
    const by = f.b1y ?? 0;
    const bz0 = f.dBz ?? 0;
    const gx = f.gx ?? 0;
    const gy = f.gy ?? 0;
    const gz = f.gz ?? 0;
    const e1 = Math.exp((-0.5 * dt) / this.T1);
    const e2 = Math.exp((-0.5 * dt) / this.T2);
    const b2xy = bx * bx + by * by;
    const gdt = GAMMA * dt;
    for (let i = 0; i < n; i++) {
      const bz = dBz[i] + bz0 + gx * x[i] + gy * y[i] + gz * z[i];
      const b = Math.sqrt(b2xy + bz * bz);
      const inv = b > 0 ? 1 / b : 0;
      const nx = bx * inv;
      const ny = by * inv;
      const nz = bz * inv;
      const c = Math.cos(gdt * b);
      const s = Math.sin(gdt * b);
      const M0 = m0[i];
      const ux = mx[i] * e2;
      const uy = my[i] * e2;
      const uz = M0 + (mz[i] - M0) * e1;
      const d = (ux * nx + uy * ny + uz * nz) * (1 - c);
      mx[i] = (ux * c + (uy * nz - uz * ny) * s + nx * d) * e2;
      my[i] = (uy * c + (uz * nx - ux * nz) * s + ny * d) * e2;
      mz[i] = M0 + (uz * c + (ux * ny - uy * nx) * s + nz * d - M0) * e1;
    }
  }

  /** Instant rotation about (cos phase, sin phase, 0), same sense as B1: phase 0 tips +z to +y. */
  hardPulse(flipRad: number, phaseRad = 0): void {
    const { mx, my, mz, n } = this;
    const nx = Math.cos(phaseRad);
    const ny = Math.sin(phaseRad);
    const c = Math.cos(flipRad);
    const s = Math.sin(flipRad);
    for (let i = 0; i < n; i++) {
      const ux = mx[i];
      const uy = my[i];
      const uz = mz[i];
      const d = (ux * nx + uy * ny) * (1 - c);
      mx[i] = ux * c - uz * ny * s + nx * d;
      my[i] = uy * c + uz * nx * s + ny * d;
      mz[i] = uz * c + (ux * ny - uy * nx) * s;
    }
  }

  spoil(): void {
    this.mx.fill(0);
    this.my.fill(0);
  }

  /** Mean over isochromats. */
  net(): { mx: number; my: number; mz: number; mxy: number } {
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (let i = 0; i < this.n; i++) {
      sx += this.mx[i];
      sy += this.my[i];
      sz += this.mz[i];
    }
    const mx = sx / this.n;
    const my = sy / this.n;
    return { mx, my, mz: sz / this.n, mxy: Math.hypot(mx, my) };
  }
}

/**
 * Hann-windowed sinc B1(t) at step midpoints, T, along the pulse's axis. `lobes` is the number of
 * zero crossings each side of centre, so the time-bandwidth product is 2 * lobes. Scaled so the
 * area gives flipRad exactly.
 */
export function sincPulse(flipRad: number, duration: number, lobes: number, steps: number): Float64Array {
  const b1 = new Float64Array(steps);
  let area = 0;
  for (let i = 0; i < steps; i++) {
    const u = (i + 0.5) / steps - 0.5; // -1/2..1/2 of the duration
    const x = Math.PI * 2 * lobes * u;
    b1[i] = (x === 0 ? 1 : Math.sin(x) / x) * 0.5 * (1 + Math.cos(2 * Math.PI * u));
    area += b1[i];
  }
  const scale = flipRad / (GAMMA * area * (duration / steps));
  for (let i = 0; i < steps; i++) b1[i] *= scale;
  return b1;
}

/** Slice select on a live ensemble: sinc RF along +x under gz, then the -half-area rephasing lobe. */
export function selectSlice(e: Ensemble, flipRad: number, duration: number, lobes: number, gz: number): void {
  const steps = Math.max(256, 64 * lobes);
  const b1 = sincPulse(flipRad, duration, lobes, steps);
  const dt = duration / steps;
  for (let i = 0; i < steps; i++) e.step(dt, { b1x: b1[i], gz });
  e.step(duration / 2, { gz: -gz });
}

/**
 * |Mxy| after selectSlice, one isochromat per z, no relaxation. Each isochromat's magnitude is
 * unchanged by the lobe, which only aligns phases; net() on the same ensemble is what needs it.
 */
export function sliceProfile(flipRad: number, duration: number, lobes: number, gz: number, zs: ArrayLike<number>): Float64Array {
  const e = new Ensemble(zs.length);
  e.z.set(zs);
  selectSlice(e, flipRad, duration, lobes, gz);
  return Float64Array.from(e.mx, (mx, i) => Math.hypot(mx, e.my[i]));
}

/**
 * Nominal slice FWHM, m: BW = 2 lobes / duration, divided by gammaBar * gz. This is the small-tip
 * width. The real profile at 90 degrees is wider, since |Mxy| = sin(flip(z)) saturates: +5% at
 * lobes = 3, +10% at lobes = 2, and lobes = 1 (+40%) is not a usable slice.
 */
export function sliceThickness(duration: number, lobes: number, gz: number): number {
  return ((2 * lobes) / duration) / ((GAMMA / (2 * Math.PI)) * Math.abs(gz));
}
