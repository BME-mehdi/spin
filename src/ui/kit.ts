// DOM controls and canvas plots for scenes. No physics here: every number arrives through a handle.
import { COLORS, type BadgeHandle, type EquationId, type PlotOpts, type PlotHandle, type UIKit } from '../contracts';
import { equationHtml } from './equations';

const SUPERSCRIPT: Record<string, string> = { '-': '⁻', '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹' };
const formatters = new Map<number, Intl.NumberFormat>();

/** The one number format in the UI: significant digits, grouped, true minus, ×10ⁿ at the extremes. */
export function fmt(x: number, digits = 3): string {
  if (!Number.isFinite(x)) return '–';
  if (x === 0) return '0';
  digits = Math.max(1, Math.min(21, Math.round(digits)));
  const abs = Math.abs(x);
  if (abs >= 1e9 || abs < 1e-4) {
    const [m, e] = x.toExponential(digits - 1).split('e');
    const pow = String(Number(e)).replace(/./g, (c) => SUPERSCRIPT[c]);
    return `${Number(m)}×10${pow}`.replace('-', '−');
  }
  let f = formatters.get(digits);
  if (!f) formatters.set(digits, (f = new Intl.NumberFormat('en-US', { maximumSignificantDigits: digits })));
  return f.format(x).replace('-', '−');
}

/** A slider's `digits` means at most that many decimals, capped at 4 significant figures, so 310 K, 1.5 T and 512.3 ms all read well. */
const sliderText = (x: number, digits?: number) => (digits === undefined ? fmt(x) : fmt(Number(x.toFixed(digits)), 4));

const EXPONENT = /×10([⁻⁰¹²³⁴⁵⁶⁷⁸⁹]+)/;
const PLAIN_DIGITS = Object.fromEntries(Object.entries(SUPERSCRIPT).map(([plain, sup]) => [sup, plain === '-' ? '−' : plain]));
const plainExponent = (sup: string) => [...sup].map((c) => PLAIN_DIGITS[c]).join('');

/** The text faces have no superscript minus, so exponents are set as real <sup>. Safe for trusted caption HTML. */
export const exponentsToHtml = (html: string) => html.replace(new RegExp(EXPONENT, 'g'), (_m, sup) => `×10<sup>${plainExponent(sup)}</sup>`);

/** DOM version of the same, for strings that may come from scenes. */
function setNumberText(target: HTMLElement, text: string) {
  const m = EXPONENT.exec(text);
  if (!m) { target.textContent = text; return; }
  const sup = document.createElement('sup');
  sup.textContent = plainExponent(m[1]);
  target.replaceChildren(text.slice(0, m.index + 3), sup, text.slice(m.index + m[0].length));
}

/** Canvas has no <sup>: axis extremes use e-notation. */
const axis = (x: number, digits = 3) => {
  const text = fmt(x, digits);
  return text.includes('×') ? x.toExponential(Math.max(0, digits - 1)).replace('e+', 'e').replace('-', '−') : text;
};

const remPx = () => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
const dprNow = () => window.devicePixelRatio || 1;
const FONT = '"Hanken Grotesk Variable", system-ui, sans-serif';
const CAPACITY = 2048;
const PANEL_GROWTH = 1.5; // matches --panel-growth in style.css, so grown panels stay sharp
const DASH = [6, 4];
const DASH_SHAPES = [[6, 4], [2, 3], [10, 3, 2, 3]];
const MAX_DRAW_RATE = 30; // Hz. Plots are read, not watched for smoothness, and redraws are not free.
const SOLID: number[] = [];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// ---------------------------------------------------------------- plot
interface Trace { xs: Float64Array; ys: Float64Array; head: number; len: number }

interface LivePlot extends PlotHandle { draw(): void; invalidate(): void }

/** Tick labels repeat, and a rolling axis would otherwise build new strings on every redraw. */
const TICK_TEXT = new Map<number, string>();
function tickText(x: number): string {
  let text = TICK_TEXT.get(x);
  if (text === undefined) {
    if (TICK_TEXT.size > 512) TICK_TEXT.clear();
    TICK_TEXT.set(x, (text = axis(x)));
  }
  return text;
}

/** Round step (1, 2 or 5 times a power of ten) giving about `count` ticks across `range`. */
function niceStep(range: number, count: number): number {
  const rough = range / Math.max(1, count);
  const power = Math.pow(10, Math.floor(Math.log10(rough)));
  const r = rough / power;
  return (r < 1.5 ? 1 : r < 3.5 ? 2 : r < 7.5 ? 5 : 10) * power;
}

function createPlot(o: PlotOpts, figure: HTMLElement, canvas: HTMLCanvasElement): LivePlot {
  const ctx = canvas.getContext('2d')!;
  const variant = o.variant ?? 'plot';
  const series = o.series;
  const traces: Trace[] = series.map(() => ({ xs: new Float64Array(CAPACITY), ys: new Float64Array(CAPACITY), head: 0, len: 0 }));
  const count = traces.length;
  const named = series.map((s) => s.label.trim().length > 0);
  const labelled = named.filter(Boolean).length > 1; // one series is named by the plot title
  // Analytic curves are told apart by dash and direct label: their shared colour was too close to the data's.
  let dashIndex = 0;
  const dashShape = series.map((s) => (s.dashed ? DASH_SHAPES[dashIndex++ % DASH_SHAPES.length] : SOLID));
  const dashes = dashShape.map((d) => d.slice());
  const labelI = new Int32Array(count);
  const labelY = new Float64Array(count);

  let dirty = true, measure = true, cssW = 0, cssH = 0, rem = 16, ratio = 1, small = 12, gutter = 0, font = '';
  let markerX: number | null = null, markerLabel = '';
  let peakValue = NaN, peakLabel = '';
  let xMin = 0, xMax = 1, yMin = 0, yMax = 1, left = 0, right = 0, top = 0, bottom = 0;

  const pointX = (t: Trace, i: number) => t.xs[(t.head + i) % t.xs.length];
  const pointY = (t: Trace, i: number) => t.ys[(t.head + i) % t.ys.length];
  const px = (x: number) => left + ((x - xMin) / (xMax - xMin)) * (right - left);
  const py = (y: number) => bottom - ((y - yMin) / (yMax - yMin)) * (bottom - top);

  function computeRanges() {
    xMin = Infinity; xMax = -Infinity;
    for (let s = 0; s < count; s++) {
      const t = traces[s];
      if (!t.len) continue;
      xMin = Math.min(xMin, pointX(t, 0));
      xMax = Math.max(xMax, pointX(t, t.len - 1));
    }
    if (o.windowX !== undefined) {
      if (xMin === Infinity) { xMin = 0; xMax = o.windowX; }
      else if (xMax - xMin > o.windowX) xMin = xMax - o.windowX;
      else xMax = xMin + o.windowX;
    } else if (xMin === Infinity) { xMin = 0; xMax = 1; }
    if (xMax === xMin) xMax = xMin + 1;

    let lo = Infinity, hi = -Infinity;
    for (let s = 0; s < count; s++) {
      const t = traces[s];
      for (let i = 0; i < t.len; i++) {
        if (pointX(t, i) < xMin) continue;
        const y = pointY(t, i);
        if (y < lo) lo = y;
        if (y > hi) hi = y;
      }
    }
    if (o.yMin !== undefined && o.yMax !== undefined) {
      yMin = o.yMin; yMax = o.yMax;
      // A range that allows negatives only spends the space when the data goes there, as Mz does after inversion.
      if (variant === 'plot' && yMin < 0) yMin = lo < 0 ? Math.max(yMin, lo - (yMax - lo) * 0.06) : 0;
      return;
    }
    if (lo === Infinity) { lo = 0; hi = 1; }
    if (lo === hi) { lo -= 1; hi += 1; }
    const margin = (hi - lo) * 0.08;
    // A spectrum is non-negative power: its floor is zero, or the peak height misreads.
    yMin = o.yMin ?? (variant === 'spectrum' ? 0 : lo - margin);
    yMax = o.yMax ?? hi + margin;
  }

  function strokeTrace(s: number) {
    const t = traces[s];
    if (t.len < 2) return;
    ctx.beginPath();
    // At most a min and a max per pixel column: canvas work tracks the width, not the data, and peaks survive.
    let first = true, lastPx = left, firstPx = left, column = NaN, lo = 0, hi = 0;
    for (let i = 0; i < t.len; i++) {
      const x = pointX(t, i);
      if (x < xMin) continue;
      const at = px(x), y = py(pointY(t, i));
      if (first) { firstPx = lastPx = at; ctx.moveTo(at, y); first = false; column = Math.floor(at); lo = hi = y; continue; }
      if (Math.floor(at) === column) { if (y < lo) lo = y; if (y > hi) hi = y; lastPx = at; continue; }
      if (lo !== hi) { ctx.lineTo(lastPx, lo); ctx.lineTo(lastPx, hi); } else ctx.lineTo(lastPx, lo);
      column = Math.floor(at); lo = hi = y; lastPx = at;
    }
    if (!first) ctx.lineTo(lastPx, lo);
    if (first) return;
    const dashed = series[s].dashed === true;
    ctx.strokeStyle = dashed ? COLORS.text : series[s].color;
    ctx.setLineDash(dashes[s]);
    if (variant === 'scope' && !dashed) {
      ctx.globalAlpha = 0.28; ctx.lineWidth = rem * 0.3; ctx.stroke();
      ctx.globalAlpha = 1; ctx.lineWidth = rem * 0.1; ctx.stroke();
    } else {
      ctx.globalAlpha = dashed ? 0.8 : 1;
      ctx.lineWidth = rem * (dashed ? 0.08 : 0.125);
      ctx.stroke();
      ctx.globalAlpha = 1;
      if (variant === 'spectrum' && s === 0) {
        const base = py(Math.max(yMin, Math.min(0, yMax)));
        ctx.lineTo(lastPx, base); ctx.lineTo(firstPx, base); ctx.closePath();
        ctx.fillStyle = series[s].color; ctx.globalAlpha = 0.22; ctx.fill(); ctx.globalAlpha = 1;
      }
    }
    ctx.setLineDash(SOLID);
  }

  function drawAxes() {
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(147,165,198,0.18)';
    ctx.beginPath();
    if (variant === 'scope') {
      for (let i = 0; i <= 10; i++) { const x = left + ((right - left) * i) / 10; ctx.moveTo(x, top); ctx.lineTo(x, bottom); }
      for (let i = 0; i <= 8; i++) { const y = top + ((bottom - top) * i) / 8; ctx.moveTo(left, y); ctx.lineTo(right, y); }
    }
    const stepY = niceStep(yMax - yMin, Math.max(2, Math.floor((bottom - top) / (small * 4.5))));
    const stepX = niceStep(xMax - xMin, Math.max(2, Math.floor((right - left) / (rem * 4.5))));
    if (variant !== 'scope') for (let k = Math.ceil(yMin / stepY); k * stepY <= yMax; k++) { const y = py(k * stepY); ctx.moveTo(left, y); ctx.lineTo(right, y); }
    ctx.stroke();
    ctx.fillStyle = COLORS.muted;
    ctx.textAlign = 'right';
    for (let k = Math.ceil(yMin / stepY); k * stepY <= yMax; k++) {
      const v = k === 0 ? 0 : k * stepY;
      ctx.fillText(tickText(v), left - small * 0.4, py(v) + small * 0.35);
    }
    ctx.textAlign = 'center';
    for (let k = Math.ceil(xMin / stepX); k * stepX <= xMax; k++) {
      const v = k === 0 ? 0 : k * stepX;
      ctx.fillText(tickText(v), px(v), bottom + small * 1.15);
    }
    ctx.fillText(o.xLabel, (left + right) / 2, cssH - small * 0.15);
    ctx.textAlign = 'left';
    if (o.yLabel) ctx.fillText(o.yLabel, left + small * 0.4, top + small * 0.8);
  }

  function drawPeak() {
    const t = traces[0];
    if (!t.len) return;
    let best = 0;
    for (let i = 1; i < t.len; i++) if (pointY(t, i) > pointY(t, best)) best = i;
    const value = pointX(t, best);
    if (value !== peakValue) { peakValue = value; peakLabel = `peak ${axis(value, 4)}`; }
    const x = px(value), y = py(pointY(t, best));
    ctx.fillStyle = COLORS.text;
    ctx.beginPath(); ctx.arc(x, y, rem * 0.2, 0, Math.PI * 2); ctx.fill();
    const toLeft = x > (left + right) / 2;
    ctx.textAlign = toLeft ? 'right' : 'left';
    ctx.fillText(peakLabel, x + (toLeft ? -rem * 0.5 : rem * 0.5), Math.max(y + small * 0.35, top + small));
  }

  function drawMarker() {
    if (markerX === null || markerX < xMin || markerX > xMax) return;
    const x = px(markerX);
    ctx.strokeStyle = COLORS.muted; ctx.lineWidth = 1;
    ctx.setLineDash(DASH);
    ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke();
    ctx.setLineDash(SOLID);
    if (!markerLabel) return;
    ctx.fillStyle = COLORS.text;
    const toLeft = x > (left + right) / 2;
    ctx.textAlign = toLeft ? 'right' : 'left';
    ctx.fillText(markerLabel, x + (toLeft ? -small * 0.4 : small * 0.4), top + small * 0.8);
  }

  /** Each line labelled at its end. Series with no name or no data get no label. */
  function drawLabels() {
    const gap = small * 1.2;
    let n = 0;
    for (let s = 0; s < count; s++) {
      if (!named[s]) continue;
      const t = traces[s];
      for (let k = t.len - 1; k >= 0; k--) {
        const y = pointY(t, k);
        if (!Number.isFinite(y)) continue;
        const at = py(y) + small * 0.35;
        let i = n++;
        for (; i > 0 && labelY[i - 1] > at; i--) { labelY[i] = labelY[i - 1]; labelI[i] = labelI[i - 1]; }
        labelY[i] = at; labelI[i] = s;
        break;
      }
    }
    // Push down to clear each other, then back up from the floor, so none overprints or leaves the plot.
    for (let k = 0; k < n; k++) labelY[k] = Math.max(labelY[k], k ? labelY[k - 1] + gap : top + small * 0.8);
    for (let k = n - 1; k >= 0; k--) labelY[k] = Math.min(labelY[k], k < n - 1 ? labelY[k + 1] - gap : bottom);
    ctx.textAlign = 'left';
    for (let k = 0; k < n; k++) {
      const s = labelI[k], y = labelY[k], swatch = series[s].dashed ? rem * 1.1 : rem * 0.5;
      ctx.fillStyle = COLORS.text;
      ctx.fillText(series[s].label, right + rem * 0.25 + swatch + rem * 0.2, y);
      ctx.strokeStyle = series[s].dashed ? COLORS.text : series[s].color;
      ctx.lineWidth = rem * 0.125;
      ctx.setLineDash(dashes[s]);
      ctx.beginPath(); ctx.moveTo(right + rem * 0.25, y - small * 0.35); ctx.lineTo(right + rem * 0.25 + swatch, y - small * 0.35); ctx.stroke();
      ctx.setLineDash(SOLID);
    }
  }

  function draw() {
    if (measure) {
      measure = false;
      const w = canvas.clientWidth, h = canvas.clientHeight, dpr = dprNow();
      if (!w || !h) { measure = true; return; }
      if (w !== cssW || h !== cssH || dpr !== ratio) {
        cssW = w; cssH = h; ratio = dpr; rem = remPx(); small = rem * 0.75; font = `${small}px ${FONT}`;
        canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
        dirty = true;
        ctx.font = font;
        gutter = 0;
        if (labelled) {
          for (let s = 0; s < count; s++) if (named[s]) gutter = Math.max(gutter, ctx.measureText(series[s].label).width + (series[s].dashed ? rem * 1.1 : rem * 0.5));
          gutter = Math.min(gutter + rem * 0.6, w * 0.4);
        } else gutter = rem * 0.25;
        const unit = rem / 16;
        for (let s = 0; s < count; s++) for (let i = 0; i < dashes[s].length; i++) dashes[s][i] = dashShape[s][i] * unit;
      }
    }
    if (!dirty) return;
    dirty = false;

    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    ctx.font = font;
    ctx.textBaseline = 'alphabetic';
    left = rem * 2.75; top = small * 0.7; right = cssW - gutter; bottom = cssH - small * 2.6;
    if (right <= left || bottom <= top) return;

    computeRanges();
    drawAxes();
    ctx.save();
    ctx.beginPath(); ctx.rect(left, top, right - left, bottom - top); ctx.clip();
    ctx.lineJoin = 'round';
    for (let s = count - 1; s >= 0; s--) strokeTrace(s);
    ctx.restore();
    if (variant === 'spectrum') drawPeak();
    drawMarker();
    if (labelled) drawLabels();
  }

  // Show values: an on-demand table, so the plot's data is available without sight of the canvas.
  const details = el('details', 'plot-values');
  const table = el('table');
  details.append(el('summary', undefined, 'Show values'), table);
  figure.append(details);
  details.addEventListener('toggle', () => {
    if (!details.open) return;
    computeRanges();
    const head = el('tr');
    head.append(el('th', undefined, o.xLabel));
    series.forEach((s, i) => { if (named[i]) head.append(el('th', undefined, s.label)); });
    const rows = [head];
    const ROWS = 8;
    for (let r = 0; r <= ROWS; r++) {
      const x = xMin + ((xMax - xMin) * r) / ROWS;
      const row = el('tr');
      row.append(el('td', undefined, fmt(x)));
      let any = false;
      traces.forEach((t, s) => {
        if (!named[s]) return;
        let best = -1, gap = Infinity;
        for (let i = 0; i < t.len; i++) { const d = Math.abs(pointX(t, i) - x); if (d < gap) { gap = d; best = i; } }
        if (best >= 0) any = true;
        row.append(el('td', undefined, best >= 0 ? fmt(pointY(t, best)) : '–'));
      });
      if (any) rows.push(row);
    }
    const caption = el('caption', undefined, rows.length > 1 ? `${o.title}: values when opened` : `${o.title}: no data yet`);
    table.replaceChildren(caption, ...rows);
  });

  return {
    draw,
    invalidate() { measure = true; dirty = true; },
    push(x, ys) {
      for (let s = 0; s < count; s++) {
        const t = traces[s], cap = t.xs.length;
        const i = (t.head + t.len) % cap;
        t.xs[i] = x; t.ys[i] = ys[s] ?? NaN;
        if (t.len < cap) t.len++; else t.head = (t.head + 1) % cap;
      }
      dirty = true;
    },
    setData(s, xs, ys) {
      const t = traces[s], n = Math.min(xs.length, ys.length);
      if (t.xs.length < n) { t.xs = new Float64Array(n); t.ys = new Float64Array(n); }
      for (let i = 0; i < n; i++) { t.xs[i] = xs[i]; t.ys[i] = ys[i]; }
      t.head = 0; t.len = n;
      dirty = true;
    },
    marker(x, label) { markerX = x; markerLabel = label ?? ''; dirty = true; },
    clear() { for (let s = 0; s < count; s++) { traces[s].head = 0; traces[s].len = 0; } peakValue = NaN; dirty = true; },
  };
}

// ---------------------------------------------------------------- kit
export interface KitHosts {
  plots: HTMLElement; readouts: HTMLElement; controls: HTMLElement;
  badges: HTMLElement; equations: HTMLElement; announcer: HTMLElement;
  /** Web Animation on the app's clock, so capture mode stays deterministic. Honours reduced motion itself. */
  animate(target: Element, frames: Keyframe[], ms: number): void;
  reducedMotion: boolean;
}

export interface AppKit extends UIKit {
  /** Draw plots with new data, at most MAX_DRAW_RATE times per second of `dt`. `force` ignores the limit. */
  flush(dt: number, force?: boolean): void;
  /** Flash every equation on show: a control moved, so the terms it feeds changed. */
  pulseShown(): void;
  /** Refit equations to the column after a layout change. */
  fitEquations(): void;
  /** Show exactly these equations, pulsing any that were not already up. */
  showEquations(ids: readonly EquationId[]): void;
}

export function createUIKit(h: KitHosts): AppKit {
  let plots: LivePlot[] = [];
  let sinceDraw = Infinity;
  const observer = new ResizeObserver(() => { for (const p of plots) p.invalidate(); });
  let shown: readonly EquationId[] = [];

  function pulseEquation(id: EquationId) {
    const target = h.equations.querySelector(`[data-eq="${id}"] .equation-math`);
    if (!target) return;
    for (const term of target.querySelectorAll('.eq-term')) {
      h.animate(term, [{ filter: 'brightness(1)' }, { filter: 'brightness(2.2)', offset: 0.3 }, { filter: 'brightness(1)' }], 900);
    }
    const lit = h.reducedMotion ? 'none' : 'scale(1.05)';
    h.animate(target, [
      { color: COLORS.text, filter: 'brightness(1)', transform: 'none' },
      { color: '#ffffff', filter: 'brightness(1.4)', transform: lit, offset: 0.3 },
      { color: COLORS.text, filter: 'brightness(1)', transform: 'none' },
    ], 900);
  }

  /** Measures the rendered maths itself: scrollWidth also counts KaTeX's hidden MathML. */
  function fitEquations() {
    const range = document.createRange();
    for (const math of h.equations.querySelectorAll<HTMLElement>('.equation-math')) {
      const html = math.querySelector('.katex-html');
      if (!html) continue;
      math.style.fontSize = '';
      range.selectNodeContents(html);
      const width = range.getBoundingClientRect().width, room = math.clientWidth;
      if (room > 0 && width > room) math.style.fontSize = `${Math.max(0.5, (room / width) * 0.98)}em`;
    }
  }

  return {
    slider(o) {
      const box = el('div', 'control slider');
      const label = el('label', undefined, o.label);
      const inputId = `spin-${o.id}`;
      label.htmlFor = inputId;
      const output = el('span', 'slider-value'); // not <output>: that is a live region, and dragging would flood a screen reader
      const input = el('input');
      input.type = 'range'; input.id = inputId;
      const LOG_STEPS = 1000;
      const toInput = (v: number) => o.log
        ? (LOG_STEPS * Math.log(v / o.min)) / Math.log(o.max / o.min)
        : v;
      const fromInput = (n: number) => o.log
        ? o.min * Math.pow(o.max / o.min, n / LOG_STEPS)
        : n;
      input.min = o.log ? '0' : String(o.min);
      input.max = o.log ? String(LOG_STEPS) : String(o.max);
      input.step = o.log ? '1' : String(o.step ?? (o.max - o.min) / 200);
      let value = o.value;
      const paint = () => {
        const text = `${sliderText(value, o.digits)}${o.unit ? ` ${o.unit}` : ''}`;
        setNumberText(output, text);
        input.setAttribute('aria-valuetext', text);
        const min = Number(input.min), max = Number(input.max);
        input.style.setProperty('--fill', `${(100 * (Number(input.value) - min)) / (max - min)}%`);
      };
      input.value = String(toInput(value));
      paint();
      input.addEventListener('input', () => {
        value = fromInput(Number(input.value));
        paint();
        o.onInput(value);
      });
      box.append(label, output, input);
      h.controls.append(box);
      return {
        set(v) { value = v; input.value = String(toInput(v)); paint(); },
        get: () => value,
      };
    },

    toggle(o) {
      const label = el('label', 'control toggle');
      const input = el('input');
      input.type = 'checkbox'; input.id = `spin-${o.id}`; input.checked = o.value;
      input.addEventListener('change', () => o.onChange(input.checked));
      label.append(input, el('span', undefined, o.label));
      h.controls.append(label);
      return { set(v) { input.checked = v; }, get: () => input.checked };
    },

    button(o) {
      const b = el('button', o.primary ? 'btn primary' : 'btn', o.label);
      b.type = 'button'; b.id = `spin-${o.id}`;
      b.addEventListener('click', o.onClick);
      let row = h.controls.lastElementChild;
      if (!row?.classList.contains('button-row')) { row = el('div', 'button-row'); h.controls.append(row); }
      row.append(b);
      return { setDisabled(d) { b.disabled = d; } };
    },

    readout(o) {
      // A dl pairs each label with its value. Not <output> or live: these change many times a second.
      const box = el('div', 'readout');
      const value = el('dd');
      if (o.color) value.style.color = o.color;
      box.append(el('dt', 'readout-label', o.label), value);
      h.readouts.append(box);
      let last = '';
      return {
        set(v) {
          const text = `${typeof v === 'number' ? fmt(v, o.digits ?? 3) : v}${o.unit ? ` ${o.unit}` : ''}`;
          if (text !== last) setNumberText(value, last = text);
        },
      };
    },

    plot(o) {
      const figure = el('figure', `plot plot-${o.variant ?? 'plot'}`);
      const canvas = el('canvas');
      canvas.id = `spin-${o.id}`;
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', o.alt);
      canvas.style.setProperty('--plot-height', String((o.height ?? 120) / 16));
      figure.append(el('figcaption', undefined, o.title), canvas);
      h.plots.append(figure);
      const plot = createPlot(o, figure, canvas);
      plots.push(plot);
      observer.observe(canvas);
      return plot;
    },

    canvasPanel(o) {
      const figure = el('figure', 'plot plot-panel');
      const canvas = el('canvas');
      canvas.id = `spin-${o.id}`;
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', o.alt);
      // Width and height are nominal: the panel scales with the type, and the context keeps nominal coordinates.
      canvas.style.setProperty('--panel-width', String(o.width / 16));
      canvas.style.aspectRatio = `${o.width} / ${o.height}`;
      const scale = PANEL_GROWTH * (remPx() / 16) * dprNow();
      canvas.width = Math.round(o.width * scale);
      canvas.height = Math.round(o.height * scale);
      const ctx = canvas.getContext('2d')!;
      ctx.scale(scale, scale);
      // ponytail: a scene that measures its panel must get the coordinates it draws in, not the scaled layout size.
      // zeeman.ts reads clientWidth; drop this if every scene uses the width and height it passed in.
      Object.defineProperty(canvas, 'clientWidth', { value: o.width });
      Object.defineProperty(canvas, 'clientHeight', { value: o.height });
      figure.append(el('figcaption', undefined, o.title), canvas);
      h.plots.append(figure);
      return { canvas, ctx, setAlt(text) { canvas.setAttribute('aria-label', text); } };
    },

    badge(o): BadgeHandle {
      const b = el('p', 'badge', o.text);
      b.id = `spin-${o.id}`;
      b.hidden = o.visible === false;
      h.badges.append(b);
      return { show(v) { b.hidden = !v; }, setText(t) { b.textContent = t; } };
    },

    pulseEquation,
    announce(text) { h.announcer.textContent = text; },

    clearScene() {
      for (const host of [h.plots, h.readouts, h.controls, h.badges]) host.replaceChildren();
      plots = [];
      observer.disconnect();
    },

    flush(dt, force = false) {
      sinceDraw += dt;
      if (!force && sinceDraw < 1 / MAX_DRAW_RATE) return;
      sinceDraw = 0;
      for (let i = 0; i < plots.length; i++) plots[i].draw();
    },

    pulseShown() { for (const id of shown) pulseEquation(id); },
    fitEquations,

    showEquations(ids) {
      const before = shown;
      shown = ids;
      h.equations.replaceChildren(...ids.map((id) => {
        const box = el('div', 'equation');
        box.dataset.eq = id;
        const math = el('div', 'equation-math');
        const { name, deck, html } = equationHtml(id);
        math.innerHTML = html; // our own catalogue, rendered by KaTeX
        const heading = el('p', 'equation-name', name);
        if (deck) heading.append(el('span', 'equation-tag', deck));
        box.append(heading, math);
        return box;
      }));
      fitEquations();
      for (const id of ids) if (!before.includes(id)) pulseEquation(id);
    },
  };
}
