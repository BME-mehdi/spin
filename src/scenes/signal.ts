// What the coil hears. Reciprocity with a uniform receive field B^r along x: emf = -d/dt [B^r . M].
// The real carrier cannot be drawn, so the scope uses an intermediate frequency, and says so.
import type { PlotHandle, ReadoutHandle, Scene, SceneFactory } from '../contracts';
import { COLORS, FIXED_DT } from '../contracts';
import { Ensemble } from '../physics/bloch';
import { GAMMA, displayHz, larmorHz, larmorMHz } from '../physics/constants';
import { emfFromSamples, peakAndFwhm, spectrum } from '../physics/signal';
import { EnsembleView, RxCoil, blochGuide, label, physicsRoot, polarGrid, rig } from '../render/prims';

const B0 = 1.5;
const SLOWDOWN = 25;
const DT_PHYS = FIXED_DT / SLOWDOWN;
const IF_HZ = 200; // scope carrier, in simulated time
const T1 = 0.8;
const T2 = 0.1;
const DRAWN = 200; // an even sample of the quantiles: enough to read as a fan, few enough to see each arrow
const N = 5000;
const R = 2.5;
const CAP = 2048;
const SPEC_WINDOW_HZ = 300;
const UPSAMPLE = 4; // scope points per demodulated sample, so carrier maxima are resolved and the emf is accurate
const UP_CAP = CAP * UPSAMPLE;
const DT_UP = DT_PHYS / UPSAMPLE;
const SCOPE_BINS = 420;
const ENV_POINTS = 120;
const SPEC_POINTS = 400;
const SCOPE_HZ = 15;
const SPECTRUM_HZ = 8;
const SETTLED_T2STARS = 5.3; // FWHM is within 2% of its final value once this many T2* are acquired

export const create: SceneFactory = () => {
  let offsetHz = 0;
  let T2starMs = 25;
  let t = 0;
  let acquiring = false;
  let count = 0; // demodulated samples, at t = i * DT_PHYS from t = 0
  let maxCount = 0;
  let upCount = 0; // scope samples, UPSAMPLE per demodulated sample
  let emfDone = 0; // scope samples whose emf is final
  let specTimer = 0, scopeTimer = 0;
  let specStale = false;
  let peakHz = 0, fwhmHz = 0, emfPeak = 0;
  let phi3D = 0;
  let dirty = 0;
  let fired = false;
  const reS = new Float64Array(CAP), imS = new Float64Array(CAP);
  const mxUp = new Float64Array(UP_CAP), emfUp = new Float64Array(UP_CAP), tUp = new Float64Array(UP_CAP);
  const binLo = new Float64Array(SCOPE_BINS), binHi = new Float64Array(SCOPE_BINS);
  const scopeX = new Float64Array(2 * SCOPE_BINS), scopeY = new Float64Array(2 * SCOPE_BINS);
  const envX = new Float64Array(ENV_POINTS), envP = new Float64Array(ENV_POINTS), envM = new Float64Array(ENV_POINTS);
  const specX = new Float64Array(SPEC_POINTS), specY = new Float64Array(SPEC_POINTS);
  const fH = { b1x: 0, dBz: 0 };
  let ens: Ensemble;
  let view: EnsembleView;
  let coil: RxCoil;
  let scopePlot: PlotHandle, specPlot: PlotHandle;
  let rPeak: ReadoutHandle, rFwhm: ReadoutHandle, rEmf: ReadoutHandle;
  let ui: Parameters<Scene['enter']>[0]['ui'];

  const fwhmExpected = () => 1 / (Math.PI * (T2starMs / 1e3));
  const fwhmSettled = () => (count > 0 && count * DT_PHYS >= SETTLED_T2STARS * (T2starMs / 1e3) ? 1 : 0);

  function clearResults(): void {
    t = 0;
    count = upCount = emfDone = 0;
    peakHz = fwhmHz = emfPeak = 0;
    specStale = false;
    binLo.fill(Infinity);
    binHi.fill(-Infinity);
    scopePlot.clear();
    specPlot.clear();
    // Nothing measured yet, so nothing is shown.
    rPeak.set('—');
    rFwhm.set('—');
    rEmf.set('—');
  }

  function excite(): void {
    dirty = 0;
    ens.setEquilibrium();
    ens.T1 = T1;
    ens.T2 = T2;
    ens.setLorentzian(T2starMs / 1e3, T2);
    clearResults();
    fired = true;
    acquiring = false;
    maxCount = Math.min(CAP, Math.ceil((6 * (T2starMs / 1e3) + 0.02) / DT_PHYS) + 1);
    // The trace sweeps across a fixed window under the whole predicted envelope. |sinh(s h)| / h, s = -r + i w,
    // is the exact amplitude of a central difference of step h applied to exp(s t), so it is the true overlay.
    const w = 2 * Math.PI * (IF_HZ + offsetHz);
    const r = 1e3 / T2starMs;
    const amp = Math.hypot(Math.sinh(r * DT_UP), Math.sin(w * DT_UP)) / DT_UP;
    const span = (maxCount - 1) * DT_PHYS;
    for (let i = 0; i < ENV_POINTS; i++) {
      const tt = (span * i) / (ENV_POINTS - 1);
      envX[i] = tt * 1e3;
      envP[i] = amp * Math.exp(-tt * r);
      envM[i] = -envP[i];
    }
    scopePlot.setData(1, envX, envP);
    scopePlot.setData(2, envX, envM);
    view.pulse(Math.PI / 2, 0, () => { acquiring = true; });
    ui.pulseEquation('emf');
  }

  /** Extend the lab-frame x component and its emf over the samples that arrived since the last call. */
  function refreshScope(): void {
    if (count < 2) return;
    const wOff = 2 * Math.PI * offsetHz;
    const wLab = 2 * Math.PI * (IF_HZ + offsetHz);
    const end = (count - 1) * UPSAMPLE;
    if (end === upCount) return;
    for (let j = upCount; j < end; j++) {
      const i = Math.floor(j / UPSAMPLE);
      const f = j / UPSAMPLE - i;
      // Take the known offset out, interpolate the slow envelope between samples, then apply the whole carrier.
      // This is labTransverse, Rz(-phi), inlined because it would allocate a tuple per point.
      const ta = i * DT_PHYS, tb = (i + 1) * DT_PHYS, tj = j * DT_UP;
      const ca = Math.cos(wOff * ta), sa = Math.sin(wOff * ta), cb = Math.cos(wOff * tb), sb = Math.sin(wOff * tb);
      const za = reS[i] * ca - imS[i] * sa, ya = imS[i] * ca + reS[i] * sa;
      const zb = reS[i + 1] * cb - imS[i + 1] * sb, yb = imS[i + 1] * cb + reS[i + 1] * sb;
      const re = za + (zb - za) * f, im = ya + (yb - ya) * f;
      mxUp[j] = re * Math.cos(wLab * tj) + im * Math.sin(wLab * tj);
      tUp[j] = tj * 1e3;
    }
    upCount = end;
    if (upCount < 3) return;
    // Central differences for the new interior points. Their edges are recomputed on the next pass.
    const from = Math.max(0, emfDone - 1);
    const part = emfFromSamples(mxUp.subarray(from, upCount), DT_UP);
    const first = emfDone === 0 ? 1 : emfDone;
    for (let j = first; j < upCount - 1; j++) emfUp[j] = part[j - from];
    if (emfDone === 0) {
      // t = 0 is the largest sample. A one-sided first-order difference would read it low, so use second order.
      emfUp[0] = -(-3 * mxUp[0] + 4 * mxUp[1] - mxUp[2]) / (2 * DT_UP);
      noteEmf(0);
    }
    for (let j = first; j < upCount - 1; j++) noteEmf(j);
    emfDone = upCount - 1;
    drawScope();
  }

  function noteEmf(j: number): void {
    const v = emfUp[j];
    const a = Math.abs(v);
    if (j > 0 && a > emfPeak) emfPeak = a; // t=0 uses a one-sided difference that over-reads; interior points are central
    const b = Math.min(SCOPE_BINS - 1, Math.floor((j / ((maxCount - 1) * UPSAMPLE)) * SCOPE_BINS));
    if (v < binLo[b]) binLo[b] = v;
    if (v > binHi[b]) binHi[b] = v;
  }

  /** Short runs plot every point. Longer ones plot each pixel column's extremes, as a real scope's peak detect does. */
  function drawScope(): void {
    if ((maxCount - 1) * UPSAMPLE <= 2 * SCOPE_BINS) {
      scopePlot.setData(0, tUp.subarray(0, emfDone), emfUp.subarray(0, emfDone));
      return;
    }
    const span = (maxCount - 1) * DT_PHYS * 1e3;
    let n = 0;
    for (let b = 0; b < SCOPE_BINS; b++) {
      if (binLo[b] > binHi[b]) continue;
      scopeX[n] = (span * (b + 0.25)) / SCOPE_BINS;
      scopeY[n++] = binLo[b];
      scopeX[n] = (span * (b + 0.75)) / SCOPE_BINS;
      scopeY[n++] = binHi[b];
    }
    scopePlot.setData(0, scopeX.subarray(0, n), scopeY.subarray(0, n));
  }

  function refreshSpectrum(): void {
    if (count < 16) return;
    const { freqHz, mag } = spectrum(reS.subarray(0, count), imS.subarray(0, count), DT_PHYS);
    const p = peakAndFwhm(freqHz, mag);
    // Below a small share of one bin the sub-bin estimate is rounding noise, not a frequency.
    peakHz = Math.abs(p.peakHz) < 0.05 * (freqHz[1] - freqHz[0]) ? 0 : p.peakHz;
    fwhmHz = p.fwhmHz;
    let a = 0, b = freqHz.length;
    for (let i = 0; i < freqHz.length; i++) {
      if (freqHz[i] < -SPEC_WINDOW_HZ) a = i;
      if (freqHz[i] <= SPEC_WINDOW_HZ) b = i + 1;
    }
    // Keep the tallest bin of each group, so the peak survives thinning.
    const stride = Math.max(1, Math.ceil((b - a) / SPEC_POINTS));
    let n = 0;
    for (let i = a; i < b && n < SPEC_POINTS; i += stride) {
      let best = i;
      for (let k = i + 1; k < i + stride && k < b; k++) if (mag[k] > mag[best]) best = k;
      specX[n] = freqHz[best];
      specY[n++] = mag[best];
    }
    specPlot.setData(0, specX.subarray(0, n), specY.subarray(0, n));
    rPeak.set(peakHz);
    rFwhm.set(fwhmHz);
    rEmf.set(emfPeak);
  }

  const scene: Scene = {
    id: 'signal',
    enter(ctx) {
      ui = ctx.ui;
      const { stage } = ctx;
      const root = physicsRoot(stage);
      ens = new Ensemble(N, { T1, T2 });
      ens.setLorentzian(T2starMs / 1e3, T2);
      view = new EnsembleView(ens, R, DRAWN);
      coil = new RxCoil(1.35);
      coil.group.position.x = R + 1.15;
      const b0 = label('B₀', COLORS.field, 0.4);
      b0.position.set(0.25, 0, R + 0.5);
      const cL = label('Receive coil', COLORS.mxy, 0.26);
      cL.position.set(R + 1.15, 0, 1.75);
      root.add(polarGrid(-3), blochGuide(R), b0, view.group, coil.group, cL);

      scopePlot = ui.plot({
        id: 'scope', title: 'Coil voltage', variant: 'scope', xLabel: 'Simulated time (ms)', yLabel: 'emf per unit Bʳ (1/s)',
        alt: 'The voltage induced in the receive coil: a carrier inside a decaying free induction decay envelope.',
        series: [
          { label: 'emf', color: COLORS.mxy },
          { label: 'Envelope, analytic', color: COLORS.good, dashed: true },
          { label: 'Lower envelope', color: COLORS.good, dashed: true },
        ],
      });
      specPlot = ui.plot({
        id: 'spectrum', title: 'Power spectrum |S|²', variant: 'spectrum', xLabel: 'Offset from f₀ (Hz)', yMin: 0, yMax: 1.05,
        alt: 'Power spectrum of the demodulated signal: a Lorentzian peak at the off-resonance frequency whose width is set by T2*.',
        series: [{ label: 'Power |S|²', color: COLORS.mxy }],
      });
      const rReal = ui.readout({ id: 'f0', label: 'Real carrier f₀', unit: 'MHz', digits: 4 });
      const rIF = ui.readout({ id: 'if', label: 'Scope carrier stands in for it', unit: 'Hz', digits: 3, color: COLORS.mxy });
      const rMap = ui.readout({ id: 'map', label: 'Carrier divided by', digits: 3 });
      const r3D = ui.readout({ id: 'd3', label: '3D view precesses at', unit: 'Hz', digits: 3 });
      const rSlow = ui.readout({ id: 'slow', label: 'Decay slowed down by', digits: 2 });
      const rBr = ui.readout({ id: 'br', label: 'Receive field Bʳ' });
      rPeak = ui.readout({ id: 'peak', label: 'Peak', unit: 'Hz', digits: 3, color: COLORS.mxy });
      rFwhm = ui.readout({ id: 'fwhm', label: 'FWHM', unit: 'Hz', digits: 3, color: COLORS.mxy });
      const rExp = ui.readout({ id: 'fwhmExp', label: 'Expected 1/(π T2*)', unit: 'Hz', digits: 3, color: COLORS.good });
      rEmf = ui.readout({ id: 'emf', label: 'Peak emf per unit Bʳ', unit: '1/s', digits: 3, color: COLORS.mxy });
      rReal.set(larmorMHz(B0));
      rIF.set(IF_HZ);
      rMap.set(larmorHz(B0) / IF_HZ);
      r3D.set(displayHz(B0));
      rSlow.set(SLOWDOWN);
      rBr.set('uniform, along x');
      rExp.set(fwhmExpected());

      const setOff = (v: number) => {
        offsetHz = v;
        dirty = 0.35;
      };
      const setStar = (v: number) => {
        T2starMs = v;
        rExp.set(fwhmExpected());
        dirty = 0.35;
      };
      const sOff = ui.slider({ id: 'offset', label: 'Off-resonance', min: -150, max: 150, step: 1, value: 0, unit: 'Hz', digits: 0, onInput: setOff });
      const sStar = ui.slider({ id: 'T2star', label: 'T2*', min: 2, max: 100, step: 1, value: T2starMs, unit: 'ms', digits: 0, onInput: setStar });
      ui.button({ id: 'excite', label: 'Excite (90°)', primary: true, onClick: () => scene.actions.excite() });
      ui.button({ id: 'reset', label: 'Reset', onClick: () => scene.actions.reset() });
      Object.assign(scene.actions, {
        excite,
        setOffsetHz(v = 0) { sOff.set(v); setOff(v); },
        setT2starMs(v = 25) { sStar.set(v); setStar(v); },
        reset() {
          sOff.set(0); sStar.set(25);
          offsetHz = 0; T2starMs = 25;
          rExp.set(fwhmExpected());
          ens.setLorentzian(T2starMs / 1e3, T2);
          ens.setEquilibrium();
          acquiring = false; fired = false; dirty = 0;
          clearResults();
          view.refreshNet();
        },
      });
      rPeak.set('—');
      rFwhm.set('—');
      rEmf.set('—');
      stage.moveCamera(rig([6.5, -11, 4.6], [1.1, 0, 0.1]), 2);
    },
    fixedStep(dt) {
      phi3D += 2 * Math.PI * displayHz(B0) * dt;
      if (dirty > 0) {
        dirty -= dt;
        if (dirty <= 0 && fired) excite();
      }
      if (view.stepPulse(dt)) {
        view.refreshNet();
        return;
      }
      // Sample before stepping: the first sample is the magnetization at t = 0, right after the pulse.
      if (acquiring) {
        reS[count] = view.mx;
        imS[count] = view.my;
        count++;
        specStale = true;
        if (count >= maxCount) acquiring = false;
      }
      fH.dBz = (2 * Math.PI * offsetHz) / GAMMA;
      ens.step(DT_PHYS, fH);
      t += DT_PHYS;
      view.refreshNet();
    },
    frame(_a, wallDt) {
      view.phi = phi3D;
      view.draw();
      // Coupling: wire brightness follows |Mxy|, the sheet follows the instantaneous flux through the loop.
      const fluxX = view.mx * Math.cos(phi3D) + view.my * Math.sin(phi3D);
      coil.set(view.mxy, Math.abs(fluxX));

      scopeTimer += wallDt;
      specTimer += wallDt;
      if (scopeTimer > 1 / SCOPE_HZ || wallDt === 0) {
        scopeTimer = 0;
        refreshScope();
      }
      if (specStale && (specTimer > 1 / SPECTRUM_HZ || !acquiring || wallDt === 0)) {
        specTimer = 0;
        specStale = false;
        refreshSpectrum();
      }
    },
    exit() {},
    actions: {},
    readouts: () => ({
      f0MHz: larmorMHz(B0),
      offsetHz,
      T2starMs,
      peakHz,
      fwhmHz,
      fwhmExpected: fwhmExpected(),
      emfPeak,
      fwhmSettled: fwhmSettled(),
    }),
  };
  return scene;
};
