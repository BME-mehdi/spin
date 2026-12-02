// Shared contracts. Every agent codes against this file. Change it only by asking the integrator.
import type * as THREE from 'three';

/** One colour = one physical meaning, everywhere: 3D, plots, equations, captions. */
export const COLORS = {
  bg: '#081226',       // deep navy
  panel: '#0e1b36',
  text: '#e8eefa',
  muted: '#93a5c6',    // >= 4.5:1 on bg
  mz: '#ffb84d',       // gold: anything along B0 / longitudinal
  mxy: '#4fd8eb',      // ice cyan: anything transverse / the signal
  rf: '#ff6b9d',       // rose: RF field B1 and photons
  field: '#7f9bd6',    // steel blue: static field lines, gradients
  good: '#7fe0a7',     // pale green: analytic reference / "on resonance"
} as const;

export type SceneId = 'proton' | 'zeeman' | 'crowd' | 'rf' | 'relax' | 'signal' | 'imaging';
export const SCENE_ORDER: SceneId[] = ['proton', 'zeeman', 'crowd', 'rf', 'relax', 'signal', 'imaging'];

// ---------------------------------------------------------------- Stage (src/render/stage.ts)
export interface CameraRig {
  position: [number, number, number];
  target: [number, number, number];
  fov?: number;
}

export interface Stage {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  /** Smooth eased camera move. seconds = 0 cuts. Honours reduced motion. Portrait auto-pulls back to fit. */
  moveCamera(rig: CameraRig, seconds?: number): void;
  /** Called once per display frame by the app loop; advances camera tween, renders with bloom + tone mapping. */
  render(wallDt: number): void;
  resize(width: number, height: number, pixelRatio: number): void;
  /** Scene objects go in a group handed out here; the stage disposes all of it on clear(). */
  group(): THREE.Group;
  clear(): void;
}

// ---------------------------------------------------------------- UI kit (src/ui/kit.ts)
export interface SliderOpts {
  id: string; label: string; min: number; max: number; step?: number; value: number;
  unit?: string; log?: boolean; digits?: number;
  onInput(value: number): void;
}
export interface SliderHandle { set(value: number): void; get(): number; }
export interface ToggleHandle { set(value: boolean): void; get(): boolean; }
export interface ReadoutHandle { set(value: number | string): void; }
export interface BadgeHandle { show(visible: boolean): void; setText(text: string): void; }

export interface PlotSeries { label: string; color: string; dashed?: boolean; }
export interface PlotOpts {
  id: string; title: string; alt: string;
  xLabel: string; yLabel?: string;
  series: PlotSeries[];
  /** Fixed y range; omitted = autoscale. */
  yMin?: number; yMax?: number;
  /** Rolling x window width; omitted = x fits data. */
  windowX?: number;
  variant?: 'plot' | 'scope' | 'spectrum';
  height?: number;
}
export interface PlotHandle {
  /** Append one sample to every series. */
  push(x: number, ys: number[]): void;
  /** Replace one series with arrays (used for spectra and analytic overlays). */
  setData(series: number, xs: ArrayLike<number>, ys: ArrayLike<number>): void;
  /** Labelled vertical marker; null clears it. */
  marker(x: number | null, label?: string): void;
  clear(): void;
}
export interface CanvasPanelHandle {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  setAlt(text: string): void;
}

/** All controls land in the scene's panel and are removed by ui.clearScene(). */
export interface UIKit {
  slider(o: SliderOpts): SliderHandle;
  toggle(o: { id: string; label: string; value: boolean; onChange(v: boolean): void }): ToggleHandle;
  button(o: { id: string; label: string; onClick(): void; primary?: boolean }): { setDisabled(d: boolean): void };
  /** Readout values must come from the engine. digits = significant display digits. */
  readout(o: { id: string; label: string; unit?: string; digits?: number; color?: string }): ReadoutHandle;
  plot(o: PlotOpts): PlotHandle;
  /** Free 2D drawing surface. Width/height are CSS px; backing store handles DPR. */
  canvasPanel(o: { id: string; title: string; alt: string; width: number; height: number }): CanvasPanelHandle;
  /** High-visibility honesty label, e.g. "Excess exaggerated ×40,000". */
  badge(o: { id: string; text: string; visible?: boolean }): BadgeHandle;
  /** Flash the equation with this id in the overlay. No-op if it is not showing. See EQUATION_IDS. */
  pulseEquation(id: EquationId): void;
  /** Screen-reader announcement. */
  announce(text: string): void;
  clearScene(): void;
}

export type EquationId =
  | 'larmor' | 'zeeman' | 'deltaE' | 'resonance' | 'rabi' | 'boltzmann' | 'magnetization' | 'cone'
  | 'bloch' | 'rotframe' | 'flip' | 't1' | 't2' | 't2star' | 'echo'
  | 'emf' | 'spectrum' | 'gradient' | 'kspace' | 'ifft' | 'gre';

// ---------------------------------------------------------------- Scene (src/scenes/*.ts)
export interface SceneContext {
  stage: Stage;
  ui: UIKit;
  /** True in presentation/capture modes: no hover hints, deterministic seeds. */
  presenting: boolean;
  reducedMotion: boolean;
}

/** Fixed step passed to Scene.fixedStep, wall seconds. The app runs it on an accumulator. */
export const FIXED_DT = 1 / 120;

export interface Scene {
  readonly id: SceneId;
  /** Build 3D, controls, call stage.moveCamera. Scene starts in the state beat 0 expects. */
  enter(ctx: SceneContext): void;
  /** Physics, on the fixed wall-clock step. Converts to physical time with its own named time scale. */
  fixedStep(dt: number): void;
  /** Visual update. alpha in [0,1): fraction between fixed steps. wallDt === 0 is a forced redraw while paused:
   *  bypass every wall-clock throttle so panels and readouts match the state. */
  frame(alpha: number, wallDt: number): void;
  /** Dispose everything not owned by the stage group. Stage and UI are cleared by the app. */
  exit(): void;
  /** Named commands used by the story and buttons alike. See PLAN.md table. */
  actions: Record<string, (arg?: number) => void>;
  /** Live engine values for captions. Numbers only; story formats them. See PLAN.md table. */
  readouts(): Record<string, number>;
}
export type SceneFactory = () => Scene;

// ---------------------------------------------------------------- Story (src/ui/story.ts)
export interface Beat {
  /** Caption is a function of engine values so no number is ever hard-coded in copy. */
  caption(r: Record<string, number>): string;
  /** Run when the beat starts. */
  run?(scene: Scene): void;
  /** Equations visible during this beat. */
  equations?: EquationId[];
  /** Seconds this beat holds in presentation mode. */
  hold: number;
}
export interface SceneStory { id: SceneId; title: string; alt: string; beats: Beat[]; }
