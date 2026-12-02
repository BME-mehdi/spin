// Two energy levels. A photon-shaped packet drives the spin coherently: stepSpin in the frame of
// the photon's frequency, for one pulse of area pi. What the spin does is whatever that computes.
import type { CanvasPanelHandle, Scene, SceneContext, SceneFactory } from '../contracts';
import { COLORS } from '../contracts';
import { stepSpin, type FieldsRot, type Vec3 } from '../physics/bloch';
import { GAMMA, HBAR, b1ForFlip, deltaE, displayHz, larmorHz, larmorMHz, rabiMax, zeemanEnergy } from '../physics/constants';
import { Arrow, FieldLines, Trail, label, physicsRoot, polarGrid, protonMesh, rig, throttled } from '../render/prims';

/** Short and strong, so its bandwidth (about 1 MHz) can be found on the slider. Area pi by construction. */
const PULSE_S = 1e-6;
const PULSE_WALL = 2; // wall seconds that play one PULSE_S
const B1 = b1ForFlip(Math.PI, PULSE_S);
const W1 = GAMMA * B1;
const DETUNE_RATIO = 1.25;
const LEN = 2.3;
// Packet
const HALF = 1.4;
const SPEED = (2 * HALF) / PULSE_WALL; // the spin sees the packet for exactly the pulse
const START_Y = -HALF - 2 * SPEED;
const END_Y = 5.4;
const WAVE_POINTS = 240;
const LAMBDA_AT_64 = 0.55; // displayed wavelength at 64 MHz; lambda * f is held constant

const hPlanck = 2 * Math.PI * HBAR;
const PANEL_W = 320;
const PANEL_H = 270;

export const create: SceneFactory = () => {
  let B0 = 1.5;
  let photonMHz = larmorMHz(B0);
  const m: Vec3 = [0, 0, 1];
  const f: Required<Pick<FieldsRot, 'b1x' | 'dBz'>> = { b1x: 0, dBz: 0 };
  let phi = 0;
  let packetY = NaN;
  let pulseLeft = 0;
  let pulseDone = false;
  let p0 = 0;
  let lastTrailZ = 2;
  let lastPhi = 0;
  let panelTimer = 0;
  let panelDirty = true;
  let readoutTimer = 0;
  let spin: Arrow;
  let trail: Trail;
  let wave: Trail;
  let lines: FieldLines;
  let panel: CanvasPanelHandle;
  let ctxRef: SceneContext;
  let syncUI = () => {};

  const pUp = () => (1 - m[2]) / 2; // upper level is m_s = -1/2, spin-down
  const dw = () => GAMMA * B0 - 2 * Math.PI * photonMHz * 1e6;
  const pMax = () => rabiMax(W1, dw());
  const turnsReal = () => larmorHz(B0) * PULSE_S;
  const turnsShown = () => displayHz(B0) * PULSE_WALL;

  function drawPanel(): void {
    const c = panel.ctx;
    const W = PANEL_W;
    const H = PANEL_H;
    c.clearRect(0, 0, W, H);
    const midY = H / 2 + 4;
    const pxPerJ = (H / 2 - 40) / zeemanEnergy(7, -0.5); // full scale is the 7 T upper level
    const yOf = (E: number) => midY - E * pxPerJ;
    const eUp = zeemanEnergy(B0, -0.5);
    const eDown = zeemanEnergy(B0, 0.5);
    const yU = yOf(eUp);
    const yL = yOf(eDown);
    const x0 = 6;
    const x1 = 160;
    const up = pUp();

    /** Writes runs left to right. Each is [text, 0 baseline | 1 subscript | 2 superscript]. */
    const runs = (parts: [string, number][], x: number, y: number, color: string, size = 16) => {
      c.textAlign = 'left';
      c.fillStyle = color;
      for (const [text, kind] of parts) {
        c.font = `${kind ? Math.round(size * 0.7) : size}px "Hanken Grotesk Variable", system-ui, sans-serif`;
        c.fillText(text, x, y + (kind === 1 ? size * 0.25 : kind === 2 ? -size * 0.38 : 0));
        x += c.measureText(text).width;
      }
    };
    const joules = (E: number, x: number, y: number, color: string) =>
      runs([[`${(E * 1e26).toFixed(2)} × 10`, 0], ['−26', 2], [' J', 0]], x, y, color, 15);

    for (const [y, pop] of [[yU, up], [yL, 1 - up]] as const) {
      c.strokeStyle = COLORS.muted;
      c.globalAlpha = 0.55;
      c.lineWidth = 2;
      c.beginPath();
      c.moveTo(x0, y);
      c.lineTo(x1, y);
      c.stroke();
      // Population: bar coverage and marker area both equal the probability from the solver.
      c.globalAlpha = 1;
      c.strokeStyle = COLORS.mz;
      c.lineWidth = 3;
      c.beginPath();
      c.moveTo(x0, y);
      c.lineTo(x0 + (x1 - x0) * pop, y);
      c.stroke();
      c.fillStyle = COLORS.mz;
      c.beginPath();
      c.arc((x0 + x1) / 2, y, 1 + 7 * Math.sqrt(pop), 0, 7);
      c.fill();
    }
    runs([['m', 0], ['s', 1], [' = −1/2 (spin-down)', 0]], x0, Math.max(16, yU - 14), COLORS.text);
    runs([['m', 0], ['s', 1], [' = +1/2 (spin-up)', 0]], x0, Math.min(H - 6, yL + 26), COLORS.text);

    const arrow = (x: number, ya: number, yb: number, color: string, both: boolean) => {
      c.strokeStyle = c.fillStyle = color;
      c.lineWidth = 2;
      c.beginPath();
      c.moveTo(x, ya);
      c.lineTo(x, yb);
      c.stroke();
      const head = (y: number, s: number) => {
        c.beginPath();
        c.moveTo(x, y);
        c.lineTo(x - 4, y + s * 7);
        c.lineTo(x + 4, y + s * 7);
        c.fill();
      };
      if (Math.abs(yb - ya) > 8) {
        head(yb, yb < ya ? 1 : -1);
        if (both) head(ya, ya < yb ? 1 : -1);
      }
    };
    const xGap = x1 + 12;
    const xPh = x1 + 26;
    arrow(xGap, yL, yU, COLORS.mz, true);
    const ePh = hPlanck * photonMHz * 1e6;
    const yPh = Math.max(4, yL - ePh * pxPerJ); // drawn on the same energy scale as the gap
    arrow(xPh, yL, yPh, COLORS.rf, false);
    const tx = xPh + 10;
    runs([['ΔE = ħγB', 0], ['z', 1]], tx, midY - 26, COLORS.mz);
    joules(deltaE(B0), tx, midY - 7, COLORS.mz);
    runs([['Photon hf', 0]], tx, midY + 19, COLORS.rf);
    joules(ePh, tx, midY + 38, COLORS.rf);
  }

  function endPulseAnnounce(): void {
    ctxRef.ui.announce(`Pulse over. Probability of the upper level is ${pUp().toFixed(3)}; the most this photon could reach was ${pMax().toPrecision(2)}.`);
  }

  const scene: Scene = {
    id: 'zeeman',
    enter(ctx) {
      ctxRef = ctx;
      const { ui, stage } = ctx;
      const root = physicsRoot(stage);
      lines = new FieldLines({ hollow: 1.8 });
      spin = new Arrow({ radius: 0.06, headRadius: 0.16, headLength: 0.42, gain: 1.05 });
      trail = new Trail(900, { width: 0.0035, gain: 1.6, fadePow: 1.2 });
      wave = new Trail(WAVE_POINTS, { width: 0.0042, gain: 3, fixedColor: COLORS.rf, fadePow: 0.001 });
      const lb = label('B₀', COLORS.field, 0.42);
      lb.position.set(0.3, 2, 3.4);
      root.add(polarGrid(-3), lines.group, protonMesh(0.32), spin.mesh, trail.mesh, wave.mesh, lb);

      panel = ui.canvasPanel({
        id: 'levels', title: 'Energy levels', width: PANEL_W, height: PANEL_H,
        alt: 'Two energy levels, spin-up below and spin-down above, with the gap and the photon energy on one scale.',
      });
      const rB = ui.readout({ id: 'B0', label: 'Field B₀', unit: 'T', digits: 3, color: COLORS.field });
      const rF0 = ui.readout({ id: 'f0', label: 'Resonance f₀', unit: 'MHz', digits: 4, color: COLORS.good });
      const rPh = ui.readout({ id: 'photon', label: 'Photon frequency', unit: 'MHz', digits: 4, color: COLORS.rf });
      const rDet = ui.readout({ id: 'detuning', label: 'Detuning', unit: 'MHz', digits: 3 });
      const rB1 = ui.readout({ id: 'b1', label: 'Drive B₁, for a pi pulse in 1 µs', unit: 'mT', digits: 3, color: COLORS.rf });
      // The pulse is played out far slower than the precession shown beside it, so say how much is missing.
      const rReal = ui.readout({ id: 'turnsReal', label: 'Larmor turns in the real pulse', digits: 3 });
      const rShown = ui.readout({ id: 'turnsShown', label: 'Larmor turns drawn in the pulse', digits: 3 });
      const rMax = ui.readout({ id: 'pMax', label: 'Largest possible flip probability', digits: 3 });
      const rUp = ui.readout({ id: 'pUp', label: 'Probability of the upper level', digits: 3, color: COLORS.mz });
      rB1.set(B1 * 1e3);

      syncUI = () => {
        rB.set(B0);
        rF0.set(larmorMHz(B0));
        rPh.set(photonMHz);
        rDet.set(photonMHz - larmorMHz(B0));
        rMax.set(pMax());
        rReal.set(turnsReal());
        rShown.set(turnsShown());
        rUp.set(pUp());
      };
      const pulseGap = throttled(() => ui.pulseEquation('deltaE'), ctx.presenting ? 0 : 900);
      const setB = (v: number) => {
        B0 = v;
        lines.setField(v);
        pulseGap();
        panelDirty = true;
        syncUI();
      };
      const setPh = (v: number) => {
        photonMHz = v;
        panelDirty = true;
        syncUI();
      };
      const sB = ui.slider({ id: 'B0', label: 'Field B₀', min: 0.2, max: 7, step: 0.01, value: B0, unit: 'T', digits: 2, onInput: setB });
      const sP = ui.slider({ id: 'photon', label: 'Photon frequency', min: 5, max: Math.ceil(larmorMHz(7) * DETUNE_RATIO), step: 0.1, value: photonMHz, unit: 'MHz', digits: 1, onInput: setPh });
      ui.button({ id: 'tune', label: 'Match photon to f₀', onClick: () => scene.actions.tune() });
      ui.button({ id: 'detune', label: 'Miss by 25%', onClick: () => scene.actions.detune() });
      ui.button({ id: 'fire', label: 'Fire photon', primary: true, onClick: () => scene.actions.firePhoton() });
      ui.button({ id: 'reset', label: 'Reset', onClick: () => scene.actions.reset() });

      Object.assign(scene.actions, {
        setB0(v = 1.5) { sB.set(v); setB(v); },
        setPhotonMHz(v = 64) { sP.set(v); setPh(v); },
        tune() { const v = larmorMHz(B0); sP.set(v); setPh(v); ui.pulseEquation('resonance'); },
        detune() { const v = larmorMHz(B0) * DETUNE_RATIO; sP.set(v); setPh(v); },
        firePhoton() {
          if (!Number.isNaN(packetY)) return;
          packetY = START_Y;
          pulseDone = false;
          ui.pulseEquation('resonance');
        },
        reset() {
          packetY = NaN;
          pulseLeft = 0;
          m[0] = 0; m[1] = 0; m[2] = 1;
          panelDirty = true;
          trail.clear();
          wave.clear();
          const b = 1.5;
          sB.set(b); setB(b);
          const v = larmorMHz(b);
          sP.set(v); setPh(v);
        },
      });
      lines.setField(B0);
      syncUI();
      drawPanel();
      stage.moveCamera(rig([13.5, -1.2, 4.8], [0, 0.5, 0.2]), 2);
    },
    fixedStep(dt) {
      phi += 2 * Math.PI * displayHz(B0) * dt;
      if (!Number.isNaN(packetY)) {
        packetY += SPEED * dt;
        if (!pulseDone && pulseLeft <= 0 && packetY >= -HALF) {
          pulseLeft = PULSE_S;
          p0 = pUp();
          ctxRef.ui.pulseEquation('rabi');
        }
        if (pulseLeft > 0) {
          const h = Math.min(pulseLeft, (dt * PULSE_S) / PULSE_WALL);
          f.b1x = B1;
          f.dBz = dw() / GAMMA;
          stepSpin(m, h, f, Infinity, Infinity);
          pulseLeft -= h;
          panelDirty = true;
          if (pulseLeft <= 0) {
            pulseDone = true;
            endPulseAnnounce();
          }
        }
        if (packetY > END_Y) {
          packetY = NaN;
          wave.clear();
        }
      }
      // Trace the arrow's tip whenever it is tilted.
      const z = m[2];
      if (Math.abs(z - lastTrailZ) > 1e-4 || (Math.abs(z) < 0.99999 && Math.abs(phi - lastPhi) > 0.02)) {
        const s = Math.sqrt(Math.max(0, 1 - z * z));
        trail.push(LEN * s * Math.cos(phi), -LEN * s * Math.sin(phi), LEN * z);
        lastTrailZ = z;
        lastPhi = phi;
      }
    },
    frame(_alpha, wallDt) {
      // The Bloch vector's tilt is from the solver. Its azimuth is the display-rate precession.
      const z = m[2];
      const s = Math.sqrt(Math.max(0, 1 - z * z));
      spin.set(LEN * s * Math.cos(phi), -LEN * s * Math.sin(phi), LEN * z);

      if (!Number.isNaN(packetY)) {
        // Energy bookkeeping: packet intensity loses what the spin gained, and gains what it gave up.
        const amp = Math.sqrt(Math.max(0, 1 + (pulseLeft > 0 || pulseDone ? p0 - pUp() : 0)));
        const lambda = (LAMBDA_AT_64 * 64) / photonMHz;
        const pts = wave.points;
        const fade = Math.min(1, (packetY - START_Y) / 0.5, (END_Y - packetY) / 0.5);
        for (let i = 0; i < WAVE_POINTS; i++) {
          const xi = HALF * (2 * (i / (WAVE_POINTS - 1)) - 1);
          const env = Math.exp(-(((1.9 * xi) / HALF) ** 2));
          // B1 of the packet oscillates along x, perpendicular to B0 and to its travel along y.
          pts[3 * i] = 0.55 * amp * env * Math.sin((2 * Math.PI * xi) / lambda);
          pts[3 * i + 1] = packetY + xi;
          pts[3 * i + 2] = 0;
        }
        wave.gain = 3 * fade;
        wave.flush(WAVE_POINTS);
      }

      panelTimer += wallDt;
      readoutTimer += wallDt;
      if (panelDirty && (panelTimer > 1 / 30 || wallDt === 0)) {
        panelTimer = 0;
        panelDirty = false;
        drawPanel();
      }
      if (readoutTimer > 0.1 || wallDt === 0) {
        readoutTimer = 0;
        syncUI();
      }
    },
    exit() {},
    actions: {},
    readouts: () => ({
      B0,
      f0MHz: larmorMHz(B0),
      photonMHz,
      detuningMHz: photonMHz - larmorMHz(B0),
      deltaEJ: deltaE(B0),
      photonEJ: hPlanck * photonMHz * 1e6,
      pMax: pMax(),
      pUp: pUp(),
      turnsReal: turnsReal(),
      turnsShown: turnsShown(),
    }),
  };
  return scene;
};
