// The narration. Every number in a caption comes from a readout, so the words cannot disagree with the engine.
// Each beat's run() sets up all it needs, so any beat can be reached directly.
import type { Scene, SceneStory } from '../contracts';
import { fmt } from './kit';

type R = Record<string, number>;

const gold = (t: string) => `<span class="c-mz">${t}</span>`;
const cyan = (t: string) => `<span class="c-mxy">${t}</span>`;
const rose = (t: string) => `<span class="c-rf">${t}</span>`;
const steel = (t: string) => `<span class="c-field">${t}</span>`;
const T1 = 'T<sub>1</sub>';
const T2 = 'T<sub>2</sub>';
const T2S = 'T<sub>2</sub>*';
const B1 = rose('B<sub>1</sub>');

const WEIGHTING = [`${T1}-weighted`, `${T2S}-weighted`, 'PD-weighted', 'mixed-contrast'];
const weighting = (r: R) => WEIGHTING[r.weighting] ?? WEIGHTING[3];
const pct = (fraction: number) => `${fmt(fraction * 100, 2)}%`;

const FIELD_LOW = 1.5;
const FIELD_MID = 3;
const FIELD_HIGH = 7;
const OFFSET_SHOWN = 50; // action argument: moves the peak off zero so its position has something to say

const fastForward = (s: Scene, on: 0 | 1) => s.actions.setRecoveryFastForward?.(on);
const relaxFresh = (s: Scene) => { s.actions.reset(); fastForward(s, 0); s.actions.excite(); };

export const STORY: SceneStory[] = [
  {
    id: 'proton',
    title: 'One proton',
    alt: 'A single proton drawn as an arrow, its tip circling a vertical magnetic field at a rate set by the field strength.',
    beats: [
      {
        caption: () => 'You are mostly water, and each water molecule carries hydrogen. Its nucleus, a single proton, is a tiny magnet.',
        run: (s) => s.actions.setB0(FIELD_LOW),
        equations: ['larmor'],
        hold: 5,
      },
      {
        caption: (r) => `In a strong field it doesn't line up. Like a tilted top, it circles the field: precession, at ${fmt(r.f0MHz)} MHz for ${fmt(r.B0)} tesla.`,
        run: (s) => s.actions.setB0(FIELD_LOW),
        equations: ['larmor'],
        hold: 6,
      },
      {
        caption: (r) => `Stronger field, faster precession: ${fmt(r.f0MHz)} MHz at ${fmt(r.B0)} tesla. The rate is locked to the field.`,
        run: (s) => s.actions.setB0(FIELD_HIGH),
        equations: ['larmor'],
        hold: 4,
      },
      {
        caption: (r) => `Slowed here ${fmt(r.slowdown, 2)} times: one real turn takes ${fmt(r.periodNs)} ns. The spin is quantum: this tilted arrow is the expectation value of a superposition of its two states.`,
        run: (s) => s.actions.setB0(FIELD_LOW),
        equations: ['larmor'],
        hold: 7,
      },
    ],
  },
  {
    id: 'zeeman',
    title: 'Two energy levels',
    alt: 'Two horizontal energy levels whose gap widens with the magnetic field, with a photon that can lift a spin from the lower level to the upper one.',
    beats: [
      {
        caption: (r) => `Measure a proton's energy and only two answers appear: low for spin-up, high for spin-down. These pure states point along the field. The gap, ${fmt(r.deltaEJ, 2)} joules at ${fmt(r.B0)} tesla, grows with the field.`,
        run: (s) => { s.actions.reset(); s.actions.setB0(FIELD_MID); },
        equations: ['zeeman', 'deltaE'],
        hold: 8,
      },
      {
        caption: (r) => `A ${rose('photon')} carrying exactly the gap, ${fmt(r.photonEJ, 2)} joules at ${fmt(r.B0)} tesla, can flip the spin: here the chance reaches ${pct(r.pMax)}.`,
        run: (s) => { s.actions.reset(); s.actions.setB0(FIELD_LOW); s.actions.tune(); s.actions.firePhoton(); },
        equations: ['resonance', 'rabi'],
        hold: 5,
      },
      {
        caption: (r) => `Miss by ${fmt(Math.abs(r.detuningMHz))} MHz and the same drive barely moves it: the chance of a flip never passes ${pct(r.pMax)}.`,
        run: (s) => { s.actions.reset(); s.actions.setB0(FIELD_LOW); s.actions.detune(); s.actions.firePhoton(); },
        equations: ['resonance', 'rabi'],
        hold: 5,
      },
      {
        caption: () => `An honest aside: scanners send no single photons, but a coherent oscillating field. The ${rose('photon')} pictures the energy match.`,
        run: (s) => { s.actions.reset(); s.actions.setB0(FIELD_LOW); s.actions.tune(); },
        equations: ['resonance'],
        hold: 5,
      },
    ],
  },
  {
    id: 'crowd',
    title: 'The crowd',
    alt: 'Thousands of spin arrows on two cones around the field axis, with a single gold arrow showing their net magnetisation along the field.',
    beats: [
      {
        caption: (r) => `Now ${fmt(r.n, 5)} protons. The usual picture draws each spin on one of two cones, ${fmt(r.coneDeg)}° from the field axis. It leaves out superpositions: read it as bookkeeping for the two measured answers.`,
        run: (s) => { s.actions.reset(); s.actions.setExaggerate(0); },
        equations: ['cone', 'boltzmann'],
        hold: 8,
      },
      {
        caption: (r) => `Body heat nearly erases the field's pull. At ${fmt(r.B0)} tesla and ${fmt(r.T)} kelvin, spin-up wins by ${fmt(r.excessPpm, 2)} parts per million: ${fmt(r.excessSpinsTrue, 2)} spins of these ${fmt(r.n, 5)}.`,
        run: (s) => { s.actions.reset(); s.actions.setExaggerate(0); },
        equations: ['boltzmann'],
        hold: 7,
      },
      {
        caption: (r) => `That is too few to see, so this view exaggerates the excess ${fmt(r.exaggeration, 2)} times, to ${fmt(r.shownExcessPct, 2)}%: ${fmt(r.nUp, 5)} spin-up, ${fmt(r.nDown, 5)} spin-down.`,
        run: (s) => { s.actions.reset(); s.actions.setExaggerate(1); },
        equations: ['boltzmann'],
        hold: 5,
      },
      {
        caption: (r) => `Sideways parts cancel. What survives is a ${gold('net magnetisation M')} along the field, ${fmt(r.M0mAperM, 2)} mA/m at true strength. All that follows acts on M.`,
        run: (s) => { s.actions.reset(); s.actions.setExaggerate(1); },
        equations: ['magnetization', 'boltzmann'],
        hold: 6,
      },
    ],
  },
  {
    id: 'rf',
    title: 'RF pulse',
    alt: 'The magnetisation arrow tipped away from the vertical by a rose radio-frequency field, seen from the lab as a spiral and from the rotating frame as an arc.',
    beats: [
      {
        caption: (r) => `A ${rose('radio pulse')} at the precession rate adds a weak rotating field. From the lab, ${gold('M')} spirals down. We drew that field ${fmt(r.labExaggeration, 2)} times too strong to show the turns.`,
        run: (s) => { s.actions.reset(); s.actions.setFrame(0); s.actions.pulse(90); },
        equations: ['bloch', 'flip'],
        hold: 7,
      },
      {
        caption: () => `Now turn along with the pulse. Same physics, new viewpoint: precession vanishes, and the spiral becomes a clean arc about ${B1}.`,
        run: (s) => { s.actions.reset(); s.actions.setFrame(1); s.actions.pulse(90); },
        equations: ['rotframe', 'flip'],
        hold: 5,
      },
      {
        caption: (r) => `The flip angle α follows field strength times duration. Here ${fmt(r.b1uT)} µT held for ${fmt(r.pulseMs)} ms gives ${fmt(r.commandedDeg)}°, turning ${gold('M')} upside down.`,
        run: (s) => { s.actions.reset(); s.actions.setFrame(1); s.actions.pulse(180); },
        equations: ['flip'],
        hold: 6,
      },
      {
        caption: (r) => `Stop at ${fmt(r.commandedDeg)}° and ${gold('M')} lies flat. The spins turn in step, so their sideways parts add: a ${cyan('transverse magnetisation')}, the part a coil can hear.`,
        run: (s) => { s.actions.reset(); s.actions.setFrame(1); s.actions.pulse(90); },
        equations: ['flip'],
        hold: 7,
      },
    ],
  },
  {
    id: 'relax',
    title: 'Relaxation',
    alt: 'After a pulse, cyan spins fan out in the transverse plane while the gold longitudinal magnetisation slowly regrows; a second pulse brings the fan back together as an echo.',
    beats: [
      {
        caption: (r) => `Each spin feels a slightly different field, so the fan opens and ${cyan('M<sub>xy</sub>')} fades. Neighbouring spins set ${T2}, the spin-spin time, ${fmt(r.T2ms)} ms. Field flaws shorten it to ${T2S}, ${fmt(r.T2starMs)} ms. Clock slowed ${fmt(r.relaxSlowdown, 2)} times.`,
        run: relaxFresh,
        equations: ['t2', 't2star'],
        hold: 9,
      },
      {
        caption: (r) => `Meanwhile ${gold('M along the field')} regrows as spins hand energy to their surroundings, the lattice: spin-lattice relaxation, ${T1}, ${fmt(r.T1ms)} ms. We sped this part up so you can see it finish.`,
        run: (s) => { s.actions.reset(); fastForward(s, 1); s.actions.excite(); },
        equations: ['t1'],
        hold: 8,
      },
      {
        caption: () => `${T1} and ${T2} are different processes. ${T1} exchanges energy. ${T2} only loses step. So ${cyan('cyan')} fades long before ${gold('gold')} returns.`,
        run: relaxFresh,
        equations: ['t1', 't2'],
        hold: 5,
      },
      {
        caption: (r) => (r.tauMs > 0
          ? `Field flaws hold still, so their fan can be undone. A half-turn pulse at ${fmt(r.tauMs)} ms flips it, and the spins regroup at ${fmt(r.echoMs)} ms: an echo.`
          : 'Field flaws hold still, so their fan can be undone. A half-turn pulse flips it, and the spins regroup: an echo.'),
        run: (s) => { s.actions.reset(); fastForward(s, 0); s.actions.runEcho(); },
        equations: ['echo'],
        hold: 7,
      },
      {
        caption: (r) => (r.echoAmp > 0
          ? `The echo returns at ${fmt(r.echoAmp)}. ${T2} alone predicts ${fmt(r.echoExpected)}. The pulse undid the flaws, but the ${T2} loss is real.`
          : 'Watch the fan close. The echo sets how much signal is truly gone.'),
        run: (s) => { if (!(s.readouts().echoAmp > 0)) { s.actions.reset(); fastForward(s, 0); s.actions.runEcho(); } },
        equations: ['echo'],
        hold: 5,
      },
    ],
  },
  {
    id: 'signal',
    title: 'Signal',
    alt: 'A receiver coil beside the turning cyan magnetisation, with an oscilloscope trace of the decaying voltage and its spectrum below.',
    beats: [
      {
        caption: () => `A turning ${cyan('magnetisation')} near a coil induces a voltage, the only thing MRI measures. By reciprocity, the coil hears best where its own field, the receive field B<sup>r</sup>, is strongest.`,
        run: (s) => { s.actions.reset(); s.actions.excite(); },
        equations: ['emf'],
        hold: 7,
      },
      {
        caption: (r) => `As the fan opens, the voltage dies away: a free induction decay (FID), ringing at ${fmt(r.f0MHz)} MHz, shown slowed.`,
        run: (s) => { s.actions.reset(); s.actions.excite(); },
        equations: ['emf', 't2star'],
        hold: 5,
      },
      {
        caption: (r) => (r.fwhmSettled > 0 && r.fwhmHz > 0
          ? `A Fourier transform turns the FID into a power spectrum, |S|². The peak sits ${fmt(r.peakHz)} Hz from ${fmt(r.f0MHz)} MHz. Its width is ${fmt(r.fwhmHz)} Hz, and ${T2S} predicts ${fmt(r.fwhmExpected)} Hz.`
          : 'A Fourier transform turns the FID into a power spectrum, |S|². Its peak gives the frequency. Its width, still being measured, gives the decay.'),
        run: (s) => { s.actions.reset(); s.actions.setOffsetHz(OFFSET_SHOWN); s.actions.excite(); },
        equations: ['spectrum'],
        hold: 8,
      },
      {
        caption: (r) => `Shorten ${T2S} to ${fmt(r.T2starMs)} ms and the decay ends sooner, so the |S|² peak widens${r.fwhmSettled > 0 && r.fwhmHz > 0 ? ` to ${fmt(r.fwhmHz)} Hz` : ''}. Short in time means broad in frequency.`,
        run: (s) => { s.actions.reset(); s.actions.setT2starMs(10); s.actions.excite(); },
        equations: ['spectrum'],
        hold: 6,
      },
    ],
  },
  {
    id: 'imaging',
    title: 'Imaging',
    alt: 'A slice through a head phantom. On the left, k-space fills line by line: bright at its centre, fading to faint speckle at its edges. On the right, the reconstructed image shows the skull, grey and white matter, and dark or bright fluid spaces depending on the contrast. A pulse sequence timing diagram sits beside them.',
    beats: [
      {
        caption: () => `Every proton sings the same note, so the coil can't tell where. A ${steel('gradient')} tilts the field so frequency marks position, and lets a pulse excite one slice.`,
        run: (s) => s.actions.reset(),
        equations: ['gradient'],
        hold: 7,
      },
      {
        caption: () => `Inside the slice, one ${steel('gradient')} winds a phase twist along one direction, and another spreads frequency along the other. Each echo fills one line of k-space.`,
        run: (s) => { s.actions.reset(); s.actions.run(); },
        equations: ['gradient', 'kspace'],
        hold: 7,
      },
      {
        caption: () => 'k-space is not the image. It is the image\'s recipe: how much of each spatial frequency to mix. Its centre sets the contrast, and its edges set the fine detail.',
        run: (s) => { if (!(s.readouts().line > 0)) { s.actions.reset(); s.actions.run(); } },
        equations: ['kspace'],
        hold: 7,
      },
      {
        caption: (r) => `With all ${fmt(r.lines)} lines in, an inverse Fourier transform reads the recipe back, and each voxel gets its brightness: the image.`,
        run: (s) => s.actions.fillAll(),
        equations: ['ifft'],
        hold: 5,
      },
      {
        caption: (r) => `Timing sets the contrast. TR ${fmt(r.TRms)} ms and TE ${fmt(r.TEms)} ms give a ${weighting(r)} image: white matter ${fmt(r.sWM, 2)}, fluid ${fmt(r.sCSF, 2)}. Long TR, short TE and a small flip give PD weighting: proton density.`,
        run: (s) => { s.actions.preset(0); s.actions.fillAll(); },
        equations: ['gre'],
        hold: 8,
      },
      {
        caption: (r) => `Long TR (${fmt(r.TRms)} ms), long TE (${fmt(r.TEms)} ms) and a ${fmt(r.flipDeg)}° flip make it ${weighting(r)}: with no refocusing pulse, a gradient echo keeps the field flaws. One proton's wobble, tipped, heard and sorted by place: that is MRI.`,
        run: (s) => { s.actions.preset(1); s.actions.fillAll(); },
        equations: ['gre'],
        hold: 9,
      },
    ],
  },
];
