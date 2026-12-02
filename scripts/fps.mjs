// npm run fps [-- seconds]: requestAnimationFrame timing per scene with the refresh cap removed, so the
// number is real capacity rather than vsync. Passes at 60 fps or better with 10k spins on screen.
import { open } from './browser.mjs';

const seconds = Number(process.argv[2] ?? 8);
const { page, errors, renderer, close } = await open({ width: 1920, height: 1080, args: ['--disable-frame-rate-limit', '--disable-gpu-vsync'] });
console.log(`1920x1080 on ${renderer}`);

async function measure(id, setup) {
  await page.evaluate((i, s) => { window.__spin.goto(i); if (s) new Function('scene', s)(window.__spin.scene); }, id, setup);
  await new Promise((r) => setTimeout(r, 1500)); // let the scene settle and JIT warm
  const r = await page.evaluate((ms) => new Promise((resolve) => {
    // readPixels blocks until the GPU catches up. Without it, uncapped frames only queue and later stall in bursts.
    const gl = document.querySelector('canvas').getContext('webgl2'); const px = new Uint8Array(4);
    const gaps = []; const start = performance.now(); let last = start;
    const tick = () => {
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const t = performance.now();
      gaps.push(t - last); last = t;
      if (t - start < ms) requestAnimationFrame(tick); else resolve(gaps.slice(1));
    };
    requestAnimationFrame(tick);
  }), seconds * 1000);
  r.sort((a, b) => a - b);
  const mean = r.reduce((a, b) => a + b, 0) / r.length;
  const spins = await page.evaluate(() => window.__spin.scene.readouts().n);
  const row = { scene: id, spins, fps: +(1000 / mean).toFixed(1), p99ms: +r[Math.floor(r.length * 0.99)].toFixed(1), maxMs: +r[r.length - 1].toFixed(1) };
  console.log(row);
  return row;
}

const rows = [];
rows.push(await measure('crowd', 'scene.actions.setExaggerate(1)')); // the 10k spin test
for (const id of ['proton', 'zeeman', 'rf', 'relax', 'signal', 'imaging']) {
  rows.push(await measure(id, id === 'imaging' ? 'scene.actions.run()' : null));
}
const crowd = rows[0];
const slow = rows.filter((r) => r.fps < 60).map((r) => `${r.scene} ${r.fps}`);
const ok = crowd.spins === 10000 && !slow.length && !errors.length;
if (errors.length) console.error(errors.join('\n'));
console.log(ok ? `PASS: every scene at 60 fps or better, crowd ${crowd.fps} with 10k spins, no console errors`
  : `FAIL: below 60 fps: ${slow.join(', ') || 'none'}`);
await close();
process.exit(ok ? 0 : 1);
