// Relaxation and the spin echo at true T1, T2, T2*. Rotating frame, because the fan-out is the story.
import type { PlotHandle, Scene, SceneFactory } from '../contracts';
import { COLORS } from '../contracts';
import { Ensemble } from '../physics/bloch';
import { EnsembleView, physicsRoot, frameAxes, label, blochGuide, polarGrid, rig, throttled } from '../render/prims';

const RELAX_SLOWDOWN = 25; // 1 wall second = 40 ms simulated
const R = 2.5;
const DRAWN = 200; // an even sample of the quantiles: enough to read as a fan, few enough to see each arrow
const N = 5000; // n = 5000 keeps the sampled Lorentzian's ripple to 0.25% of M0
const CAP = 512; // about one point per plot pixel; more only slows the 2D canvas
const GRID = 160;
const PLOT_HZ = 12;
const FIRST_HORIZON = 0.06; // s; the analytic curves are drawn ahead to here, then to twice as far each time it is reached
/** Fast-forward: once |Mxy| is below this, play FF_T1S time constants of T1 in FF_WALL wall seconds. */
const FF_MXY = 0.1;
const FF_T1S = 3.5;
const FF_WALL = 3.6;
const FF_EASE = 4; // per wall second
const PHASE_X = 0;
const PHASE_Y = Math.PI / 2;

export const create: SceneFactory = () => {
  let T1ms = 800, T2ms = 100, T2starMs = 25, tauSetMs = 60;
  let t = 0; // s, physical, since excitation
  let excited = false;
  let dirty = 0;
  let lastRun: 'excite' | 'echo' | null = null;
  // Analytic model: pieces of Mz and the current phase reference of the fan.
  let A0 = 0;
  let segs: { t: number; mz: number }[] = [{ t: 0, mz: 1 }];
  let refTimes: { t: number; te: number }[] = [];
  let tauMs = 0, echoMs = 0, echoAmp = 0, echoExpected = 0;
  let armedRefocus = Infinity;
  let echoAt = Infinity;
  let plotTimer = 0, readoutTimer = 0;
  let horizon = FIRST_HORIZON;
  let fastForward = false;
  let slowdown = RELAX_SLOWDOWN;
  let count = 0, every = 2, sub = 0;
  const xs = new Float64Array(CAP), mzs = new Float64Array(CAP), mxys = new Float64Array(CAP);
  const gx = new Float64Array(GRID), gMz = new Float64Array(GRID), gMxy = new Float64Array(GRID), gT2 = new Float64Array(GRID);
  let ens: Ensemble;
  let view: EnsembleView;
  let plot: PlotHandle;
  let ui: Parameters<Scene['enter']>[0]['ui'];
  let syncUI = () => {};

  const T1 = () => T1ms / 1e3;
  const T2 = () => T2ms / 1e3;
  const T2star = () => T2starMs / 1e3;

  function analyticMz(tt: number): number {
    let s = segs[0];
    for (let i = 1; i < segs.length; i++) if (segs[i].t <= tt) s = segs[i];
    return 1 + (s.mz - 1) * Math.exp(-(tt - s.t) / T1());
  }
  function analyticMxy(tt: number): number {
    if (!refTimes.length) return 0;
    let s = refTimes[0];
    for (let i = 1; i < refTimes.length; i++) if (refTimes[i].t <= tt) s = refTimes[i];
    const rPrime = Math.max(0, 1 / T2star() - 1 / T2());
    return A0 * Math.exp(-tt / T2()) * Math.exp(-Math.abs(tt - s.te) * rPrime);
  }

  function clearData(): void {
    count = 0;
    every = 2;
    sub = 0;
    plot.marker(null);
  }

  function applyParams(): void {
    ens.T1 = T1();
    ens.T2 = T2();
    ens.setLorentzian(T2star(), T2());
  }

  function excite(): void {
    applyParams();
    dirty = 0;
    armedRefocus = echoAt = Infinity;
    tauMs = echoMs = echoAmp = echoExpected = 0;
    slowdown = RELAX_SLOWDOWN;
    view.refreshNet();
    A0 = Math.abs(view.mz);
    ens.spoil(); // clear old transverse signal so that this FID is the only one
    t = 0;
    excited = true;
    segs = [{ t: 0, mz: 0 }];
    refTimes = [{ t: 0, te: 0 }];
    clearData();
    horizon = FIRST_HORIZON;
    drawAnalytic();
    view.pulse(Math.PI / 2, PHASE_X);
    ui.pulseEquation('t2star');
    ui.pulseEquation('t1');
    syncUI();
  }

  function refocus(): void {
    if (view.pulsing) return;
    // Inverts Mz, reverses the fan. Echo time follows the current phase reference.
    const mzNow = analyticMz(t);
    segs.push({ t, mz: -mzNow });
    if (excited && A0 > 0) {
      const prev = refTimes[refTimes.length - 1].te;
      const te = 2 * t - prev;
      refTimes.push({ t, te });
      tauMs = (t - prev) * 1e3;
      echoMs = te * 1e3;
      echoAt = te;
      echoAmp = 0;
      echoExpected = A0 * Math.exp(-te / T2());
      plot.marker(echoMs, 'Echo expected');
      while (horizon < te * 1.15) horizon *= 2;
    }
    armedRefocus = Infinity;
    slowdown = RELAX_SLOWDOWN;
    drawAnalytic();
    view.pulse(Math.PI, PHASE_Y);
    ui.pulseEquation('echo');
    syncUI();
  }

  /** Advance physics, landing exactly on the refocus and on the echo. */
  function advance(dt: number): void {
    let left = dt;
    while (left > 1e-15) {
      const next = Math.min(armedRefocus > t ? armedRefocus : Infinity, echoAt > t ? echoAt : Infinity);
      const h = Math.min(left, next - t);
      ens.step(h);
      t += h;
      left -= h;
      if (t >= armedRefocus - 1e-12) {
        refocus();
        return; // clock holds during the pulse
      }
      if (t >= echoAt - 1e-12) {
        view.refreshNet();
        echoAmp = view.mxy;
        echoAt = Infinity;
        plot.marker(echoMs, 'Echo');
        ui.pulseEquation('echo');
        ui.announce(`Echo measured at ${echoMs.toFixed(1)} milliseconds, amplitude ${echoAmp.toFixed(3)}; expected ${echoExpected.toFixed(3)}.`);
      }
    }
  }

  function record(): void {
    if (++sub < every) return;
    sub = 0;
    if (count === CAP) {
      // Halve the sample rate rather than forgetting the start of the experiment.
      for (let i = 0; i < CAP / 2; i++) {
        xs[i] = xs[2 * i];
        mzs[i] = mzs[2 * i];
        mxys[i] = mxys[2 * i];
      }
      count = CAP / 2;
      every *= 2;
    }
    xs[count] = t * 1e3;
    mzs[count] = view.mz;
    mxys[count] = view.mxy;
    count++;
  }

  /** Only on an event or a parameter change: between those the curves do not change. */
  function drawAnalytic(): void {
    for (let i = 0; i < GRID; i++) {
      const tt = (horizon * i) / (GRID - 1);
      gx[i] = tt * 1e3;
      gMz[i] = analyticMz(tt);
      gMxy[i] = analyticMxy(tt);
      gT2[i] = excited ? A0 * Math.exp(-tt / T2()) : 0;
    }
    plot.setData(2, gx, gMz);
    plot.setData(3, gx, gMxy);
    plot.setData(4, gx, gT2);
  }

  function pushLive(): void {
    if (t > horizon) {
      horizon *= 2;
      drawAnalytic();
    }
    if (count) {
      const x = xs.subarray(0, count);
      plot.setData(0, x, mzs.subarray(0, count));
      plot.setData(1, x, mxys.subarray(0, count));
    }
  }

  const scene: Scene = {
    id: 'relax',
    enter(ctx) {
      ui = ctx.ui;
      const { stage } = ctx;
      const root = physicsRoot(stage);
      ens = new Ensemble(N, { T1: T1(), T2: T2() });
      ens.setLorentzian(T2star(), T2());
      view = new EnsembleView(ens, R, DRAWN);
      const axes = frameAxes(R + 0.5, ['x′', 'y′']);
      const b0 = label('B₀', COLORS.field, 0.4);
      b0.position.set(0.25, 0, R + 0.5);
      root.add(polarGrid(-3), blochGuide(R), axes, b0, view.group);

      plot = ui.plot({
        id: 'relax', title: 'Longitudinal and transverse magnetization', xLabel: 'Simulated time (ms)',
        alt: 'Mz recovers with T1 while the size of Mxy decays with T2*, and returns as an echo after a 180 degree pulse. Dashed green curves are analytic.',
        yMin: -1.05, yMax: 1.05,
        series: [
          { label: 'Mz', color: COLORS.mz },
          { label: '|Mxy|', color: COLORS.mxy },
          { label: 'Mz, analytic', color: COLORS.good, dashed: true },
          { label: '|Mxy|, analytic', color: COLORS.good, dashed: true },
          { label: 'T2 envelope', color: COLORS.good, dashed: true },
        ],
      });
      const rT = ui.readout({ id: 't', label: 'Simulated time', unit: 'ms', digits: 3 });
      const rZ = ui.readout({ id: 'mz', label: 'Mz', digits: 3, color: COLORS.mz });
      const rXY = ui.readout({ id: 'mxy', label: '|Mxy|', digits: 3, color: COLORS.mxy });
      const rSlow = ui.readout({ id: 'slow', label: 'Slowed down by', digits: 2 });
      const rEcho = ui.readout({ id: 'echo', label: 'Echo at', unit: 'ms', digits: 3 });
      const rAmp = ui.readout({ id: 'echoAmp', label: 'Echo measured', digits: 3, color: COLORS.mxy });
      const rExp = ui.readout({ id: 'echoExp', label: 'Echo expected', digits: 3, color: COLORS.good });
      syncUI = () => {
        rSlow.set(slowdown);
        rT.set(t * 1e3);
        rZ.set(view.mz);
        rXY.set(view.mxy);
        // No echo yet is not an echo at 0 ms.
        rEcho.set(echoMs > 0 ? echoMs : '—');
        rAmp.set(echoAmp > 0 ? echoAmp : '—');
        rExp.set(echoExpected > 0 ? echoExpected : '—');
      };

      const touched = () => {
        dirty = 0.35; // settle first, then rerun, so the analytic curves match the whole trace
        ens.T1 = T1();
        ens.T2 = T2();
        drawAnalytic();
        syncUI();
      };
      const sT1 = ui.slider({ id: 'T1', label: 'T1, spin-lattice', min: 100, max: 2000, step: 10, value: T1ms, unit: 'ms', digits: 0, onInput: (v) => setT1(v) });
      const sT2 = ui.slider({ id: 'T2', label: 'T2, spin-spin', min: 10, max: 500, step: 1, value: T2ms, unit: 'ms', digits: 0, onInput: (v) => setT2(v) });
      const sStar = ui.slider({ id: 'T2star', label: 'T2*', min: 2, max: 500, step: 1, value: T2starMs, unit: 'ms', digits: 0, onInput: (v) => setStar(v) });
      const sTau = ui.slider({ id: 'tau', label: 'Echo delay τ', min: 5, max: 200, step: 1, value: tauSetMs, unit: 'ms', digits: 0, onInput: (v) => { tauSetMs = v; } });

      const pT1 = throttled(() => ui.pulseEquation('t1'), ctx.presenting ? 0 : 900);
      const pT2 = throttled(() => ui.pulseEquation('t2'), ctx.presenting ? 0 : 900);
      const pS = throttled(() => ui.pulseEquation('t2star'), ctx.presenting ? 0 : 900);
      function setStar(v: number) {
        T2starMs = Math.min(v, T2ms); // dephasing only ever adds to T2 decay
        if (T2starMs !== v) sStar.set(T2starMs);
        pS();
        touched();
      }
      function setT2(v: number) {
        T2ms = Math.min(v, 2 * T1ms);
        if (T2ms !== v) sT2.set(T2ms);
        if (T2starMs > T2ms) { T2starMs = T2ms; sStar.set(T2starMs); }
        pT2();
        touched();
      }
      function setT1(v: number) {
        T1ms = v;
        pT1();
        if (T2ms > 2 * T1ms) setT2(2 * T1ms); else touched();
      }
      const runEcho = (arg?: number) => {
        if (arg !== undefined) { tauSetMs = arg; sTau.set(arg); }
        ens.setEquilibrium();
        lastRun = 'echo';
        excite();
        armedRefocus = tauSetMs / 1e3;
      };
      const tFF = ui.toggle({ id: 'fastForward', label: 'Fast-forward the recovery', value: false, onChange: (v) => { fastForward = v; } });
      ui.button({ id: 'excite', label: 'Excite (90°)', primary: true, onClick: () => scene.actions.excite() });
      ui.button({ id: 'refocus', label: 'Refocus (180°)', onClick: () => scene.actions.refocus() });
      ui.button({ id: 'echo', label: 'Run spin echo', onClick: () => scene.actions.runEcho() });
      ui.button({ id: 'reset', label: 'Reset', onClick: () => scene.actions.reset() });
      Object.assign(scene.actions, {
        excite() { lastRun = 'excite'; excite(); },
        refocus,
        runEcho,
        setT1ms(v = 800) { sT1.set(v); setT1(v); },
        setT2ms(v = 100) { sT2.set(v); setT2(v); },
        setT2starMs(v = 25) { sStar.set(v); setStar(v); },
        setRecoveryFastForward(v = 0) { fastForward = !!v; tFF.set(fastForward); },
        reset() {
          T1ms = 800; T2ms = 100; T2starMs = 25; tauSetMs = 60;
          sT1.set(T1ms); sT2.set(T2ms); sStar.set(T2starMs); sTau.set(tauSetMs);
          applyParams();
          ens.setEquilibrium();
          t = 0; A0 = 0; excited = false; dirty = 0; lastRun = null;
          fastForward = false; tFF.set(false); slowdown = RELAX_SLOWDOWN; horizon = FIRST_HORIZON;
          armedRefocus = echoAt = Infinity;
          tauMs = echoMs = echoAmp = echoExpected = 0;
          segs = [{ t: 0, mz: 1 }];
          refTimes = [];
          clearData();
          plot.clear();
          drawAnalytic();
          view.refreshNet();
          syncUI();
        },
      });
      drawAnalytic();
      syncUI();
      stage.moveCamera(rig([7.8, 8.4, 4.4], [0, 0, 0.3]), 2);
    },
    fixedStep(dt) {
      if (dirty > 0) {
        dirty -= dt;
        if (dirty <= 0) {
          applyParams();
          if (lastRun === 'echo') scene.actions.runEcho();
          else if (lastRun === 'excite') { ens.setEquilibrium(); excite(); }
        }
      }
      if (!view.stepPulse(dt)) {
        // With Mxy gone and no echo due, only T1 is left to watch, so the clock may run faster. It stays exact.
        const free = fastForward && excited && view.mxy < FF_MXY && echoAt === Infinity && armedRefocus === Infinity;
        const target = free ? Math.min(RELAX_SLOWDOWN, FF_WALL / (FF_T1S * T1())) : RELAX_SLOWDOWN;
        if (slowdown !== target) {
          slowdown *= (target / slowdown) ** Math.min(1, FF_EASE * dt);
          if (Math.abs(slowdown - target) < 1e-3 * target) slowdown = target;
        }
        advance(dt / slowdown);
      }
      view.refreshNet();
      record();
    },
    frame(_a, wallDt) {
      view.draw();
      plotTimer += wallDt;
      readoutTimer += wallDt;
      if (plotTimer > 1 / PLOT_HZ || wallDt === 0) {
        plotTimer = 0;
        pushLive();
      }
      if (readoutTimer > 0.1 || wallDt === 0) {
        readoutTimer = 0;
        syncUI();
      }
    },
    exit() {},
    actions: {},
    readouts: () => ({
      T1ms, T2ms, T2starMs,
      tMs: t * 1e3,
      mz: view.mz,
      mxy: view.mxy,
      tauMs, echoMs, echoAmp, echoExpected,
      relaxSlowdown: slowdown,
    }),
  };
  return scene;
};
