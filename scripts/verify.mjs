// npm run verify: drives the real scenes in a browser and compares their readouts with hand formulas
// written out here, independent of src/physics. Vitest covers the engine; this covers the wiring above it.
import { open } from './browser.mjs';

const GAMMA = 2.675e8, HBAR = 1.054571817e-34, KB = 1.380649e-23;
const { page, errors, renderer, close } = await open({ width: 1280, height: 720, query: '?capture=1' });
console.log(`Scene checks on ${renderer}`);

let failed = 0;
const near = (name, got, want, tol) => {
  const ok = Math.abs(got - want) <= tol * Math.abs(want);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got} vs ${want} (within ${tol * 100}%)`);
};
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`); };
const go = (id) => page.evaluate((i) => window.__spin.goto(i), id);
const act = (name, arg) => page.evaluate((n, a) => window.__spin.scene.actions[n](a), name, arg);
const wait = (s) => page.evaluate((x) => window.__spin.advance(x), s);
const read = () => page.evaluate(() => window.__spin.scene.readouts());

// 1. Larmor frequency across the slider range
await go('proton');
for (const B of [0.2, 1.5, 7]) {
  await act('setB0', B);
  near(`f0 at ${B} T`, (await read()).f0MHz, (GAMMA * B) / (2 * Math.PI) / 1e6, 1e-6);
}

// 2. Resonance flips; a miss cannot exceed the Rabi limit
await go('zeeman');
await act('reset'); await act('tune'); await act('firePhoton'); await wait(5);
let r = await read();
near('resonant photon flips the spin', r.pUp, 1, 0.01);
near('energy gap at 1.5 T', r.deltaEJ, HBAR * GAMMA * r.B0, 1e-6);
await act('reset'); await act('detune'); await act('firePhoton'); await wait(5);
r = await read();
check('off-resonant flip stays under pMax', r.pUp <= r.pMax * 1.01 && r.pMax < 0.01, `pUp ${r.pUp}, pMax ${r.pMax}`);

// 3. Boltzmann statistics and the exaggerated population count
await go('crowd');
await act('setB0', 1.5); await act('setExaggerate', 1); await wait(1);
r = await read();
check('10,000 spins', r.n === 10000 && r.nUp + r.nDown === 10000, `${r.nUp} + ${r.nDown}`);
near('true excess, ppm', r.excessPpm, (HBAR * GAMMA * 1.5) / (2 * KB * r.T) * 1e6, 1e-6);
near('M0, mA/m', r.M0mAperM, (6.7e28 * GAMMA ** 2 * HBAR ** 2 * 1.5) / (4 * KB * r.T) * 1e3, 1e-6);
near('cone angle', r.coneDeg, (Math.acos(1 / Math.sqrt(3)) * 180) / Math.PI, 1e-6);

// 4. Pulses land on their flip angles
await go('rf');
for (const deg of [90, 180]) {
  await act('reset'); await act('setOffsetHz', 0); await act('pulse', deg); await wait(12);
  near(`tip after ${deg} degree pulse`, (await read()).tipDeg, deg, 0.01);
}

// 5. Spin echo returns at the T2 amplitude
await go('relax');
await act('reset'); await act('runEcho'); await wait(14);
r = await read();
check('echo happened', r.echoMs > 0, `at ${r.echoMs} ms`);
near('echo amplitude', r.echoAmp, Math.exp(-r.echoMs / r.T2ms), 0.01);

// 6. FID peak and linewidth from the live scene
await go('signal');
await act('reset'); await act('setOffsetHz', 50); await act('setT2starMs', 25); await act('excite'); await wait(8);
r = await read();
near('spectrum peak offset', r.peakHz, 50, 0.01);
near('linewidth', r.fwhmHz, 1 / (Math.PI * r.T2starMs * 1e-3), 0.03);

// 7. The contrast label never contradicts the tissue order
await go('imaging');
await act('reset');
let bad = 0, cases = 0;
for (const TR of [100, 200, 500, 1000, 3000]) for (const TE of [4, 20, 60, 100]) for (const flip of [30, 70, 90]) {
  await act('setFlipDeg', flip); await act('setTRms', TR); await act('setTEms', TE); await wait(0.05);
  r = await read();
  if (r.TEms !== TE || r.TRms !== TR) continue; // clamped by sequence timing
  cases++;
  const t1 = r.sWM > r.sGM && r.sGM > r.sCSF, t2 = r.sCSF > r.sGM && r.sGM > r.sWM;
  if ((r.weighting === 0 && !t1) || ((r.weighting === 1 || r.weighting === 2) && !t2)) {
    bad++;
    console.log(`  label ${r.weighting} at TR ${TR} TE ${TE} flip ${flip}: WM ${r.sWM} GM ${r.sGM} CSF ${r.sCSF}`);
  }
}
check(`contrast label matches tissue order (${cases} settings)`, cases > 20 && bad === 0, `${bad} contradictions`);
await act('preset', 0); await wait(0.05); r = await read();
check('T1 preset reads T1-weighted', r.weighting === 0 && r.sWM > r.sGM && r.sGM > r.sCSF);
await act('preset', 1); await wait(0.05); r = await read();
check('T2* preset reads T2*-weighted', r.weighting === 1 && r.sCSF > r.sGM && r.sGM > r.sWM);
await act('preset', 2); await wait(0.05); r = await read();
check('PD preset reads PD-weighted', r.weighting === 2 && r.sCSF > r.sGM && r.sGM > r.sWM);
await act('reset'); await act('run'); await wait(10); r = await read();
near('a run acquires every line', r.line, r.lines, 0.01);

check('no console errors', errors.length === 0, errors.join(' | '));
await close();
console.log(failed ? `${failed} check(s) failed.` : 'All scene checks passed.');
process.exit(failed ? 1 : 0);
