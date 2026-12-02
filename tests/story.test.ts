import { describe, expect, it } from 'vitest';
import { SCENE_ORDER, type Scene } from '../src/contracts';
import { EQUATIONS, equationHtml } from '../src/ui/equations';
import { STORY } from '../src/ui/story';
import plan from '../PLAN.md?raw';
import contracts from '../src/contracts.ts?raw';
import storySource from '../src/ui/story.ts?raw';

// PLAN.md is binding, so the expected names come straight from its scene table.
const table = new Map<string, { title: string; actions: Set<string>; readouts: Set<string> }>();
for (const m of plan.matchAll(/^\| `(\w+)` \| (.+?) \| (.+?) \| `(.+?)` \|$/gm)) {
  table.set(m[1], {
    title: m[2],
    actions: new Set([...m[3].matchAll(/(\w+)\(/g)].map((a) => a[1])),
    readouts: new Set(m[4].split(',').map((r) => r.trim().replace(/\(.*$/, ''))),
  });
}

// Names agreed with the scene owners and awaiting the PLAN.md table.
for (const [id, names] of [['relax', ['setRecoveryFastForward']]] as const) for (const n of names) table.get(id)?.actions.add(n);
for (const [id, names] of [['signal', ['fwhmSettled']]] as const) for (const n of names) table.get(id)?.readouts.add(n);

function readoutsProxy(value: number, seen?: Set<string>) {
  return new Proxy({} as Record<string, number>, {
    get(_t, name) { seen?.add(String(name)); return value; },
  });
}

const plain = (html: string) => html.replace(/<sub>.*?<\/sub>/g, '').replace(/<[^>]+>/g, '');

describe('story', () => {
  it('parsed the scene table', () => expect([...table.keys()]).toEqual(SCENE_ORDER));

  it('follows the scene order, the titles and the beat limits', () => {
    expect(STORY.map((s) => s.id)).toEqual(SCENE_ORDER);
    for (const s of STORY) {
      expect(s.title).toBe(table.get(s.id)!.title);
      expect(s.beats.length).toBeGreaterThanOrEqual(3);
      expect(s.beats.length).toBeLessThanOrEqual(6);
      expect(s.alt.length).toBeGreaterThan(20);
    }
  });

  it('captions run cleanly and read only readouts from the table', () => {
    for (const s of STORY) for (const b of s.beats) for (const value of [0, 1, 2, 3]) {
      const seen = new Set<string>();
      const text = b.caption(readoutsProxy(value, seen));
      expect(text).not.toMatch(/NaN|undefined|\[object/);
      expect(plain(text).length).toBeGreaterThan(10);
      for (const name of seen) expect(table.get(s.id)!.readouts, `${s.id} reads ${name}`).toContain(name);
    }
  });

  it('beats call only actions from the table, with at most one number', () => {
    for (const s of STORY) for (const b of s.beats) {
      const actions = new Proxy({}, {
        get: (_t, name) => (...args: unknown[]) => {
          expect(table.get(s.id)!.actions, `${s.id} calls ${String(name)}`).toContain(String(name));
          expect(args.length).toBeLessThanOrEqual(1);
        },
      });
      const seen = new Set<string>();
      b.run?.({ actions, readouts: () => readoutsProxy(0, seen) } as unknown as Scene);
      for (const name of seen) expect(table.get(s.id)!.readouts).toContain(name);
    }
  });

  it('types no physical number into copy: every digit shown comes from a readout', () => {
    // With all readouts set to one digit, any other digit on screen was typed by hand.
    // Factors of ten are allowed through because percentages scale by a hundred.
    for (const s of STORY) for (const b of s.beats) for (const value of [1, 2]) {
      const shown = plain(b.caption(readoutsProxy(value)));
      const stray = shown.replace(new RegExp(`[${value}0]`, 'g'), '').match(/\d/);
      expect(stray, `${s.id}: ${shown}`).toBeNull();
    }
    // Identifiers such as r.T2ms and s.actions.setB0 are not copy.
    const source = storySource.replace(/\b[rs]\.(actions\.)?\w+/g, '');
    const units = /\d[\d,.]*\s*(MHz|kHz|Hz|tesla|T\b|ms\b|ns\b|µs|ppm|K\b|kelvin|mA|µT|uT|joules?|J\b|%|°|deg\b)/;
    expect(source).not.toMatch(units);
    expect(source).not.toMatch(/\b(few|ten|hundred|thousand|\d+)\s+(thousand|million|billion|trillion)\b/i);
  });

  it('runs about three minutes, at a pace people can read', () => {
    const total = STORY.flatMap((s) => s.beats).reduce((sum, b) => sum + b.hold, 0);
    expect(total).toBeGreaterThanOrEqual(150);
    expect(total).toBeLessThanOrEqual(200);
    for (const s of STORY) for (const b of s.beats) {
      const words = plain(b.caption(readoutsProxy(1))).split(/\s+/).length;
      expect(words / b.hold, `${s.id}: ${words} words in ${b.hold} s`).toBeLessThanOrEqual(4.3);
    }
  });
});

describe('equations', () => {
  it('every id renders with KaTeX, and colours its terms', () => {
    const ids = [...contracts.slice(contracts.indexOf('export type EquationId')).split(';')[0].matchAll(/'(\w+)'/g)].map((m) => m[1]);
    expect(ids.length).toBeGreaterThan(20);
    expect(Object.keys(EQUATIONS).sort()).toEqual([...ids].sort());
    for (const id of ids) {
      const { tex } = EQUATIONS[id as keyof typeof EQUATIONS];
      expect(tex.length, id).toBeGreaterThan(0);
      expect(() => equationHtml(id as keyof typeof EQUATIONS), id).not.toThrow();
    }
  });

  it('deck tags and forms match the companion deck table, and nothing else has a tag', () => {
    const section = plan.slice(plan.indexOf('## Companion deck alignment'), plan.indexOf('## Subagents'));
    const rows = [...section.matchAll(/^\| `(\w+)` \| (.+?) \| (.+?) \|$/gm)];
    expect(rows.length).toBe(11);
    // Colour and spacing are ours; the symbols must be the deck's.
    const bare = (tex: string) => tex.replace(/\\textcolor\{#\w+\}|\\htmlClass\{[\w-]+\}/g, '').replace(/\\[,!]|[{}\s]/g, '');
    const tagged = new Set<string>();
    for (const [, id, tag, form] of rows) {
      const entry = EQUATIONS[id as keyof typeof EQUATIONS];
      expect(entry.deck, id).toBe(tag);
      tagged.add(id);
      const quoted = form.match(/`(.+)`/);
      if (quoted) expect(bare(entry.tex), id).toContain(bare(quoted[1]));
    }
    for (const [id, entry] of Object.entries(EQUATIONS)) if (!tagged.has(id)) expect(entry.deck, id).toBeUndefined();
  });

  it('tags point at real equations in the companion deck, and the forms match it', () => {
    // The deck is the user's own file beside this project; skip quietly on a checkout without it.
    const decks = import.meta.glob('../../index.html', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    const deck = Object.values(decks)[0];
    if (!deck) return;
    const numbered = new Map<number, string>();
    for (const m of deck.matchAll(/<div class="m">\\\[([\s\S]*?)\\\]<\/div><div class="n">([^<]*)<\/div>/g)) {
      for (const n of m[2].match(/\d+/g) ?? []) numbered.set(Number(n), m[1]);
    }
    for (const m of deck.matchAll(/<div class="n">([^<]*)/g)) {
      for (const n of m[1].match(/\d+/g) ?? []) if (!numbered.has(Number(n))) numbered.set(Number(n), '');
    }
    expect(numbered.size).toBeGreaterThan(50);
    const clean = (tex: string) => tex
      .replace(/\\textcolor\{#\w+\}|\\htmlClass\{[\w-]+\}|\\left|\\right|_\{\\text\{sample\}\}/g, '')
      .replace(/\\[,!]|[{}\s]/g, '');
    for (const [id, entry] of Object.entries(EQUATIONS)) {
      if (!entry.deck) continue;
      for (const n of entry.deck.match(/\d+/g)!) expect(numbered.has(Number(n)), `${id} cites (${n})`).toBe(true);
    }
    // Same right-hand side: the deck's name for the left side, or a preceding step, may differ.
    for (const [id, n] of [['zeeman', 38], ['deltaE', 39], ['resonance', 40], ['larmor', 41], ['t1', 54], ['emf', 64]] as const) {
      const ours = clean(EQUATIONS[id].tex.split('\\qquad')[0]).replace(/,$/, '');
      const theirs = clean(numbered.get(n)!);
      expect(theirs.endsWith(ours.slice(ours.indexOf('=') + 1)), `${id} vs (${n}): ${ours} / ${theirs}`).toBe(true);
    }
  });

  it('uses the deck terms, and never calls a pulse saturating', () => {
    const copy = STORY.flatMap((s) => s.beats).map((b) => plain(b.caption(readoutsProxy(1)))).join(' ');
    for (const term of ['spin-up', 'spin-down', 'Flip angle', 'free induction decay (FID)', 'voxel', 'spin-lattice', 'spin-spin', 'reciprocity']) {
      expect(copy.toLowerCase(), term).toContain(term.toLowerCase());
    }
    expect(copy).not.toMatch(/saturat/i);
    expect(EQUATIONS.magnetization.name).toContain('spin density');
    expect(copy, 'one name for PD weighting').not.toMatch(/spin-density-weighted/i);
    expect(storySource).toContain('M<sub>xy</sub>');
    expect(storySource).toContain('B<sup>r</sup>');
  });

  it('spectrum is written as power, and captions say so', () => {
    expect(EQUATIONS.spectrum.tex).toContain('|S(f)|^2');
    const signal = STORY.find((s) => s.id === 'signal')!;
    expect(signal.beats.map((b) => b.caption(readoutsProxy(1))).join(' ')).toContain('|S|²');
  });

  it('every equation a beat names exists', () => {
    for (const s of STORY) for (const b of s.beats) for (const id of b.equations ?? []) expect(EQUATIONS).toHaveProperty(id);
  });
});
