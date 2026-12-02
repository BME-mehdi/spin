// RF pulse on one net vector. Rotating-frame Bloch solver with T1 = T2 = Infinity during the pulse.
// Lab view: Rz(-phiDisplay) * Mrot, with B1 rotating in the same sense as the spins.
import type { Scene, SceneFactory } from '../contracts';
import { COLORS } from '../contracts';
import { stepSpin, type Vec3 } from '../physics/bloch';
import { GAMMA, LARMOR_SLOWDOWN, b1ForFlip, displayHz } from '../physics/constants';
import { Arrow, Trail, blochGuide, frameAxes, label, physicsRoot, polarGrid, rig, throttled } from '../render/prims';

const B0 = 1.5;
/** 1 wall second plays this many real seconds of the pulse. */
const RF_SLOWDOWN = 4000;
const R = 2.5;
const B1_ARROW_PER_UT = 0.1; // world units per microtesla, not comparable with M
const TO_DEG = 180 / Math.PI;
const TRAIL_GAIN = 1.8;
const TRAIL_FADE = 3.5; // wall seconds for the lab spiral to fade once the pulse has ended
/** Rounding residue of the solver, far below anything a component of unit M can mean. */
const snap = (v: number) => (Math.abs(v) < 1e-9 ? 0 : v);

export const create: SceneFactory = () => {
  const m: Vec3 = [0, 0, 1];
  const f = { b1x: 0, dBz: 0 };
  let b1uT = 10;
  let offsetHz = 0;
  let frameMode = 0; // 0 lab, 1 rot
  let commandedDeg = 0;
  let pulseLeft = 0;
  let phi = 0;
  let tipLast = [0, 0, 0];
  let readoutTimer = 0;
  let sincePulse = Infinity;
  let arrow: Arrow;
  let b1: Arrow;
  let trail: Trail;
  let axes: ReturnType<typeof frameAxes>;
  let grid: ReturnType<typeof polarGrid>;
  let mLabel: ReturnType<typeof label>;
  let b1Label: ReturnType<typeof label>;
  let syncUI = () => {};

  /** Inverse of b1ForFlip: b1ForFlip(flip, 1 s) / B1 is the duration. */
  const pulseSeconds = (deg: number) => b1ForFlip(deg / TO_DEG, 1) / (b1uT * 1e-6);
  const tipDeg = () => Math.acos(Math.max(-1, Math.min(1, m[2]))) * TO_DEG;
  /** Display nutation/precession rate ratio against the real B1/B0. */
  const labExaggeration = () => {
    const w1 = GAMMA * b1uT * 1e-6;
    const displayRatio = (w1 / RF_SLOWDOWN) / (GAMMA * B0 / LARMOR_SLOWDOWN);
    return displayRatio / ((b1uT * 1e-6) / B0);
  };

  const scene: Scene = {
    id: 'rf',
    enter(ctx) {
      const { ui, stage } = ctx;
      const root = physicsRoot(stage);
      grid = polarGrid(-3);
      arrow = new Arrow({ radius: 0.06, headRadius: 0.16, headLength: 0.42, gain: 1.05 });
      b1 = new Arrow({ fixedColor: COLORS.rf, radius: 0.045, headRadius: 0.12, headLength: 0.3, gain: 1.4 });
      trail = new Trail(1400, { width: 0.004, gain: TRAIL_GAIN, fadePow: 0.9 });
      axes = frameAxes(R + 0.5, ["x′", "y′"]);
      mLabel = label('M', COLORS.text, 0.38);
      b1Label = label('B₁', COLORS.rf, 0.38);
      b1Label.visible = false;
      const bL = label('B₀', COLORS.field, 0.4);
      bL.position.set(0.25, 0, R + 0.7);
      const b0axis = new Arrow({ fixedColor: COLORS.field, radius: 0.012, headRadius: 0.05, headLength: 0.16, gain: 0.8 });
      b0axis.set(0, 0, R + 0.5);
      root.add(grid, blochGuide(R), axes, b0axis.mesh, bL, arrow.mesh, b1.mesh, trail.mesh, mLabel, b1Label);

      const badge = ui.badge({ id: 'labExag', text: '', visible: true });
      const rFrame = ui.readout({ id: 'frame', label: 'Frame' });
      const rCmd = ui.readout({ id: 'cmd', label: 'Commanded flip', unit: 'degrees', digits: 3, color: COLORS.rf });
      const rTip = ui.readout({ id: 'tip', label: 'Measured tip', unit: 'degrees', digits: 3 });
      const rMs = ui.readout({ id: 'ms', label: 'Real pulse length', unit: 'ms', digits: 3 });
      const rSlow = ui.readout({ id: 'rfSlow', label: 'Pulse slowed down by', digits: 2 });
      const rLarmor = ui.readout({ id: 'larmorSlow', label: 'Precession slowed down by', digits: 3 });
      const rX = ui.readout({ id: 'mx', label: 'Mx, rotating frame', digits: 3, color: COLORS.mxy });
      const rY = ui.readout({ id: 'my', label: 'My, rotating frame', digits: 3, color: COLORS.mxy });
      const rZ = ui.readout({ id: 'mz', label: 'Mz', digits: 3, color: COLORS.mz });
      rSlow.set(RF_SLOWDOWN);
      rLarmor.set(LARMOR_SLOWDOWN);

      syncUI = () => {
        rFrame.set(frameMode ? 'Rotating' : 'Lab');
        rCmd.set(commandedDeg);
        rTip.set(tipDeg());
        rMs.set(pulseSeconds(commandedDeg || 90) * 1e3);
        rX.set(snap(m[0]));
        rY.set(snap(m[1]));
        rZ.set(snap(m[2]));
        badge.setText(`B₁/B₀ exaggerated ×${Math.round(labExaggeration()).toLocaleString('en-US')} in the lab view`);
        badge.show(frameMode === 0);
      };
      const fire = (deg: number) => {
        commandedDeg = deg;
        pulseLeft = pulseSeconds(deg);
        trail.clear();
        trail.gain = TRAIL_GAIN;
        ui.pulseEquation('flip');
        syncUI();
      };
      const setFrame = (v: number) => {
        frameMode = v ? 1 : 0;
        trail.clear();
        ui.pulseEquation('rotframe');
        syncUI();
      };
      const pulseB1 = throttled(() => ui.pulseEquation('flip'), ctx.presenting ? 0 : 900);
      const setB1 = (v: number) => {
        b1uT = v;
        pulseB1();
        syncUI();
      };
      const setOffset = (v: number) => {
        offsetHz = v;
        syncUI();
      };
      const sFlip = ui.slider({ id: 'flip', label: 'Flip angle', min: 5, max: 360, step: 1, value: 90, unit: 'degrees', digits: 0, onInput: () => {} });
      const sB1 = ui.slider({ id: 'b1', label: 'B₁ strength', min: 5, max: 30, step: 0.5, value: b1uT, unit: 'µT', digits: 1, onInput: setB1 });
      const sOff = ui.slider({ id: 'offset', label: 'Off-resonance', min: -1000, max: 1000, step: 10, value: offsetHz, unit: 'Hz', digits: 0, onInput: setOffset });
      const tFrame = ui.toggle({ id: 'frame', label: 'Rotating frame', value: false, onChange: (v) => setFrame(v ? 1 : 0) });
      ui.button({ id: 'p90', label: '90° pulse', primary: true, onClick: () => scene.actions.pulse(90) });
      ui.button({ id: 'p180', label: '180° pulse', onClick: () => scene.actions.pulse(180) });
      ui.button({ id: 'pAny', label: 'Pulse at flip angle', onClick: () => scene.actions.pulse(sFlip.get()) });
      ui.button({ id: 'reset', label: 'Reset', onClick: () => scene.actions.reset() });
      Object.assign(scene.actions, {
        pulse(deg = 90) { sFlip.set(deg); fire(deg); },
        setFrame(v = 0) { tFrame.set(!!v); setFrame(v); },
        setOffsetHz(v = 0) { sOff.set(v); setOffset(v); },
        setB1uT(v = 10) { sB1.set(v); setB1(v); },
        reset() {
          m[0] = 0; m[1] = 0; m[2] = 1;
          pulseLeft = 0;
          commandedDeg = 0;
          tFrame.set(false); frameMode = 0;
          sB1.set(10); b1uT = 10;
          sOff.set(0); offsetHz = 0;
          sFlip.set(90);
          trail.clear();
          trail.gain = TRAIL_GAIN;
          sincePulse = Infinity;
          syncUI();
        },
      });
      syncUI();
      stage.moveCamera(rig([7.8, 8.4, 4.4], [0, 0, 0.3]), 2);
    },
    fixedStep(dt) {
      phi += 2 * Math.PI * displayHz(B0) * dt;
      let h = dt / RF_SLOWDOWN;
      const tracing = pulseLeft > 0;
      f.dBz = (2 * Math.PI * offsetHz) / GAMMA;
      if (pulseLeft > 0) {
        // Land exactly on the end of the pulse, then free-precess the rest of the step.
        const on = Math.min(pulseLeft, h);
        f.b1x = b1uT * 1e-6;
        stepSpin(m, on, f, Infinity, Infinity);
        pulseLeft -= on;
        h -= on;
        if (pulseLeft < 1e-12) pulseLeft = 0;
      }
      if (h > 0) {
        f.b1x = 0;
        stepSpin(m, h, f, Infinity, Infinity);
      }
      const c = frameMode ? 1 : Math.cos(phi);
      const s = frameMode ? 0 : Math.sin(phi);
      const x = R * (c * m[0] + s * m[1]);
      const y = R * (c * m[1] - s * m[0]);
      const z = R * m[2];
      const dx = x - tipLast[0], dy = y - tipLast[1], dz = z - tipLast[2];
      // The trail is the path of the pulse only. In the lab it then fades; in the rotating frame the arc stays.
      if (tracing && dx * dx + dy * dy + dz * dz > 0.0004) {
        trail.push(x, y, z);
        tipLast[0] = x; tipLast[1] = y; tipLast[2] = z;
      }
      sincePulse = tracing ? 0 : sincePulse + dt;
      if (sincePulse <= TRAIL_FADE + dt) {
        trail.gain = frameMode ? TRAIL_GAIN : TRAIL_GAIN * Math.max(0, 1 - sincePulse / TRAIL_FADE);
      }
    },
    frame(_a, wallDt) {
      const lab = frameMode === 0;
      const c = lab ? Math.cos(phi) : 1;
      const s = lab ? Math.sin(phi) : 0;
      const x = R * (c * m[0] + s * m[1]);
      const y = R * (c * m[1] - s * m[0]);
      const z = R * m[2];
      arrow.set(x, y, z);
      mLabel.position.set(x * 1.14, y * 1.14, z * 1.14 + 0.1);
      const on = pulseLeft > 0;
      const bLen = on ? b1uT * B1_ARROW_PER_UT : 0;
      b1.set(bLen * c, -bLen * s, 0); // B1 along x' in the rotating frame
      b1Label.visible = on;
      b1Label.position.set((bLen + 0.3) * c, -(bLen + 0.3) * s, 0.12);
      // The rotating axes turn in the lab and stand still in the rotating frame; the lab floor does the opposite.
      axes.rotation.z = lab ? -phi : 0;
      grid.rotation.z = lab ? 0 : phi;
      readoutTimer += wallDt;
      if (readoutTimer > 0.1 || wallDt === 0) {
        readoutTimer = 0;
        syncUI();
      }
    },
    exit() {},
    actions: {},
    readouts: () => ({
      commandedDeg,
      tipDeg: tipDeg(),
      mx: snap(m[0]),
      my: snap(m[1]),
      mz: snap(m[2]),
      b1uT,
      pulseMs: pulseSeconds(commandedDeg || 90) * 1e3,
      offsetHz,
      frame: frameMode,
      labExaggeration: labExaggeration(),
    }),
  };
  return scene;
};
