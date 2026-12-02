// npm run record -- <1080p|4k|vertical|vertical4k> [fps] [seconds]
// Renders the whole story offline, frame by frame, so output is smooth at any resolution
// regardless of how fast this machine is. Needs ffmpeg on PATH.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { open } from './browser.mjs';

const SIZES = { '1080p': [1920, 1080], '4k': [3840, 2160], vertical: [1080, 1920], vertical4k: [2160, 3840] };
const [preset = '1080p', fpsArg = '60', secondsArg] = process.argv.slice(2);
const size = SIZES[preset];
if (!size) { console.error(`Unknown preset "${preset}". Use one of: ${Object.keys(SIZES).join(', ')}`); process.exit(1); }
const fps = Number(fpsArg);

mkdirSync('out', { recursive: true });
const file = `out/spin-${preset}.mp4`;
const { page, errors, close } = await open({ width: size[0], height: size[1], query: '?capture=1&present=1' });
const total = secondsArg ? Number(secondsArg)
  : await page.evaluate(() => window.__spin.story.flatMap((s) => s.beats).reduce((a, b) => a + b.hold, 0));
const frames = Math.ceil(total * fps);

const ffmpeg = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', '-',
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '16', '-preset', 'medium', file], { stdio: ['pipe', 'inherit', 'inherit'] });
const finished = new Promise((res, rej) => { ffmpeg.on('close', (c) => (c ? rej(new Error(`ffmpeg exited ${c}`)) : res())); ffmpeg.on('error', rej); });

console.log(`Rendering ${frames} frames at ${size.join('x')} to ${file}`);
for (let i = 0; i < frames; i++) {
  await page.evaluate((dt) => window.__spin.advance(dt), 1 / fps);
  const jpg = await page.screenshot({ type: 'jpeg', quality: 98 });
  if (!ffmpeg.stdin.write(jpg)) await new Promise((r) => ffmpeg.stdin.once('drain', r));
  if (i % fps === 0) process.stdout.write(`\r${Math.round((100 * i) / frames)}%`);
}
ffmpeg.stdin.end();
await finished;
await close();
if (errors.length) console.error(`\nConsole output during render:\n${errors.join('\n')}`);
console.log(`\nDone: ${file}`);
