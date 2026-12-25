/**
 * "Visor Up": a podium piece in B flat major at 104 BPM, half as fast as its sixteenths, for horns, strings, trumpets and
 * a harp over big drums and an electronic low end. The lap of honour, visor open.
 *
 * It is built on two things. A turn of the harmony: one, two major, flat seven, four; so the theme climbs to a bright E
 * natural over C and finds it an E flat a bar later. And a rhythm, 6 + 4 + 6 sixteenths, in the theme, the bass, the
 * drums and the leaning of the bows: no beat of it is a march. The horns sing the theme over a bass that does not move,
 * the violins over one that does, with the chromatic line inside it (F E Eb D) for the horns. In the middle everybody
 * stops: a harp plays its first two bars over other chords, its next two are already a tone higher, and there everybody
 * takes it up.
 *
 *   light (4)  wave (8)  lap (8)  crowd (8)  still (4)  honour (12)
 *
 * Composed for this game: the melody quotes no existing song, film score or broadcast theme.
 */
import { arenaSnare, choir, deepKick, glass, growlBass, metal, shaker, subBass, swell, wideCrash } from './musicKit';
import { BLOWN, BOWED, blow, bounce, draw, hit, section, SKINS, strokes, type Tape } from './musicOrchestra';
import { note, sectionLayout, STEPS_PER_BAR, type MusicEvent, type Score } from './musicScore';

/** A harp, two strings a note on either side: the third partial louder than the second. */
const HARP: Tape = {
  name: 'harp', base: 440, takes: 1, seconds: 1.4, apart: 0.004,
  tones: (_, n) => (n % 2 ? [] : [
    { pitch: 439 + n / 2, level: 1, fade: 0.3, onset: 0.002, round: true }, { pitch: 878 + n, level: 0.2, fade: 0.2, onset: 0.002, round: true }, { pitch: 1317 + 1.5 * n, level: 0.4, fade: 0.12, onset: 0.002, round: true },
  ]),
};

// ───────────────────────────── the notes ─────────────────────────────

/** the bass, and four voices above it */
const CHORDS = {
  Bb: [34, [58, 62, 65, 70]],
  'C/Bb': [34, [60, 64, 67, 70]],
  'Ab/Bb': [34, [60, 63, 68, 70]],
  'Eb/Bb': [34, [58, 63, 67, 70]],
  F: [29, [57, 60, 65, 69]],
  Fsus: [29, [58, 60, 63, 65]],
  C: [36, [60, 64, 67, 72]],
  Ab: [32, [60, 63, 68, 72]],
  'Eb/G': [31, [58, 63, 67, 70]],
  Eb: [39, [58, 63, 67, 70]],
  Gm: [43, [58, 62, 67, 70]],
  'Dm/F': [41, [57, 62, 65, 69]],
  'Bb/D': [38, [58, 62, 65, 70]],
  Eb7: [39, [58, 62, 67, 70]],
  F7: [41, [57, 60, 64, 69]],
  Gsus: [31, [60, 62, 67, 72]],
  G: [31, [59, 62, 67, 71]],
  G5: [31, [55, 62, 67, 74]],
  D: [38, [62, 66, 69, 74]],
} as const;
const HARMONY = `Bb Bb Bb Fsus  Bb C/Bb Ab/Bb Eb/Bb Bb C/Bb Eb/Bb F  Bb C Ab Eb/G Bb C Eb F
  Gm Dm/F Eb Bb/D Ab Eb/G Fsus F  Eb7 F7 Gsus G5  C D Bb F C D F G Ab Bb C Fsus`.split(/\s+/) as (keyof typeof CHORDS)[];

/** Notes and their lengths in steps, one after the other from step `from` on. */
type Line = ReadonlyMap<number, readonly [number, number]>;
const line = (from: number, text: string): Line => {
  const notes = new Map<number, readonly [number, number]>();
  for (const [name, dur] of text.split(' ').map((word) => word.split('/') as [string, string])) {
    if (name !== '-') notes.set(from, [note(name), Number(dur)]);
    from += Number(dur);
  }
  return notes;
};
/** The theme; its first two notes lead into the first bar. */
const THEME = 'F4/2 Bb4/2 D5/10 F5/6 E5/10 C5/6 Eb5/6 D5/4 C5/6 Bb4/12 F4/2 Bb4/2 D5/10 F5/6 E5/10 G5/6 Bb5/6 A5/4 F5/6 G5/6 F5/10';
const theme = (bar: number): Line => line(bar * STEPS_PER_BAR - 4, THEME);
const HEAD = line(12, 'F4/2 Bb4/2 D5/10 F5/6 D6/10 F6/6');
/** the line inside the harmony */
const INNER = line(192, 'F4/16 E4/16 Eb4/16 D4/16 F4/16 E4/16 G4/16 F4/8 A4/8');
/** The trumpets climb, the strings come down to meet them; then both climb. */
const CLIMB = line(320, 'Bb4/6 C5/4 D5/6 -/16 Bb4/6 C5/4 Eb5/6 -/16 C5/6 D5/4 Eb5/6 -/16 F5/6 G5/4 Bb5/6 A5/11');
const MEET = line(336, 'A5/6 G5/4 F5/6 -/16 F5/6 Eb5/4 D5/6 -/16 Eb5/6 F5/4 G5/6 F5/6 G5/4 Bb5/6 A5/11');
/** The first two bars of the theme, then the next two a tone higher. */
const STILL = line(444, 'F4/2 Bb4/2 D5/10 F5/6 E5/10 C5/6 F5/6 E5/4 D5/6 C5/6 B4/6');
/** Its head once more, higher, to the end. */
const TAG = line(640, 'C6/10 Eb6/6 D6/10 Bb5/6 C6/20');
const ECHO = line(672, 'E4/10 G4/6 F4/12');
/** Where the theme rests the trumpets answer with its first three notes, and the bows run up to the next bar. */
const FILLS = line(242, 'Bb4/2 Eb5/2 G5/5 -/61 C5/2 F5/2 A5/4 -/242 C5/2 F5/2 A5/5 -/61 D5/2 G5/2 B5/4');
const RUNS = line(504, 'G5/1 A5/1 B5/1 C6/1 D6/1 E6/1 F6/1 G6/1 -/56 F5/1 G5/1 A5/1 B5/1 C6/1 D6/1 E6/1 F6/1 -/56 G5/1 A5/1 B5/1 C6/1 D6/1 Eb6/1 F6/1 G6/1');

// ───────────────────────────── the parts ─────────────────────────────

/** Bar, step in the bar, the bass and the chord that sound then. */
interface Now {
  b: number;
  k: number;
  low: number;
  tones: readonly number[];
}
type Part = (now: Now) => MusicEvent[];

const ev = (voice: string, notes: readonly number[], dur: number, vel: number): MusicEvent => ({ voice, notes, dur, vel });
/** Bars of strokes, sixteenth by sixteenth: how hard, from 1 to 9. What has a pitch takes it from the bass, `up` semitones higher. */
const beat =
  (voice: string, up: number, ...bars: string[]): Part =>
  ({ b, k, low }) => {
    const hard = Number((bars[b % bars.length] as string)[k]);
    return hard ? [ev(voice, [low + up], 1, hard / 9)] : [];
  };
/** One sound on the first step. */
const once =
  (voice: string, vel: number, dur = 1): Part =>
  ({ k }) => (k ? [] : [ev(voice, [], dur, vel)]);
const sing =
  (notes: Line, voice: string, vel: number, ...shifts: number[]): Part =>
  ({ b, k }) => {
    const [m, dur] = notes.get(b * STEPS_PER_BAR + k) ?? [0, 0];
    return m ? [ev(voice, shifts.map((s) => m + s), dur, dur > 2 ? vel : vel * 0.85)] : [];
  };
/** The bass on 6 + 4 + 6. */
const push =
  (voice: string, vel: number, ...octaves: number[]): Part =>
  ({ k, low }) => (k === 0 || k === 6 || k === 10 ? [ev(voice, octaves.map((o) => low + 12 * o), k === 6 ? 3.6 : 5.6, k ? vel * 0.85 : vel)] : []);
/** The chord for a bar, or its upper two notes an octave higher. */
const pad =
  (voice: string, vel: number, high = false): Part =>
  ({ k, tones }) => (k ? [] : [ev(voice, high ? tones.slice(2).map((m) => m + 12) : tones, 15.5, vel)]);
const wall =
  (vel: number, dur = 14): Part =>
  ({ k, low, tones }) => (k ? [] : [ev('trombones', [low + 12, tones[0] as number, tones[2] as number], dur, vel)]);

/** Up and down the chord, leaning on 6 + 4 + 6. */
const FIGURE = [0, 1, 2, 3, 2, 1, 3, 2, 1, 2, 0, 2, 3, 2, 1, 2], HARD = '9456548454845654';
const figure =
  (vel: number, more: number, ...octaves: number[]): Part =>
  ({ b, k, tones }) => [ev('bows', octaves.map((o) => (tones[FIGURE[k] as number] as number) + 12 * o), 1, ((vel + more * ((b % 4) + k / 16)) * Number(HARD[k])) / 9)];
/** Harp: eighths, wide. */
const PLUCKS = [0, 2, 1, 3, 2, 3, 1, 2];
const plucks =
  (vel: number): Part =>
  ({ k, tones }) => (k % 2 ? [] : [ev('harp', [(tones[PLUCKS[k / 2] as number] as number) + (k % 4 ? 12 : 0)], 2, k % 8 ? vel * 0.8 : vel)]);
const chug =
  (vel: number): Part =>
  ({ k, low }) => (k % 2 ? [] : [ev('basses', [low + 12], 1.5, k === 0 || k === 6 || k === 10 ? vel : vel * 0.65)]);
const swung =
  (part: Part): Part =>
  (now) =>
    part(now).map((e) => (now.k % 2 ? { ...e, late: 0.08 } : e));

/** Who plays when: from this bar to that one. */
const ARRANGEMENT: readonly (readonly [number, number, ...Part[]])[] = [
  // light
  [0, 4, ({ b, k, tones }) => (b % 2 || k ? [] : [ev('violins', [(tones[2] as number) + 12, (tones[3] as number) + 12], 31, 0.35)])],
  [0, 12, plucks(0.5), ({ k, low }) => (k ? [] : [ev('sub', [low], 15, 0.45), ev('violas', [low + 12], 15.5, 0.35)])],
  [0, 2, sing(HEAD, 'horns', 0.5, -12)], [2, 3, sing(HEAD, 'glass', 0.5, 0)],
  [0, 1, once('crash', 0.25)], [3, 4, once('swell', 0.5, 16)],

  // wave
  [3, 12, sing(theme(4), 'horns', 0.7, -12), sing(theme(4), 'glass', 0.38, 0)],
  [4, 8, pad('violas', 0.3)],
  [8, 12, pad('violas', 0.45), figure(0.3, 0.05, 0), beat('kick', 0, '6.....4...5.....'), swung(beat('shaker', 0, '3121312131213121'))],
  [11, 12, once('swell', 0.7, 16), beat('toms', 12, '........3.4.5.67'), beat('drums', 0, '......4...5.6.7.')],

  // lap
  [11, 20, sing(theme(12), 'violins', 0.82, 0, -12)],
  [12, 13, once('crash', 0.8)],
  [12, 20, sing(INNER, 'horns', 0.66, 0), figure(0.46, 0, 0), chug(0.6), push('sub', 0.66, 0), push('growl', 0.5, 1), sing(FILLS, 'trumpets', 0.75, 0), beat('snare', 0, '........9.......'),
    swung(beat('shaker', 0, '6364736473647364')), beat('drums', 0, '7.........6.....')],
  [12, 16, beat('kick', 0, '8.....5...7.....', '8.....5...7...4.')],
  [16, 20, wall(0.5), beat('kick', 0, '8.....5...7...5.', '8..4..5...7..4.6'), beat('toms', 12, '....3..4......5.', '....3..4....5.67'), plucks(0.42)],
  [19, 20, once('swell', 0.7, 16)],

  // crowd
  [20, 21, once('crash', 0.7)],
  [20, 28, sing(CLIMB, 'trumpets', 0.85, 0)], [21, 28, sing(MEET, 'violins', 0.95, 0)],
  [20, 27.6, push('sub', 0.68, 0)],
  [20, 27.7, figure(0.45, 0.04, 1), chug(0.62), beat('kick', 0, '8.....5.........', '8.....5...7.....')],
  [20, 27, wall(0.54)], [27, 28, wall(0.54, 11)],
  [20, 24, beat('drums', 0, '8.....6.........', '8.....6...7...6.')],
  [24, 27, pad('violas', 0.6), push('growl', 0.6, 1)],
  [24, 27.7, beat('drums', 0, '8.....7...8...6.', '8.....7...8.6.7.'), beat('snare', 0, '........8.......', '........8.....56'), beat('toms', 12, '..3.4..5..4.5.6.'), swung(beat('shaker', 0, '6364736473647364'))],

  // still
  [27.7, 32, sing(STILL, 'harp', 0.8, 0, 12)],
  [28, 32, pad('choir', 0.9), ({ k, low }) => (k ? [] : [ev('sub', [low], 15, 0.4)])],
  [30, 32, pad('violins', 0.4, true)],
  [31, 32, once('swell', 0.9, 16), beat('drums', 0, '2.2.3.3.4.4.5667'), beat('snare', 0, '........22334567')],

  // honour
  [31, 40, sing(theme(32), 'violins', 1, 2), sing(theme(32), 'horns', 0.95, -10), sing(RUNS, 'bows', 0.8, 0)],
  [32, 40, sing(FILLS, 'trumpets', 0.85, 0), sing(theme(32), 'glass', 0.35, 14)],
  [32, 33, once('crash', 1)],
  [32, 42, figure(0.55, 0, 0), chug(0.8), push('sub', 0.8, 0), push('growl', 0.7, 1), wall(0.75), beat('snare', 0, '........9.......', '........9......4'),
    swung(beat('shaker', 0, '8586958695869586')), beat('ride', 0, '8...7.8...8.7...'), beat('drums', 0, '9.....6...8.....'), beat('toms', 12, '....4..5....5.6.', '....4..5..5.6.78')],
  [35.75, 40, sing(theme(32), 'trumpets', 0.85, 2)],
  [32, 36, beat('kick', 0, '9.....7...8.....', '9.....7...8...6.')],
  [36, 37, once('crash', 0.8)],
  [36, 42, pad('violas', 0.6), beat('kick', 0, '9..5..7...8...6.', '9..5..7...8..5.7')],
  [40, 44, sing(TAG, 'trumpets', 0.95, -12), sing(TAG, 'violins', 1, 0), sing(TAG, 'horns', 0.95, -12)],
  [40, 41, once('crash', 0.9)], [42, 43, once('crash', 0.9), wall(0.75), once('kick', 1), pad('choir', 0.8), ({ k, low }) => (k ? [] : [ev('sub', [low], 15, 0.7)])],
  [42, 44, sing(ECHO, 'horns', 0.6, 0), plucks(0.5)],
  [43, 44, pad('violas', 0.35), sing(theme(44), 'horns', 0.8, -12), ({ k, low }) => (k ? [] : [ev('sub', [low], 15, 0.45)])],
];

export const VISOR_UP: Score = {
  scene: 'results',
  title: 'Visor Up',
  bpm: 104,
  stepSeconds: 60 / 104 / 4,
  totalSteps: HARMONY.length * STEPS_PER_BAR,
  layout: sectionLayout([{ name: 'light', bars: 4 }, { name: 'wave', bars: 8 }, { name: 'lap', bars: 8 }, { name: 'crowd', bars: 8 }, { name: 'still', bars: 4 }, { name: 'honour', bars: 12 }]),
  loopBar: 4,
  level: 1,
  instruments: {
    kick: deepKick, snare: arenaSnare, shaker: shaker(-0.35), ride: metal(0.3, 0.35), crash: wideCrash, swell, sub: subBass, growl: growlBass, choir, glass,
    drums: section(SKINS, hit, -0.15, 0.5), toms: section(SKINS, hit, 0.3, 0.5), harp: section(HARP, hit, 0.15, 0.6), basses: section(strokes(110), bounce, 0.3, 0.6, ['peaking', 500], ['highpass', 110]),
    bows: section(strokes(440), bounce, -0.25, 0.6, ['peaking', 1500]), violas: section(BOWED, draw(0.19), 0.2, 0.6), violins: section(BOWED, draw(0.26), -0.25, 0.6),
    horns: section(BLOWN, blow(360, 0.5), -0.2, 0.6, ['highpass', 230]), trombones: section(BLOWN, blow(850, 0.35), 0.25, 0.5, ['peaking', 650], ['highpass', 250]), trumpets: section(BLOWN, blow(1200, 0.45), 0.15, 0.6),
  },
  at(step) {
    const now = step / STEPS_PER_BAR, b = Math.floor(now), k = step % STEPS_PER_BAR;
    const [low, tones] = CHORDS[HARMONY[b] as keyof typeof CHORDS];
    return ARRANGEMENT.flatMap(([from, to, ...parts]) => (now >= from && now < to ? parts.flatMap((part) => part({ b, k, low, tones })) : []));
  },
};
