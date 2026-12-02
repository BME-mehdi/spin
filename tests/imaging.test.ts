import { describe, expect, it } from 'vitest';
import { CSF, GM, TISSUES, WM, buildPhantom, type Tissue } from '../src/imaging/phantom';
import { Reconstructor } from '../src/imaging/recon';
import {
  DEFAULT_GEOMETRY, GAMMA_BAR, PRESETS, RF_DURATION, RF_LOBES, SLICE_THICKNESS, WEAK_TERM, clampTiming, contrastTerms, ernstAngle, greSignal, kCoordinates,
  phaseGradientStep, readoutDuration, readoutGradient, sequenceEvents, sliceFwhm, sliceGradient, teMin, trMin, weighting, type GreParams,
} from '../src/imaging/sequence';
import { Ensemble, sincPulse } from '../src/physics/bloch';

const n = 64;
const phantom = buildPhantom(n);
const params = (o: Partial<GreParams> = {}): GreParams => ({ n, ...DEFAULT_GEOMETRY, TR: 1, TE: 0.01, flipRad: Math.PI / 2, ...o });
const preset = (i: number): GreParams => clampTiming({ n: 128, ...DEFAULT_GEOMETRY, ...PRESETS[i] });
const area = (l: { dur: number; amp: number }) => l.dur * l.amp;

describe('phantom', () => {
  it('has T2* <= T2 and every tissue present', () => {
    for (const t of TISSUES) expect(t.T2star).toBeLessThanOrEqual(t.T2);
    const big = buildPhantom(128).labels;
    TISSUES.forEach((_, i) => expect(big.includes(i)).toBe(true));
  });
});

describe('k-space from gradient moments', () => {
  const p = params();
  it('sample spacing is 1/FOV in both directions', () => {
    const [kx0, ky0] = kCoordinates(p, 10, 10);
    const [kx1] = kCoordinates(p, 10, 11);
    const [, ky1] = kCoordinates(p, 11, 10);
    expect(kx1 - kx0).toBeCloseTo(1 / p.fov, 9);
    expect(ky1 - ky0).toBeCloseTo(1 / p.fov, 9);
  });
  it('FOV = 1/dk recovered from the gradient amplitudes and timing', () => {
    const e = sequenceEvents(p, n / 2 + 1);
    expect(1 / (GAMMA_BAR * e.gx[1].amp * e.adc.dwell)).toBeCloseTo(p.fov, 12);
    expect(1 / (GAMMA_BAR * area(e.gy[0]))).toBeCloseTo(p.fov, 12);
    // First principles, in mT/m: 240 mm FOV, 10 us dwell, 0.6 ms phase lobe, gammaBar 42.57 MHz/T.
    expect(readoutGradient(p) * 1e3).toBeCloseTo(4.1667 / (42.574 * 0.01), 2);
    expect((phaseGradientStep(p) * 1e3 * (n / 2)) / (n / 2)).toBeCloseTo(4.1667 / (42.574 * 0.6), 3);
  });
  it('line 0 is -kmax, centre sample of centre line is k = 0 at TE', () => {
    const [kx, ky] = kCoordinates(p, 0, 0);
    expect(kx).toBeCloseTo(-n / 2 / p.fov, 9);
    expect(ky).toBeCloseTo(-n / 2 / p.fov, 9);
    const [kxc, kyc] = kCoordinates(p, n / 2, n / 2);
    expect(kxc).toBeCloseTo(0, 9);
    expect(kyc).toBeCloseTo(0, 9);
    const e = sequenceEvents(p, 0);
    expect(e.adc.t0 + (n / 2) * e.adc.dwell).toBeCloseTo(p.TE, 12);
  });
  it('slice selection: thickness from the solver, and the half-pulse moment is rewound', () => {
    // TBW 6 over 2 ms is 3 kHz; across 5 mm at gammaBar 42.574 MHz/T that needs 14.09 mT/m.
    expect(RF_LOBES).toBeGreaterThanOrEqual(3);
    expect(sliceGradient() * 1e3).toBeCloseTo(3000 / (42.574e6 * 0.005) * 1e3, 2);
    const { gz } = sequenceEvents(p, 0);
    expect(gz[0].amp).toBe(sliceGradient());
    expect((gz[0].amp * RF_DURATION) / 2 + area(gz[1])).toBeCloseTo(0, 12);
  });
  it('phase encode is rewound before the next TR', () => {
    const { gy } = sequenceEvents(p, 3);
    expect(area(gy[0]) + area(gy[1])).toBeCloseTo(0, 12);
  });
});

describe('timing', () => {
  const p = clampTiming(params({ TE: 0, TR: 0 }));
  it('clamps TE to its minimum and TR to at least TE + readout', () => {
    expect(p.TE).toBe(teMin(p));
    expect(p.TR).toBe(trMin(p));
    expect(p.TR).toBeGreaterThanOrEqual(p.TE + readoutDuration(p));
  });
  it('events do not overlap and fit in TR', () => {
    const e = sequenceEvents(p, 0);
    expect(e.gx[0].t0 + e.gx[0].dur).toBeLessThanOrEqual(e.adc.t0 + 1e-12);
    expect(e.gz[1].t0).toBeCloseTo(e.rf.t0 + e.rf.dur, 12);
    const end = e.gz[2].t0 + e.gz[2].dur;
    expect(end).toBeLessThanOrEqual(p.TR + e.rf.t0 + 1e-12); // next RF starts at TR - dur/2
  });
  it('leaves a valid sequence alone', () => {
    const ok = params({ TE: 0.03, TR: 0.5 });
    expect(clampTiming(ok)).toEqual(ok);
  });
});

describe('signal', () => {
  it('matches the spoiled gradient-echo formula, and the Ernst angle maximises it', () => {
    const t = TISSUES[WM], TR = 0.1, a = ernstAngle(TR, t.T1);
    const E1 = Math.exp(-TR / t.T1);
    const s = (flipRad: number) => greSignal(t, params({ TR, TE: 0.005, flipRad }));
    expect(s(a)).toBeCloseTo(t.pd * Math.sqrt((1 - E1) / (1 + E1)) * Math.exp(-0.005 / t.T2star), 12);
    expect(s(a)).toBeGreaterThan(s(a + 0.05));
    expect(s(a)).toBeGreaterThan(s(a - 0.05));
  });
});

describe('reconstructor', () => {
  it('round trips to the PD map when contrast and decay are removed', () => {
    const flat: Tissue[] = TISSUES.map((t) => ({ ...t, T1: 1e-6, T2star: Infinity, T2: Infinity }));
    const r = new Reconstructor(phantom, flat);
    r.setParams(params());
    r.fillAll();
    const img = r.image();
    const pdMax = Math.max(...TISSUES.map((t) => t.pd));
    let worst = 0;
    for (let i = 0; i < img.length; i++) {
      const want = phantom.labels[i] < flat.length ? flat[phantom.labels[i]].pd / pdMax : 0;
      worst = Math.max(worst, Math.abs(img[i] - want));
    }
    expect(worst).toBeLessThan(1e-5); // Float32 output
  });

  it('applies T2* across the readout: earlier samples are stronger', () => {
    // One real object on the kx axis: |F(-kx)| = |F(+kx)|, so the ratio is the decay alone.
    const only = new Uint8Array(n * n).fill(255);
    for (let i = 0; i < only.length; i++) if (phantom.labels[i] === GM) only[i] = GM;
    const r = new Reconstructor({ ...phantom, labels: only });
    const p = params({ dwell: 200e-6, TE: 0.03 });
    r.setParams(p);
    const early = (n / 2) * n + n / 2 - 8, late = (n / 2) * n + n / 2 + 8;
    const ratio = Math.hypot(r.kRe[early], r.kIm[early]) / Math.hypot(r.kRe[late], r.kIm[late]);
    expect(ratio).toBeCloseTo(Math.exp((16 * p.dwell) / TISSUES[GM].T2star), 6);
  });

  it('adding lines one at a time gives the same image as the full inverse', () => {
    const r = new Reconstructor(phantom);
    r.setParams(params());
    for (let y = 0; y < n; y += 3) r.fillLine(y);
    const incremental = r.image().slice();
    r.setParams(params()); // forces a full inverse of the same lines
    const full = r.image();
    let worst = 0;
    for (let i = 0; i < full.length; i++) worst = Math.max(worst, Math.abs(full[i] - incremental[i]));
    expect(worst).toBeLessThan(1e-5);
  });

  it('unacquired lines are zero and only the marked lines show', () => {
    const r = new Reconstructor(phantom);
    r.setParams(params());
    expect(r.image().every((v) => v === 0)).toBe(true);
    r.fillLine(5);
    const k = r.kspaceLogMagnitude();
    expect(k.subarray(4 * n, 5 * n).every((v) => v === 0)).toBe(true);
    expect(k.subarray(5 * n, 6 * n).some((v) => v > 0)).toBe(true);
    r.reset();
    expect(r.kspaceLogMagnitude().every((v) => v === 0)).toBe(true);
  });

  it('central lines give a low-resolution image with the Parseval share of the energy', () => {
    const r = new Reconstructor(phantom);
    r.setParams(params());
    const energy = (img: Float32Array) => img.reduce((s, v) => s + v * v, 0);
    r.fillAll();
    const full = energy(r.image());
    let kFull = 0, kPart = 0;
    const half = 4;
    r.reset();
    for (let y = 0; y < n; y++) {
      const inside = Math.abs(y - n / 2) < half;
      if (inside) r.fillLine(y);
      for (let x = 0; x < n; x++) {
        const m2 = r.kRe[y * n + x] ** 2 + r.kIm[y * n + x] ** 2;
        kFull += m2;
        if (inside) kPart += m2;
      }
    }
    const part = r.image();
    expect(energy(part) / full).toBeCloseTo(kPart / kFull, 4);
    expect(energy(part) / full).toBeGreaterThan(0.5); // most energy is near k = 0
    // Low resolution along y: rows vary smoothly, far less than the full image does.
    const roughness = (img: Float32Array) => {
      let s = 0;
      for (let y = 1; y < n; y++) for (let x = 0; x < n; x++) s += (img[y * n + x] - img[(y - 1) * n + x]) ** 2;
      return s;
    };
    const rough = roughness(part);
    r.fillAll();
    expect(rough).toBeLessThan(0.5 * roughness(r.image()));
  });

  it('tissue means track the signal equation', () => {
    const r = new Reconstructor(buildPhantom(128));
    const p = preset(0);
    r.setParams(p);
    r.fillAll();
    const ratio = r.meanSignal(WM) / r.meanSignal(GM);
    const want = greSignal(TISSUES[WM], p) / greSignal(TISSUES[GM], p);
    expect(Math.abs(ratio / want - 1)).toBeLessThan(0.01);
  });

  it('rejects params of the wrong size', () => {
    expect(() => new Reconstructor(phantom).setParams(params({ n: 32 }))).toThrow();
  });
});

describe('contrast on reconstructed images', () => {
  const r = new Reconstructor(buildPhantom(128));
  r.fillAll();
  const means = (i: number) => {
    r.setParams(preset(i));
    return [r.meanSignal(WM), r.meanSignal(GM), r.meanSignal(CSF)];
  };
  it('T1 preset: WM > GM > CSF, classified T1', () => {
    const [w, g, c] = means(0);
    expect(w).toBeGreaterThan(g);
    expect(g).toBeGreaterThan(c);
    expect(weighting(preset(0))).toBe(0);
  });
  it('T2* preset: CSF > GM > WM, classified T2*', () => {
    const [w, g, c] = means(1);
    expect(c).toBeGreaterThan(g);
    expect(g).toBeGreaterThan(w);
    expect(weighting(preset(1))).toBe(1);
  });
  it('PD preset: CSF > GM > WM, classified PD', () => {
    const [w, g, c] = means(2);
    expect(c).toBeGreaterThan(g);
    expect(g).toBeGreaterThan(w);
    expect(weighting(preset(2))).toBe(2);
  });
});

describe('weighting agrees with the image', () => {
  const at = (TR: number, TE: number, deg: number) =>
    clampTiming({ n: 128, ...DEFAULT_GEOMETRY, TR: TR / 1e3, TE: TE / 1e3, flipRad: (deg * Math.PI) / 180 });
  it('labels the reported contradictions as mixed', () => {
    expect(weighting(at(200, 100, 70))).toBe(3); // CSF > GM > WM, but T1 and TE terms fight
    expect(weighting(at(1000, 4, 70))).toBe(3); // GM > WM
    expect(weighting(at(3000, 4, 70))).toBe(3); // GM > WM > CSF
  });
  it('holds across a TR, TE, flip grid, and every label occurs', () => {
    const seen = new Set<number>();
    for (const TR of [20, 50, 100, 200, 400, 700, 1000, 2000, 3000, 5000]) {
      for (const TE of [3, 5, 10, 20, 40, 60, 100, 150, 200]) {
        for (const flip of [5, 10, 15, 30, 45, 60, 70, 90]) {
          const p = at(TR, TE, flip);
          const w = greSignal(TISSUES[WM], p), g = greSignal(TISSUES[GM], p), c = greSignal(TISSUES[CSF], p);
          const t = contrastTerms(p), label = weighting(p);
          seen.add(label);
          if (label === 0) expect(w > g && g > c).toBe(true);
          if (label === 1) expect(c > g && g > w && t.t2star > t.t1 && t.t2star > t.pd).toBe(true);
          if (label === 2) expect(c > g && g > w && t.t1 < WEAK_TERM * t.pd && t.t2star < WEAK_TERM * t.pd).toBe(true);
          if (label === 3) {
            const t1Order = w > g && g > c;
            const t2Order = c > g && g > w && t.t2star > t.t1 && t.t2star > t.pd;
            const pdOrder = c > g && g > w && t.t1 < WEAK_TERM * t.pd && t.t2star < WEAK_TERM * t.pd;
            expect(t1Order || t2Order || pdOrder).toBe(false);
          }
        }
      }
    }
    expect([...seen].sort()).toEqual([0, 1, 2, 3]);
  });
});

describe('the gradients drive the encoding', () => {
  const big = buildPhantom(128);
  const headWidthPx = (fov: number) => {
    const r = new Reconstructor(big);
    r.setParams({ n: 128, fov, dwell: DEFAULT_GEOMETRY.dwell, TR: 3, TE: 0.005, flipRad: Math.PI / 6 });
    r.fillAll();
    const img = r.image();
    let lo = 128, hi = -1;
    const y = 64; // centre row
    for (let x = 0; x < 128; x++) if (img[y * 128 + x] > 0.3) { lo = Math.min(lo, x); hi = Math.max(hi, x); }
    return hi - lo + 1;
  };
  it('head width in pixels is its 17.8 cm over the FOV the moments give', () => {
    const atRef = headWidthPx(0.24), atDouble = headWidthPx(0.48), at30 = headWidthPx(0.3);
    expect(Math.abs(atRef - (0.1776 / 0.24) * 128)).toBeLessThanOrEqual(2);
    expect(Math.abs(atDouble - (0.1776 / 0.48) * 128)).toBeLessThanOrEqual(2);
    expect(Math.abs(at30 - (0.1776 / 0.3) * 128)).toBeLessThanOrEqual(2);
  });
  it('samples equal the DFT sum at the k location the moments give', () => {
    const p = params({ fov: 0.3 });
    const r = new Reconstructor(phantom);
    r.setParams(p);
    const dx = phantom.fov / n;
    for (const [line, s] of [[n / 2, n / 2], [n / 2 + 3, n / 2 - 5], [7, 50]]) {
      const [kx, ky] = kCoordinates(p, line, s);
      let re = 0, im = 0;
      for (let j = 0; j < n * n; j++) {
        if (phantom.labels[j] >= TISSUES.length) continue;
        const x = j % n, y = (j - x) / n;
        const a = -2 * Math.PI * (kx * (x - n / 2) * dx + ky * (y - n / 2) * dx);
        const w = greSignal(TISSUES[phantom.labels[j]], p, (s - n / 2) * p.dwell);
        re += w * Math.cos(a);
        im += w * Math.sin(a);
      }
      expect(r.kRe[line * n + s]).toBeCloseTo(re, 6);
      expect(r.kIm[line * n + s]).toBeCloseTo(im, 6);
    }
  });
  it('a FOV smaller than the head folds over', () => {
    const r = new Reconstructor(phantom);
    r.setParams(params({ fov: 0.12 }));
    r.fillAll();
    const img = r.image();
    // Pixel 0 of the centre row is 6 cm left of centre at this FOV: brain, added to its fold from 6 cm right.
    expect(img[(n / 2) * n]).toBeGreaterThan(0.05);
  });
  it('the echo peak is at the centre sample of the centre line', () => {
    const r = new Reconstructor(phantom);
    r.setParams(params());
    let best = 0, at = -1;
    for (let i = 0; i < n * n; i++) {
      const m = Math.hypot(r.kRe[i], r.kIm[i]);
      if (m > best) { best = m; at = i; }
    }
    expect(at).toBe((n / 2) * n + n / 2);
  });
  it('dwell sets readout decay and not the encoding', () => {
    const a = new Reconstructor(phantom), b = new Reconstructor(phantom);
    a.setParams(params({ dwell: 10e-6 }));
    b.setParams(params({ dwell: 40e-6 }));
    expect(a.kRe[(n / 2) * n + n / 2]).toBeCloseTo(b.kRe[(n / 2) * n + n / 2], 6); // same time at k = 0
    const i = (n / 2) * n + n / 2 + 10;
    expect(Math.abs(a.kRe[i] / b.kRe[i] - 1)).toBeLessThan(0.05);
    expect(a.kRe[i]).not.toBe(b.kRe[i]);
  });
});

describe("the app's slice, through the Bloch solver", () => {
  it('uses at least 3 lobes and measures close to nominal at small flip', () => {
    expect(RF_LOBES).toBeGreaterThanOrEqual(3);
    expect(Math.abs(sliceFwhm((10 * Math.PI) / 180) / SLICE_THICKNESS - 1)).toBeLessThan(0.02);
  });
  it('is measurably wider at 90 degrees, as sin(flip) saturation predicts', () => {
    const ratio = sliceFwhm(Math.PI / 2) / SLICE_THICKNESS;
    expect(ratio).toBeGreaterThan(1.02);
    expect(ratio).toBeLessThan(1.1);
  });
  it("the sequence's own Gz lobes leave the slice in phase", () => {
    const zs = Float64Array.from({ length: 41 }, (_, i) => ((i - 20) / 20) * (SLICE_THICKNESS / 2) * 0.8);
    const e = new Ensemble(zs.length);
    e.z.set(zs);
    const { gz, rf } = sequenceEvents(params(), n / 2);
    const steps = 512;
    const b1 = sincPulse(Math.PI / 2, rf.dur, rf.lobes, steps);
    for (let i = 0; i < steps; i++) e.step(rf.dur / steps, { b1x: b1[i], gz: gz[0].amp });
    e.step(gz[1].dur, { gz: gz[1].amp });
    let spread = 0;
    const ref = Math.atan2(e.my[20], e.mx[20]);
    for (let i = 0; i < zs.length; i++) {
      const d = Math.atan2(e.my[i], e.mx[i]) - ref;
      spread = Math.max(spread, Math.abs(Math.atan2(Math.sin(d), Math.cos(d))));
    }
    expect(spread).toBeLessThan(0.3); // rad, inside the central 80% of the slice
  });
});
