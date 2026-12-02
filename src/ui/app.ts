// App shell: routes between beats, runs the clocks, wires the keyboard. Scenes do the physics.
import { COLORS, FIXED_DT, SCENE_ORDER, type Scene, type SceneId, type Stage } from '../contracts';
import { createStage } from '../render/stage';
import { SCENES } from '../scenes/index';
import { createUIKit, exponentsToHtml } from './kit';
import { STORY } from './story';

const FADE_MS = 500;
const CAPTION_FADE_MS = 300;
const CAPTION_REFRESH_STEPS = Math.round(0.25 / FIXED_DT);
const MAX_STEPS_PER_FRAME = 8;
const FPS_FRAMES = 120;
const STEP_SECONDS = 0.1;
const CAPTION_SETTLE_REFRESHES = 4; // unchanged for about a second before a screen reader hears it
const MAX_CAPTION_ANNOUNCEMENTS = 2; // the beat's text, then at most once more when a measurement arrives
const KEYS_STORAGE = 'spin-single-key-shortcuts';
const LECTURE_KEYS = new Set(['ArrowRight', 'ArrowLeft', 'PageDown', 'PageUp', 'Home', 'End']);

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function blockingMessage(text: string) {
  const box = byId('fatal');
  box.textContent = text;
  box.hidden = false;
  byId('ui').hidden = true;
  byId('stage').hidden = true;
}

function hasWebGL2() {
  try { return !!document.createElement('canvas').getContext('webgl2'); } catch { return false; }
}

export async function startApp(canvas: HTMLCanvasElement) {
  const root = document.documentElement;
  for (const [name, value] of Object.entries(COLORS)) root.style.setProperty(`--${name}`, value);

  const NO_WEBGL = 'SPIN draws its scenes with WebGL 2, which is off or unavailable here. Turn on hardware acceleration in your browser settings, or open this page in a current version of Chrome, Firefox, Edge or Safari.';
  if (!hasWebGL2()) return blockingMessage(NO_WEBGL);

  const params = new URLSearchParams(location.search);
  const capture = params.get('capture') === '1';
  // Embedded in lecture.html: the lecture owns navigation, so SPIN hides its own and hands nav keys up.
  const lecture = params.get('lecture') === '1' && window.parent !== window;
  if (lecture) root.setAttribute('data-lecture', '');
  const reducedMotion = !capture && matchMedia('(prefers-reduced-motion: reduce)').matches;
  root.classList.toggle('capture', capture);

  let stage: Stage;
  try { stage = createStage(canvas); }
  catch (e) { console.error(e); return blockingMessage(NO_WEBGL); }

  const errorBox = byId('error');
  let failed = false;
  const fail = (where: string, e: unknown) => {
    failed = true;
    console.error(`SPIN: ${where}`, e);
    errorBox.textContent = `This scene stopped because of an error in ${where}: ${e instanceof Error ? e.message : String(e)}. Choose another step, or reload the page.`;
    errorBox.hidden = false;
  };
  const report = (ev: { message?: string; reason?: unknown; error?: unknown }) => {
    if (ev.message?.includes('ResizeObserver')) return; // browser notice, not a failure
    fail('a control or background task', ev.error ?? ev.reason ?? ev.message);
  };
  addEventListener('error', report);
  addEventListener('unhandledrejection', report);

  // All one-shot animation runs through here. In capture mode the app steps it by hand.
  const manual: { anim: Animation; ms: number }[] = [];
  const animate = (target: Element, frames: Keyframe[], ms: number) => {
    const anim = target.animate(frames, { duration: ms, easing: 'ease-out' });
    if (capture) { anim.pause(); manual.push({ anim, ms }); }
  };
  const fadeIn = (target: Element, ms: number) => {
    if (!reducedMotion) animate(target, [{ opacity: 0 }, { opacity: 1 }], ms);
  };
  const tickAnimations = (ms: number) => {
    for (let i = manual.length - 1; i >= 0; i--) {
      const m = manual[i];
      const next = Number(m.anim.currentTime ?? 0) + ms;
      if (next >= m.ms) { m.anim.cancel(); manual.splice(i, 1); }
      else m.anim.currentTime = next;
    }
  };

  const uiRoot = byId('ui');
  const captionEl = byId('caption');
  const captionLive = byId('caption-live');
  const ui = createUIKit({
    plots: byId('plots'), readouts: byId('readouts'), controls: byId('scene-controls'),
    badges: byId('badges'), equations: byId('equations'), announcer: byId('announcer'),
    animate, reducedMotion,
  });

  // ---------------------------------------------------------------- pause and presentation
  let present = params.get('present') === '1';
  let playing = present; // the story moving on by itself
  let finished = false;
  let beatTime = 0;
  // Frozen stops physics and drawing in every mode. With reduced motion the page starts here, and says so.
  let frozen = reducedMotion;
  let redraw = true;

  const motionBtn = byId<HTMLButtonElement>('btn-motion');
  const stepBtn = byId<HTMLButtonElement>('btn-step');
  const presentBtn = byId<HTMLButtonElement>('btn-present');
  const motionNote = byId('motion-note');

  /** A control can vanish while it holds focus. Move focus to the Pause control rather than dropping it on the page. */
  function keepFocus(change: () => void) {
    const had = document.activeElement as HTMLElement | null;
    change();
    if (!had || had === document.body) return;
    const lost = !had.isConnected || (had as HTMLButtonElement).disabled || !had.checkVisibility();
    if (lost) motionBtn.focus({ preventScroll: true });
  }

  function syncPresentation() {
    const onHold = present && !playing && !finished;
    ctx.presenting = present || capture;
    root.toggleAttribute('data-present', present);
    root.toggleAttribute('data-hide-controls', present && ((playing && !frozen) || capture));
    motionBtn.textContent = frozen || onHold ? 'Resume' : 'Pause';
    stepBtn.hidden = !frozen;
    motionNote.hidden = !(frozen && reducedMotion);
    presentBtn.textContent = present ? 'Exit presentation' : 'Present';
    presentBtn.setAttribute('aria-pressed', String(present));
  }
  function pausePresentation() {
    if (present && playing) { playing = false; syncPresentation(); }
  }
  function setPresent(on: boolean) {
    keepFocus(() => {
      present = on;
      playing = on;
      finished = false;
      beatTime = 0;
      syncPresentation();
    });
  }
  function toggleMotion() {
    keepFocus(() => {
      if (present && !playing && !finished && !frozen) playing = true; // story on hold, physics running
      else {
        frozen = !frozen;
        if (!frozen && present && !finished) playing = true;
      }
      redraw = true;
      syncPresentation();
    });
  }

  // ---------------------------------------------------------------- scene and beat routing
  let scene: Scene | undefined;
  let sceneId: SceneId = SCENE_ORDER[0];
  let beat = 0;
  let stepCount = 0;
  const ctx = { stage, ui, presenting: present || capture, reducedMotion };

  const storyOf = (id: SceneId) => STORY.find((s) => s.id === id)!;

  const railButtons = new Map<SceneId, HTMLButtonElement>();
  const stepsEl = byId('steps');
  STORY.forEach((s, i) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'step';
    const number = document.createElement('span');
    number.className = 'step-number';
    number.textContent = String(i + 1);
    const title = document.createElement('span');
    title.className = 'step-title';
    title.textContent = s.title;
    const ticks = document.createElement('span');
    ticks.className = 'step-ticks';
    ticks.setAttribute('aria-hidden', 'true');
    s.beats.forEach(() => ticks.append(document.createElement('i')));
    button.append(number, title, ticks);
    button.addEventListener('click', () => { pausePresentation(); goto(s.id, 0); });
    railButtons.set(s.id, button);
    const li = document.createElement('li');
    li.append(button);
    stepsEl.append(li);
  });

  function syncRail() {
    const current = SCENE_ORDER.indexOf(sceneId);
    STORY.forEach((s, i) => {
      const button = railButtons.get(s.id)!;
      const isCurrent = i === current;
      if (isCurrent) button.setAttribute('aria-current', 'step');
      else button.removeAttribute('aria-current');
      button.setAttribute('aria-label', isCurrent
        ? `Step ${i + 1}, ${s.title}, beat ${beat + 1} of ${s.beats.length}`
        : `Step ${i + 1}, ${s.title}`);
      [...button.querySelector('.step-ticks')!.children].forEach((tick, b) => {
        tick.className = i < current || (isCurrent && b <= beat) ? 'on' : '';
      });
    });
    byId<HTMLButtonElement>('btn-prev').disabled = current === 0 && beat === 0;
    byId<HTMLButtonElement>('btn-next').disabled = current === SCENE_ORDER.length - 1 && beat === storyOf(sceneId).beats.length - 1;
  }

  let stableRefreshes = 0, announcements = 0, lastAnnounced = '';
  function announceCaption() {
    const text = captionEl.textContent ?? '';
    if (text === lastAnnounced || announcements >= MAX_CAPTION_ANNOUNCEMENTS) return;
    lastAnnounced = text;
    announcements++;
    captionLive.textContent = text;
  }

  function refreshCaption() {
    if (!scene) return;
    try {
      const html = storyOf(sceneId).beats[beat].caption(scene.readouts());
      if (captionEl.dataset.html !== html) {
        captionEl.dataset.html = html;
        captionEl.innerHTML = exponentsToHtml(html); // trusted: our own story.ts
        stableRefreshes = 0;
      } else if (++stableRefreshes === CAPTION_SETTLE_REFRESHES) announceCaption();
    } catch (e) { fail('this caption', e); }
  }

  // The free-play note says its piece once: invisible at the first touch, out of the layout at the first change of scene.
  const freePlayNote = byId('free-play');

  function enterScene(id: SceneId) {
    if (scene && id !== sceneId) freePlayNote.hidden = true;
    if (scene) {
      try { stage.clear(); scene.exit(); } catch (e) { console.error('SPIN: scene exit', e); }
    }
    ui.clearScene();
    ui.showEquations([]);
    errorBox.hidden = true;
    failed = false;
    sceneId = id;
    const story = storyOf(id);
    canvas.setAttribute('aria-label', story.alt);
    byId('scene-heading').textContent = story.title;
    document.title = `${story.title}: SPIN`;
    try {
      scene = SCENES[id]();
      scene.enter(ctx);
    } catch (e) { fail(`the ${story.title.toLowerCase()} scene`, e); }
    fadeIn(canvas, FADE_MS);
    fadeIn(uiRoot, FADE_MS);
  }

  function runBeat(n: number) {
    const story = storyOf(sceneId);
    beat = Math.max(0, Math.min(story.beats.length - 1, n));
    beatTime = 0;
    finished = false;
    const b = story.beats[beat];
    if (scene && !failed) {
      try { b.run?.(scene); } catch (e) { fail(`the ${story.title.toLowerCase()} story`, e); }
    }
    ui.showEquations(b.equations ?? []);
    stableRefreshes = 0; announcements = 0; lastAnnounced = '';
    refreshCaption();
    if (frozen) announceCaption(); // no clock running to let it settle
    redraw = true;
    fadeIn(captionEl, CAPTION_FADE_MS);
    syncRail();
    const url = new URLSearchParams(location.search);
    url.set('scene', sceneId);
    url.set('beat', String(beat));
    history.replaceState(null, '', `?${url}`);
  }

  function goto(id: SceneId, n = 0) {
    if (!SCENE_ORDER.includes(id)) throw new Error(`Unknown scene "${id}"`);
    keepFocus(() => {
      if (id !== sceneId || !scene) enterScene(id);
      runBeat(n);
    });
  }

  function next() {
    const i = SCENE_ORDER.indexOf(sceneId);
    if (beat < storyOf(sceneId).beats.length - 1) runBeat(beat + 1);
    else if (i < SCENE_ORDER.length - 1) goto(SCENE_ORDER[i + 1], 0);
    else return false;
    return true;
  }

  function prev() {
    const i = SCENE_ORDER.indexOf(sceneId);
    if (beat > 0) runBeat(beat - 1);
    else if (i > 0) goto(SCENE_ORDER[i - 1], storyOf(SCENE_ORDER[i - 1]).beats.length - 1);
  }

  /** Rebuild the scene so sliders and physics both return to the story's state. */
  function resetBeat() {
    enterScene(sceneId);
    runBeat(beat);
  }

  // ---------------------------------------------------------------- clocks
  /** One fixed step of everything that lives in simulated time. */
  function step() {
    if (scene && !failed) {
      try { scene.fixedStep(FIXED_DT); } catch (e) { fail('its physics step', e); }
    }
    if (++stepCount % CAPTION_REFRESH_STEPS === 0) refreshCaption();
    if (present && playing) {
      beatTime += FIXED_DT;
      if (beatTime >= storyOf(sceneId).beats[beat].hold && !next()) {
        playing = false;
        finished = true;
        syncPresentation();
      }
    }
  }

  function draw(alpha: number, wallDt: number, forcePlots = false) {
    if (scene && !failed) {
      try { scene.frame(alpha, wallDt); } catch (e) { fail('its drawing step', e); }
    }
    try { stage.render(wallDt); } catch (e) { fail('the renderer', e); }
    ui.flush(wallDt, forcePlots);
  }

  const fpsSamples = new Float32Array(FPS_FRAMES);
  let fpsIndex = 0, fpsCount = 0, fpsSum = 0;
  function sampleFps(dt: number) {
    fpsSum += dt - fpsSamples[fpsIndex];
    fpsSamples[fpsIndex] = dt;
    fpsIndex = (fpsIndex + 1) % FPS_FRAMES;
    fpsCount = Math.min(fpsCount + 1, FPS_FRAMES);
  }

  let accumulator = 0;
  function advance(seconds: number) {
    accumulator += seconds;
    // The epsilon keeps a run of 1/60 s frames from losing a step to rounding.
    while (accumulator >= FIXED_DT - 1e-9) { step(); accumulator -= FIXED_DT; }
    accumulator = Math.max(0, accumulator);
    tickAnimations(seconds * 1000);
    draw(accumulator / FIXED_DT, seconds);
    refreshCaption(); // scenes may publish readouts while drawing
  }

  let lastTime = 0;
  function loop(now: number) {
    requestAnimationFrame(loop);
    const raw = lastTime ? (now - lastTime) / 1000 : FIXED_DT;
    lastTime = now;
    sampleFps(raw);
    if (frozen) {
      // No draw calls at all unless something changed, so paused frames are identical.
      if (redraw) { redraw = false; draw(accumulator / FIXED_DT, 0, true); }
      return;
    }
    const dt = Math.min(raw, 0.1);
    accumulator += dt;
    let steps = 0;
    while (accumulator >= FIXED_DT && steps < MAX_STEPS_PER_FRAME) { step(); accumulator -= FIXED_DT; steps++; }
    if (accumulator >= FIXED_DT) accumulator = 0; // fell behind: drop time rather than spiral
    draw(accumulator / FIXED_DT, dt);
  }

  // ---------------------------------------------------------------- resize
  function resize() {
    const ratio = capture ? devicePixelRatio : Math.min(devicePixelRatio, 2);
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (w && h) stage.resize(w, h, ratio);
    ui.fitEquations();
    redraw = true;
  }
  new ResizeObserver(resize).observe(canvas);
  // Portrait pins the rail over the scrolling column, which must keep that much room free at its end.
  const railEl = byId('rail');
  const syncRailHeight = () => root.style.setProperty('--rail-h', `${railEl.offsetHeight}px`);
  new ResizeObserver(syncRailHeight).observe(railEl);

  // ---------------------------------------------------------------- controls and keyboard
  byId('btn-prev').addEventListener('click', () => keepFocus(prev));
  byId('btn-next').addEventListener('click', () => keepFocus(() => { next(); }));
  byId('btn-reset').addEventListener('click', resetBeat);
  presentBtn.addEventListener('click', () => setPresent(!present));
  motionBtn.addEventListener('click', toggleMotion);
  stepBtn.addEventListener('click', () => advance(STEP_SECONDS));

  // Running presentation hides the scene controls, so a press anywhere in that column counts as touching one.
  // Pausing brings the controls back. None of this may reflow what is under the pointer before the click lands.
  byId('right').addEventListener('pointerdown', pausePresentation);
  const controlsEl = byId('controls');
  let lastPulse = -Infinity;
  for (const type of ['pointerdown', 'input', 'change']) {
    controlsEl.addEventListener(type, () => {
      // visibility, not hidden: this runs mid-press, and a reflow would move the control out from under the pointer.
      freePlayNote.style.visibility = 'hidden';
      pausePresentation();
      redraw = true;
      const now = performance.now();
      if (type === 'input' && now - lastPulse > 900) { lastPulse = now; ui.pulseShown(); }
    });
  }
  controlsEl.addEventListener('click', () => { redraw = true; });

  // WCAG 2.1.4: single-key shortcuts can be turned off, and never fire while focus is in a control.
  const keysOn = byId<HTMLInputElement>('keys-on');
  try { keysOn.checked = localStorage.getItem(KEYS_STORAGE) !== 'off'; } catch { /* storage blocked: stay on */ }
  keysOn.addEventListener('change', () => {
    try { localStorage.setItem(KEYS_STORAGE, keysOn.checked ? 'on' : 'off'); } catch { /* lasts this page only */ }
  });

  addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || !keysOn.checked) return;
    const target = e.target as HTMLElement;
    if (target.closest('input, select, textarea, summary, #right button')) return;
    if (lecture && LECTURE_KEYS.has(e.key)) { window.parent.postMessage({ spinKey: e.key }, location.origin); e.preventDefault(); return; }
    if (e.key === 'ArrowRight') { next(); }
    else if (e.key === 'ArrowLeft') { prev(); }
    else if (e.key === ' ') {
      if (target.tagName === 'BUTTON') return; // Space presses the focused button
      toggleMotion();
    } else if (e.key === 'p') { setPresent(!present); }
    else if (e.key === 'h') { root.toggleAttribute('data-bare'); }
    else if (e.key >= '1' && e.key <= String(SCENE_ORDER.length)) { goto(SCENE_ORDER[Number(e.key) - 1], 0); }
    else return;
    e.preventDefault();
  });

  // ---------------------------------------------------------------- start
  // Fonts first, so plots and captured frames never draw with a fallback face.
  await Promise.all([
    '1rem "Spectral"', 'italic 1rem "Spectral"', '1rem "Hanken Grotesk Variable"', '1rem "KaTeX_Main"', 'italic 1rem "KaTeX_Math"',
  ].map((font) => document.fonts.load(font).catch(() => []))).catch(() => undefined);

  syncPresentation();
  resize();
  syncRailHeight();

  const askedScene = params.get('scene') as SceneId;
  const startId = SCENE_ORDER.includes(askedScene) ? askedScene : SCENE_ORDER[0];
  const askedBeat = Number(params.get('beat'));
  goto(startId, Number.isInteger(askedBeat) ? askedBeat : 0);

  (window as unknown as { __spin: unknown }).__spin = {
    goto, next, prev, advance,
    get scene() { return scene; },
    story: STORY,
    get fps() { return fpsCount && fpsSum > 0 ? fpsCount / fpsSum : 0; },
    get beat() { return beat; },
    get sceneId() { return sceneId; },
    /** Presentation has played its last beat through. */
    get finished() { return finished; },
    get frozen() { return frozen; },
    /** Lets an embedding page stop all drawing while the simulation is hidden. */
    setFrozen(v: boolean) { if (frozen !== v) { frozen = v; redraw = true; syncPresentation(); } },
  };

  if (!capture) requestAnimationFrame(loop);
}
