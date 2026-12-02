// Scene 7: slice selection, k-space filling line by line, and the image appearing from the inverse FFT.
// Physics time is the sequence's own; wall time is mapped by the two named paces below, shown on screen.
import * as THREE from 'three';
import { COLORS, type CanvasPanelHandle, type ReadoutHandle, type BadgeHandle, type Scene, type SceneContext, type SceneFactory, type SliderHandle } from '../contracts';
import { CSF, GM, PHANTOM_N, TISSUES, WM, buildPhantom } from '../imaging/phantom';
import { Reconstructor } from '../imaging/recon';
import {
  DEFAULT_GEOMETRY, LOBE, PRESETS, SLICE_THICKNESS, SPOILER, clampTiming, ernstAngle, greSignal, phaseGradientStep, readoutGradient,
  rfWaveform, sequenceEvents, sliceFwhm, sliceGradient, teMax, teMin, trMin, weighting, type GreParams, type Lobe, type SequenceEvents,
} from '../imaging/sequence';

const LINES_PER_WALL_S = 16; // run pace; the real scanner takes one line per TR
const IDLE_TR_WALL_S = 4; // one demonstration TR while no scan is running, to read the diagram
const IDLE_LINE_STEP = PHANTOM_N / 16;

const ROW_MIN_X = -7.05, ROW_MAX_X = 3.75, ROW_MARGIN = 0.5; // bore, k-space and image in a row, world units
const DIAGRAM_MIN_S = 1 / 30;
const RAIL_PADDING = 0.03; // share of the width between the rail's edge and its contents
const MIN_LABEL_PX = 16; // sprite height; its glyphs are about 12 px
const S = 3.2; // k-space and image plane size, world units
const DEG = Math.PI / 180;
const WEIGHTING_NAMES = ['T1-weighted', 'T2*-weighted', 'PD-weighted', 'Mixed contrast'];

// Pulse sequence diagram geometry, CSS px.
const W = 340, H = 214, X0 = 60, X1 = 334;
const ROW_H = 12;
const ROW_Y = { rf: 18, gz: 50, gy: 82, gx: 114, adc: 146 };

const c = (hex: string) => new THREE.Color(hex);

function label(text: string, height: number, color: string = COLORS.muted): THREE.Sprite {
  const canvas = document.createElement('canvas');
  const px = 48;
  const ctx = canvas.getContext('2d')!;
  ctx.font = `500 ${px}px "Hanken Grotesk Variable", sans-serif`;
  canvas.width = Math.ceil(ctx.measureText(text).width) + 8;
  canvas.height = px + 16;
  ctx.font = `500 ${px}px "Hanken Grotesk Variable", sans-serif`;
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 4, canvas.height / 2);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map, transparent: true, depthTest: false }));
  sprite.userData.aspect = canvas.width / canvas.height;
  sprite.scale.set(height * sprite.userData.aspect, height, 1);
  return sprite;
}

/** An arrow along +Y of its group: scale.y sign gives direction, the shaft stretches, the head does not. */
function makeArrow(color: string) {
  const mat = new THREE.MeshBasicMaterial({ color: c(color).multiplyScalar(1.6) });
  const group = new THREE.Group();
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 1, 10).translate(0, 0.5, 0), mat);
  const head = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.16, 14).translate(0, 0.08, 0), mat);
  group.add(shaft, head);
  return { group, shaft, head };
}

function setArrow(a: ReturnType<typeof makeArrow>, g: number, gRef: number): void {
  const len = (1.0 * Math.abs(g)) / gRef;
  a.group.visible = len > 1e-3;
  if (!a.group.visible) return;
  a.group.scale.y = g < 0 ? -1 : 1;
  a.shaft.scale.y = len;
  a.head.position.y = len;
}

function ampAt(lobes: Lobe[], t: number): number {
  for (let i = 0; i < lobes.length; i++) if (t >= lobes[i].t0 && t < lobes[i].t0 + lobes[i].dur) return lobes[i].amp;
  return 0;
}

export const create: SceneFactory = (): Scene => {
  const n = PHANTOM_N;
  const recon = new Reconstructor(buildPhantom(n));
  let p: GreParams = clampTiming({ n, ...DEFAULT_GEOMETRY, ...PRESETS[0] });
  let ctx!: SceneContext;

  // Acquisition state.
  let running = false;
  let filled = 0; // lines acquired, in order from -kmax
  let phase = 0; // position in the current TR, 0..1 of the diagram's axis
  let idleLine = n / 2;
  let ev: SequenceEvents = sequenceEvents(p, idleLine);

  // Change flags: frame() does the work at most once per display frame.
  let paramsDirty = true, dataDirty = true, diagramDirty = true, lineDirty = true;
  let gy0 = 0, gy1 = 0, sinceBlit = 0, lastPlayhead = -1;

  // Diagram time axis: piecewise linear from physical time to [0, 1]. Sequence events get space to be
  // read; TE gap and dead time get a fixed width and a break mark.
  const bt = new Float64Array(7), bu = new Float64Array(7);
  const WIDTHS = [0.13, 0.13, 0.1, 0.3, 0.12, 0.12];
  function buildAxis(): void {
    const e = ev;
    const adc1 = e.adc.t0 + e.adc.dur;
    bt[0] = e.rf.t0; bt[1] = e.rf.t0 + e.rf.dur; bt[2] = bt[1] + LOBE; bt[3] = e.adc.t0; bt[4] = adc1; bt[5] = adc1 + SPOILER; bt[6] = e.TR + e.rf.t0;
    let sum = 0;
    for (let i = 0; i < 6; i++) if (bt[i + 1] > bt[i] + 1e-9) sum += WIDTHS[i];
    bu[0] = 0;
    for (let i = 0; i < 6; i++) bu[i + 1] = bu[i] + (bt[i + 1] > bt[i] + 1e-9 ? WIDTHS[i] / sum : 0);
  }
  function uOf(t: number): number {
    for (let i = 0; i < 6; i++) {
      if (t <= bt[i + 1]) return bt[i + 1] > bt[i] ? bu[i] + ((t - bt[i]) / (bt[i + 1] - bt[i])) * (bu[i + 1] - bu[i]) : bu[i];
    }
    return 1;
  }
  function timeOf(u: number): number {
    for (let i = 0; i < 6; i++) {
      if (u <= bu[i + 1] && bu[i + 1] > bu[i]) return bt[i] + ((u - bu[i]) / (bu[i + 1] - bu[i])) * (bt[i + 1] - bt[i]);
    }
    return bt[6];
  }
  const X = (t: number) => X0 + uOf(t) * (X1 - X0);

  // Controls and readouts.
  let trSlider: SliderHandle, teSlider: SliderHandle, flipSlider: SliderHandle;
  let r: Record<string, ReadoutHandle>;
  let note: BadgeHandle, previewNote: BadgeHandle;
  let panel: CanvasPanelHandle;
  let offscreen: HTMLCanvasElement, off: CanvasRenderingContext2D;
  let rfSamples = rfWaveform(p), rfRef = 1, gRef = 1, teText = '', trText = '', gzText = '', gyText = '', gxText = '', paceText = '';

  // 3D objects kept for frame().
  let kTex: THREE.DataTexture, imgTex: THREE.DataTexture;
  let kData: Uint8Array<ArrayBuffer>, imgData: Uint8Array<ArrayBuffer>;
  let activeLine: THREE.Mesh;
  let sliceMat: THREE.MeshBasicMaterial, rimMat: THREE.LineBasicMaterial, plate: THREE.Mesh;
  let worldPerM = 1, fwhm = SLICE_THICKNESS, fwhmFlip = -1;
  let scanned: GreParams | null = null; // what the k-space on screen was actually acquired with
  const labels: { sprite: THREE.Sprite; height: number; parentScale: () => number }[] = [];
  let arrowGx: ReturnType<typeof makeArrow>, arrowGy: ReturnType<typeof makeArrow>, arrowGz: ReturnType<typeof makeArrow>;
  let bore: THREE.Group, kPlane: THREE.Group, imgPlane: THREE.Group, links: THREE.LineSegments;
  let tall = false, aspect = 0, laidOut = false;
  const rose = c(COLORS.rf), cyan = c(COLORS.mxy), off3d = new THREE.Color(0x1a2a4a);
  const owned: { dispose(): void }[] = [];
  const kRgb = new THREE.Color().setStyle(COLORS.mxy, THREE.LinearSRGBColorSpace); // raw sRGB bytes / 255

  function restart(): void {
    recon.reset();
    filled = 0;
    phase = 0;
    running = true;
    scanned = null;
    ev = sequenceEvents(p, 0);
    dataDirty = lineDirty = true;
  }

  function applyParams(next: GreParams): void {
    const before = p;
    p = clampTiming(next);
    // A scanner cannot reweight lines it has already read: new contrast settings start the scan over.
    if (running && (p.TR !== before.TR || p.TE !== before.TE || p.flipRad !== before.flipRad)) restart();
    ev = sequenceEvents(p, running ? Math.min(filled, n - 1) : idleLine);
    buildAxis();
    paramsDirty = true;
    if (ctx) {
      // Only snap controls that the timing limits moved.
      if (Math.abs(trSlider.get() - p.TR * 1e3) > 1e-6) trSlider.set(p.TR * 1e3);
      if (Math.abs(teSlider.get() - p.TE * 1e3) > 1e-6) teSlider.set(p.TE * 1e3);
      if (Math.abs(flipSlider.get() - p.flipRad / DEG) > 1e-6) flipSlider.set(p.flipRad / DEG);
    }
  }

  const setTR = (ms: number) => applyParams({ ...p, TR: Math.min(5000, Math.max(20, ms)) * 1e-3 });
  // TE moves within what the current TR allows; TR is the user's own choice and stays put.
  const setTE = (ms: number) => applyParams({ ...p, TE: Math.max(teMin(p), Math.min(ms * 1e-3, teMax(p))) });
  const setFlip = (deg: number) => applyParams({ ...p, flipRad: Math.min(90, Math.max(5, deg)) * DEG });

  const actions: Scene['actions'] = {
    run() {
      restart();
      ctx.ui.pulseEquation('gradient');
      ctx.ui.announce('Acquisition started');
    },
    fillAll() {
      running = false;
      recon.fillAll();
      filled = n;
      scanned = p;
      dataDirty = true;
      ctx.ui.pulseEquation('ifft');
    },
    reset() {
      running = false;
      recon.reset();
      filled = 0;
      phase = 0;
      idleLine = n / 2;
      scanned = null;
      applyParams({ ...p, ...PRESETS[0] });
      dataDirty = lineDirty = true;
    },
    setTRms: (ms = 0) => { setTR(ms); ctx.ui.pulseEquation('gre'); },
    setTEms: (ms = 0) => { setTE(ms); ctx.ui.pulseEquation('gre'); },
    setFlipDeg: (deg = 0) => { setFlip(deg); ctx.ui.pulseEquation('gre'); },
    preset(i = 0) {
      applyParams({ ...p, ...PRESETS[Math.max(0, Math.min(2, Math.round(i)))] });
      ctx.ui.pulseEquation('gre');
      ctx.ui.announce(`${WEIGHTING_NAMES[weighting(p)]} parameters set`);
    },
  };

  // The solver is run once per flip angle, so dragging TR or TE costs nothing here.
  function fwhmAt(flipRad: number): number {
    if (flipRad !== fwhmFlip) {
      fwhm = sliceFwhm(flipRad);
      fwhmFlip = flipRad;
    }
    return fwhm;
  }

  const isPreview = () => scanned !== null && (scanned.TR !== p.TR || scanned.TE !== p.TE || scanned.flipRad !== p.flipRad);

  function readouts(): Record<string, number> {
    return {
      TRms: p.TR * 1e3, TEms: p.TE * 1e3, flipDeg: p.flipRad / DEG,
      ernstDeg: ernstAngle(p.TR, TISSUES[WM].T1) / DEG,
      line: filled, lines: n,
      sWM: greSignal(TISSUES[WM], p), sGM: greSignal(TISSUES[GM], p), sCSF: greSignal(TISSUES[CSF], p),
      weighting: weighting(p),
      scanS: p.TR * n,
      runSpeed: p.TR * LINES_PER_WALL_S,
      TEminMs: teMin(p) * 1e3, TRminMs: trMin(p) * 1e3,
      sliceFwhmMm: fwhmAt(p.flipRad) * 1e3, sliceNominalMm: SLICE_THICKNESS * 1e3,
      preview: isPreview() ? 1 : 0,
    };
  }

  function drawStatic(): void {
    const o = off;
    o.clearRect(0, 0, W, H);
    o.font = '500 12px "Hanken Grotesk Variable", sans-serif';
    o.textBaseline = 'middle';
    const row = (name: string, y: number, color: string, value = '') => {
      o.strokeStyle = COLORS.field;
      o.globalAlpha = 0.35;
      o.lineWidth = 1;
      o.beginPath(); o.moveTo(X0, y); o.lineTo(X1, y); o.stroke();
      o.globalAlpha = 1;
      o.fillStyle = color;
      o.font = '500 12px "Hanken Grotesk Variable", sans-serif';
      o.fillText(name, 0, value ? y - 6 : y);
      o.font = '500 10px "Hanken Grotesk Variable", sans-serif';
      if (value) o.fillText(value, 0, y + 6);
      o.font = '500 12px "Hanken Grotesk Variable", sans-serif';
    };
    row('RF', ROW_Y.rf, COLORS.rf);
    row('Gz', ROW_Y.gz, COLORS.field, gzText);
    row('Gy', ROW_Y.gy, COLORS.field, gyText);
    row('Gx', ROW_Y.gx, COLORS.field, gxText);
    row('ADC', ROW_Y.adc, COLORS.mxy);

    const lobe = (l: Lobe, y: number, alpha: number) => {
      const x0 = X(l.t0), x1 = X(l.t0 + l.dur), h = (l.amp / gRef) * ROW_H;
      o.globalAlpha = alpha * 0.45;
      o.fillStyle = COLORS.field;
      o.fillRect(x0, y - Math.max(h, 0), x1 - x0, Math.abs(h));
      o.globalAlpha = alpha;
      o.strokeStyle = COLORS.field;
      o.strokeRect(x0, y - Math.max(h, 0), x1 - x0, Math.abs(h));
      o.globalAlpha = 1;
    };
    // RF envelope: the solver's B1(t), height proportional to its value against a 90 degree pulse.
    o.strokeStyle = COLORS.rf;
    o.lineWidth = 1.5;
    o.beginPath();
    for (let i = 0; i < rfSamples.length; i++) {
      const x = X(ev.rf.t0 + ((i + 0.5) / rfSamples.length) * ev.rf.dur);
      const y = ROW_Y.rf - (rfSamples[i] / rfRef) * ROW_H;
      if (i) o.lineTo(x, y); else o.moveTo(x, y);
    }
    o.stroke();
    o.lineWidth = 1;
    for (const l of ev.gz) lobe(l, ROW_Y.gz, 1);
    for (const l of ev.gx) lobe(l, ROW_Y.gx, 1);
    // Phase-encode ladder: every 16th step of the table, then the one in use.
    const rung = (l: Lobe, amp: number) => {
      const y = ROW_Y.gy - (amp / gRef) * ROW_H;
      o.globalAlpha = 0.45;
      o.strokeStyle = COLORS.field;
      o.beginPath(); o.moveTo(X(l.t0), y); o.lineTo(X(l.t0 + l.dur), y); o.stroke();
      o.globalAlpha = 1;
    };
    const step = phaseGradientStep(p);
    for (let k = -n / 2; k <= n / 2; k += n / 8) {
      rung(ev.gy[0], step * k);
      rung(ev.gy[1], -step * k);
    }

    const a0 = X(ev.adc.t0), a1 = X(ev.adc.t0 + ev.adc.dur);
    o.globalAlpha = 0.18;
    o.fillStyle = COLORS.mxy;
    o.fillRect(a0, ROW_Y.adc - ROW_H, a1 - a0, ROW_H);
    o.globalAlpha = 1;

    // Breaks in the time axis.
    o.strokeStyle = COLORS.muted;
    const brk = (a: number, b: number) => {
      if (b - a < 1e-3) return; // 1 ms: anything shorter is close to true proportion
      const x = X0 + ((uOf(a) + uOf(b)) / 2) * (X1 - X0);
      for (const y of [ROW_Y.rf, ROW_Y.gz, ROW_Y.gy, ROW_Y.gx, ROW_Y.adc]) {
        o.beginPath(); o.moveTo(x - 4, y + 4); o.lineTo(x, y - 4); o.moveTo(x, y + 4); o.lineTo(x + 4, y - 4); o.stroke();
      }
    };
    brk(bt[2], bt[3]);
    brk(bt[5], bt[6]);

    // TE and TR brackets from the RF centre.
    const xRf = X(0), xTe = X(ev.TE);
    o.setLineDash([3, 3]);
    o.strokeStyle = COLORS.muted;
    o.beginPath(); o.moveTo(xTe, ROW_Y.rf - ROW_H); o.lineTo(xTe, ROW_Y.adc + 4); o.stroke();
    o.setLineDash([]);
    o.fillStyle = COLORS.text;
    const bracket = (y: number, x1: number, text: string) => {
      o.strokeStyle = COLORS.muted;
      o.beginPath(); o.moveTo(xRf, y - 4); o.lineTo(xRf, y + 4); o.moveTo(xRf, y); o.lineTo(x1, y); o.moveTo(x1, y - 4); o.lineTo(x1, y + 4); o.stroke();
      o.fillText(text, xRf + 6, y - 8);
    };
    bracket(172, xTe, teText);
    bracket(192, X1, trText);
    o.fillStyle = COLORS.muted;
    o.font = '500 11px "Hanken Grotesk Variable", sans-serif';
    o.fillText(paceText, 0, 207);
    o.font = '500 12px "Hanken Grotesk Variable", sans-serif';
    o.fillStyle = COLORS.muted;
    o.textAlign = 'right';
    o.fillText('Time axis not to scale', X1, 5);
    o.textAlign = 'left';
  }

  // What changes with each line: this phase-encode step and this line's echo, from the engine's k-space.
  // Cached when the line changes; drawn over the background with the playhead.
  const echo = new Float32Array(n);
  function cacheLine(): void {
    const line = activeLineIndex();
    for (let s = 0; s < n; s++) echo[s] = recon.kLogAt(line * n + s);
    gy0 = ev.gy[0].amp;
    gy1 = ev.gy[1].amp;
  }
  function drawLine(o: CanvasRenderingContext2D): void {
    o.fillStyle = COLORS.field;
    o.fillRect(X(ev.gy[0].t0), ROW_Y.gy - (gy0 / gRef) * ROW_H - 1, X(ev.gy[0].t0 + ev.gy[0].dur) - X(ev.gy[0].t0), 2);
    o.fillRect(X(ev.gy[1].t0), ROW_Y.gy - (gy1 / gRef) * ROW_H - 1, X(ev.gy[1].t0 + ev.gy[1].dur) - X(ev.gy[1].t0), 2);
    const a0 = X(ev.adc.t0), a1 = X(ev.adc.t0 + ev.adc.dur);
    o.strokeStyle = COLORS.mxy;
    o.lineWidth = 1;
    o.beginPath();
    for (let s = 0; s < n; s++) {
      const x = a0 + ((s + 0.5) / n) * (a1 - a0);
      const y = ROW_Y.adc - echo[s] * ROW_H;
      if (s) o.lineTo(x, y); else o.moveTo(x, y);
    }
    o.stroke();
  }

  function activeLineIndex(): number {
    return running ? Math.min(filled, n - 1) : idleLine;
  }

  function updateParamsDerived(): void {
    recon.setParams(p);
    rfSamples = rfWaveform(p);
    teText = `TE ${(p.TE * 1e3).toFixed(1)} ms, shortest ${(teMin(p) * 1e3).toFixed(2)}`;
    trText = `TR ${(p.TR * 1e3).toFixed(p.TR < 0.1 ? 1 : 0)} ms, shortest ${(trMin(p) * 1e3).toFixed(1)}`;
    gRef = Math.max(readoutGradient(p), sliceGradient(), phaseGradientStep(p) * (n / 2), Math.abs(ev.gx[0].amp), Math.abs(ev.gz[1].amp), ev.gz[2].amp);
    const v = readouts();
    gzText = `${(sliceGradient() * 1e3).toFixed(1)} mT/m`;
    gyText = `max ${(phaseGradientStep(p) * (n / 2) * 1e3).toFixed(1)}`;
    gxText = `${(readoutGradient(p) * 1e3).toFixed(1)} mT/m`;
    paceText = `Run plays ${LINES_PER_WALL_S} lines per second; the scanner does ${(1 / p.TR).toPrecision(3)}`;
    r.ernst.set(v.ernstDeg);
    r.sWM.set(v.sWM); r.sGM.set(v.sGM); r.sCSF.set(v.sCSF);
    r.weighting.set(WEIGHTING_NAMES[v.weighting]);
    r.scan.set(v.scanS);
    r.slice.set(`${v.sliceFwhmMm.toFixed(2)} mm, nominal ${v.sliceNominalMm.toFixed(0)}`);
    plate.scale.z = fwhm * worldPerM;
    note.show(v.weighting === 1);
    panel.setAlt(
      `Pulse sequence diagram: RF, slice-select Gz, phase-encode ladder Gy, readout Gx and ADC rows. TE ${v.TEms.toFixed(1)} ms, TR ${v.TRms.toFixed(0)} ms, flip ${v.flipDeg.toFixed(0)} degrees.`,
    );
  }

  function uploadData(): void {
    const klog = recon.kspaceLogMagnitude();
    const img = recon.image();
    for (let i = 0, j = 0; i < klog.length; i++, j += 4) {
      kData[j] = 255 * klog[i] * kRgb.r;
      kData[j + 1] = 255 * klog[i] * kRgb.g;
      kData[j + 2] = 255 * klog[i] * kRgb.b;
      const g = img[i] >= 1 ? 255 : 255 * img[i];
      imgData[j] = imgData[j + 1] = imgData[j + 2] = g;
    }
    kTex.needsUpdate = true;
    imgTex.needsUpdate = true;
  }

  function layout(): void {
    const cam = ctx.stage.camera;
    aspect = cam.aspect;
    tall = aspect < 1;
    const tan = Math.tan((20 * Math.PI) / 180);
    const pull = Math.max(1, 1.25 / aspect); // the stage pulls narrow frames back by this
    let dist: number;
    if (tall) {
      // Tall canvas: bore above, planes below.
      bore.position.set(0, 3.0, 0);
      bore.scale.setScalar(0.8);
      kPlane.position.set(-1.7, -1.2, 0);
      imgPlane.position.set(1.7, -1.2, 0);
      dist = 8.2 * pull;
      ctx.stage.moveCamera({ position: [0, 0.6, 8.2], target: [0, 0.6, 0], fov: 40 }, 0);
    } else {
      // In a row, fitted between the left edge and wherever the rail really starts, using the view
      // offset the stage really set: world x at screen fraction f is cx + (f - axis) * viewWidth.
      const el = ctx.stage.renderer.domElement.getBoundingClientRect();
      const railLeft = (panel.canvas.getBoundingClientRect().left - el.left) / Math.max(1, el.width) - RAIL_PADDING;
      const free = railLeft > 0.4 ? railLeft : 1; // a rail further left than this means it is stacked below
      const axis = 0.5 - (cam.view?.enabled ? cam.view.offsetX / cam.view.fullWidth : 0);
      dist = Math.max(12.5, (ROW_MAX_X - ROW_MIN_X + 2 * ROW_MARGIN) / (2 * tan * aspect * free));
      const cx = (ROW_MIN_X + ROW_MAX_X) / 2 + (axis - free / 2) * 2 * tan * dist * aspect;
      bore.position.set(-5.0, 0, 0);
      bore.scale.setScalar(0.8);
      kPlane.position.set(-1.3, 0, 0);
      imgPlane.position.set(2.15, 0, 0);
      ctx.stage.moveCamera({ position: [cx, 0, dist / pull], target: [cx, 0, 0], fov: 40 }, laidOut ? 0 : 2.5);
    }
    // Labels keep their authored size unless that would be unreadably small on this canvas.
    const pxPerWorld = ctx.stage.renderer.domElement.clientHeight / (2 * tan * dist);
    for (const l of labels) {
      const h = Math.max(l.height, MIN_LABEL_PX / pxPerWorld) / l.parentScale();
      l.sprite.scale.set(h * l.sprite.userData.aspect, h, 1);
    }
    const pos = links.geometry.getAttribute('position') as THREE.BufferAttribute;
    pos.setXYZ(0, bore.position.x, bore.position.y, 0);
    pos.setXYZ(1, kPlane.position.x - S / 2, kPlane.position.y, 0);
    pos.setXYZ(2, kPlane.position.x + S / 2, kPlane.position.y, 0);
    pos.setXYZ(3, imgPlane.position.x - S / 2, imgPlane.position.y, 0);
    pos.needsUpdate = true;
  }

  function makeTexPlane(data: Uint8Array<ArrayBuffer>, filter: THREE.MagnificationTextureFilter, name: string, color: string) {
    const tex = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.UnsignedByteType);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = filter;
    tex.minFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    owned.push(tex);
    const g = new THREE.Group();
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(S, S), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
    const frame = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.PlaneGeometry(S, S)),
      new THREE.LineBasicMaterial({ color: c(COLORS.field), transparent: true, opacity: 0.6 }),
    );
    const title = label(name, 0.3, color);
    title.position.set(0, S / 2 + 0.26, 0);
    labels.push({ sprite: title, height: 0.3, parentScale: () => 1 });
    g.add(mesh, frame, title);
    return { tex, group: g };
  }

  function build3D(): void {
    const root = ctx.stage.group();
    bore = new THREE.Group();
    const inner = new THREE.Group(); // rotated so the bore axis reads as depth
    inner.rotation.y = 0.95;
    inner.rotation.x = 0.12;
    bore.add(inner);
    // Head: an ellipsoid drawn as contours, so it stays see-through. The plate inside it is the selected
    // slice, at the Bloch solver's measured thickness on this scale, with a bright rim so it reads as a plate.
    const headX = 0.8, headY = 1.0, headZ = 1.15;
    worldPerM = headY / 0.11; // head half-height is about 11 cm
    const contourPts = new THREE.EllipseCurve(0, 0, 1, 1).getPoints(72).map((v) => new THREE.Vector3(v.x, v.y, 0));
    const contourGeo = new THREE.BufferGeometry().setFromPoints(contourPts);
    const contourMat = new THREE.LineBasicMaterial({ color: c(COLORS.field), transparent: true, opacity: 0.5 });
    // Bore: lines rather than thin tori, which alias away on small canvases.
    const ringMat = new THREE.LineBasicMaterial({ color: c(COLORS.field), transparent: true, opacity: 0.32 });
    for (let i = -3; i <= 3; i++) {
      const m = new THREE.LineLoop(contourGeo, ringMat);
      m.scale.setScalar(1.95);
      m.position.z = i * 0.55;
      inner.add(m);
    }
    const headMat = new THREE.MeshBasicMaterial({ color: c(COLORS.field), transparent: true, opacity: 0.05, depthWrite: false });
    const head = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), headMat);
    head.scale.set(headX, headY, headZ);
    inner.add(head);
    for (let i = -3; i <= 3; i++) {
      if (!i) continue;
      const z = (i / 4) * headZ;
      const f = Math.sqrt(1 - (z / headZ) ** 2);
      const loop = new THREE.LineLoop(contourGeo, contourMat);
      loop.scale.set(headX * f, headY * f, 1);
      loop.position.z = z;
      inner.add(loop);
    }
    const sagittal = new THREE.LineLoop(contourGeo, contourMat);
    sagittal.rotation.y = Math.PI / 2;
    sagittal.scale.set(headZ, headY, 1);
    inner.add(sagittal);
    sliceMat = new THREE.MeshBasicMaterial({ color: off3d.clone(), transparent: true, opacity: 0.38, depthWrite: false, side: THREE.DoubleSide });
    plate = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 72).rotateX(Math.PI / 2), sliceMat); // scale.z is the measured FWHM
    plate.scale.set(headX, headY, SLICE_THICKNESS * worldPerM);
    inner.add(plate);
    rimMat = new THREE.LineBasicMaterial({ color: off3d.clone() });
    const rim = new THREE.LineLoop(contourGeo, rimMat);
    rim.scale.set(headX, headY, 1);
    inner.add(rim);

    arrowGz = makeArrow(COLORS.field);
    arrowGz.group.rotation.x = Math.PI / 2; // +Y of the arrow to +z
    arrowGy = makeArrow(COLORS.field);
    arrowGx = makeArrow(COLORS.field);
    arrowGx.group.rotation.z = -Math.PI / 2;
    for (const a of [arrowGx, arrowGy, arrowGz]) inner.add(a.group);
    arrowGx.group.position.set(0, -1.3, 0);
    arrowGy.group.position.set(-1.15, 0, 0);
    arrowGz.group.position.set(1.15, 0, 0);
    const lx = label('Gx', 0.22, COLORS.field); lx.position.set(0, -1.52, 0);
    const ly = label('Gy', 0.22, COLORS.field); ly.position.set(-1.4, 0, 0);
    const lz = label('Gz', 0.22, COLORS.field); lz.position.set(1.4, 0, 0);
    const lb = label('Selected slice', 0.22, COLORS.muted); lb.position.set(0, 1.25, 0);
    inner.add(lx, ly, lz, lb);
    for (const [sprite, height] of [[lx, 0.22], [ly, 0.22], [lz, 0.22], [lb, 0.22]] as [THREE.Sprite, number][]) {
      labels.push({ sprite, height: height * 0.8, parentScale: () => bore.scale.x });
    }

    kData = new Uint8Array(n * n * 4);
    imgData = new Uint8Array(n * n * 4);
    for (let i = 3; i < kData.length; i += 4) kData[i] = imgData[i] = 255;
    const kp = makeTexPlane(kData, THREE.NearestFilter, 'k-space', COLORS.mxy);
    const ip = makeTexPlane(imgData, THREE.LinearFilter, 'Reconstructed image', COLORS.text);
    kTex = kp.tex; imgTex = ip.tex;
    kPlane = kp.group; imgPlane = ip.group;

    activeLine = new THREE.Mesh(
      new THREE.PlaneGeometry(1, (S / n) * 1.5),
      new THREE.MeshBasicMaterial({ color: c(COLORS.mxy).multiplyScalar(2.2) }), // carries the signal: HDR, blooms
    );
    activeLine.position.z = 0.01;
    kPlane.add(activeLine);

    links = new THREE.LineSegments(
      new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3)),
      new THREE.LineBasicMaterial({ color: c(COLORS.mxy), transparent: true, opacity: 0.22 }),
    );
    root.add(bore, kPlane, imgPlane, links);
  }

  function buildUI(): void {
    const { ui } = ctx;
    panel = ui.canvasPanel({ id: 'psd', title: 'Pulse sequence', alt: 'Pulse sequence diagram', width: W, height: H });
    offscreen = document.createElement('canvas');
    offscreen.width = panel.canvas.width;
    offscreen.height = panel.canvas.height;
    off = offscreen.getContext('2d')!;
    off.scale(panel.canvas.width / W, panel.canvas.height / H);

    trSlider = ui.slider({ id: 'tr', label: 'TR', min: 20, max: 5000, log: true, value: p.TR * 1e3, unit: 'ms', digits: 0, onInput: actions.setTRms });
    teSlider = ui.slider({ id: 'te', label: 'TE', min: 2, max: 200, step: 0.1, value: p.TE * 1e3, unit: 'ms', digits: 1, onInput: actions.setTEms });
    flipSlider = ui.slider({ id: 'flip', label: 'Flip angle', min: 5, max: 90, step: 1, value: p.flipRad / DEG, unit: 'deg', digits: 0, onInput: actions.setFlipDeg });

    ui.button({ id: 'run', label: 'Run', primary: true, onClick: () => actions.run() });
    ui.button({ id: 'fillall', label: 'Fill all', onClick: () => actions.fillAll() });
    ui.button({ id: 'reset', label: 'Reset', onClick: () => actions.reset() });
    ui.button({ id: 'pt1', label: 'T1-weighted', onClick: () => actions.preset(0) });
    ui.button({ id: 'pt2', label: 'T2*-weighted', onClick: () => actions.preset(1) });
    ui.button({ id: 'ppd', label: 'PD-weighted', onClick: () => actions.preset(2) });

    note = ui.badge({ id: 'gre-t2star', text: 'A gradient echo gives T2*, not T2: with no 180 degree pulse, static field dephasing stays in the signal', visible: false });
    previewNote = ui.badge({ id: 'repeat-preview', text: 'Preview: what a repeat scan at these settings would give. Press Run to acquire it', visible: false });

    r = {
      weighting: ui.readout({ id: 'weighting', label: 'Contrast' }),
      line: ui.readout({ id: 'line', label: 'Lines acquired' }),
      sWM: ui.readout({ id: 'swm', label: 'White matter signal', digits: 3, color: COLORS.mxy }),
      sGM: ui.readout({ id: 'sgm', label: 'Grey matter signal', digits: 3, color: COLORS.mxy }),
      sCSF: ui.readout({ id: 'scsf', label: 'CSF signal', digits: 3, color: COLORS.mxy }),
      ernst: ui.readout({ id: 'ernst', label: 'Ernst angle, white matter', unit: 'deg', digits: 3 }),
      scan: ui.readout({ id: 'scan', label: 'Real scan time, TR times lines', unit: 's', digits: 3 }),
      slice: ui.readout({ id: 'slice', label: 'Slice FWHM, Bloch solver' }),
    };
  }

  return {
    id: 'imaging',
    actions,
    readouts,

    enter(context: SceneContext): void {
      ctx = context;
      rfRef = rfWaveform({ ...p, flipRad: Math.PI / 2 }).reduce((m, v) => Math.max(m, v), 0);
      build3D();
      buildUI();
      buildAxis();
      layout();
      laidOut = true;
      ctx.ui.pulseEquation('gre');
    },

    fixedStep(dt: number): void {
      if (running) {
        phase += dt * LINES_PER_WALL_S;
        if (phase >= 1) {
          phase -= 1;
          recon.fillLine(filled);
          filled++;
          dataDirty = lineDirty = true;
          if (filled === 1) ctx.ui.pulseEquation('kspace');
          if (filled === n / 2) ctx.ui.pulseEquation('ifft');
          if (filled === n) {
            running = false;
            idleLine = n / 2;
            phase = 0;
            ctx.ui.pulseEquation('ifft');
            scanned = p;
            ctx.ui.announce('Acquisition complete. Sliders now preview a repeat scan.');
          }
          ev = sequenceEvents(p, activeLineIndex());
        }
      } else if (!ctx.reducedMotion) {
        phase += dt / IDLE_TR_WALL_S;
        if (phase >= 1) {
          phase -= 1;
          idleLine = (idleLine + IDLE_LINE_STEP) % n;
          ev = sequenceEvents(p, idleLine);
          lineDirty = true;
        }
      }
    },

    frame(_alpha: number, wallDt: number): void {
      if (Math.abs(aspect - ctx.stage.camera.aspect) > 0.01) { layout(); laidOut = true; }
      if (paramsDirty) {
        updateParamsDerived();
        paramsDirty = false;
        dataDirty = diagramDirty = lineDirty = true;
      }
      if (dataDirty) {
        uploadData();
        // DOM text forces rail layout, so the counter ticks at a quarter of the line rate.
        if (!running || filled % 4 === 0) r.line.set(`${filled} of ${n}`);
        previewNote.show(isPreview());
        dataDirty = false;
      }
      if (diagramDirty) {
        drawStatic();
      }
      if (lineDirty) cacheLine();

      // Diagram: repainting a DOM canvas costs compositing every time, so at most 30 Hz, and only when it changed.
      sinceBlit += wallDt;
      const xp = X0 + phase * (X1 - X0);
      if (diagramDirty || lineDirty || (sinceBlit >= DIAGRAM_MIN_S && Math.abs(xp - lastPlayhead) >= 1)) {
        const pc = panel.ctx;
        pc.clearRect(0, 0, W, H);
        pc.drawImage(offscreen, 0, 0, W, H);
        drawLine(pc);
        pc.strokeStyle = COLORS.text;
        pc.lineWidth = 1.5;
        pc.beginPath(); pc.moveTo(xp, ROW_Y.rf - ROW_H - 2); pc.lineTo(xp, ROW_Y.adc + 4); pc.stroke();
        sinceBlit = 0;
        lastPlayhead = xp;
        diagramDirty = lineDirty = false;
      }

      // 3D: the same instant of the same sequence.
      const t = timeOf(phase);
      setArrow(arrowGx, ampAt(ev.gx, t), gRef);
      setArrow(arrowGy, ampAt(ev.gy, t), gRef);
      setArrow(arrowGz, ampAt(ev.gz, t), gRef);

      const rfEnd = ev.rf.t0 + ev.rf.dur;
      const adcEnd = ev.adc.t0 + ev.adc.dur;
      if (t < rfEnd) {
        sliceMat.color.copy(rose).multiplyScalar(0.2 + 0.7 * Math.sin(p.flipRad));
      } else if (t < adcEnd + SPOILER) {
        // The excited slice carries transverse magnetisation: cyan, decaying with grey matter's T2*.
        sliceMat.color.copy(cyan).multiplyScalar(0.08 + 0.7 * Math.sin(p.flipRad) * Math.exp(-t / TISSUES[GM].T2star));
      } else {
        sliceMat.color.copy(off3d);
      }
      rimMat.color.copy(sliceMat.color).multiplyScalar(2.2);

      const show = running || filled < n;
      activeLine.visible = show;
      if (show) {
        const line = activeLineIndex();
        const prog = Math.min(1, Math.max(0, (t - ev.adc.t0) / ev.adc.dur));
        activeLine.scale.x = Math.max(prog, 1e-3) * S;
        activeLine.position.x = -S / 2 + (prog * S) / 2;
        activeLine.position.y = ((line + 0.5) / n - 0.5) * S;
      }
    },

    exit(): void {
      running = false;
      for (const o of owned) o.dispose();
    },
  };
};
