// Shared: serve the app with Vite and open it in Chromium on the real GPU when there is one.
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';
import { existsSync } from 'node:fs';

const CANDIDATES = [process.env.CHROME_PATH, '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:/Program Files/Google/Chrome/Application/chrome.exe'];

export async function open({ width = 1920, height = 1080, query = '', args = [], waitFor = '!!window.__spin' } = {}) {
  const executablePath = CANDIDATES.find((p) => p && existsSync(p));
  if (!executablePath) throw new Error('No Chrome found. Set CHROME_PATH to your Chrome or Chromium binary.');
  const server = await createServer({ server: { port: 0 }, logLevel: 'error' });
  await server.listen();
  const url = server.resolvedUrls.local[0];
  const browser = await puppeteer.launch({
    executablePath, headless: 'new',
    args: [process.env.SPIN_GL ?? '--use-angle=gl-egl', '--use-gl=angle', '--ignore-gpu-blocklist', '--no-sandbox', ...args],
    defaultViewport: { width, height, deviceScaleFactor: 1 },
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warn') errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(url + query, { waitUntil: 'load' });
  await page.waitForFunction(waitFor, { timeout: 30000 });
  const renderer = await page.evaluate(() => {
    const g = document.createElement('canvas').getContext('webgl2');
    const e = g?.getExtension('WEBGL_debug_renderer_info');
    return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : 'unknown';
  });
  return { page, errors, renderer, close: async () => { await browser.close(); await server.close(); } };
}
