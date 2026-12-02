// Spoiled gradient echo. t = 0 is the centre of the RF pulse; the echo is at t = TE.
// Gradient lobes are ideal rectangles.
// ponytail: zero rise time, add trapezoid ramps if slew rate ever becomes part of the story.
import { GAMMA } from '../physics/constants';
import { sincPulse, sliceProfile, sliceThickness } from '../physics/bloch';
import { peakAndFwhm } from '../physics/signal';
import { CSF, GM, PHANTOM_FOV, TISSUES, WM, type Tissue } from './phantom';

export interface GreParams { TR: number; TE: number; flipRad: number; n: number; fov: number; dwell: number } // s, m

export interface Lobe { t0: number; dur: number; amp: number } // s, s, T/m
export interface SequenceEvents {
  rf: { t0: number; dur: number; flipRad: number; lobes: number };
  gz: Lobe[]; // slice select, slice rephase, spoiler
  gy: Lobe[]; // phase encode, rewinder
  gx: Lobe[]; // prephase, readout
  adc: { t0: number; dur: number; n: number; dwell: number };
  TE: number; TR: number;
}

export const GAMMA_BAR = GAMMA / (2 * Math.PI); // Hz/T
export const RF_DURATION = 2e-3;
export const RF_LOBES = 3; // sinc zero crossings each side; time-bandwidth product 2 * lobes
export const SLICE_THICKNESS = 5e-3;
export const LOBE = 0.6e-3; // phase-encode, prephase and slice-rephase lobe duration
export const SPOILER = 1e-3;
export const SPOILER_CYCLES = 4; // phase cycles across the slice, removes residual transverse magnetisation

export const DEFAULT_GEOMETRY = { fov: PHANTOM_FOV, dwell: 10e-6 }; // 781 Hz per pixel at n = 128

// E1-weighted steady state with ideal spoiling, without the PD and decay factors.
function steadyState(T1: number, TR: number, flipRad: number): number {
  const E1 = Math.exp(-TR / T1);
  return (Math.sin(flipRad) * (1 - E1)) / (1 - Math.cos(flipRad) * E1);
}

/** S = PD sin a (1 - E1) / (1 - cos a E1) exp(-(TE + t) / T2*), relative to the M0 of pure water. */
export function greSignal(t: Tissue, p: GreParams, tAfterEcho = 0): number {
  return t.pd * steadyState(t.T1, p.TR, p.flipRad) * Math.exp(-(p.TE + tAfterEcho) / t.T2star);
}

export const ernstAngle = (TR: number, T1: number): number => Math.acos(Math.exp(-TR / T1));

/** dk = gammaBar G dwell = 1 / FOV. */
export const readoutGradient = (p: GreParams): number => 1 / (p.fov * GAMMA_BAR * p.dwell);
/** dk = gammaBar dGy LOBE = 1 / FOV. */
export const phaseGradientStep = (p: GreParams): number => 1 / (p.fov * GAMMA_BAR * LOBE);
/** Slice-select gradient for the RF bandwidth and the slice thickness. */
export const sliceGradient = (): number => sliceThickness(RF_DURATION, RF_LOBES, 1) / SLICE_THICKNESS;

export const readoutDuration = (p: GreParams): number => p.n * p.dwell;
/** RF half, then the prephase lobe, then half the readout. */
export const teMin = (p: GreParams): number => RF_DURATION / 2 + LOBE + readoutDuration(p) / 2;
/** Echo, the rest of the readout, spoiler, and the first half of the next RF; never below TE + readout. */
export const trMin = (p: GreParams): number =>
  p.TE + Math.max(readoutDuration(p), readoutDuration(p) / 2 + SPOILER + RF_DURATION / 2);
export const teMax = (p: GreParams): number => p.TE + p.TR - trMin(p);

/** TE up to its minimum, then TR up to what that TE needs. */
export function clampTiming(p: GreParams): GreParams {
  const TE = Math.max(p.TE, teMin(p));
  const q = { ...p, TE };
  return { ...q, TR: Math.max(p.TR, trMin(q)) };
}

export function sequenceEvents(p: GreParams, line: number): SequenceEvents {
  const read = readoutDuration(p);
  const adc0 = p.TE - read / 2;
  const adc1 = p.TE + read / 2;
  const gss = sliceGradient();
  const pe = phaseGradientStep(p) * (line - p.n / 2);
  const gr = readoutGradient(p);
  return {
    rf: { t0: -RF_DURATION / 2, dur: RF_DURATION, flipRad: p.flipRad, lobes: RF_LOBES },
    gz: [
      { t0: -RF_DURATION / 2, dur: RF_DURATION, amp: gss },
      { t0: RF_DURATION / 2, dur: LOBE, amp: (-gss * RF_DURATION) / 2 / LOBE }, // refocuses the half-pulse moment
      { t0: adc1, dur: SPOILER, amp: SPOILER_CYCLES / (SLICE_THICKNESS * GAMMA_BAR * SPOILER) },
    ],
    gy: [
      { t0: RF_DURATION / 2, dur: LOBE, amp: pe },
      { t0: adc1, dur: LOBE, amp: -pe },
    ],
    gx: [
      { t0: RF_DURATION / 2, dur: LOBE, amp: (-gr * read) / 2 / LOBE },
      { t0: adc0, dur: read, amp: gr }, // left unbalanced: adds to the spoiling
    ],
    adc: { t0: adc0, dur: read, n: p.n, dwell: p.dwell },
    TE: p.TE, TR: p.TR,
  };
}

/** k = gammaBar * integral G dt up to this sample, in 1/m. Line 0 is -kmax; sample n/2, line n/2 is k = 0. */
export function kCoordinates(p: GreParams, line: number, sample: number): [number, number] {
  const e = sequenceEvents(p, line);
  return [
    GAMMA_BAR * (e.gx[0].amp * e.gx[0].dur + e.gx[1].amp * sample * e.adc.dwell),
    GAMMA_BAR * e.gy[0].amp * e.gy[0].dur,
  ];
}

/** RF B1(t) samples in T, from the physics solver's own pulse shape. */
export const rfWaveform = (p: GreParams, steps = 64): Float64Array => sincPulse(p.flipRad, RF_DURATION, RF_LOBES, steps);

/** Spread across WM, GM and CSF of each term of ln S. Unsigned, so it says how strong a term is, not which way it pulls. */
export function contrastTerms(p: GreParams): { t1: number; t2star: number; pd: number } {
  const spread = (f: (t: Tissue) => number) => {
    const a = f(TISSUES[WM]), b = f(TISSUES[GM]), c = f(TISSUES[CSF]);
    return Math.max(a, b, c) - Math.min(a, b, c);
  };
  return {
    t1: spread((t) => Math.log(steadyState(t.T1, p.TR, p.flipRad))),
    t2star: spread((t) => -p.TE / t.T2star),
    pd: spread((t) => Math.log(t.pd)),
  };
}

/** A term counts as weak in a PD image when it is under half the PD term. */
export const WEAK_TERM = 0.5;

/**
 * 0 T1, 1 T2*, 2 PD, 3 mixed. The label must agree with the signal order the image actually shows:
 * T1 needs WM > GM > CSF. CSF > GM > WM is T2* if the TE term dominates, PD if both other terms are weak.
 * Anything else, including opposing T1 and TE terms that cancel into one of those orders, is mixed.
 */
export function weighting(p: GreParams): 0 | 1 | 2 | 3 {
  const w = greSignal(TISSUES[WM], p), g = greSignal(TISSUES[GM], p), c = greSignal(TISSUES[CSF], p);
  if (w > g && g > c) return 0;
  if (!(c > g && g > w)) return 3;
  const t = contrastTerms(p);
  if (t.t2star > t.t1 && t.t2star > t.pd) return 1;
  return t.t1 < WEAK_TERM * t.pd && t.t2star < WEAK_TERM * t.pd ? 2 : 3;
}

/** Measured slice FWHM, m: the Bloch solver's |Mxy| across z at this flip, under the sequence's own RF and Gz. */
export function sliceFwhm(flipRad: number, points = 41): number {
  const zs = Float64Array.from({ length: points }, (_, i) => (SLICE_THICKNESS * (2 * i - points + 1)) / (points - 1)); // +-1 thickness
  return peakAndFwhm(zs, sliceProfile(flipRad, RF_DURATION, RF_LOBES, sliceGradient(), zs)).fwhmHz;
}

/** Index by the preset action's argument: 0 T1, 1 T2*, 2 PD. */
export const PRESETS: { TR: number; TE: number; flipRad: number }[] = [
  { TR: 0.2, TE: 0.004, flipRad: (70 * Math.PI) / 180 },
  { TR: 3, TE: 0.06, flipRad: (30 * Math.PI) / 180 },
  { TR: 5, TE: 0.004, flipRad: (15 * Math.PI) / 180 },
];
