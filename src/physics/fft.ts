// Radix-2 FFT, in place, power-of-two lengths. Forward kernel exp(-2 pi i j k / N); inverse divides by N.
const twiddles = new Map<number, { cos: Float64Array; sin: Float64Array }>();

function twiddle(n: number) {
  let t = twiddles.get(n);
  if (!t) {
    t = { cos: new Float64Array(n >> 1), sin: new Float64Array(n >> 1) };
    for (let i = 0; i < n >> 1; i++) {
      t.cos[i] = Math.cos((2 * Math.PI * i) / n);
      t.sin[i] = Math.sin((2 * Math.PI * i) / n);
    }
    twiddles.set(n, t);
  }
  return t;
}

export function fft(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length;
  if (n !== im.length || n === 0 || (n & (n - 1)) !== 0) throw new Error(`fft: bad length ${n}, ${im.length}`);
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const a = re[i]; re[i] = re[j]; re[j] = a;
      const b = im[i]; im[i] = im[j]; im[j] = b;
    }
  }
  const { cos, sin } = twiddle(n);
  const sign = inverse ? 1 : -1;
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const stride = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k++) {
        const wr = cos[k * stride];
        const wi = sign * sin[k * stride];
        const p = start + k;
        const q = p + half;
        const tr = re[q] * wr - im[q] * wi;
        const ti = re[q] * wi + im[q] * wr;
        re[q] = re[p] - tr;
        im[q] = im[p] - ti;
        re[p] += tr;
        im[p] += ti;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

/** Row-major: element (x, y) is at y * nx + x. */
export function fft2(re: Float64Array, im: Float64Array, nx: number, ny: number, inverse = false): void {
  for (let y = 0; y < ny; y++) {
    fft(re.subarray(y * nx, (y + 1) * nx), im.subarray(y * nx, (y + 1) * nx), inverse);
  }
  const cr = new Float64Array(ny);
  const ci = new Float64Array(ny);
  for (let x = 0; x < nx; x++) {
    for (let y = 0; y < ny; y++) {
      cr[y] = re[y * nx + x];
      ci[y] = im[y * nx + x];
    }
    fft(cr, ci, inverse);
    for (let y = 0; y < ny; y++) {
      re[y * nx + x] = cr[y];
      im[y * nx + x] = ci[y];
    }
  }
}

export function fftshift2(a: Float64Array, nx: number, ny: number): void {
  const b = a.slice();
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      a[((y + (ny >> 1)) % ny) * nx + (x + (nx >> 1)) % nx] = b[y * nx + x];
    }
  }
}

export function fftshift1(a: Float64Array): void {
  fftshift2(a, a.length, 1);
}
