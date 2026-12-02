// One proton precessing about B0, at a rate strictly proportional to B0.
import type { Scene, SceneContext, SceneFactory } from '../contracts';
import { COLORS } from '../contracts';
import { LARMOR_SLOWDOWN, displayHz, larmorHz, larmorMHz } from '../physics/constants';
import { Arrow, FieldLines, Trail, coneShell, label, physicsRoot, polarGrid, protonMesh, rig, throttled } from '../render/prims';

const TILT = (22 * Math.PI) / 180; // a chosen tilt; precession does not depend on it
const LEN = 2.5;
const TRAIL_STEP = (2 * Math.PI) / 150; // one trail point per this much phase, whatever the rate

export const create: SceneFactory = () => {
  let B0 = 1.5;
  let phi = 0;
  let trailPhi = 0;
  let spin: Arrow;
  let trail: Trail;
  let lines: FieldLines;
  let set = (_b: number) => {};

  const scene: Scene = {
    id: 'proton',
    enter(ctx: SceneContext) {
      const { ui, stage } = ctx;
      const root = physicsRoot(stage);
      lines = new FieldLines({ hollow: 1.9 });
      spin = new Arrow({ radius: 0.06, headRadius: 0.16, headLength: 0.42, gain: 0.85 });
      trail = new Trail(150, { width: 0.0045, gain: 2.2 });
      const b0Label = label('B₀', COLORS.field, 0.42);
      b0Label.position.set(0, 2.1, 3.5);
      root.add(polarGrid(-3), lines.group, coneShell(TILT, LEN, COLORS.mxy, 1, 0.22), protonMesh(0.5), spin.mesh, trail.mesh, b0Label);

      const rB = ui.readout({ id: 'B0', label: 'Field B₀', unit: 'T', digits: 3, color: COLORS.field });
      const rF = ui.readout({ id: 'f0', label: 'Larmor frequency f₀', unit: 'MHz', digits: 4 });
      const rP = ui.readout({ id: 'period', label: 'Real period', unit: 'ns', digits: 3 });
      const rD = ui.readout({ id: 'display', label: 'Shown here at', unit: 'Hz', digits: 3 });
      const rS = ui.readout({ id: 'slowdown', label: 'Slowed down by', digits: 3 });
      const pulse = throttled(() => ui.pulseEquation('larmor'), ctx.presenting ? 0 : 900);
      set = (b) => {
        B0 = b;
        lines.setField(b);
        rB.set(b);
        rF.set(larmorMHz(b));
        rP.set(1e9 / larmorHz(b));
        rD.set(displayHz(b));
        rS.set(LARMOR_SLOWDOWN);
        pulse();
      };
      const slider = ui.slider({ id: 'B0', label: 'Field B₀', min: 0.2, max: 7, step: 0.01, value: B0, unit: 'T', digits: 2, onInput: (v) => set(v) });
      scene.actions.setB0 = (v = 1.5) => {
        slider.set(v);
        set(v);
      };
      set(B0);
      stage.moveCamera(rig([7.5, -8.5, 3.6], [0, 0, 0.6]), 2);
    },
    fixedStep(dt) {
      phi += 2 * Math.PI * displayHz(B0) * dt;
      // Points are laid exactly on the circle, so the trail is the cone's rim at any B0.
      for (; trailPhi + TRAIL_STEP <= phi; trailPhi += TRAIL_STEP) {
        const p = trailPhi + TRAIL_STEP;
        const r = LEN * Math.sin(TILT);
        trail.push(r * Math.cos(p), -r * Math.sin(p), LEN * Math.cos(TILT));
      }
    },
    frame() {
      const r = LEN * Math.sin(TILT);
      spin.set(r * Math.cos(phi), -r * Math.sin(phi), LEN * Math.cos(TILT));
    },
    exit() {},
    actions: {},
    readouts: () => ({
      B0,
      f0MHz: larmorMHz(B0),
      periodNs: 1e9 / larmorHz(B0),
      displayHz: displayHz(B0),
      slowdown: LARMOR_SLOWDOWN,
    }),
  };
  return scene;
};
