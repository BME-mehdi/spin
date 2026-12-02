// k-space is built tissue by tissue from precomputed spectra, so TR, TE and flip changes are instant:
// k(kx, ky) = sum over tissues of w_tissue(TE + t_readout(kx)) F_tissue(kx, ky).
// Each sample's (kx, ky) comes from the gradient moments in kCoordinates, so the sequence's fov really
// sets the encoding: a smaller fov than the object folds over, a larger one shrinks it in the image.
// Array index n/2 is k = 0 and is the image centre.
// ponytail: the object is a discretised label map, so a full acquisition has no truncation ringing;
// an analytic ellipse spectrum would add it if that ever matters.
import { fft } from '../physics/fft';
import { TISSUES, type Tissue, type Phantom } from './phantom';
import { greSignal, kCoordinates, type GreParams } from './sequence';

const LOG_FLOOR = 1e-3; // k-space display spans three decades below the peak

export class Reconstructor {
  readonly n: number;
  /** Full k-space at the current params, n*n, row = ky line, column = kx sample. Lines not acquired stay out of images. */
  readonly kRe: Float64Array;
  readonly kIm: Float64Array;
  readonly acquired: Uint8Array;
  private readonly labels: Uint8Array;
  private readonly tissues: Tissue[];
  private readonly fov: number;
  private readonly fRe: Float64Array[]; // spectra on the object's own DFT grid
  private readonly fIm: Float64Array[];
  private readonly encRe: Float64Array[]; // the same spectra at the k locations the gradients reach
  private readonly encIm: Float64Array[];
  private encodedFor = '';
  private readonly w: Float64Array;
  private readonly workRe: Float64Array;
  private readonly workIm: Float64Array;
  private readonly rowRe: Float64Array[];
  private readonly rowIm: Float64Array[];
  private readonly colRe: Float64Array;
  private readonly colIm: Float64Array;
  private readonly imgRe: Float64Array; // complex image of the acquired lines, kept so a new line only adds to it
  private readonly imgIm: Float64Array;
  private readonly cosT: Float64Array;
  private readonly sinT: Float64Array;
  private readonly img: Float32Array;
  private readonly klog: Float32Array;
  private kMax = 1;
  private imgMax = 1;
  private imgDirty = true; // magnitude out of date
  private imgStale = false; // complex image out of date: needs a full inverse
  private klogDirty = true;
  private counts: number[];

  constructor(phantom: Phantom, tissues: Tissue[] = TISSUES) {
    const { n, labels, fov } = phantom;
    this.n = n;
    this.fov = fov;
    this.labels = labels;
    this.tissues = tissues;
    const N = n * n;
    this.kRe = new Float64Array(N);
    this.kIm = new Float64Array(N);
    this.acquired = new Uint8Array(n);
    this.w = new Float64Array(n);
    this.workRe = new Float64Array(N);
    this.workIm = new Float64Array(N);
    this.rowRe = Array.from({ length: n }, (_, y) => this.workRe.subarray(y * n, (y + 1) * n));
    this.rowIm = Array.from({ length: n }, (_, y) => this.workIm.subarray(y * n, (y + 1) * n));
    this.colRe = new Float64Array(n);
    this.colIm = new Float64Array(n);
    this.imgRe = new Float64Array(N);
    this.imgIm = new Float64Array(N);
    this.cosT = Float64Array.from({ length: n }, (_, i) => Math.cos((2 * Math.PI * i) / n));
    this.sinT = Float64Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * i) / n));
    this.img = new Float32Array(N);
    this.klog = new Float32Array(N);
    this.counts = tissues.map(() => 0);
    this.fRe = [];
    this.fIm = [];
    this.encRe = tissues.map(() => new Float64Array(N));
    this.encIm = tissues.map(() => new Float64Array(N));
    for (let t = 0; t < tissues.length; t++) {
      const re = this.workRe, im = this.workIm;
      im.fill(0);
      for (let i = 0; i < N; i++) {
        const on = labels[i] === t;
        if (on) this.counts[t]++;
        const x = i % n, y = (i - x) / n;
        re[i] = on ? ((x + y) & 1 ? -1 : 1) : 0;
      }
      this.fft2(false);
      // F(u, v) = (-1)^(u+v) FFT[rho (-1)^(x+y)] is the DFT with both origins at index n/2.
      const fr = new Float64Array(N), fi = new Float64Array(N);
      for (let i = 0; i < N; i++) {
        const x = i % n, y = (i - x) / n;
        const s = (x + y) & 1 ? -1 : 1;
        fr[i] = s * re[i];
        fi[i] = s * im[i];
      }
      this.fRe.push(fr);
      this.fIm.push(fi);
    }
  }

  // fft2 without the per-call column buffers of physics/fft2, for use on every line.
  private fft2(inverse: boolean): void {
    const { n, workRe, workIm, colRe, colIm } = this;
    for (let y = 0; y < n; y++) fft(this.rowRe[y], this.rowIm[y], inverse);
    for (let x = 0; x < n; x++) {
      for (let y = 0; y < n; y++) { colRe[y] = workRe[y * n + x]; colIm[y] = workIm[y * n + x]; }
      fft(colRe, colIm, inverse);
      for (let y = 0; y < n; y++) { workRe[y * n + x] = colRe[y]; workIm[y * n + x] = colIm[y]; }
    }
  }

  // |ifft2| of the lines selected: the (-1)^(u+v) undoes the origin shift, the image-side
  // (-1)^(x+y) has unit magnitude and so needs no work. No checkerboard, no fftshift.
  private inverse(allLines: boolean): void {
    const { n, kRe, kIm, acquired, workRe, workIm } = this;
    for (let y = 0; y < n; y++) {
      const off = y * n;
      if (allLines || acquired[y]) {
        for (let x = 0; x < n; x++) {
          const s = (x + y) & 1 ? -1 : 1;
          workRe[off + x] = s * kRe[off + x];
          workIm[off + x] = s * kIm[off + x];
        }
      } else {
        workRe.fill(0, off, off + n);
        workIm.fill(0, off, off + n);
      }
    }
    this.fft2(true);
  }

  // Places each tissue's spectrum at the k location of every (line, sample), from the gradient moments.
  // On the object's DFT grid that is an index, wrapping because a sampled object's spectrum is periodic.
  // ponytail: below the object's FOV the discrete object shows as a comb on the finer pixels; nothing here goes there.
  // Between grid points (fov not a whole fraction of the object's) it is the DFT sum itself.
  private encode(p: GreParams): void {
    const { n, fov, labels, tissues, encRe, encIm, fRe, fIm } = this;
    const us = Float64Array.from({ length: n }, (_, s) => kCoordinates(p, n / 2, s)[0] * fov + n / 2);
    const vs = Float64Array.from({ length: n }, (_, line) => kCoordinates(p, line, n / 2)[1] * fov + n / 2);
    const onGrid = [...us, ...vs].every((u) => Math.abs(u - Math.round(u)) < 1e-6);
    const wrap = (u: number) => ((Math.round(u) % n) + n) % n;
    for (let t = 0; t < tissues.length; t++) {
      const re = encRe[t], im = encIm[t];
      if (onGrid) {
        for (let line = 0; line < n; line++) {
          const row = wrap(vs[line]) * n;
          for (let s = 0; s < n; s++) {
            const src = row + wrap(us[s]);
            re[line * n + s] = fRe[t][src];
            im[line * n + s] = fIm[t][src];
          }
        }
        continue;
      }
      // ponytail: O(n^3) per tissue, only when fov changes; nothing in the scene moves fov.
      re.fill(0);
      im.fill(0);
      const pr = new Float64Array(n), pi = new Float64Array(n);
      for (let y = 0; y < n; y++) {
        pr.fill(0);
        pi.fill(0);
        for (let x = 0; x < n; x++) {
          if (labels[y * n + x] !== t) continue;
          for (let s = 0; s < n; s++) {
            const a = (-2 * Math.PI * (us[s] - n / 2) * (x - n / 2)) / n;
            pr[s] += Math.cos(a);
            pi[s] += Math.sin(a);
          }
        }
        for (let line = 0; line < n; line++) {
          const a = (-2 * Math.PI * (vs[line] - n / 2) * (y - n / 2)) / n;
          const c = Math.cos(a), d = Math.sin(a), off = line * n;
          for (let s = 0; s < n; s++) {
            re[off + s] += pr[s] * c - pi[s] * d;
            im[off + s] += pr[s] * d + pi[s] * c;
          }
        }
      }
    }
  }

  setParams(p: GreParams): void {
    const { n, kRe, kIm, w, encRe: fRe, encIm: fIm, tissues } = this;
    if (p.n !== n) throw new Error(`Reconstructor: params n ${p.n} does not match phantom n ${n}`);
    const key = `${p.fov} ${p.dwell}`;
    if (key !== this.encodedFor) {
      this.encode(p);
      this.encodedFor = key;
    }
    kRe.fill(0);
    kIm.fill(0);
    for (let t = 0; t < tissues.length; t++) {
      for (let x = 0; x < n; x++) w[x] = greSignal(tissues[t], p, (x - n / 2) * p.dwell); // sample x is read at TE + t
      const fr = fRe[t], fi = fIm[t];
      for (let y = 0; y < n; y++) {
        const off = y * n;
        for (let x = 0; x < n; x++) {
          kRe[off + x] += w[x] * fr[off + x];
          kIm[off + x] += w[x] * fi[off + x];
        }
      }
    }
    let kMax2 = 0;
    for (let i = 0; i < n * n; i++) {
      const m = kRe[i] * kRe[i] + kIm[i] * kIm[i];
      if (m > kMax2) kMax2 = m;
    }
    this.kMax = Math.sqrt(kMax2) || 1;
    this.inverse(true);
    let m2 = 0;
    for (let i = 0; i < n * n; i++) {
      const m = this.workRe[i] * this.workRe[i] + this.workIm[i] * this.workIm[i];
      if (m > m2) m2 = m;
    }
    this.imgMax = Math.sqrt(m2) || 1;
    this.klogDirty = true;
    this.imgDirty = true;
    if (this.acquired.every((v) => v === 1)) this.keepWorkAsImage(); // the full-k transform is already in the work arrays
    else this.imgStale = true;
  }

  private keepWorkAsImage(): void {
    this.imgRe.set(this.workRe);
    this.imgIm.set(this.workIm);
    this.imgStale = false;
  }

  // One line's share of the inverse FFT: a 1D transform along x, then its ky phase along y. Same result as
  // the full inverse, in O(n^2) rather than O(n^2 log n).
  private addLine(line: number): void {
    const { n, kRe, kIm, colRe: gr, colIm: gi, imgRe, imgIm, cosT, sinT } = this;
    const off = line * n;
    for (let s = 0; s < n; s++) {
      const sign = (s + line) & 1 ? -1 : 1;
      gr[s] = sign * kRe[off + s];
      gi[s] = sign * kIm[off + s];
    }
    fft(gr, gi, true);
    const scale = 1 / n;
    for (let y = 0; y < n; y++) {
      const a = (line * y) & (n - 1), row = y * n;
      const c = cosT[a] * scale, d = sinT[a] * scale;
      for (let x = 0; x < n; x++) {
        imgRe[row + x] += gr[x] * c - gi[x] * d;
        imgIm[row + x] += gr[x] * d + gi[x] * c;
      }
    }
  }

  fillLine(line: number): void {
    if (!this.imgStale && !this.acquired[line]) this.addLine(line);
    this.acquired[line] = 1;
    this.imgDirty = true;
    if (!this.klogDirty) this.writeKlogRow(line);
  }

  fillAll(): void {
    this.acquired.fill(1);
    this.imgStale = true;
    this.imgDirty = this.klogDirty = true;
  }

  reset(): void {
    this.acquired.fill(0);
    this.imgRe.fill(0);
    this.imgIm.fill(0);
    this.imgStale = false;
    this.imgDirty = this.klogDirty = true;
  }

  /** Log magnitude in [0, 1] of k-space element i, whether acquired or not. */
  kLogAt(i: number): number {
    return Math.log1p(Math.sqrt(this.kRe[i] * this.kRe[i] + this.kIm[i] * this.kIm[i]) / this.kMax / LOG_FLOOR) / Math.log1p(1 / LOG_FLOOR);
  }

  private writeKlogRow(y: number): void {
    const off = y * this.n;
    for (let x = 0; x < this.n; x++) this.klog[off + x] = this.kLogAt(off + x);
  }

  /** n*n in [0, 1], row = ky line, unacquired lines zero. Returns an internal buffer, valid until the next call. */
  kspaceLogMagnitude(): Float32Array {
    if (this.klogDirty) {
      this.klog.fill(0);
      for (let y = 0; y < this.n; y++) if (this.acquired[y]) this.writeKlogRow(y);
      this.klogDirty = false;
    }
    return this.klog;
  }


  /** |ifft2| of the acquired lines, normalised to the maximum of the full-k image. Returns an internal buffer. */
  image(): Float32Array {
    if (this.imgStale) {
      this.inverse(false);
      this.keepWorkAsImage();
    }
    if (this.imgDirty) {
      const { img, imgRe, imgIm, imgMax } = this;
      for (let i = 0; i < img.length; i++) img[i] = Math.sqrt(imgRe[i] * imgRe[i] + imgIm[i] * imgIm[i]) / imgMax;
      this.imgDirty = false;
    }
    return this.img;
  }

  /** Mean image value over the pixels labelled with this tissue. */
  meanSignal(tissueIndex: number): number {
    const img = this.image(), labels = this.labels;
    let sum = 0;
    for (let i = 0; i < img.length; i++) if (labels[i] === tissueIndex) sum += img[i];
    return this.counts[tissueIndex] ? sum / this.counts[tissueIndex] : 0;
  }
}
