/**
 * "Slipstream": a race piece in G minor at 140 BPM whose parts come and go with the race (Score.follows). Its 32 bars
 * of harmony never change; how the race stands decides who plays them:
 *
 *   alone      the strings' pulse, a long bass, few drums, the motif from afar
 *   fight      the groove, the theme in the horns
 *   neutral    no drums: voices, glass, a clock
 *   last laps  everybody, the theme in octaves over a wall of chords
 *   finish     from its own first bar: the motif turned to G major, then the lap home
 *
 * Outside a race it is a plain loop that goes through these arrangements by itself: theme (8), afar (8), bridge (8),
 * climax (8). Composed for this game: the melody quotes no existing song or broadcast theme.
 */
import { arenaSnare, choir, deepKick, glass, growlBass, horns, impact, metal, plucked, riser, shaker, soaring, spiccato, subBass, swell, taiko, wideCrash, wideSaws } from './musicKit';
import { note, sectionLayout, STEPS_PER_BAR, type MusicEvent, type Phrase, type RaceMood, type Score } from './musicScore';

/** lowest note, and a chord whose voices move as little as they can from one to the next */
const CHORDS = {
  Gm: [31, [55, 62, 67, 70]],
  Bb: [34, [53, 62, 65, 70]],
  Cm: [36, [55, 63, 67, 72]],
  D: [38, [54, 62, 66, 69]],
  Eb: [39, [55, 63, 67, 70]],
  F: [29, [53, 60, 65, 69]],
  G: [31, [55, 62, 67, 71]],
  C: [36, [55, 64, 67, 72]],
  Em: [28, [55, 64, 67, 71]],
} as const;
type ChordName = keyof typeof CHORDS;

const HARMONY = 'Gm Gm Eb F Gm Bb Eb F Cm Gm Eb D Cm Eb F D Eb F Gm Gm Eb F Bb D Gm Gm Eb F Gm Bb Cm D'.split(' ') as ChordName[];
const HOME = 'G C D G Em C D G'.split(' ') as ChordName[];
const BARS = HARMONY.length;

const THEME: Phrase[] = [
  [[0, 'D5', 6], [6, 'G5', 6], [12, 'F5', 4]],
  [[0, 'C5', 3], [3, 'D5', 3], [6, 'Bb4', 10]],
  [[0, 'Eb5', 6], [6, 'G5', 6], [12, 'F5', 4]],
  [[0, 'C5', 3], [3, 'D5', 3], [6, 'A4', 10]],
  [[0, 'D5', 6], [6, 'G5', 6], [12, 'Bb5', 4]],
  [[0, 'F5', 3], [3, 'G5', 3], [6, 'D5', 10]],
  [[0, 'Eb5', 4], [4, 'F5', 4], [8, 'G5', 4], [12, 'Bb5', 4]],
  [[0, 'F5', 3], [3, 'G5', 3], [6, 'A5', 10]],

  [[0, 'G5', 6], [6, 'Eb5', 6], [12, 'C5', 4]],
  [[0, 'D5', 3], [3, 'Eb5', 3], [6, 'D5', 10]],
  [[0, 'G5', 6], [6, 'Eb5', 6], [12, 'Bb4', 4]],
  [[0, 'A4', 3], [3, 'Bb4', 3], [6, 'A4', 10]],
  [[0, 'C5', 6], [6, 'Eb5', 6], [12, 'G5', 4]],
  [[0, 'Bb5', 3], [3, 'G5', 3], [6, 'Eb5', 10]],
  [[0, 'F5', 4], [4, 'A5', 4], [8, 'C6', 8]],
  [[0, 'D6', 6], [6, 'C6', 4], [10, 'A5', 6]],

  [[0, 'Bb4', 8], [8, 'Eb5', 8]],
  [[0, 'C5', 8], [8, 'F5', 8]],
  [[0, 'D5', 16]],
  [[4, 'Bb4', 4], [8, 'D5', 4], [12, 'G5', 4]],
  [[0, 'G5', 8], [8, 'Bb5', 8]],
  [[0, 'A5', 8], [8, 'C6', 8]],
  [[0, 'D6', 12], [12, 'C6', 4]],
  [[0, 'A5', 8], [8, 'F#5', 8]],

  [[0, 'D5', 6], [6, 'G5', 6], [12, 'F5', 4]],
  [[0, 'C5', 3], [3, 'D5', 3], [6, 'Bb4', 10]],
  [[0, 'Eb5', 6], [6, 'G5', 6], [12, 'F5', 4]],
  [[0, 'C5', 3], [3, 'D5', 3], [6, 'A4', 10]],
  [[0, 'D5', 6], [6, 'G5', 6], [12, 'Bb5', 4]],
  [[0, 'F5', 3], [3, 'G5', 3], [6, 'D5', 10]],
  [[0, 'Eb5', 4], [4, 'G5', 4], [8, 'C6', 8]],
  [[0, 'D6', 8], [8, 'A5', 4], [12, 'F#5', 4]],
];
/** Its first four bars are complete in themselves: the player's race is over six seconds after the flag. */
const FANFARE: Phrase[] = [
  [[0, 'D5', 6], [6, 'G5', 6], [12, 'A5', 4]],
  [[0, 'E5', 3], [3, 'G5', 3], [6, 'C6', 10]],
  [[0, 'A5', 6], [6, 'B5', 6], [12, 'C6', 4]],
  [[0, 'B5', 3], [3, 'C6', 3], [6, 'D6', 10]],
  [[0, 'B5', 6], [6, 'G5', 6], [12, 'E5', 4]],
  [[0, 'E5', 3], [3, 'G5', 3], [6, 'C6', 10]],
  [[0, 'A5', 4], [4, 'B5', 4], [8, 'C6', 4], [12, 'A5', 4]],
  [[0, 'G5', 16]],
];

// ───────────────────────────── parts ─────────────────────────────

/** Bar of the piece, step in the bar, the bar's lowest note and chord, bars since this arrangement began → events. */
interface Now {
  b: number;
  k: number;
  low: number;
  tones: readonly number[];
  since: number;
}
type Part = (now: Now) => MusicEvent[];

const ev = (voice: string, notes: readonly number[], dur: number, vel: number): MusicEvent => ({ voice, notes, dur, vel });
const hit = (sounds: boolean, voice: string, vel: number, dur = 1): MusicEvent[] => (sounds ? [ev(voice, [], dur, vel)] : []);
/** every second sixteenth a little late: 9 ms */
const swung = (events: MusicEvent[], k: number): MusicEvent[] => (k % 2 ? events.map((e) => ({ ...e, late: 0.08 })) : events);
const only =
  (when: (now: Now) => boolean, ...parts: Part[]): Part =>
  (now) =>
    when(now) ? parts.flatMap((part) => part(now)) : [];
/** 3-3-3-3-2-2: what drives the piece */
const PUSH: readonly number[] = [0, 3, 6, 9, 12, 14];

const line =
  (phrases: readonly Phrase[], voice: string, vel: number, ...octaves: number[]): Part =>
  ({ b, k }) =>
    (phrases[b % phrases.length] as Phrase).filter(([at]) => at === k).map(([, name, dur]) => ev(voice, octaves.map((o) => note(name) + 12 * o), dur, vel));

/** Bows on the root in every `every`th step, and the chord's notes on the push: another way round in every second bar. */
const pulse =
  (vel: number, every = 1): Part =>
  ({ b, k, low, tones }) => {
    const push = PUSH.indexOf(k);
    if (push < 0) return k % every ? [] : [ev('strings', [low + (low < 34 ? 24 : 12)], 1, vel * 0.6)];
    return [ev('strings', [tones[(b % 2 ? [2, 3, 1, 2, 0, 1] : [3, 1, 2, 1, 3, 2])[push] as number] as number], 1, vel)];
  };

const drone =
  (vel: number): Part =>
  ({ k, low }) =>
    k ? [] : [ev('sub', [low], STEPS_PER_BAR, vel)];
/** Long, short, short: a gallop. */
const gallop: Part = ({ k, low }) => {
  if (k % 4 === 1) return [];
  const dur = k % 4 ? 0.8 : 1.6, vel = k % 4 ? 0.7 : 0.95;
  return [ev('sub', [low], dur, vel * 0.55), ev('growl', [low + (k === 14 ? 24 : 12)], dur, vel)];
};

const chordsOn =
  (hits: readonly (readonly [number, number])[], vel: number): Part =>
  ({ k, tones }) =>
    hits.filter(([at]) => at === k).map(([, dur]) => ev('saws', tones, dur, vel));
const held =
  (voice: string, vel: number): Part =>
  ({ k, tones }) =>
    k ? [] : [ev(voice, tones, STEPS_PER_BAR, vel)];
/** Up and down the chord, an octave above it. */
const ripple =
  (vel: number): Part =>
  ({ k, tones }) => {
    const at = k % 6;
    return [ev('pluck', [(tones[at < 4 ? at : 6 - at] as number) + 12], 1, k % 4 ? vel * 0.7 : vel)];
  };

const fill = (b: number, k: number): boolean => b % 8 === 7 && k >= 8;
const sparseDrums: Part = ({ b, k }) => [
  ...hit(k === 0 || (k === 10 && b % 2 === 1) || (k === 14 && b % 4 === 3), 'kick', k ? 0.5 : 0.7),
  ...hit(k === 8, 'snare', 0.5),
  ...hit(k % 2 === 0 || (k === 7 && b % 2 === 1), 'shaker', k % 4 ? 0.5 : 0.3),
];
const groove: Part = ({ b, k, since }) => [
  ...hit(k % 4 === 0 || (k === 10 && b % 4 === 1) || (k === 14 && b % 4 === 3), 'kick', k % 4 ? 0.7 : 0.95),
  ...hit((k === 4 || k === 12) && !fill(b, k), 'snare', 0.85),
  ...hit(k === 15 && b % 2 === 1 && !fill(b, k), 'snare', 0.3),
  ...swung(hit(!fill(b, k), 'shaker', k % 4 === 2 ? 0.75 : 0.42), k),
  // a fight that lasts gathers speed
  ...hit(k % 4 === 2 && since >= 8, 'hat', 0.45),
  ...hit(fill(b, k), 'snare', 0.35 + 0.05 * (k - 8)),
];
const fullDrums: Part = ({ b, k }) => [
  ...hit(k % 4 === 0 || (k === 14 && b % 2 === 1) || (k === 10 && b % 4 === 2), 'kick', k % 4 ? 0.8 : 1),
  ...hit(k === 4 || k === 12, 'snare', 0.95),
  ...hit(b % 4 === 3 && k > 12, 'snare', 0.3 + 0.1 * (k - 12)),
  ...swung(hit(true, 'shaker', k % 4 === 2 ? 0.85 : 0.5), k),
  ...hit(k % 4 === 2, 'ride', 0.78),
];
/** Big drums on the push, higher and higher. */
const toms =
  (vel: number): Part =>
  ({ b, k }) => {
    const at = PUSH.indexOf(k);
    return at < 0 || (b % 4 !== 3 && at > 1) ? [] : [ev('tom', [[38, 38, 43, 43, 47, 50][at] as number], 2, vel)];
  };
const clock: Part = ({ k }) => (k % 4 ? [] : [ev('glass', [k ? 91 : 86], 0.5, k ? 0.13 : 0.2)]);

/** What marks an entry, and the eighth bar that leads on. */
const entry =
  (vel: number): Part =>
  ({ b, k, since }) => [...hit(k === 0 && since === 0, 'impact', vel, 8), ...hit(k === 0 && (since === 0 || b % 8 === 0), 'crash', vel, 8), ...hit(k === 0 && b % 8 === 7, 'swell', vel * 0.7, STEPS_PER_BAR)];

const inBridge = ({ b }: Now): boolean => b >> 3 === 2;
/** the last two bars of the bridge gather themselves for what follows */
const lift = only(({ b }) => b === 22 || b === 23, ({ b, k }) => [
  ...hit(b === 22 && k === 0, 'riser', 0.9, 2 * STEPS_PER_BAR), ...hit(b === 23 && k === 0, 'swell', 0.8, STEPS_PER_BAR), ...hit(b === 23 || k % 2 === 0, 'snare', 0.15 + 0.02 * (16 * (b - 22) + k)),
]);
/** two bars of the melody, two of rest */
const fromAfar = (phrases: readonly Phrase[], vel: number): Part => only(({ b }) => b % 4 < 2, line(phrases, 'glass', vel, 0));

const ARRANGEMENTS: Readonly<Record<Exclude<RaceMood, 'finish'>, readonly Part[]>> = {
  alone: [pulse(0.75, 2), drone(0.4), sparseDrums, held('choir', 0.68), fromAfar(THEME, 0.8)],
  // a fight may last for minutes: it takes a breath in the bridge
  fight: [
    pulse(0.8), line(THEME, 'horns', 0.9, 0, -1), entry(0.7),
    only((now) => !inBridge(now), gallop, groove, chordsOn([[0, 2.5], [6, 2.5], [12, 3]], 0.65)),
    only(inBridge, drone(0.45), sparseDrums, held('choir', 0.75), lift),
  ],
  neutral: [drone(0.38), held('choir', 1), clock, line(THEME, 'glass', 0.8, 0)],
  lastLaps: [pulse(0.8), gallop, fullDrums, toms(0.8), chordsOn([[0, 5.6], [6, 5.6], [12, 3.6]], 0.85), ripple(0.65), line(THEME, 'horns', 0.95, 0, -1), line(THEME, 'lead', 0.8, 0), entry(1)],
};
/** Eight bars that celebrate, then the lap home. */
const celebration: readonly Part[] = [
  pulse(0.65), toms(0.9), chordsOn([[0, 5.6], [6, 5.6], [12, 3.6]], 0.85), line(FANFARE, 'horns', 1, 0, -1), line(FANFARE, 'lead', 0.7, 0), entry(1),
  ({ k, low }) => (k === 0 || k === 6 || k === 12 ? [ev('sub', [low], 4, 0.55), ev('growl', [low + 12], 4, 0.8), ...hit(true, 'kick', 0.95)] : []),
  ({ b, k }) => [...hit(k === 8, 'snare', 0.9), ...hit(b % 4 === 3 && k > 8, 'snare', 0.3 + 0.08 * (k - 8)), ...hit(k % 2 === 0, 'shaker', k % 4 ? 0.8 : 0.5)],
];
const lapHome: readonly Part[] = [held('choir', 0.72), drone(0.4), pulse(0.5, 2), fromAfar(FANFARE, 0.72)];

/** The plain loop: whose turn it is, eight bars each. */
const PLAIN = [ARRANGEMENTS.fight, ARRANGEMENTS.alone, [...ARRANGEMENTS.neutral, lift], ARRANGEMENTS.lastLaps] as const;

export const SLIPSTREAM: Score = {
  scene: 'race',
  title: 'Slipstream',
  bpm: 140,
  stepSeconds: 60 / 140 / 4,
  totalSteps: BARS * STEPS_PER_BAR,
  layout: sectionLayout([{ name: 'theme', bars: 8 }, { name: 'afar', bars: 8 }, { name: 'bridge', bars: 8 }, { name: 'climax', bars: 8 }]),
  follows: true,
  level: 1.2,
  instruments: {
    kick: deepKick, snare: arenaSnare, shaker: shaker(-0.35), hat: metal(0.06, 0.3), ride: metal(0.3, 0.3), crash: wideCrash, swell, tom: taiko, impact, riser,
    sub: subBass, growl: growlBass, saws: wideSaws, strings: spiccato, horns, choir, lead: soaring, pluck: plucked(0.45), glass,
  },
  at(step, mood, since) {
    const b = Math.floor(step / STEPS_PER_BAR), k = step % STEPS_PER_BAR;
    const [low, tones] = CHORDS[(mood === 'finish' ? HOME[b % HOME.length] : HARMONY[b]) as ChordName];
    const parts = mood === 'finish' ? (b < HOME.length ? celebration : lapHome) : mood ? ARRANGEMENTS[mood] : (PLAIN[Math.floor(b / 8)] as readonly Part[]);
    const now: Now = { b, k, low, tones, since: since === undefined || !mood ? b % 8 : since };
    return parts.flatMap((part) => part(now));
  },
};
