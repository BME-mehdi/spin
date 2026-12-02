// npm run shots: one screenshot per scene (plus portrait) into out/shots. Fails on console errors.
import { mkdirSync } from 'node:fs';
import { open } from './browser.mjs';

const OUT = 'out/shots';
mkdirSync(OUT, { recursive: true });
// [scene, beat, seconds to let the physics run, name]
const SHOTS = [
  ['proton', 1, 4, '1-proton'], ['zeeman', 2, 4, '2-zeeman'], ['crowd', 2, 4, '3-crowd'], ['rf', 2, 4, '4-rf'],
  ['relax', 2, 5, '5-relax'], ['signal', 1, 5, '6-signal'], ['imaging', 3, 8, '7-imaging'],
];
let failed = false;
for (const [width, height, suffix] of [[1920, 1080, ''], [1080, 1920, '-portrait']]) {
  const { page, errors, renderer, close } = await open({ width, height, query: '?capture=1' });
  console.log(`${width}x${height} on ${renderer}`);
  for (const [id, beat, seconds, name] of SHOTS) {
    await page.evaluate((i, b, s) => { window.__spin.goto(i, b); window.__spin.advance(s); }, id, beat, seconds);
    await page.screenshot({ path: `${OUT}/${name}${suffix}.png` });
  }
  if (errors.length) { failed = true; console.error(errors.join('\n')); }
  await close();
}
console.log(failed ? 'Console errors found.' : `Saved to ${OUT}; no console errors.`);
process.exit(failed ? 1 : 0);
