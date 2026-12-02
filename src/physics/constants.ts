// Physical constants and closed-form results. SI units throughout.
export const GAMMA = 2.675e8; // rad/s/T
export const HBAR = 1.054571817e-34; // J s
export const KB = 1.380649e-23; // J/K
export const RHO_WATER_PROTONS = 6.7e28; // m^-3

export const larmorOmega = (B: number): number => GAMMA * B;
export const larmorHz = (B: number): number => (GAMMA * B) / (2 * Math.PI);
export const larmorMHz = (B: number): number => larmorHz(B) / 1e6;

/** Wall-clock slowdown of rendered precession: 1 T displays at 0.75 Hz. */
export const LARMOR_SLOWDOWN = larmorHz(1) / 0.75;
export const displayHz = (B: number): number => larmorHz(B) / LARMOR_SLOWDOWN;

/** E = -ms hbar gamma B. ms = +1/2 (aligned with B0) is the lower level. */
export const zeemanEnergy = (B: number, ms: number): number => -ms * HBAR * GAMMA * B;
export const deltaE = (B: number): number => HBAR * GAMMA * B;

/** Boltzmann excess fraction, hbar gamma B / (2 kB T). */
export const excessFraction = (B: number, T: number): number => (HBAR * GAMMA * B) / (2 * KB * T);

/** Equilibrium M0 = rho gamma^2 hbar^2 B / (4 kB T), A/m. */
export const netMagnetization = (rho: number, B: number, T: number): number =>
  (rho * GAMMA * GAMMA * HBAR * HBAR * B) / (4 * KB * T);

/** Peak of the Rabi oscillation, w1^2 / (w1^2 + dw^2). */
export const rabiMax = (w1: number, dw: number): number => {
  const omega2 = w1 * w1 + dw * dw;
  return omega2 > 0 ? (w1 * w1) / omega2 : 0;
};

/** Flip probability from the initial state, (w1^2 / Omega^2) sin^2(Omega t / 2). */
export const rabiFormula = (w1: number, dw: number, t: number): number =>
  rabiMax(w1, dw) * Math.sin((Math.hypot(w1, dw) * t) / 2) ** 2;

/** Constant B1 giving this flip angle over this duration, T. */
export const b1ForFlip = (flipRad: number, duration: number): number => flipRad / (GAMMA * duration);

/** Seeded PRNG in [0, 1). */
export const mulberry32 = (seed: number): (() => number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
