// Ten thousand spins on the two cones. True statistics by default: the excess is a fraction of one spin.
// The hot path uploads nothing unless spins are changing state; precession is a shader uniform.
import type * as THREE from 'three';
import type { BadgeHandle, Scene, SceneFactory } from '../contracts';
import { COLORS } from '../contracts';
import { RHO_WATER_PROTONS, displayHz, excessFraction, mulberry32, netMagnetization } from '../physics/constants';
import { Arrow, FieldLines, SpinField, coneShell, label, physicsRoot, polarGrid, rig, throttled } from '../render/prims';

const N = 10000;
const COS = 1 / Math.sqrt(3);
const THETA_UP = Math.acos(COS);
const THETA_DOWN = Math.PI - THETA_UP;
const L = 0.17;
const M_SCALE = 16; // world units per unit mean spin vector (a spin here has unit length)
const GOLDEN = 0.6180339887498949;
const TWEEN = 1.3; // wall seconds for a spin to cross between cones
/** Same factor at every B0 and T, so that M keeps growing with B0 and the exaggeration stays honest. */
const EXAGGERATION = 0.2 / excessFraction(1.5, 310);

export const create: SceneFactory = () => {
  let B0 = 1.5;
  let T = 310;
  let exaggerate = false;
  let nUp = N / 2;
  const phi = new Float64Array(1); // a typed slot: a reassigned closure double would box on every step
  let moving = false;
  let field: SpinField;
  let net: Arrow;
  let lines: FieldLines;
  let badge: BadgeHandle;
  let mL: ReturnType<typeof label>;
  const azim = new Float32Array(N);
  const state = new Float32Array(N); // -1 down cone ... +1 up cone
  const rate = new Float32Array(N);
  const sinAz = new Float32Array(N);
  const cosAz = new Float32Array(N);
  let syncUI = () => {};

  const factor = () => (exaggerate ? EXAGGERATION : 1);
  const shown = () => Math.min(1, excessFraction(B0, T) * factor());

  function writeSpin(i: number): void {
    const u = (state[i] + 1) / 2;
    const e = u * u * (3 - 2 * u);
    const th = THETA_DOWN + (THETA_UP - THETA_DOWN) * e;
    const s = Math.sin(th);
    const k = 3 * i;
    field.vec[k] = L * s * cosAz[i];
    field.vec[k + 1] = L * s * sinAz[i];
    field.vec[k + 2] = L * Math.cos(th);
    // z^2 is the same on both cones, so both blend alike and mostly cyan; the lower-energy cone is simply brighter.
    field.col[k] = 0.35 + 0.65 * e;
    field.col[k + 1] = 0.6 + 0.5 * e;
    field.col[k + 2] = 0.8 + 0.25 * e;
  }

  /** The arrow is the actual mean of what is on screen. */
  function updateNet(): void {
    let x = 0, y = 0, z = 0;
    const v = field.vec;
    for (let k = 0; k < 3 * N; k += 3) { x += v[k]; y += v[k + 1]; z += v[k + 2]; }
    const g = M_SCALE / (N * L);
    net.set(x * g, y * g, z * g);
    mL.position.z = z * g + 0.42;
    mL.visible = z * g > 0.3;
  }

  /** Spin i, ranked by its index, is up exactly when i < nUp. */
  function retarget(): void {
    nUp = Math.round((N * (1 + shown())) / 2);
    moving = true;
  }

  const scene: Scene = {
    id: 'crowd',
    enter(ctx) {
      const { ui, stage } = ctx;
      const root = physicsRoot(stage);
      const rand = mulberry32(20240607);
      field = new SpinField(N, { radius: 0.0085, headRadius: 0.026, headLength: 0.06, gain: 0.95, headBoost: 1.25, fog: [9, 25] });
      for (let i = 0; i < N; i++) {
        // Golden-angle azimuth by rank: any prefix of the ranks has transverse mean near zero.
        azim[i] = 2 * Math.PI * ((i * GOLDEN) % 1);
        sinAz[i] = Math.sin(azim[i]);
        cosAz[i] = Math.cos(azim[i]);
        rate[i] = (2 / TWEEN) * (0.55 + 0.9 * rand());
        const r = Math.sqrt(1.7 * 1.7 + rand() * (4.4 * 4.4 - 1.7 * 1.7));
        const a = rand() * 2 * Math.PI;
        field.pos[3 * i] = r * Math.cos(a);
        field.pos[3 * i + 1] = r * Math.sin(a);
        field.pos[3 * i + 2] = -2.6 + 5.2 * rand();
        state[i] = i < nUp ? 1 : -1;
        writeSpin(i);
      }
      field.commit();
      field.commitColors();
      field.commitPositions();
      net = new Arrow({ radius: 0.09, headRadius: 0.24, headLength: 0.55, gain: 1.05, depthTest: false });
      net.mesh.renderOrder = 5;
      lines = new FieldLines({ hollow: 5.2, radius: 6.5, height: 12 });
      mL = label('M', COLORS.mz, 0.46);
      mL.position.x = 0.1;
      // Drawn over the crowd, or the arrows in front would hide the two allowed directions.
      const groupCones = coneShell(THETA_UP, 1.15, COLORS.mz, 1, 0.55);
      const groupConesD = coneShell(THETA_UP, 1.15, COLORS.mz, -1, 0.55);
      for (const c of [groupCones, groupConesD]) {
        c.traverse((o) => {
          const mesh = o as THREE.Mesh;
          if (mesh.material) (mesh.material as THREE.Material).depthTest = false;
          o.renderOrder = 4;
        });
      }
      const lUp = label('mₛ = +1/2', COLORS.text, 0.3, true);
      lUp.position.set(0.9, 1.5, 1.05);
      const lDown = label('mₛ = −1/2', COLORS.text, 0.3, true);
      lDown.position.set(0.9, 1.5, -1.05);
      root.add(polarGrid(-3.1, 10), lines.group, field.mesh, groupCones, groupConesD, net.mesh, mL, lUp, lDown);

      badge = ui.badge({ id: 'exaggerated', text: '', visible: false });
      const rB = ui.readout({ id: 'B0', label: 'Field B₀', unit: 'T', digits: 3, color: COLORS.field });
      const rPpm = ui.readout({ id: 'ppm', label: 'True excess', unit: 'ppm', digits: 3, color: COLORS.mz });
      const rSpins = ui.readout({ id: 'spinsTrue', label: 'True excess among 10,000', unit: 'spins', digits: 2, color: COLORS.mz });
      const rShown = ui.readout({ id: 'shown', label: 'Excess drawn', unit: '%', digits: 3 });
      const rUp = ui.readout({ id: 'nUp', label: 'Drawn with mₛ = +1/2', digits: 5 });
      const rDown = ui.readout({ id: 'nDown', label: 'Drawn with mₛ = −1/2', digits: 5 });
      const rM0 = ui.readout({ id: 'M0', label: 'Water M₀', unit: 'mA/m', digits: 3, color: COLORS.mz });
      const rCone = ui.readout({ id: 'cone', label: 'Vector-model cone half-angle', unit: 'degrees', digits: 3 });

      syncUI = () => {
        const eps = excessFraction(B0, T);
        rB.set(B0);
        rPpm.set(eps * 1e6);
        rSpins.set(eps * N);
        rShown.set(((2 * nUp - N) / N) * 100);
        rUp.set(nUp);
        rDown.set(N - nUp);
        rM0.set(netMagnetization(RHO_WATER_PROTONS, B0, T) * 1e3);
        rCone.set((THETA_UP * 180) / Math.PI);
        badge.setText(`Excess exaggerated ×${Math.round(factor()).toLocaleString('en-US')}`);
        badge.show(exaggerate);
      };
      const pulse = throttled(() => ui.pulseEquation('boltzmann'), ctx.presenting ? 0 : 900);
      const setB = (v: number) => {
        B0 = v;
        lines.setField(v);
        retarget();
        syncUI();
        pulse();
      };
      const setT = (v: number) => {
        T = v;
        retarget();
        syncUI();
        pulse();
      };
      const setE = (on: boolean) => {
        exaggerate = on;
        retarget();
        syncUI();
        ui.pulseEquation('magnetization');
      };
      const sB = ui.slider({ id: 'B0', label: 'Field B₀', min: 0.2, max: 7, step: 0.01, value: B0, unit: 'T', digits: 2, onInput: setB });
      const sT = ui.slider({ id: 'T', label: 'Temperature', min: 280, max: 320, step: 1, value: T, unit: 'K', digits: 0, onInput: setT });
      const tE = ui.toggle({ id: 'exaggerate', label: 'Exaggerate the excess', value: false, onChange: setE });
      ui.button({ id: 'reset', label: 'Reset', onClick: () => scene.actions.reset() });
      Object.assign(scene.actions, {
        setB0(v = 1.5) { sB.set(v); setB(v); },
        setExaggerate(v = 0) { tE.set(!!v); setE(!!v); },
        reset() {
          sB.set(1.5); sT.set(310); tE.set(false);
          B0 = 1.5; T = 310; exaggerate = false;
          lines.setField(B0);
          retarget();
          syncUI();
        },
      });
      lines.setField(B0);
      retarget();
      syncUI();
      updateNet();
      stage.moveCamera(rig([11.5, -12.5, 4.6], [0, 0, 0.1]), 2);
    },
    fixedStep(dt) {
      phi[0] += 2 * Math.PI * displayHz(B0) * dt;
      if (!moving) return;
      let still = false;
      for (let i = 0; i < N; i++) {
        const want = i < nUp ? 1 : -1;
        const s = state[i];
        if (s === want) continue;
        const d = rate[i] * dt;
        state[i] = Math.abs(want - s) <= d ? want : s + Math.sign(want - s) * d;
        writeSpin(i);
        still = true;
      }
      if (still) {
        field.commit();
        field.commitColors();
        updateNet();
      } else {
        moving = false;
      }
    },
    frame() {
      field.phi = phi[0];
      net.phi = phi[0];
    },
    exit() {},
    actions: {},
    readouts: () => ({
      B0,
      T,
      n: N,
      excessPpm: excessFraction(B0, T) * 1e6,
      excessSpinsTrue: excessFraction(B0, T) * N,
      exaggeration: factor(),
      shownExcessPct: ((2 * nUp - N) / N) * 100,
      nUp,
      nDown: N - nUp,
      M0mAperM: netMagnetization(RHO_WATER_PROTONS, B0, T) * 1e3,
      coneDeg: (THETA_UP * 180) / Math.PI,
    }),
  };
  return scene;
};
