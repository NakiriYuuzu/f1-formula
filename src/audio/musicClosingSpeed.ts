/**
 * "Closing Speed": a race piece in A minor at 144 BPM for low strings, brass, big drums and an electronic low end.
 *
 * It is built on one gesture, the call: two quick notes that climb a stack of fourths and land on the third one, an
 * eighth before the bar line, where only the drum is still to come: E A | D C B. The low strings play it small (the
 * chase), the horns sing it wide (the theme): on A, C and D over a bass that falls a tone each time, then on E. At first
 * the calls are two bars apart, then one: the car behind is closing in. In the traffic they run once round the circle of
 * fourths. Then a call goes out and nobody lands; eight bars later, in C minor, everybody does. The last three calls
 * climb in major thirds, A flat, C, E, and E leads back to the chase.
 *
 *   grid (4)  chase (8)  theme (16)  traffic (8)  air (8)  attack (16)
 *
 * Composed for this game: the melody quotes no existing song, film score or broadcast theme.
 */
import { arenaSnare, choir, deepKick, glass, growlBass, impact, metal, riser, shaker, subBass, swell, wideCrash } from './musicKit';
import { BLOWN, BOWED, blow, bounce, draw, hit, section, SKINS, strokes } from './musicOrchestra';
import { note, sectionLayout, STEPS_PER_BAR, type MusicEvent, type Score } from './musicScore';

// ───────────────────────────── the notes ─────────────────────────────

/** the bass, and four voices that move as little as they can from one chord to the next */
const CHORDS = {
  Am: [33, [57, 60, 64, 69]],
  G: [31, [55, 59, 62, 67]],
  C: [36, [55, 60, 64, 67]],
  Bb: [34, [53, 58, 62, 65]],
  Dm: [38, [57, 62, 65, 69]],
  E: [28, [56, 59, 64, 68]],
  F: [29, [57, 60, 64, 67]],
  Bbm: [34, [58, 61, 65, 70]],
  Bm: [35, [59, 62, 66, 71]],
  Cm: [36, [55, 60, 63, 67]],
  'Bb+7': [34, [57, 62, 65, 69]],
  G7: [31, [55, 59, 62, 65]],
  Eb: [39, [55, 58, 63, 67]],
  Db: [37, [53, 56, 61, 65]],
  Fm: [41, [56, 60, 65, 68]],
  Ab: [32, [56, 60, 63, 68]],
  'E^': [40, [56, 59, 64, 68]],
} as const;
type ChordName = keyof typeof CHORDS;
/** A chord comes with the call, an eighth before its bar. */
const HARMONY = `Am Am Am Am  Am Am Am Am Dm Dm F E  Am G C Bb Dm C E E  Am G C Bb Dm F G Am
  Am Am Am Am Am Bbm Bm Cm  F F Bb+7 Bb+7 G7 G7 G7 G7  Cm Bb Eb Db Fm Eb G G  Cm Bb Eb Db Fm Ab C E^`.split(/\s+/) as ChordName[];
const BARS = HARMONY.length, LOOP = 4;

/** [the bar a call lands in, its notes]. With five it is wide and lasts two bars, with four it is close and lasts one. */
type Calls = readonly (readonly [number, string])[];
const THEME: Calls = [
  [12, 'E4 A4 D5 C5 B4'], [14, 'G4 C5 F5 E5 D5'], [16, 'A4 D5 G5 F5 E5'], [18, 'B4 E5 A5 G#5 B5'],
  [20, 'E4 A4 D5 C5 B4'], [22, 'G4 C5 F5 E5 D5'], [24, 'A4 D5 G5 F5'], [25, 'C5 F5 Bb5 A5'], [26, 'D5 G5 C6 B5'], [27, 'E5 A5 D6 C6'],
  [44, 'G4 C5 F5 Eb5 D5'], [46, 'Bb4 Eb5 Ab5 G5 F5'], [48, 'C5 F5 Bb5 Ab5 G5'], [50, 'D5 G5 C6 B5 D6'],
  [52, 'G4 C5 F5 Eb5 D5'], [54, 'Bb4 Eb5 Ab5 G5 F5'], [56, 'C5 F5 Bb5 Ab5'], [57, 'Eb5 Ab5 Db6 C6'], [58, 'G5 C6 F6 E6'], [59, 'B5 E6 A6 G#6'],
];
/** The last bars of the traffic, a semitone higher each; the fifth call breaks off before it lands. */
const GEARS: Calls = [[32, 'E2 A2 D3 C3'], [33, 'F2 Bb2 Eb3 Db3'], [34, 'F#2 B2 E3 D3'], [35, 'G2 C3 F3 Eb3'], [36, 'E3 A3']];
const RISING: Calls = [[40, 'D4 G4 C5 B4'], [41, 'F4 Bb4 Eb5 D5'], [42, 'G4 C5 F5 Eb5'], [43, 'B4 Eb5 Ab5 G5']];
/** What answers in the second bar of a wide call. */
const ANSWERS: Calls = [[53, 'D5 G5 Bb5 Ab5'], [55, 'F5 Bb5 Db6 C6']];
/** [steps from the bar line, length] */
const WIDE = [[-6, 2], [-4, 2], [-2, 10], [8, 6], [14, 10]] as const;
const CLOSE = [[-6, 2], [-4, 2], [-2, 8], [6, 4]] as const;
/** The call in small, from bar 2 on, on five places of the bar: E A D, C B. The last bar of the piece ends like bar 11; under the theme the roots of the chords take this rhythm. */
const RIFF = ['A1 A1 E1 A1 D2', 'C2 B1 G1 E1 A1', 'A1 A1 E1 A1 D2', 'C2 B1 G1 E1 A1', 'A1 A1 E1 A1 D2', 'C2 B1 A1 C2 D2', 'D2 D2 A1 D2 G2', 'F2 E2 C2 D2 F2', 'F2 C2 A1 F1 E1', 'E1 B1 E1 G#1 A1'];
const PLACES = [[3, 2.4], [6, 3], [10, 1.7], [12, 1.7], [14, 4.6]] as const;
/** Alone after the call that nobody answered: [step, note, length] */
const ALONE = [[0, 'D5', 8], [8, 'C5', 6], [14, 'B4', 9], [24, 'A4', 4], [28, 'D5', 4], [32, 'G5', 8], [40, 'F5', 6], [46, 'E5', 14]] as const;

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
/** One sound at step `at`. */
const once =
  (voice: string, at: number, vel: number, dur = 1, notes: readonly number[] = []): Part =>
  ({ k }) => (k === at ? [ev(voice, notes, dur, vel)] : []);

const sing =
  (calls: Calls, voice: string, vel: number, ...octaves: number[]): Part =>
  ({ b, k }) =>
    calls.flatMap(([bar, names]) => {
      const notes = names.split(' ').map(note), rhythm = notes.length > 4 ? WIDE : CLOSE, i = rhythm.findIndex(([at]) => at === (b - bar) * STEPS_PER_BAR + k), m = notes[i];
      return m === undefined ? [] : [ev(voice, octaves.map((o) => m + 12 * o), (rhythm[i] as readonly [number, number])[1], i > 1 ? vel : vel * 0.85)];
    });
const riff =
  (voice: string, vel: number, ...octaves: number[]): Part =>
  ({ b, k, low }) => {
    const i = PLACES.findIndex(([at]) => at === k), names = RIFF[b === BARS - 1 ? 9 : b - 2];
    if (i < 0) return [];
    const m = names ? note(names.split(' ')[i] as string) : i !== 2 ? low : low > 33 ? low - 5 : low + 7;
    return [ev(voice, octaves.map((o) => m + 12 * o), (PLACES[i] as readonly [number, number])[1], i > 3 ? vel : vel * 0.82)];
  };
/** Trombones: the fourth over the bass, and the third it falls to. */
const stabs: Part = ({ b, k, low, tones }) => {
  if (k === 14) return [ev('trombones', [low + 12, low + 19, low + (b % 2 ? 24 : 29)], 4, 0.72)];
  return k === 3 && b % 2 ? [ev('trombones', [low + 12, low + 19, low + (tones.some((m) => (m - low) % 12 === 4) ? 28 : 27)], 2.4, 0.62)] : [];
};

/** Bass under a wide melody: long, and two notes that lead to the next chord. */
const walk =
  (voice: string, vel: number, octave: number): Part =>
  ({ b, k, low }) => {
    const next = CHORDS[HARMONY[b + 1 === BARS ? LOOP : b + 1] as ChordName][0], up = 12 * octave;
    if (k === 14) return [ev(voice, [low + up], 11.6, vel)];
    if (k === 10) return [ev(voice, [(next > 33 ? next - 5 : next + 7) + up], 1.7, vel * 0.85)];
    return k === 12 ? [ev(voice, [next - (next === low ? 0 : 1) + up], 1.7, vel * 0.9)] : [];
  };

/** Bows in sixteenths: the chord up and down, leaning on the places of the riff. */
const FIGURE = [0, 1, 2, 3, 1, 2, 3, 2, 1, 0, 3, 1, 2, 1, 3, 2];
const HARD = [6, 4, 4, 8, 4, 5, 8, 4, 5, 4, 8, 4, 8, 4, 9, 4];
const figure =
  (vel: number, more: number, ...octaves: number[]): Part =>
  ({ b, k, tones }) => [ev('bows', octaves.map((o) => (tones[FIGURE[(k + 5 * (b % 2)) % 16] as number] as number) + 12 * o), 1, ((vel + more * ((b % 4) + k / 16)) * (HARD[k] as number)) / 9)];
/** Basses in eighths. */
const chug =
  (vel: number): Part =>
  ({ k, low }) => (k % 2 ? [] : [ev('basses', [low + 12 + (k === 6 ? 12 : 0)], 1.4, k % 4 ? vel : vel * 0.8)]);
/** They fill the holes that the riff leaves, and climb. */
const chase: Part = ({ b, k, tones }) => {
  const i = ((b - 4) >> 1) + (k % 4 === 1 ? 1 : 0);
  return [0, 1, 4, 5, 7, 8, 9].includes(k) ? [ev('bows', [(tones[i % 4] as number) + (i > 3 ? 12 : 0)], 1, k % 4 ? 0.48 : 0.66)] : [];
};
/** Up to the next call in the second bar of a wide one. */
const run =
  (vel: number): Part =>
  ({ b, k, tones }) => (b % 2 && k > 3 && k < 10 ? [ev('bows', [(tones[(k - 4) % 4] as number) + (k > 7 ? 36 : 24)], 1, vel + 0.05 * (k - 4))] : []);

/** Trombones when the call lands: roots and fifths, for the third is what the tune falls to. */
const wall =
  (vel: number, dur = 9): Part =>
  ({ k, low, tones }) => (k === 14 ? [ev('trombones', [low + 12, ...tones.filter((m) => ((m - low) % 12) % 7 === 0).slice(0, 2)], dur, vel)] : []);

/** Once round the circle of fourths, three calls a bar, thrown from side to side. */
const circle: Part = ({ b, k }) => {
  const nth = Math.min(2, Math.floor(k / 5)), at = k - nth * 5, call = (b % 4) * 3 + nth;
  if (at > 2) return [];
  const m = 40 + ((call * 5) % 12) + 5 * at + (call % 2 ? 12 : 0), lands = at === 2;
  return [ev(call % 2 ? 'horns' : 'trombones', [m], lands ? 2.6 : 0.9, lands ? 0.95 : 0.8), ev(call % 2 ? 'bows' : 'basses', [m, m + 12], lands ? 2 : 0.9, lands ? 0.9 : 0.7)];
};
const swung =
  (part: Part): Part =>
  (now) =>
    part(now).map((e) => (now.k % 2 ? { ...e, late: 0.08 } : e));
const snare = (...bars: string[]): Part[] => [beat('snare', 0, ...bars), beat('toms', 19, ...bars)];

/** Who plays when: from this bar (.875 is its last eighth, where the calls land) to that one. */
const ARRANGEMENT: readonly (readonly [number, number, ...Part[]])[] = [
  // grid
  [0, 1, once('impact', 0, 0.7), once('crash', 0, 0.4)],
  [0, 3, once('sub', 0, 0.45, 15, [33])],
  [0, 4, figure(0.4, 0.06, 0), beat('tick', 0, '5...3...4...3...', '5...3...4...3...', '5.2.3.2.4.2.3.2.', '5.2.3.2.4.2.4.5.')],
  [1, 3, beat('drums', 0, '5.............4.', '6.......3...4.5.')],
  [2, 3.6, riff('trombones', 0.55, 1)],
  [3, 4, once('swell', 0, 0.7, 14), beat('drums', 0, '6..5..6.6.8.9...')],
  [3.6, 3.875, riff('basses', 0.9, 0, 1), riff('trombones', 0.8, 1)],

  // chase
  [3.875, 11.8, riff('sub', 0.8, 0), riff('growl', 0.9, 1), riff('basses', 0.9, 0, 1)],
  [4, 11, beat('drums', 0, '9.............7.', '8.........4.....'), chase, ...snare('........9.......')],
  [4, 12, beat('kick', 0, '9.....6.......8.', '9..5......6...8.')],
  [4.8, 11.8, stabs],
  [6, 11, swung(beat('shaker', 0, '3.4.3.5.3.4.3.5.', '3.4.3.5.3.4.3554'))],
  [8, 11, beat('toms', 12, '....4..5....4.5.', '....4..5..5.6.7.')],
  [11, 12, beat('drums', 0, '8..6..7.6.8.9...'), once('swell', 0, 0.8, 14), ...snare('....4...5.6.7.8.')],

  // theme
  [11, 28, sing(THEME, 'horns', 0.94, -1)],
  [11.875, 12, once('crash', 14, 0.9), once('impact', 14, 0.7)],
  [11.875, 27.875, walk('sub', 0.66, 0), walk('growl', 0.66, 1)],
  [12, 27, beat('kick', 0, '8...7...8...7...', '8...7...8...7.6.'), ...snare('....8.......8...', '....8.......8..4')],
  [12, 28, chug(0.54), swung(beat('shaker', 0, '6485648564856485')), beat('ride', 0, '..7...7...7...7.'), beat('drums', 0, '7.............6.', '7.....4.......8.')],
  [12, 20, figure(0.45, 0, 1)],
  [15.875, 19.6, ({ k, low }) => (k === 14 ? [ev('violins', [low + 36, low + 43], 14, 0.4)] : [])],
  [19, 28, sing(THEME, 'violins', 0.85, 0)],
  [19.875, 20, once('crash', 14, 0.8)],
  [19.875, 27.875, wall(0.52)],
  [20, 24, run(0.4)],
  [20, 28, figure(0.46, 0, 0)],
  [23, 28, sing(THEME, 'trumpets', 0.6, 0)],
  [23, 27, beat('toms', 12, '..3..4..3..5..6.')],
  [27, 28, beat('kick', 0, '9...8...9.7.8...'), ...snare('....8...34455678')],

  // traffic
  [27.875, 28, once('crash', 14, 0.8)],
  [28, 32, circle, beat('kick', 0, '9....8....8.....'), beat('drums', 0, '9....8....8..456', '9....8....8.4567'), beat('hat', 0, '4343434343434343')],
  [28, 31.6, beat('sub', 0, '8....7....7.....'), beat('growl', 12, '8....7....7.....')],
  [31, 36, sing(GEARS, 'trombones', 0.9, 0, 1), sing(GEARS, 'basses', 0.95, 0, 1), sing(GEARS, 'horns', 0.85, 1), sing(GEARS, 'growl', 0.95, 0), sing(GEARS, 'sub', 0.8, -1)],
  [31.875, 32, once('crash', 14, 0.7)],
  [32, 35.8, figure(0.4, 0.1, 1)],
  [32, 36, beat('kick', 0, '9.....7.......9.', '9.....7.......9.', '9.....7.......9.', '9...8...9.......'), beat('drums', 0, '9.......6.7.9...', '9.......6.7.9...', '9.......6.7.9...', '9.7.7.7.8.9.9...')],
  [34, 36, beat('snare', 0, '3.3.4.4.4.4.5.5.', '5556667778......')],
  [35, 36, once('swell', 0, 0.8, 14)],

  // air
  [36, 40, beat('kick', 0, '3..2............'), ({ b, k }) => ALONE.filter(([at]) => at === (b - 36) * STEPS_PER_BAR + k).flatMap(([, name, dur]) => [ev('glass', [note(name)], dur, 0.8), ev('horns', [note(name) - 12], dur, 0.36)])],
  [36.4, 38, ({ b, k, low, tones }) => (b === 36 && k === 8 ? [ev('choir', tones, 20, 0.9), ev('sub', [low], 21, 0.4), ev('violins', [81], 52, 0.25)] : [])],
  [38, 39, ({ k, low, tones }) => (k ? [] : [ev('choir', tones, 28, 0.9), ev('sub', [low], 28, 0.4)])],
  [39, 43.6, sing(RISING, 'horns', 0.75, -1)], [41, 43.6, sing(RISING, 'violins', 0.7, 0)],
  [40, 43.6, figure(0.26, 0.13, 0), ({ b, k, low }) => (k % 2 ? [] : [ev('sub', [low], 1.6, 0.28 + 0.08 * ((b % 4) + k / 16))])],
  [40, 44, beat('drums', 0, '4.......3.......', '4...3...4...3.4.', '5.3.4.3.5.3.4.4.', '5454566677......')],
  [42, 43, once('riser', 0, 0.8, 26)],

  // attack
  [43, 57.5, sing(THEME, 'horns', 0.95, -1)], [57.5, 60, sing(THEME, 'horns', 0.95, -2)],
  [43, 60, sing(THEME, 'violins', 0.95, 0)],
  [43, 52, sing(THEME, 'trumpets', 0.75, 0)],
  [43.875, 44, once('crash', 14, 1), once('impact', 14, 0.9)],
  [43.875, 51.8, riff('sub', 0.8, 0), riff('growl', 0.95, 1), riff('basses', 0.85, 0, 1)],
  [43.875, 59.6, wall(0.68)],
  [44, 59, beat('kick', 0, '9...8...9...8...', '9...8...9...8.8.'), beat('toms', 12, '..4..5..4..5..7.', '..4..5..4.5.67..'), ...snare('....9.......9...', '....9.......9.34')],
  [44, 60, swung(beat('shaker', 0, '7586758675867586')), beat('ride', 0, '8.9.8.9.8.9.8.9.'), beat('drums', 0, '9.............7.', '8.....5.......9.')],
  [44, 52, figure(0.55, 0, 0), run(0.5)],
  [51.875, 59.6, walk('sub', 0.75, 0), walk('growl', 0.9, 1)],
  [52, 56, sing(ANSWERS, 'trumpets', 0.85, 0)],
  [52, 60, chug(0.75), figure(0.6, 0, 0, 1)],
  [55, 60, sing(THEME, 'trumpets', 0.9, -1)],
  [47.875, 48, once('crash', 14, 0.7)], [51.875, 52, once('crash', 14, 0.9)], [55.875, 56, once('crash', 14, 0.8)], [57.875, 58, once('crash', 14, 0.8)],
  [59, 60, beat('kick', 0, '9...8...9.7.8...'), ...snare('....9...45566789')],
  [59.6, 60, riff('sub', 0.8, 0), riff('growl', 0.9, 1), riff('basses', 0.9, 0, 1)],
];

export const CLOSING_SPEED: Score = {
  scene: 'race',
  title: 'Closing Speed',
  bpm: 144,
  stepSeconds: 60 / 144 / 4,
  totalSteps: BARS * STEPS_PER_BAR,
  layout: sectionLayout([{ name: 'grid', bars: 4 }, { name: 'chase', bars: 8 }, { name: 'theme', bars: 16 }, { name: 'traffic', bars: 8 }, { name: 'air', bars: 8 }, { name: 'attack', bars: 16 }]),
  loopBar: LOOP,
  level: 0.8,
  instruments: {
    kick: deepKick, snare: arenaSnare, shaker: shaker(-0.35), tick: metal(0.04, 0.35), hat: metal(0.06, 0.3), ride: metal(0.3, 0.35), crash: wideCrash, swell, impact, riser, sub: subBass, growl: growlBass, choir, glass,
    drums: section(SKINS, hit, -0.15, 0.5), toms: section(SKINS, hit, 0.3, 0.5), basses: section(strokes(110), bounce, 0.3, 0.6, ['peaking', 500], ['highpass', 110]), bows: section(strokes(440), bounce, -0.25, 0.6, ['peaking', 1500]),
    violins: section(BOWED, draw(0.28), -0.25, 0.5), horns: section(BLOWN, blow(420, 0.55), -0.2, 0.5, ['highpass', 230]),
    trombones: section(BLOWN, blow(850, 0.35), 0.25, 0.5, ['peaking', 650], ['highpass', 250]), trumpets: section(BLOWN, blow(1200, 0.5), 0.15, 0.5),
  },
  at(step) {
    const now = step / STEPS_PER_BAR, b = Math.floor(now), k = step % STEPS_PER_BAR;
    const [low, tones] = CHORDS[HARMONY[k < 14 ? b : b + 1 === BARS ? LOOP : b + 1] as ChordName];
    return ARRANGEMENT.flatMap(([from, to, ...parts]) => (now >= from && now < to ? parts.flatMap((part) => part({ b, k, low, tones })) : []));
  },
};
