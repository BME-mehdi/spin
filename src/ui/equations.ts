// Every equation in the film. Terms wear the colour of the quantity they stand for.
import katex from 'katex';
import { COLORS, type EquationId } from '../contracts';

const gold = (t: string) => `\\textcolor{${COLORS.mz}}{${t}}`;
const cyan = (t: string) => `\\textcolor{${COLORS.mxy}}{${t}}`;
const rose = (t: string) => `\\textcolor{${COLORS.rf}}{${t}}`;
const steel = (t: string) => `\\textcolor{${COLORS.field}}{${t}}`;

// The term a pulse lights up. Plain class, trusted because this catalogue is ours.
const key = (t: string) => `\\htmlClass{eq-term}{${t}}`;

const B0 = steel('B_0');
const BZ = steel('B_z');
const B1 = rose('B_1');
const W1 = rose('\\omega_1');
const MZ = gold('M_z');
const M0 = gold('M_0');
const MXY = cyan('M_{xy}');
const G = steel('\\mathbf{G}');

/** `deck` is the label in the companion deck (PLAN.md, "Companion deck alignment"). No number there, no tag here. */
export const EQUATIONS: Record<EquationId, { name: string; tex: string; deck?: string }> = {
  larmor: { name: 'Larmor frequency', deck: 'Eq. 41', tex: `\\omega_0=\\gamma ${B0},\\qquad f_0=\\frac{\\gamma ${B0}}{2\\pi}` },
  zeeman: { name: 'Zeeman energy', deck: 'Eq. 38', tex: `E=-\\hbar\\gamma ${BZ} m_s,\\qquad m_s=\\pm\\tfrac12` },
  deltaE: { name: 'Energy gap', deck: 'Eq. 39', tex: `\\Delta E=\\hbar\\gamma ${BZ}` },
  resonance: { name: 'Resonance', deck: 'Eq. 40', tex: `\\Delta E=\\hbar\\gamma ${BZ}=\\hbar\\omega` },
  rabi: {
    name: 'Rabi formula',
    tex: `P=\\frac{${W1}^2}{\\Omega^2}\\sin^2\\!\\frac{\\Omega t}{2},\\qquad \\Omega^2=${W1}^2+\\Delta\\omega^2`,
  },
  boltzmann: {
    name: 'Boltzmann excess',
    deck: 'Eq. 47',
    tex: `(N_\\uparrow-N_\\downarrow)/N\\approx\\hbar\\gamma ${B0}/2k_BT`,
  },
  magnetization: { name: 'Net magnetisation, with spin density ρ', deck: 'Eq. 48', tex: `${gold('M')}=\\rho\\gamma^2\\hbar^2 ${B0}/4k_BT` },
  cone: { name: 'Spin-½ cone angle', deck: 'from Eq. 31', tex: `\\cos\\theta=m_s/\\sqrt{s(s+1)}=\\pm 1/\\sqrt{3}` },
  bloch: {
    name: 'Bloch equation',
    deck: 'Eqs. 49-51',
    tex: `\\frac{d\\mathbf{M}}{dt}=\\gamma ${key('\\mathbf{M}\\times\\mathbf{B}')}`
      + `-\\frac{${cyan('M_x\\hat{x}+M_y\\hat{y}')}}{T_2}-\\frac{(${MZ}-${M0})\\hat{z}}{T_1}`,
  },
  rotframe: {
    name: 'Effective field, rotating frame',
    tex: `\\mathbf{B}_{\\mathrm{eff}}=${B1}\\hat{x}'+\\left(${B0}-\\frac{\\omega_{\\mathrm{RF}}}{\\gamma}\\right)\\hat{z}`,
  },
  flip: { name: 'Flip angle', tex: `\\alpha=\\gamma ${key(B1)}\\tau` },
  t1: { name: 'Spin-lattice recovery', deck: 'Eq. 54', tex: `${MZ}(t)=${MZ}(0)e^{-t/${key('T_1')}}+${M0}(1-e^{-t/T_1})` },
  t2: { name: 'Spin-spin decay', deck: 'from Eqs. 52-53', tex: `${MXY}(t)=${MXY}(0)\\,e^{-t/${key('T_2')}}` },
  t2star: { name: 'Apparent decay rate', tex: `\\frac{1}{T_2^*}=\\frac{1}{T_2}+\\gamma\\,\\Delta B` },
  echo: { name: 'Spin echo amplitude', tex: `${MXY}(2\\tau)=${MXY}(0)\\,e^{-2\\tau/T_2}` },
  emf: {
    name: 'Voltage in the coil, by reciprocity',
    deck: 'Eq. 64',
    tex: `\\mathcal{E}=-\\frac{d}{dt}\\int \\mathbf{B}^r(\\mathbf{r}')\\cdot${cyan("\\mathbf{M}(\\mathbf{r}',t)")}\\,d\\mathbf{r}'`,
  },
  spectrum: {
    name: 'Power spectrum and linewidth',
    tex: `|S(f)|^2=\\bigl|\\mathrm{FFT}[${cyan('s(t)')}]\\bigr|^2,\\qquad \\Delta f_{\\mathrm{FWHM}}=\\frac{1}{\\pi T_2^*}`,
  },
  gradient: { name: 'Frequency marks position', tex: `\\omega(\\mathbf{r})=\\gamma\\bigl(${B0}+${G}\\cdot\\mathbf{r}\\bigr)` },
  kspace: {
    name: 'k-space',
    tex: `\\mathbf{k}=\\frac{\\gamma}{2\\pi}\\int ${G}\\,dt,\\qquad `
      + `${cyan('s(\\mathbf{k})')}=\\int\\rho(\\mathbf{r})\\,e^{-i2\\pi\\mathbf{k}\\cdot\\mathbf{r}}\\,d\\mathbf{r}`,
  },
  ifft: { name: 'Image from k-space', tex: `\\rho=\\mathcal{F}^{-1}\\bigl[${cyan('s')}\\bigr]` },
  gre: {
    name: 'Gradient-echo signal',
    tex: `S=\\rho\\,\\sin\\alpha\\,\\frac{1-E_1}{1-\\cos\\alpha\\,E_1}\\,e^{-TE/T_2^*},\\qquad E_1=e^{-TR/T_1}`,
  },
};

const cache = new Map<EquationId, string>();

export function equationHtml(id: EquationId): { name: string; deck?: string; html: string } {
  const { name, deck, tex } = EQUATIONS[id];
  let html = cache.get(id);
  if (!html) cache.set(id, (html = katex.renderToString(tex, {
    displayMode: true, throwOnError: true, output: 'htmlAndMathml',
    trust: (c) => c.command === '\\htmlClass', strict: false,
  })));
  return { name, deck, html };
}
