# SPIN: build plan

Browser-based, real-time 3D simulation of MRI from one proton to a reconstructed image.
`src/contracts.ts` is the source of truth for shared types. This file gives the rest.

Skills applied: `ponytail` (exists, loaded), `frontend-design`, `design-elevation`, `dataviz` (plots), `accessibility-audit` (review).
Ponytail consequences: no `lil-gui` (native inputs), no `postprocessing` package (three's own `UnrealBloomPass` + `OutputPass`), no framework, no state library. Fewest files that work. Non-trivial logic leaves one runnable check.

## Architecture

```
spin/
  index.html  vite.config (only if required)
  src/
    contracts.ts        shared types                         integrator
    physics/            pure TS, no DOM, no three            Physics agent
      constants.ts  bloch.ts  fft.ts  signal.ts
    render/             three.js                             Rendering agent
      stage.ts  prims.ts
    scenes/             one file per scene                   Rendering agent (1-6), Imaging agent (7)
      proton.ts zeeman.ts crowd.ts rf.ts relax.ts signal.ts   imaging.ts
    imaging/            pure TS, no DOM, no three            Imaging agent
      phantom.ts  sequence.ts  recon.ts
    ui/                 DOM                                  UI/Narrative agent
      kit.ts  equations.ts  story.ts  app.ts  style.css
    main.ts             bootstraps app                       UI/Narrative agent
  tests/                vitest; physics.test.ts, imaging.test.ts ...
  scripts/              shots.mjs fps.mjs record.mjs         integrator
```
Dependency direction: `ui/app -> scenes -> render, physics, imaging, contracts`. `imaging -> physics`. `physics` imports nothing. `scenes` touch UI only through `UIKit`. `src/scenes/index.ts` is written by the integrator and maps SceneId to factory: each scene file must `export const create: SceneFactory`.

## The two clocks (read this, everyone)

Real scales cannot share one screen: Larmor periods are about 10 ns, T2 is about 100 ms, a ratio of 10^7. So:

1. **Relaxation and signal physics run in the rotating frame at true physical parameters**, integrated with the exact operator. Wall time maps to simulated time by a named `relaxSlowdown` (e.g. 1 wall s = 100 ms simulated) shown on screen.
2. **Precession is rendered at a display frequency strictly proportional to B0**: `fDisplay = larmorHz(B0) / LARMOR_SLOWDOWN`, `LARMOR_SLOWDOWN` from `physics/constants.ts` (0.75 Hz at 1 T; 5.25 Hz at 7 T). Lab-frame vectors are `Rz(-phiDisplay) * Mrot`. Physical Larmor sense is preserved (Mx + iMy ~ exp(-i w t)).

Both slowdown factors are shown on screen via a readout, computed not typed. In scene 4 the lab view also exaggerates B1/B0, and says so with a badge.

## Physics conventions

- SI units internally everywhere. `gamma = 2.675e8 rad/s/T`. dM/dt = gamma M x B, gamma > 0.
- Rotating frame at `wRF`: B_eff = (B1x, B1y, dBz), where dBz is everything not cancelled by the frame: off-resonance, inhomogeneity, gradients `G . r`.
- Consequences to test: B1 along +x tips +z toward **+y**. Free precession at positive dBz gives Mx + iMy ~ exp(-i gamma dBz t).
- Spin echo: 90x then 180y (or 180x); refocus at 2 tau; amplitude exp(-2 tau / T2).
- T2* by Lorentzian dBz spread, HWHM `dB = (1/T2* - 1/T2)/gamma`, deterministic quantile sampling, which gives an exponential envelope. Avoid quantile tails that blow up: use midpoints `(i+0.5)/N`.
- Boltzmann fraction `epsilon = hbar gamma B0 / (2 kB T)`: about 5e-6 at 1.5 T, 310 K. `M0 = rho gamma^2 hbar^2 B0 / (4 kB T)`: about 4.7 mA/m for rho = 6.7e28 m^-3 (water protons).
- A spin-1/2 is not a compass needle. Crowd scene arrows lie on the two cones with `cos(theta) = +-1/sqrt(3)` (54.7 deg), random azimuth. Say so in a caption.
- Scene 2 photon: coherent drive. Excitation amplitude from the Bloch solver or `P = (w1^2 / Omega^2) sin^2(Omega t / 2)`, `Omega^2 = w1^2 + dw^2`. Off-resonance has a small, nonzero computed P, never a hard-coded "nothing". README and tooltip note that clinical RF is a coherent near field; the photon is the textbook picture of the energy match.
- Gradient echo is T2*-weighted, not T2-weighted. The preset is labelled "T2*-weighted (the gradient-echo form of T2 weighting)".

## Physics API (`src/physics/`)

```ts
// constants.ts
GAMMA = 2.675e8; HBAR = 1.054571817e-34; KB = 1.380649e-23; RHO_WATER_PROTONS = 6.7e28;
LARMOR_SLOWDOWN: number             // larmorHz(1 T) / 0.75
larmorOmega(B: number): number      // rad/s
larmorHz(B: number): number
larmorMHz(B: number): number
displayHz(B: number): number        // larmorHz / LARMOR_SLOWDOWN
zeemanEnergy(B: number, ms: number): number  // J
deltaE(B: number): number           // J
excessFraction(B: number, T: number): number
netMagnetization(rho: number, B: number, T: number): number  // A/m
rabiFormula(w1: number, dw: number, t: number): number       // P
rabiMax(w1: number, dw: number): number
b1ForFlip(flipRad: number, duration: number): number         // T
mulberry32(seed: number): () => number

// bloch.ts
type Vec3 = [number, number, number];
interface FieldsRot { b1x?: number; b1y?: number; dBz?: number; gx?: number; gy?: number; gz?: number }
// Exact operator: Strang splitting, half relax, Rodrigues rotation about B_eff, half relax.
stepSpin(m: Vec3, dt: number, f: FieldsRot, T1: number, T2: number, M0?: number): void   // mutates
rk4Spin(m: Vec3, dt: number, f: FieldsRot, T1: number, T2: number, M0?: number): void    // reference
class Ensemble {
  readonly n: number;
  mx, my, mz: Float64Array;     // per-isochromat
  dBz: Float64Array;            // T, per-isochromat offset
  x, y, z: Float64Array;        // m, for gradients
  m0: Float64Array;
  T1: number; T2: number;       // s (scene-level scalars)
  constructor(n: number, opts?: { T1?: number; T2?: number; m0?: number });
  setLorentzian(T2star: number, T2: number): void;  // fills dBz
  setEquilibrium(): void;
  step(dt: number, f?: FieldsRot): void;
  hardPulse(flipRad: number, phaseRad?: number): void;  // instantaneous rotation
  spoil(): void;                 // zero transverse
  net(): { mx: number; my: number; mz: number; mxy: number };  // mean over isochromats
}
sincPulse(flipRad: number, duration: number, lobes: number, steps: number): Float64Array // B1(t) samples, T
sliceProfile(flipRad: number, duration: number, lobes: number, gz: number, zs: ArrayLike<number>): Float64Array  // |Mxy| at z
sliceThickness(duration: number, lobes: number, gz: number): number  // BW / (gammaBar * gz), m

// fft.ts   radix-2, in place, power-of-two
fft(re: Float64Array, im: Float64Array, inverse?: boolean): void
fft2(re: Float64Array, im: Float64Array, nx: number, ny: number, inverse?: boolean): void
fftshift2(a: Float64Array, nx: number, ny: number): void
fftshift1(a: Float64Array): void

// signal.ts
// Reciprocity: emf(t) = -d/dt [B_r . M(t)] with uniform receive field B_r along x.
labTransverse(mxRot: number, myRot: number, phi: number): [number, number]
emfFromSamples(mxLab: ArrayLike<number>, dt: number, bx?: number): Float64Array  // central difference
spectrum(re: ArrayLike<number>, im: ArrayLike<number>, dt: number): { freqHz: Float64Array; mag: Float64Array } // complex, zero-filled to pow2, shifted, peak = 1
peakAndFwhm(freqHz: ArrayLike<number>, mag: ArrayLike<number>): { peakHz: number; fwhmHz: number } // interpolated
```

## Imaging API (`src/imaging/`)

```ts
// phantom.ts   Tissues at 1.5 T: CSF, grey, white, fat, skull, muscle, lesion.
interface Tissue { name: string; T1: number; T2: number; T2star: number; pd: number } // s
TISSUES: Tissue[]; PHANTOM_N = 128 (default)
buildPhantom(n?: number): { n: number; labels: Uint8Array }    // analytic ellipses, anatomical in feel
// sequence.ts
interface GreParams { TR: number; TE: number; flipRad: number; n: number; fov: number; dwell: number }
greSignal(t: Tissue, p: GreParams, tAfterEcho?: number): number // PD sin a (1-E1)/(1 - cos a E1) exp(-(TE+t)/T2*)
ernstAngle(TR: number, T1: number): number
readoutGradient(p): number; phaseGradientStep(p): number;  // from k = gammaBar * integral G dt, FOV = 1/dk
kCoordinates(p, line: number, sample: number): [kx, ky];   // computed from gradient moments
sequenceEvents(p, line): { rf; gz; gy; gx; adc }           // timing for the diagram
// recon.ts
class Reconstructor {
  constructor(phantom);        // precomputes FFT2 of each tissue mask
  setParams(p: GreParams): void; // k = sum over tissues of w(TE, readout time) F_tissue, instant TR/TE changes
  fillLine(line: number): void;  // acquired lines only
  fillAll(): void; reset(): void;
  kspaceLogMagnitude(): Float32Array;  // n*n, display
  image(): Float32Array;               // n*n, |ifft2| of acquired lines, normalised to full-k max
  meanSignal(tissueIndex: number): number; // mean image value in that tissue
}
```

## Scene contract table

Actions and readouts are the interface between `scenes/` and `ui/story.ts`. Names are binding.
Actions take at most one number. Readouts are numbers in the unit the name states.

| id | title | actions | readouts |
|---|---|---|---|
| `proton` | One proton | `setB0(T)` | `B0, f0MHz, periodNs, displayHz, slowdown` |
| `zeeman` | Two energy levels | `setB0(T) setPhotonMHz(MHz) tune() detune() firePhoton() reset()` | `B0, f0MHz, photonMHz, detuningMHz, deltaEJ, photonEJ, pMax, pUp` |
| `crowd` | The crowd | `setB0(T) setExaggerate(0|1) reset()` | `B0, T, n, excessPpm, excessSpinsTrue, exaggeration, shownExcessPct, nUp, nDown, M0mAperM, coneDeg` |
| `rf` | RF pulse | `pulse(deg) setFrame(0 lab|1 rot) setOffsetHz(Hz) setB1uT(uT) reset()` | `commandedDeg, tipDeg, mx, my, mz, b1uT, pulseMs, offsetHz, frame, labExaggeration` |
| `relax` | Relaxation | `excite() refocus() runEcho() setT1ms(ms) setT2ms(ms) setT2starMs(ms) reset()` | `T1ms, T2ms, T2starMs, tMs, mz, mxy, tauMs, echoMs, echoAmp, echoExpected, relaxSlowdown` |
| `signal` | Signal | `excite() setOffsetHz(Hz) setT2starMs(ms) reset()` | `f0MHz, offsetHz, T2starMs, peakHz, fwhmHz, fwhmExpected, emfPeak` |
| `imaging` | Imaging | `run() fillAll() reset() setTRms(ms) setTEms(ms) setFlipDeg(deg) preset(0 T1|1 T2*|2 PD)` | `TRms, TEms, flipDeg, ernstDeg, line, lines, sWM, sGM, sCSF, weighting(0 T1|1 T2*|2 PD)` |

`weighting` is computed from the contrast, not looked up from the preset.

## Visual system

Brief: dark scientific-cinematic, deep navy. The memorable thing is **colour as physics**: gold = along B0, cyan = transverse (the only component a coil can hear), rose = RF. A viewer learns it once and reads every scene with it; equation terms use the same colours. All tokens are in `COLORS`.

- Type: Spectral (serif, captions, the documentary narrator's voice, large) and Hanken Grotesk Variable (controls and numbers, `font-variant-numeric: tabular-nums`). KaTeX for maths. Sentence case. No caps eyebrows, no monospace labels, no middle-dot metadata, no em-dash labels, no arrows appended to button text.
- No cards. Plots and controls sit directly on the darkness, separated by space. 8px radius only on actual controls. Backdrop is the 3D scene itself.
- Bloom low and physical: emissive vectors, HDR values above 1 only on things that carry energy. Volumetric glow around field lines is a thin additive fresnel shell, not a particle fog.
- Motion: camera moves are slow, eased, one per beat at most. Equation pulse lasts 900 ms. `prefers-reduced-motion` cuts camera moves and stops auto-rotation.
- Layout: landscape has 3D full-bleed, narrator caption bottom-left, equations top-right, plots and controls in a right rail, seven-step rail along the bottom. Portrait (`max-aspect-ratio: 1/1`, used for 9:16) stacks 3D (top 45%), caption, equation, plots, controls. CSS only. No horizontal scroll at 360 px.

## App behaviour (UI/Narrative agent)

- URL: `?scene=<id>&beat=<n>`, `?present=1` autoplays, `?capture=1` means deterministic stepping.
- Loop: `requestAnimationFrame`; accumulator runs `scene.fixedStep(FIXED_DT)` capped at 8 per frame; then `scene.frame`, `stage.render`.
- `window.__spin = { goto(id, beat?), next(), prev(), advance(seconds), scene, story, fps }`. In capture mode `advance(seconds)` runs fixedStep and renders with a manual clock, and rAF does nothing. `fps` is a rolling mean over the last 120 frames.
- Keyboard: left/right beats, 1-7 scenes, space play/pause presentation, `p` presentation, `h` hide UI. All controls are native and labelled, with visible focus. Caption changes go to an `aria-live` region. Canvas has `role="img"` with per-scene alt.
- Guided and free play at once: story beats drive the same actions as the controls, and controls are always live. Touching a control during presentation pauses it.
- Presentation chrome: in present mode, hide controls but keep captions, equations, plots, readouts.
- Equation overlay: KaTeX from `ui/equations.ts`; `pulseEquation` animates colour and scale, respecting reduced motion.

## Companion deck alignment

`../index.html` is the user's slide deck on Soto et al., Rev. Mex. Fís. E 63 (2017) 48-55. Do not edit it. SPIN follows its notation and shows its equation numbers, so a viewer can move from slide to simulation.

| EquationId | Deck tag shown | Form |
|---|---|---|
| `zeeman` | Eq. 38 | `E = -\hbar\gamma B_z m_s` |
| `deltaE` | Eq. 39 | `\Delta E = \hbar\gamma B_z` |
| `resonance` | Eq. 40 | `\Delta E = \hbar\gamma B_z = \hbar\omega` |
| `larmor` | Eq. 41 | `\omega_0 = \gamma B_0` |
| `cone` | from Eq. 31 | `\cos\theta = m_s/\sqrt{s(s+1)} = \pm 1/\sqrt3` |
| `boltzmann` | Eq. 47 | ends in `\hbar\gamma B_0 / 2k_BT` |
| `magnetization` | Eq. 48 | `M = \rho\gamma^2\hbar^2 B_0 / 4k_BT` |
| `bloch` | Eqs. 49-51 | vector form, same equations |
| `t2` | from Eqs. 52-53 | envelope of the rotating solution |
| `t1` | Eq. 54 | `M_z(t) = M_z(0)e^{-t/T_1} + M_0(1-e^{-t/T_1})` |
| `emf` | Eq. 64 | `-\frac{d}{dt}\int \mathbf B^r(\mathbf r')\cdot\mathbf M(\mathbf r',t)\,d\mathbf r'` |

`rabi`, `rotframe`, `flip`, `t2star`, `echo`, `spectrum`, `gradient`, `kspace`, `ifft`, `gre` have no numbered equation in the deck, so they show no tag. Never invent a number.

Terms: spin-up is `m_s = +1/2` and is the lower level; spin-down is `m_s = -1/2`. "Flip angle" alpha, "free induction decay (FID)", "voxel", "spin-lattice" for T1, "spin-spin" for T2, "receive field" `B^r`, "reciprocity", `M_{xy}`. rho is spin density, as in Eq. 48. Do not say a 90 degree pulse "saturates": the spins stay coherent, which is why there is a signal.

## Subagents

Dispatch in parallel against this file and `contracts.ts`. Each owns only its paths. Run `npx tsc --noEmit` and ignore errors in others' unfinished paths. Do not run `npm install`; if a dependency is truly missing, report it. Dev server ports: rendering 5181, UI 5182, imaging 5183.

- **Physics:** `src/physics/*`, `tests/physics.test.ts`.
- **Rendering:** `src/render/*`, `src/scenes/{proton,zeeman,crowd,rf,relax,signal}.ts`.
- **UI/Narrative:** `src/ui/*`, `src/main.ts`, `index.html`, `tests/story.test.ts`.
- **Imaging:** `src/imaging/*`, `src/scenes/imaging.ts`, `tests/imaging.test.ts`.
- **Integrator (main session):** `contracts.ts`, `scenes/index.ts`, `scripts/*`, integration, README, screenshots.
- **Review:** runs last, cold, returns defects. Fix, re-run once.

## Acceptance criteria

- `npm install && npm run dev` runs without errors; `npm test` passes; `npm run build` passes.
- Physics tests agree with analytic solutions to within 1%: free precession, T1 recovery, T2 decay, spin echo. Also: flip direction, Rabi, Lorentzian T2*, FFT round trip, FID peak and FWHM, slice thickness, steady-state GRE against Bloch.
- Imaging tests: k-space round trip; FOV from gradient moments; contrast order T1w `WM > GM > CSF`, T2*w `CSF > GM > WM`, PD `CSF > GM > WM`.
- 60 fps or better with 10k spins, measured in a real browser on the Intel HD 630 here; no console errors.
- Every number on screen comes from the engine.
- README: run, physics per scene, recording.
- Presentation mode: `npm run record` renders 1080p, 4K and 9:16 deterministically through puppeteer + ffmpeg.
