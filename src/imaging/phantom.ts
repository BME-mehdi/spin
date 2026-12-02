// Brain-like axial slice at the level of the basal ganglia, from analytic ellipses and curves.
// Relaxation values are representative round numbers for 1.5 T, not one paper's table.
export interface Tissue { name: string; T1: number; T2: number; T2star: number; pd: number } // s, pd relative to CSF

export const CSF = 0, GM = 1, WM = 2, FAT = 3, SKULL = 4, MUSCLE = 5, LESION = 6;
export const AIR = 255; // label with no tissue

export const TISSUES: Tissue[] = [
  { name: 'CSF', T1: 4.0, T2: 2.0, T2star: 0.5, pd: 1.0 },
  { name: 'grey matter', T1: 0.95, T2: 0.1, T2star: 0.07, pd: 0.82 },
  { name: 'white matter', T1: 0.6, T2: 0.08, T2star: 0.055, pd: 0.7 },
  { name: 'fat', T1: 0.25, T2: 0.07, T2star: 0.04, pd: 0.95 },
  { name: 'skull', T1: 0.3, T2: 0.005, T2star: 0.002, pd: 0.05 },
  { name: 'muscle', T1: 0.87, T2: 0.047, T2star: 0.03, pd: 0.75 },
  { name: 'lesion', T1: 1.2, T2: 0.16, T2star: 0.12, pd: 0.9 }, // oedema-like: long T1, long T2
];

export const PHANTOM_N = 128;
/** Physical width of the label grid, m. The head is about 18 cm wide and 22 cm long on it. */
export const PHANTOM_FOV = 0.24;

export interface Phantom { n: number; labels: Uint8Array; fov: number }

/** Point in an ellipse centred (cx, cy), semi-axes (a, b), rotated by deg. */
function inEllipse(x: number, y: number, cx: number, cy: number, a: number, b: number, deg = 0): boolean {
  const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
  const u = (x - cx) * c + (y - cy) * s, v = -(x - cx) * s + (y - cy) * c;
  return (u * u) / (a * a) + (v * v) / (b * b) <= 1;
}

// Sulci: angle around the brain, depth as a fraction of the brain radius. Golden-angle spacing with
// a deterministic jitter, so nothing is regular and the two hemispheres differ, as in a real brain.
const SULCI = Array.from({ length: 58 }, (_, i) => ({
  theta: (i * 2.399963) % (2 * Math.PI),
  depth: 0.09 + 0.17 * (0.5 + 0.5 * Math.sin(i * 12.9898)),
  bend: 0.9 * Math.sin(i * 78.233),
  wiggle: 0.035 * Math.sin(i * 37.719),
}));

const BRAIN_A = 0.615, BRAIN_B = 0.785;

/** Label at (x, y), both in [-1, 1) across the FOV. y grows towards anterior (top of the image). */
function labelAt(x: number, y: number): number {
  if (!inEllipse(x, y, 0, 0, 0.74, 0.93)) return AIR;
  if (!inEllipse(x, y, 0, 0, 0.695, 0.875)) {
    // Scalp: fat, with temporalis muscle at the sides.
    return inEllipse(Math.abs(x), y, 0.7, 0.02, 0.17, 0.36) ? MUSCLE : FAT;
  }
  if (!inEllipse(x, y, 0, 0, 0.635, 0.805)) {
    // Skull: two cortical tables with fatty marrow (diploe) between them.
    return inEllipse(x, y, 0, 0, 0.67, 0.848) && !inEllipse(x, y, 0, 0, 0.652, 0.826) ? FAT : SKULL;
  }

  // Deep structures, drawn first so they win over the white matter.
  const m = Math.abs(x);
  const side = x >= 0 ? 1 : -1; // tilts mirror across the midline
  if (inEllipse(x, y, 0.24, -0.17, 0.035, 0.03)) return LESION; // one-sided, periventricular
  if (inEllipse(m, y, 0.078, 0.215, 0.038, 0.135, -17)) return CSF; // frontal horn, tips diverge anteriorly
  if (inEllipse(m, y, 0.165, -0.315, 0.034, 0.135, 22)) return CSF; // occipital horn
  if (inEllipse(x, y, 0, -0.035, 0.014, 0.09)) return CSF; // third ventricle
  if (inEllipse(m, y, 0.155, 0.235, 0.058, 0.082)) return GM; // caudate head
  if (inEllipse(m, y, 0.285, 0.075, 0.055, 0.15, 11)) return GM; // putamen
  if (inEllipse(m, y, 0.105, -0.075, 0.08, 0.1, -7)) return GM; // thalamus

  // Polar coordinates on the brain ellipse. r = 1 at the brain surface.
  const r = Math.hypot(x / BRAIN_A, y / BRAIN_B);
  const theta = Math.atan2(y / BRAIN_B, x / BRAIN_A);
  const fold = Math.sin(theta * 9 + 1.3 * side) * 0.5 + Math.sin(theta * 17 + 0.7) * 0.3 + Math.sin(theta * 29) * 0.2;
  const R = 0.7; // mean radius, turns an angle into a distance

  // Interhemispheric fissure with its falx, anterior and posterior to the deep nuclei. Lining ends round.
  if (m < 0.012 && (y > 0.42 || y < -0.52)) return CSF;
  if (Math.hypot(m, y > 0 ? Math.min(y - 0.42, 0) : Math.max(y + 0.52, 0)) < 0.045) return GM;

  // Sylvian fissure: the deep lateral sulcus, curving up towards the back, with the insula at its end.
  const sylvian = Math.abs(y - 0.03 - 0.5 * (m - 0.42) * (m - 0.42) + 0.12 * (m - 0.42));
  if (m > 0.42 && sylvian < 0.012) return CSF;
  if (inEllipse(m, y, 0.4, 0.03, 0.03, 0.11, 8)) return GM;
  if (m > 0.4 && sylvian < 0.05) return GM;

  // CSF cap outside the folded surface.
  if (r > 0.985 - 0.018 * (fold + 1)) return CSF;

  // Sulci: thin CSF clefts lined with cortex, reaching in from the surface, with rounded fundi.
  const along = (1 - r) * R;
  let inCortexFold = false;
  for (const s of SULCI) {
    const dep = s.depth * R;
    if (along > dep + 0.05) continue;
    let d = theta - s.theta - s.bend * (1 - r) - s.wiggle * Math.sin((1 - r) * 28);
    d = Math.atan2(Math.sin(d), Math.cos(d));
    const across = Math.abs(d) * r * R;
    if (along < dep && across < 0.008) return CSF;
    if (Math.hypot(across, Math.max(along - dep, 0)) < 0.04) inCortexFold = true;
  }

  // Cortical ribbon of roughly constant thickness.
  if (inCortexFold || r > 0.925 + 0.02 * fold) return GM;
  return WM;
}

/** labels[y * n + x] is an index into TISSUES, or AIR. Row 0 is posterior: row index grows with +y. */
export function buildPhantom(n: number = PHANTOM_N): Phantom {
  const labels = new Uint8Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      labels[j * n + i] = labelAt((i - n / 2) / (n / 2), (j - n / 2) / (n / 2));
    }
  }
  return { n, labels, fov: PHANTOM_FOV };
}
