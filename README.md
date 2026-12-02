# SPIN

An interactive, real-time simulation of how MRI works, from one proton to a reconstructed image. The on-screen numbers and motion come from the physics engine in `src/physics` and `src/imaging`.

## Run it

```bash
npm install
npm run dev      # then open the printed URL
npm test         # physics, imaging and story tests
npm run build    # type check and production build
```

Requires Node 20 or newer and a browser with WebGL2.

| Key | Action |
|---|---|
| Left / right | Previous or next beat |
| 1 to 7 | Jump to a scene |
| Space | Play or pause presentation |
| P | Presentation mode |
| H | Hide the interface |

Every control stays live during the story, so each scene is also free play. Link to any moment with `?scene=rf&beat=2`.

## The lecture

`npm run lecture` opens `lecture.html`: the companion deck (`../index.html`, Soto et al. 2017) as 63 slides in SPIN's style, with every one of its equations, Eqs. 1–64. It adds:

- **Equation slides for SPIN's extra equations:** Rabi, cone angle, flip angle, rotating frame, T2\*, spin echo, spectrum, gradient, slice thickness, k-space, reconstruction and gradient-echo contrast. These are labelled by name, never by a paper number.
- **A slide of hydrogen orbitals:** eight |Ψ|² slices computed from Eq. 25 in the browser.
- **A fifth section on imaging.**
- **Eight live slides:** each opens SPIN full-screen at the matching scene, right after the theory it shows.

On a live slide, the arrow keys, Page Up/Down or a presentation clicker step through that scene's beats first, then move to the next slide. Every simulation control stays live, and nav keys pressed while the simulation has focus still reach the lecture. One simulation instance serves every live slide and stops drawing while hidden. The Larmor table and γ/2π are computed from the engine.

Three statements from the deck's RF slide were corrected in the lecture: pulse duration, slice bandwidth, and "saturation" after a 90° pulse. The deck itself is unchanged.

## The two clocks

Real MRI spans timescales that cannot share a screen: a Larmor period lasts nanoseconds and T1 lasts about a second. SPIN therefore uses two named slowdowns, both shown on screen.

- **Relaxation and signal** run in the rotating frame with true physical T1, T2 and T2\*, slowed by `relaxSlowdown`.
- **Precession** is drawn at `larmorHz(B0) / LARMOR_SLOWDOWN`, so it stays strictly proportional to B0 and keeps its physical sense of rotation.

Anything exaggerated beyond this carries a label on screen.

## The physics in each scene

Conventions: `γ = 2.675×10⁸ rad s⁻¹ T⁻¹`, `dM/dt = γ M×B`, SI units. A B1 along +x tips +z toward +y. The solver in `src/physics/bloch.ts` uses an exact rotation with Strang-split relaxation, and is tested against an independent RK4 and analytic solutions.

Equation numbers follow the companion deck, `../index.html`, which is based on Soto, Córdova, Sosa & Jerez, *Rev. Mex. Fís. E* 63 (2017) 48–55. Equations the deck does not number show no tag.

1. **One proton.** `ω₀ = γB₀` (Eq. 41). The slider sets B0 from 0.2 to 7 T, with a live `f₀ = γB₀/2π`. The arrow pictures the spin's expectation value.
2. **Two energy levels.** `E = −ħγB_z m_s` and `ΔE = ħγB_z` (Eqs. 38–40). A resonant pulse flips the spin. Off resonance the Rabi formula caps the flip probability at `ω₁²/(ω₁²+Δω²)`: small, computed, and not zero. The photon pictures the energy match. Clinical RF is a coherent near field, not individual photons, and this drive is deliberately stronger than a clinical one so that resonance is easy to find. Its value is shown.
3. **The crowd.** 10,000 spins lie on cones at `cos θ = ±1/√3`, because a spin-½ is not a compass needle (from Eq. 31). The true excess `ħγB₀/2k_BT` (Eq. 47) is a fraction of one spin among 10,000, so a labelled toggle exaggerates it by a computed factor. `M = ργ²ħ²B₀/4k_BT` (Eq. 48).
4. **RF pulse.** `α = γB₁τ`. The rotating frame shows a clean arc, and the lab frame shows the same motion as a spiral. Real B1/B0 is about 10⁻⁵, so the lab view exaggerates the nutation rate and says so.
5. **Relaxation.** The Bloch equations (Eqs. 49–51) with T1 recovery (Eq. 54), T2 decay (from Eqs. 52–53), and `1/T₂* = 1/T₂ + γΔB` from a Lorentzian field spread. In the spin echo, a 180° pulse refocuses the fan at 2τ with amplitude `e^(−2τ/T₂)`. The ensemble has 5,000 isochromats, of which 200 are drawn so individual arrows stay visible. All readouts use all 5,000.
6. **Signal.** `emf = −d/dt ∫ Bʳ·M dr′` (Eq. 64) with a uniform receive field. The scope trace is a real numerical derivative, with the carrier mapped to an audio-like frequency that is shown on screen. The spectrum is the power `|S|²`, a Lorentzian with FWHM `1/(πT₂*)`.
7. **Imaging.** A spoiled gradient echo: `S = ρ sinα (1−E₁)/(1−cosα E₁) e^(−TE/T₂*)`. k-space coordinates come from gradient moments, `k = (γ/2π)∫G dt`, and the image comes from a 2D inverse FFT. Slice selection runs through the Bloch solver, and the measured slice width is shown against nominal. Gradient-echo contrast depends on T2\*, so that preset is labelled T2\*-weighted rather than T2-weighted.

## Simplifications

- Tissue values are representative round numbers for 1.5 T, not taken from one cited source.
- Gradient lobes are ideal rectangles, and RF spoiling is ideal, as the steady-state formula assumes.
- The phantom is a discrete label map, so a fully acquired image shows no truncation ringing. Ringing appears only in partial fills.
- With 5,000 isochromats, the summed signal has a ripple floor of a few tenths of a percent of M0, far along the decay.
- The receive field is uniform, and field lines are illustrative of a uniform B0.

## Record presentation mode

Rendering is offline and frame by frame, so the output is smooth at any resolution regardless of machine speed. It needs `ffmpeg` on your PATH and a Chrome or Chromium install (set `CHROME_PATH` if it is not found).

```bash
npm run record -- 1080p          # 1920x1080
npm run record -- 4k             # 3840x2160
npm run record -- vertical       # 1080x1920, 9:16 for social video
npm run record -- vertical4k     # 2160x3840
npm run record -- 1080p 30       # optional frame rate; default 60
npm run record -- 1080p 30 10    # optional length in seconds, for a quick test
```

Videos are saved to `out/`. The full story runs about 3 minutes 19 seconds. On an Intel HD 630, 1080p rendered at about 10 frames per second, so a full 60 fps video takes about 20 minutes. 4K rendered at about 3 frames per second, so it takes over an hour.

To record live with a screen recorder such as OBS instead, open `?present=1` in a full-screen window. Press P to start, or H to hide the interface.

## Other checks

```bash
npm run shots    # a screenshot of each scene into out/shots; fails on console errors
npm run fps      # frame timing per scene with the refresh cap off, waiting on the GPU each frame
npm run verify   # drives the real scenes and compares readouts with independent hand formulas
```

The `npm run fps` test is deliberately strict, so it reads lower than a normal capped session would. On an Intel HD 630 at 1080p it gives 75 fps for the 10,000-spin crowd and 60 to 84 for most scenes, but signal reads 51, so the test reports FAIL. Signal's cost is large transparent surfaces and two live plots, not JavaScript.
