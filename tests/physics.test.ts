import { describe, expect, it } from 'vitest';
import {
  GAMMA, HBAR, LARMOR_SLOWDOWN, RHO_WATER_PROTONS, b1ForFlip, deltaE, displayHz, excessFraction, larmorHz, larmorMHz,
  larmorOmega, mulberry32, netMagnetization, rabiFormula, rabiMax, zeemanEnergy,
} from '../src/physics/constants';
import { Ensemble, rk4Spin, selectSlice, sincPulse, sliceProfile, sliceThickness, stepSpin, type FieldsRot, type Vec3 } from '../src/physics/bloch';
import { fft, fft2, fftshift1, fftshift2 } from '../src/physics/fft';
import { emfFromSamples, labTransverse, peakAndFwhm, spectrum } from '../src/physics/signal';

const near = (actual: number, expected: number, relTol: number) =>
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(relTol * Math.abs(expected));
const within = (actual: number, expected: number, absTol: number) =>
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(absTol);

type Stepper = typeof stepSpin;
const integrate = (step: Stepper, m: Vec3, t: number, n: number, f: FieldsRot, T1 = Infinity, T2 = Infinity) => {
  for (let i = 0; i < n; i++) step(m, t / n, f, T1, T2);
  return m;
};
const steppers: [string, Stepper, number][] = [['stepSpin', stepSpin, 1e-9], ['rk4Spin', rk4Spin, 1e-6]];

describe('Bloch: single spin, both integrators', () => {
  describe.each(steppers)('%s', (_name, step, tol) => {
    const steps = 4000;

    it('free precession has Mx + iMy ~ exp(-i gamma dBz t)', () => {
      const dBz = (2 * Math.PI * 100) / GAMMA; // 100 Hz
      const t = 0.0137;
      const m = integrate(step, [1, 0, 0], t, steps, { dBz });
      const phi = GAMMA * dBz * t;
      within(m[0], Math.cos(phi), tol);
      within(m[1], -Math.sin(phi), tol);
      within(m[2], 0, tol);
      const early = integrate(step, [1, 0, 0], 1e-4, 10, { dBz });
      expect(early[1]).toBeLessThan(0); // the sense, on its own
    });

    it('T1 recovery from inversion', () => {
      const m = integrate(step, [0, 0, -1], 0.7, steps, {}, 0.9);
      within(m[2], 1 - 2 * Math.exp(-0.7 / 0.9), tol);
    });

    it('T2 decay', () => {
      const m = integrate(step, [0, 1, 0], 0.08, steps, {}, Infinity, 0.1);
      within(m[1], Math.exp(-0.8), tol);
      within(m[2], 0, tol);
    });

    it('T1 and T2 together, with precession', () => {
      const dBz = (2 * Math.PI * 50) / GAMMA;
      const t = 0.05;
      const m = integrate(step, [1, 0, 0.5], t, steps, { dBz }, 0.8, 0.1);
      const e2 = Math.exp(-t / 0.1);
      const phi = GAMMA * dBz * t;
      within(m[0], e2 * Math.cos(phi), tol);
      within(m[1], -e2 * Math.sin(phi), tol);
      within(m[2], 1 - 0.5 * Math.exp(-t / 0.8), tol);
    });

    it('90x tips +z to +y, 180 inverts', () => {
      const m90 = integrate(step, [0, 0, 1], 1e-3, steps, { b1x: b1ForFlip(Math.PI / 2, 1e-3) });
      within(m90[0], 0, tol);
      within(m90[1], 1, tol);
      within(m90[2], 0, tol);
      const m180 = integrate(step, [0, 0, 1], 1e-3, steps, { b1y: b1ForFlip(Math.PI, 1e-3) });
      within(m180[2], -1, tol);
    });

    it('off-resonance Rabi matches rabiFormula', () => {
      const w1 = 2 * Math.PI * 250;
      const dw = 2 * Math.PI * 150;
      const f = { b1x: w1 / GAMMA, dBz: dw / GAMMA };
      for (const t of [2e-4, 1e-3, 1.5e-3, 4e-3]) {
        const m = integrate(step, [0, 0, 1], t, steps, f);
        within((1 - m[2]) / 2, rabiFormula(w1, dw, t), tol);
      }
      near(rabiMax(w1, dw), 250 ** 2 / (250 ** 2 + 150 ** 2), 1e-12);
    });
  });

  it('stepSpin agrees with RK4 when RF and relaxation act at once', () => {
    const f = { b1x: b1ForFlip(Math.PI, 2e-3), b1y: 2e-7, dBz: 5e-7 };
    const a = integrate(stepSpin, [0, 0, 1], 0.01, 2000, f, 0.02, 0.01);
    const b = integrate(rk4Spin, [0, 0, 1], 0.01, 20000, f, 0.02, 0.01);
    for (let i = 0; i < 3; i++) within(a[i], b[i], 1e-5);
  });
});

describe('Ensemble', () => {
  it('step matches stepSpin per isochromat, including gradients', () => {
    const rnd = mulberry32(7);
    const e = new Ensemble(50, { T1: 0.5, T2: 0.05, m0: 2 });
    for (let i = 0; i < e.n; i++) {
      e.dBz[i] = (rnd() - 0.5) * 1e-6;
      e.x[i] = rnd() - 0.5;
      e.y[i] = rnd() - 0.5;
      e.z[i] = rnd() - 0.5;
    }
    const g = { b1x: 1e-6, b1y: -5e-7, dBz: 2e-7, gx: 1e-6, gy: -2e-6, gz: 3e-6 };
    for (let k = 0; k < 100; k++) e.step(1e-4, g);
    for (let i = 0; i < e.n; i++) {
      const dBz = e.dBz[i] + g.dBz + g.gx * e.x[i] + g.gy * e.y[i] + g.gz * e.z[i];
      const m: Vec3 = [0, 0, 2];
      for (let k = 0; k < 100; k++) stepSpin(m, 1e-4, { b1x: g.b1x, b1y: g.b1y, dBz }, 0.5, 0.05, 2);
      within(e.mx[i], m[0], 1e-12);
      within(e.my[i], m[1], 1e-12);
      within(e.mz[i], m[2], 1e-12);
    }
  });

  it('hardPulse sense, spoil, setEquilibrium, infinite T1 and T2', () => {
    const e = new Ensemble(3);
    e.hardPulse(Math.PI / 2);
    within(e.net().my, 1, 1e-12);
    e.step(1e3);
    within(e.net().mxy, 1, 1e-12);
    e.setEquilibrium();
    e.hardPulse(Math.PI / 2, Math.PI / 2); // about +y
    within(e.net().mx, -1, 1e-12);
    e.setEquilibrium();
    e.hardPulse(Math.PI);
    within(e.net().mz, -1, 1e-12);
    e.setEquilibrium();
    e.hardPulse(1);
    e.spoil();
    within(e.net().mxy, 0, 0);
    within(e.net().mz, Math.cos(1), 1e-12);
  });

  it.each([
    [5000, 1.5],
    [50000, 3],
  ])('Lorentzian spread gives exp(-t/T2*) within 1 percent, n = %i up to %f T2*', (n, aMax) => {
    const T2star = 0.01;
    const T2 = 0.1;
    const e = new Ensemble(n, { T2 });
    e.setLorentzian(T2star, T2);
    e.hardPulse(Math.PI / 2);
    const dt = T2star / 20;
    for (let t = dt; t <= aMax * T2star + 1e-12; t += dt) {
      e.step(dt);
      near(e.net().mxy, Math.exp(-t / T2star), 0.01);
    }
  });

  it('T2star >= T2 means no spread', () => {
    const e = new Ensemble(10);
    e.setLorentzian(0.2, 0.1);
    expect(e.dBz.every((b) => b === 0)).toBe(true);
  });

  it.each([
    ['180y', Math.PI / 2, 1],
    ['180x', 0, -1],
  ])('spin echo with %s refocuses to exp(-2 tau/T2) at 2 tau', (_name, phase, sign) => {
    const T2star = 0.005;
    const T2 = 0.1;
    const tau = 0.03;
    const e = new Ensemble(5000, { T1: 0.8, T2 });
    e.setLorentzian(T2star, T2);
    e.hardPulse(Math.PI / 2);
    e.step(tau);
    expect(e.net().mxy).toBeLessThan(0.01); // gone before the pulse
    e.hardPulse(Math.PI, phase);
    e.step(tau / 2);
    const rate = 1 / T2star - 1 / T2;
    within(e.net().mxy, Math.exp((-1.5 * tau) / T2 - (tau / 2) * rate), 0.003); // still small, on the way back
    for (let i = 0; i < 100; i++) e.step(tau / 200);
    near(e.net().my * sign, Math.exp((-2 * tau) / T2), 1e-3);
    within(e.net().mx, 0, 1e-9);
  });

  it('spoiled GRE steady state from repeated Bloch TRs matches the Ernst formula', () => {
    const T1 = 0.9;
    const T2 = 0.08;
    const TR = 0.05;
    const rf = 1e-4;
    const E1 = Math.exp(-TR / T1);
    const ernst = Math.acos(E1);
    for (const flip of [Math.PI / 12, ernst, Math.PI / 6, Math.PI / 3, Math.PI / 2]) {
      const e = new Ensemble(1, { T1, T2 });
      const b1x = b1ForFlip(flip, rf);
      let signal = 0;
      for (let tr = 0; tr < 500; tr++) {
        for (let i = 0; i < 20; i++) e.step(rf / 20, { b1x });
        signal = e.net().mxy;
        e.step(TR - rf);
        e.spoil();
      }
      near(signal, (Math.sin(flip) * (1 - E1)) / (1 - Math.cos(flip) * E1), 0.01);
    }
  });
});

describe('sliceProfile', () => {
  const gz = 0.01;
  const zs = Float64Array.from({ length: 1601 }, (_, i) => (i - 800) * 2.5e-5); // +-20 mm

  it('sincPulse area gives the flip', () => {
    const b1 = sincPulse(Math.PI / 2, 2e-3, 3, 400);
    near(GAMMA * b1.reduce((a, b) => a + b, 0) * (2e-3 / 400), Math.PI / 2, 1e-12);
  });

  // Valid for lobes >= 3 at 90 degrees. See sliceThickness.
  it.each([
    [Math.PI / 6, 2],
    [Math.PI / 6, 3],
    [Math.PI / 2, 3],
    [Math.PI / 2, 4],
    [Math.PI / 2, 6],
  ])('thickness matches sliceThickness within 10 percent, flip %f, lobes %i', (flip, lobes) => {
    const profile = sliceProfile(flip, 3e-3, lobes, gz, zs);
    near(peakAndFwhm(zs, profile).fwhmHz, sliceThickness(3e-3, lobes, gz), 0.1);
    near(profile[800], Math.sin(flip), 0.001); // centre sees the whole pulse area
    for (let i = 0; i < 800; i++) within(profile[i], profile[1600 - i], 1e-9);
    expect(profile[0]).toBeLessThan(0.001); // outside the slice stays unexcited
  });

  it('rephasing lobe makes the slice coherent', () => {
    const thickness = sliceThickness(3e-3, 3, gz);
    const inside = Float64Array.from({ length: 401 }, (_, i) => ((i - 200) / 200) * 0.3 * thickness);
    const e = new Ensemble(401);
    e.z.set(inside);
    selectSlice(e, Math.PI / 2, 3e-3, 3, gz);
    expect(e.net().mxy).toBeGreaterThan(0.9);
    e.step(1.5e-3, { gz }); // undo the lobe: phases fan out across the slice again
    expect(e.net().mxy).toBeLessThan(0.5);
  });
});

describe('constants', () => {
  it('Larmor numbers', () => {
    near(larmorMHz(1), 42.57, 0.001);
    near(larmorMHz(1.5), 63.86, 0.001);
    near(larmorOmega(2), 2 * GAMMA, 1e-12);
    near(larmorHz(1), GAMMA / (2 * Math.PI), 1e-12);
  });

  it('display frequency is proportional to B0', () => {
    near(displayHz(1), 0.75, 1e-12);
    near(displayHz(7), 5.25, 1e-12);
    near(LARMOR_SLOWDOWN, larmorHz(1) / 0.75, 1e-12);
  });

  it('deltaE and Zeeman levels', () => {
    near(deltaE(1.5), HBAR * larmorOmega(1.5), 1e-12);
    near(zeemanEnergy(1.5, -0.5) - zeemanEnergy(1.5, 0.5), deltaE(1.5), 1e-12);
    expect(zeemanEnergy(1.5, 0.5)).toBeLessThan(0);
  });

  it('Boltzmann excess and net magnetisation at 1.5 T, 310 K', () => {
    near(excessFraction(1.5, 310), 4.9e-6, 0.01);
    near(netMagnetization(RHO_WATER_PROTONS, 1.5, 310), 4.7e-3, 0.01);
  });

  it('mulberry32 is deterministic and in range', () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    for (let i = 0; i < 100; i++) {
      const v = a();
      expect(v).toBe(b());
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});

describe('fft', () => {
  const rnd = mulberry32(3);
  const randomArray = (n: number) => Float64Array.from({ length: n }, () => rnd() - 0.5);

  it('round trip', () => {
    const re = randomArray(1024);
    const im = randomArray(1024);
    const r = re.slice();
    const i = im.slice();
    fft(r, i);
    fft(r, i, true);
    for (let k = 0; k < 1024; k++) {
      within(r[k], re[k], 1e-12);
      within(i[k], im[k], 1e-12);
    }
  });

  it('matches a naive DFT', () => {
    const n = 64;
    const re = randomArray(n);
    const im = randomArray(n);
    const r = re.slice();
    const i = im.slice();
    fft(r, i);
    for (let k = 0; k < n; k++) {
      let sr = 0;
      let si = 0;
      for (let j = 0; j < n; j++) {
        const a = (-2 * Math.PI * j * k) / n;
        sr += re[j] * Math.cos(a) - im[j] * Math.sin(a);
        si += re[j] * Math.sin(a) + im[j] * Math.cos(a);
      }
      within(r[k], sr, 1e-11);
      within(i[k], si, 1e-11);
    }
  });

  it('rejects a length that is not a power of two', () => {
    expect(() => fft(new Float64Array(3), new Float64Array(3))).toThrow();
  });

  it('fft2 round trip, and a tone lands on its bin', () => {
    const nx = 32;
    const ny = 16;
    const re = randomArray(nx * ny);
    const im = randomArray(nx * ny);
    const r = re.slice();
    const i = im.slice();
    fft2(r, i, nx, ny);
    fft2(r, i, nx, ny, true);
    for (let k = 0; k < nx * ny; k++) {
      within(r[k], re[k], 1e-12);
      within(i[k], im[k], 1e-12);
    }
    const tr = new Float64Array(nx * ny);
    const ti = new Float64Array(nx * ny);
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const a = 2 * Math.PI * ((5 * x) / nx + (3 * y) / ny);
        tr[y * nx + x] = Math.cos(a);
        ti[y * nx + x] = Math.sin(a);
      }
    }
    fft2(tr, ti, nx, ny);
    within(tr[3 * nx + 5], nx * ny, 1e-9);
    within(tr[0], 0, 1e-9);
  });

  it('fftshift moves DC to the centre', () => {
    const a = new Float64Array(8);
    a[0] = 1;
    fftshift1(a);
    expect(a[4]).toBe(1);
    const b = new Float64Array(8 * 4);
    b[0] = 1;
    fftshift2(b, 8, 4);
    expect(b[2 * 8 + 4]).toBe(1);
  });
});

describe('signal', () => {
  it('labTransverse is Rz(-phi): the lab sense is exp(-i phi)', () => {
    const [x, y] = labTransverse(1, 0, 0.3);
    within(x, Math.cos(0.3), 1e-12);
    within(y, -Math.sin(0.3), 1e-12);
  });

  it('emfFromSamples of a cosine gives the analytic -d/dt', () => {
    const w = 2 * Math.PI * 1000;
    const dt = 1e-5;
    const bx = 2;
    const mx = Float64Array.from({ length: 500 }, (_, i) => Math.cos(w * i * dt));
    const emf = emfFromSamples(mx, dt, bx);
    for (let i = 1; i < 499; i++) within(emf[i], bx * w * Math.sin(w * i * dt), 0.001 * bx * w);
    within(emf[0], 0, 0.05 * bx * w); // first order at the ends
    within(emf[499], bx * w * Math.sin(w * 499 * dt), 0.05 * bx * w);
  });

  it('spectrum zero-fills to a power of two, at least 4x, with the requested axis', () => {
    const { freqHz, mag } = spectrum([1, 1, 1], [0, 0, 0], 1e-3);
    expect(mag.length).toBe(16);
    near(freqHz[1] - freqHz[0], 1 / (16 * 1e-3), 1e-12);
    within(freqHz[8], 0, 0);
    within(Math.max(...mag), 1, 1e-12);
  });

  describe.each([
    [5000, 100],
    [5000, -250],
    [20000, 100],
  ])('FID from a real Ensemble run, n = %i, offset %i Hz', (n, offsetHz) => {
    const T2star = 0.01;
    const T2 = 0.1;
    const dt = 1e-4;
    const e = new Ensemble(n, { T1: 1, T2 });
    e.setLorentzian(T2star, T2);
    e.hardPulse(Math.PI / 2);
    const samples = 1500;
    const re = new Float64Array(samples);
    const im = new Float64Array(samples);
    const dBz = (2 * Math.PI * offsetHz) / GAMMA;
    for (let i = 0; i < samples; i++) {
      const net = e.net();
      re[i] = net.mx;
      im[i] = net.my;
      e.step(dt, { dBz });
    }
    const { freqHz, mag } = spectrum(re, im, dt);
    const { peakHz, fwhmHz } = peakAndFwhm(freqHz, mag);

    it('peak at +gamma dBz / (2 pi)', () => {
      within(peakHz, offsetHz, 1); // under a tenth of the 32 Hz linewidth
    });

    it('FWHM = 1/(pi T2*) within 3%', () => {
      near(fwhmHz, 1 / (Math.PI * T2star), 0.03);
    });

    it('|S| itself would be sqrt(3) wider, which is why mag is the power', () => {
      near(peakAndFwhm(freqHz, mag.map(Math.sqrt)).fwhmHz, Math.sqrt(3) / (Math.PI * T2star), 0.03);
    });
  });
});
