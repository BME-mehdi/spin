// From magnetisation to what a coil records.
// Reciprocity: emf(t) = -d/dt [B_r . M(t)] with uniform receive field B_r along x.
import { fft, fftshift1 } from './fft';

/** Rz(-phi) * Mrot: lab Mx + iMy = (mxRot + i myRot) exp(-i phi), for phi = omega t, omega > 0. */
export function labTransverse(mxRot: number, myRot: number, phi: number): [number, number] {
  const c = Math.cos(phi);
  const s = Math.sin(phi);
  return [mxRot * c + myRot * s, myRot * c - mxRot * s];
}

/** -bx dMx/dt: central difference inside, one-sided (first order) at the two end samples. */
export function emfFromSamples(mxLab: ArrayLike<number>, dt: number, bx = 1): Float64Array {
  const n = mxLab.length;
  const emf = new Float64Array(n);
  if (n < 2) return emf;
  for (let i = 1; i < n - 1; i++) emf[i] = (-bx * (mxLab[i + 1] - mxLab[i - 1])) / (2 * dt);
  emf[0] = (-bx * (mxLab[1] - mxLab[0])) / dt;
  emf[n - 1] = (-bx * (mxLab[n - 1] - mxLab[n - 2])) / dt;
  return emf;
}

/**
 * Spectrum of samples re + i im taken from t = 0. Zero-filled to a power of two, at least 4x.
 *
 * Sign: a spin with Mx + iMy ~ exp(-i gamma dBz t) is a positive frequency here, so the peak sits
 * at +gamma dBz / (2 pi). That is the FFT of the conjugate signal.
 *
 * `mag` is the power |S|^2, normalised to peak 1, not |S|. An FID exp(-t/T2*) has
 * |S|^2 ~ 1 / (1/T2*^2 + (2 pi f)^2), a true Lorentzian of FWHM 1/(pi T2*) at any phase, whereas
 * |S| is sqrt(3) wider. The first sample is halved (trapezoid rule) to remove the FFT's DC offset.
 */
export function spectrum(re: ArrayLike<number>, im: ArrayLike<number>, dt: number): { freqHz: Float64Array; mag: Float64Array } {
  let n = 1;
  while (n < 4 * re.length) n <<= 1;
  const sr = new Float64Array(n);
  const si = new Float64Array(n);
  for (let i = 0; i < re.length; i++) {
    sr[i] = re[i];
    si[i] = -im[i];
  }
  sr[0] *= 0.5;
  si[0] *= 0.5;
  fft(sr, si);
  fftshift1(sr);
  fftshift1(si);
  const freqHz = new Float64Array(n);
  const mag = new Float64Array(n);
  let peak = 0;
  for (let k = 0; k < n; k++) {
    freqHz[k] = (k - (n >> 1)) / (n * dt);
    mag[k] = sr[k] * sr[k] + si[k] * si[k];
    if (mag[k] > peak) peak = mag[k];
  }
  if (peak > 0) for (let k = 0; k < n; k++) mag[k] /= peak;
  return { freqHz, mag };
}

/** Peak by parabolic interpolation, width by linear interpolation of the half-height crossings. */
export function peakAndFwhm(freqHz: ArrayLike<number>, mag: ArrayLike<number>): { peakHz: number; fwhmHz: number } {
  const n = mag.length;
  let p = 0;
  for (let i = 1; i < n; i++) if (mag[i] > mag[p]) p = i;
  let peakHz = freqHz[p];
  if (p > 0 && p < n - 1) {
    const curve = mag[p - 1] - 2 * mag[p] + mag[p + 1];
    if (curve < 0) peakHz += (0.5 * (mag[p - 1] - mag[p + 1]) / curve) * (freqHz[p + 1] - freqHz[p]);
  }
  const half = mag[p] / 2;
  const crossing = (dir: number): number => {
    for (let i = p; i + dir >= 0 && i + dir < n; i += dir) {
      if (mag[i + dir] <= half) {
        return freqHz[i] + ((mag[i] - half) / (mag[i] - mag[i + dir])) * (freqHz[i + dir] - freqHz[i]);
      }
    }
    return freqHz[dir > 0 ? n - 1 : 0]; // never fell to half height inside the range
  };
  return { peakHz, fwhmHz: crossing(1) - crossing(-1) };
}
