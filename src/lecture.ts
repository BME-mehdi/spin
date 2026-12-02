// The lecture: the companion deck's slides plus live SPIN slides. One SPIN iframe serves every live slide,
// so there is one WebGL context, and it is frozen whenever it is out of sight.
import '@fontsource-variable/hanken-grotesk';
import 'katex/dist/katex.min.css';
import './lecture.css';
import renderMathInElement from 'katex/contrib/auto-render';
import { equationHtml } from './ui/equations';
import { GAMMA, larmorMHz } from './physics/constants';
import type { EquationId } from './contracts';

interface Spin {
  goto(id: string, beat?: number): void;
  next(): void; prev(): void;
  readonly beat: number;
  setFrozen(v: boolean): void;
}

const stage = document.getElementById('stage') as HTMLElement;
const sim = document.getElementById('sim') as HTMLIFrameElement;
const slides = [...document.querySelectorAll<HTMLElement>('.slide')];
const N = slides.length;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
let i = 0;

// ---------------------------------------------------------------- content
renderMathInElement(document.body, {
  delimiters: [{ left: '\\[', right: '\\]', display: true }, { left: '\\(', right: '\\)', display: false }],
  throwOnError: false,
});
for (const el of document.querySelectorAll<HTMLElement>('[data-eq]')) el.innerHTML = equationHtml(el.dataset.eq as EquationId).html;
// Numbers come from the engine, as everywhere else in SPIN.
for (const el of document.querySelectorAll<HTMLElement>('[data-larmor]')) el.textContent = larmorMHz(Number(el.dataset.larmor)).toPrecision(4);
for (const el of document.querySelectorAll<HTMLElement>('[data-gammabar]')) el.textContent = (GAMMA / (2 * Math.PI) / 1e6).toFixed(2);
slides.forEach((s, k) => { const p = s.querySelector('.pg'); if (p) p.textContent = `${k + 1} / ${N}`; });
// Title image: a free induction decay, e^(−t/T2*) cos ωt, 24 cycles shown before it fades into the floor.
document.querySelector('#fid path')?.setAttribute('d', Array.from({ length: 1201 }, (_, k) => {
  const t = k / 1200;
  return `${k ? 'L' : 'M'}${(t * 1280).toFixed(1)} ${(100 - 92 * Math.exp(-t * 4.5) * Math.cos(2 * Math.PI * 24 * t)).toFixed(1)}`;
}).join(''));

// Orbitals: |Psi_{n,l,0}|^2 from Eq. 25 on the x-z plane through the nucleus, in units of a0.
// Psi ~ e^(-rho/2) rho^l L_{n-l-1}^{2l+1}(rho) P_l(cos theta), with rho = 2r / (n a0). Normalisation drops out: each image scales to its own peak.
function laguerre(k: number, a: number, x: number) {
  let p0 = 1, p1 = 1 + a - x;
  if (k === 0) return p0;
  for (let j = 1; j < k; j++) [p0, p1] = [p1, ((2 * j + 1 + a - x) * p1 - (j + a) * p0) / (j + 1)];
  return p1;
}
function legendre(l: number, x: number) {
  let p0 = 1, p1 = x;
  if (l === 0) return p0;
  for (let j = 1; j < l; j++) [p0, p1] = [p1, ((2 * j + 1) * x * p1 - j * p0) / (j + 1)];
  return p1;
}
const ink = [[8, 18, 38], [127, 155, 214], [232, 238, 250]]; // bg, field, text: dark through steel blue to white
for (const cv of document.querySelectorAll<HTMLCanvasElement>('canvas[data-orbital]')) {
  const [n, l] = cv.dataset.orbital!.split(',').map(Number);
  const W = cv.width, half = 2.2 * n * n + 3; // field of view in a0, sized to hold the outermost lobe
  const dens = new Float64Array(W * W);
  let peak = 0;
  for (let py = 0; py < W; py++) for (let px = 0; px < W; px++) {
    const x = ((px + 0.5) / W * 2 - 1) * half, z = (1 - (py + 0.5) / W * 2) * half;
    const r = Math.hypot(x, z), rho = 2 * r / n;
    const psi = Math.exp(-rho / 2) * rho ** l * laguerre(n - l - 1, 2 * l + 1, rho) * legendre(l, r ? z / r : 1);
    peak = Math.max(peak, dens[py * W + px] = psi * psi);
  }
  const ctx = cv.getContext('2d')!, img = ctx.createImageData(W, W);
  dens.forEach((d, k) => {
    const v = Math.sqrt(d / peak), [a, b, t] = v < 0.5 ? [ink[0], ink[1], v * 2] : [ink[1], ink[2], v * 2 - 1];
    for (let c = 0; c < 3; c++) img.data[4 * k + c] = a[c] + (b[c] - a[c]) * t;
    img.data[4 * k + 3] = 255;
  });
  ctx.putImageData(img, 0, 0);
}

// ---------------------------------------------------------------- live simulation
const spin = (): Spin | undefined => (sim.contentWindow as (Window & { __spin?: Spin }) | null)?.__spin;
const beats = (s: HTMLElement) => (s.dataset.beats ?? '0-0').split('-').map(Number) as [number, number];

sim.src = '/?lecture=1';
sim.addEventListener('load', function ready() {
  // startApp is async (fonts first), so wait for its API before driving it.
  if (!spin()) { setTimeout(ready, 100); return; }
  syncLive(false);
});

function syncLive(fromEnd: boolean) {
  const s = slides[i];
  const live = s.classList.contains('live');
  sim.classList.toggle('on', live);
  const api = spin();
  if (!api) return;
  if (!live) { api.setFrozen(true); return; }
  const [first, last] = beats(s);
  api.goto(s.dataset.scene!, fromEnd ? last : first);
  api.setFrozen(reducedMotion);
}

// ---------------------------------------------------------------- navigation
function fit() {
  const scale = Math.min(innerWidth / 1280, innerHeight / 720) * 0.96;
  stage.style.transform = `scale(${scale})`;
}

function show(n: number, fromEnd = false) {
  i = Math.max(0, Math.min(N - 1, n));
  slides.forEach((s, k) => s.classList.toggle('active', k === i));
  (document.getElementById('progress') as HTMLElement).style.width = `${((i + 1) / N) * 100}%`;
  history.replaceState(null, '', `#${i + 1}`);
  syncLive(fromEnd);
}

/** On a live slide the keys step the simulation's beats first, then move on, so one clicker drives both. */
function step(dir: 1 | -1) {
  const s = slides[i], api = spin();
  if (s.classList.contains('live') && api) {
    const [first, last] = beats(s);
    if (dir > 0 && api.beat < last) { api.next(); return; }
    if (dir < 0 && api.beat > first) { api.prev(); return; }
  }
  show(i + dir, dir < 0);
}

function onKey(key: string): boolean {
  if (['ArrowRight', 'PageDown', ' ', 'Enter'].includes(key)) step(1);
  else if (['ArrowLeft', 'PageUp', 'Backspace'].includes(key)) step(-1);
  else if (key === 'Home') show(0);
  else if (key === 'End') show(N - 1);
  else return false;
  return true;
}

addEventListener('keydown', (e) => {
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  if ((e.target as HTMLElement).closest('input, select, textarea')) return;
  if (onKey(e.key)) e.preventDefault();
});
// Nav keys pressed while focus is inside the simulation arrive from it as messages.
addEventListener('message', (e) => {
  if (e.origin === location.origin && typeof e.data?.spinKey === 'string') onKey(e.data.spinKey);
});
(document.getElementById('next') as HTMLElement).onclick = () => step(1);
(document.getElementById('prev') as HTMLElement).onclick = () => step(-1);
let x0: number | null = null;
addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
addEventListener('touchend', (e) => {
  if (x0 === null || slides[i].classList.contains('live')) { x0 = null; return; } // swipes belong to the simulation there
  const d = e.changedTouches[0].clientX - x0;
  if (Math.abs(d) > 50) step(d < 0 ? 1 : -1);
  x0 = null;
});
addEventListener('resize', fit);
fit();
show((parseInt(location.hash.slice(1)) || 1) - 1);
