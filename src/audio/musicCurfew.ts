/**
 * "Curfew": a menu piece in C sharp minor at 116 BPM. The evening before the race: patient, and wide awake.
 *
 * It is built on one table of four lines of eight notes (LINES). Each line begins with the same three notes and
 * reaches one step higher than the one before. The table is heard at three speeds: as the sixteenths of the sequence
 * from the first bar on, as the theme, eight times as slow, and in the end twice as fast above its own slow self.
 * Under the theme the bass goes the other way, C# B A G# F# E, a step down every two bars, so that the notes of the
 * sequence, which never change, mean something else every time. They change once, by a semitone, in the bar before the
 * piece comes home.
 *
 *   sequence (4)  theme (16)  bridge (8)  hush (4)  double (16)  home (4), then on from the theme
 *
 * Composed for this game: it quotes no existing song, film score or broadcast theme.
 */
import { hz, SILENT, type Instrument, type Rig } from './musicInstruments';
import { arenaSnare, glass, growlBass, horns, metal, shaker, subBass, swell } from './musicKit';
import { loopEvents, note, sectionLayout, STEPS_PER_BAR, type MusicEvent, type Score } from './musicScore';

const BPM = 116;
const STEP = 60 / BPM / 4;

const LINES = [
  'G#4 G#4 B4 D#5 C#5 B4 C#5 G#4',
  'G#4 G#4 B4 E5 D#5 C#5 D#5 B4',
  'G#4 G#4 B4 F#5 E5 D#5 E5 C#5',
  'G#4 G#4 B4 G#5 F#5 E5 F#5 D#5',
].map((line) => line.split(' ').map(note));
/** where the notes of a line begin when it is sung, how long they last (two bars in all) and how loud they are */
const SUNG = [[0, 3, 0.8], [3, 3, 0.75], [6, 2, 0.85], [8, 8, 1], [16, 3, 0.9], [19, 3, 0.8], [22, 2, 0.85], [24, 8, 0.8]] as const;
/** what falls from the top notes of the table, in the bridge: [bar, step, note, length] */
const FALLING = [
  [0, 0, 'G#5', 12], [0, 12, 'F#5', 4], [1, 0, 'E5', 14],
  [2, 0, 'F#5', 12], [2, 12, 'E5', 4], [3, 0, 'D#5', 14],
  [4, 0, 'E5', 12], [4, 12, 'D#5', 4], [5, 0, 'C#5', 14],
  [6, 0, 'D#5', 12], [6, 12, 'C#5', 4], [7, 0, 'B4', 14],
] as const;
/** and what rises to meet it */
const RISING = [
  [1, 4, 'B3', 4], [1, 8, 'C#4', 4], [1, 12, 'E4', 6],
  [3, 4, 'C#4', 4], [3, 8, 'D#4', 4], [3, 12, 'F#4', 6],
  [5, 4, 'D#4', 4], [5, 8, 'E4', 4], [5, 12, 'G#4', 6],
] as const;

/** the lowest note, and a chord above it whose voices hardly move */
const CHORDS: Readonly<Record<string, readonly [number, readonly number[]]>> = {
  'C#m': [37, [52, 56, 59, 63]],
  B: [35, [51, 54, 59, 61]],
  A: [33, [52, 56, 59, 61]],
  'G#m': [32, [51, 54, 59, 61]],
  'F#m': [30, [52, 57, 61, 64]],
  E: [28, [52, 56, 59, 63]],
  // the only dominant
  'G#': [32, [51, 54, 60, 63]],
};
const DESCENT = 'C#m B A G#m F#m E A';
const HARMONY = [
  'C#m C#m C#m C#m', // sequence
  `${DESCENT} B`.replace(/\S+/g, '$& $&'), // theme
  'A A B B C#m C#m G#m G#m', // bridge
  'A A A B', // hush
  `${DESCENT} B ${DESCENT} G#`, // double
  'C#m C#m A B', // home
].join(' ').split(' ');

/** How far the sequence is open: its filter opens and closes over whole sections. [bar, 0 to 1] */
const OPENING = [[0, 0.14], [4, 0.26], [16, 0.74], [19, 0.82], [20, 0.35], [27, 0.92], [28, 0.1], [31, 0.3], [32, 0.55], [40, 0.8], [47, 1], [52, 0.26]] as const;
function opening(bar: number): number {
  const i = OPENING.findIndex(([at]) => at > bar), [from, a] = OPENING[i - 1], [to, b] = OPENING[i];
  return a + ((b - a) * (bar - from)) / (to - from);
}

// ───────────────────────────── instruments ─────────────────────────────

const echoes = new WeakMap<Rig, GainNode>();
/** An echo that jumps from side to side every dotted eighth, darker each time. It lasts as long as its rig. */
function bounce(rig: Rig): GainNode {
  const made = echoes.get(rig);
  if (made) return made;
  const into = rig.gain(), one = rig.ctx.createDelay(1), two = rig.ctx.createDelay(1), dark = rig.filter('lowpass', 2600);
  const falls = [rig.gain(0.62), rig.gain(0.62)], sides = [rig.pan(0.85), rig.pan(-0.85)];
  one.delayTime.value = two.delayTime.value = 3 * STEP;
  into.connect(one).connect(dark).connect(sides[0]).connect(rig.mix);
  dark.connect(falls[0]).connect(two).connect(sides[1]).connect(rig.mix);
  two.connect(falls[1]).connect(one);
  rig.keep([into, one, two, dark, ...falls, ...sides], [], 1e9);
  echoes.set(rig, into);
  return into;
}

/** 3-3-2: the weight of the theme's own rhythm */
const ACCENTS = [1, 0.3, 0.55, 0.95, 0.35, 0.5, 0.85, 0.4];
/**
 * The sequence, on a machine like the old ones: two saws and a square below them, one filter, one gate. An event is a
 * line of the table; its velocity is how far the filter is open. Open, the notes are longer too.
 */
const row =
  (level: number, spread: number): Instrument =>
  (rig, e, t, len) => {
    const step = len / e.notes.length, end = t + len + 0.02;
    const soft = rig.filter('lowpass', 200, 0), sharp = rig.filter('lowpass', 200, 7), g = rig.gain(0);
    const players = ([['sawtooth', 1, -5, -spread, 1], ['sawtooth', 1, 6, spread, 1], ['square', 0.5, 0, 0, 0.7]] as const).map(([wave, ratio, cents, place, share]) => {
      const o = rig.osc(wave, 200, cents), p = rig.pan(place), s = rig.gain(share);
      o.connect(s).connect(p).connect(soft);
      return { o, ratio, nodes: [p, s] };
    });
    soft.connect(sharp).connect(g).connect(rig.pump);
    e.notes.forEach((m, i) => {
      const at = t + i * step, accent = ACCENTS[i], open = 150 * 2 ** (5.4 * e.vel) * (0.7 + 0.5 * accent);
      for (const { o, ratio } of players) o.frequency.setValueAtTime(hz(m) * ratio, at);
      soft.frequency.setValueAtTime(open * 2.4, at);
      soft.frequency.exponentialRampToValueAtTime(open * 0.8, at + step * 0.96);
      sharp.frequency.setValueAtTime(open * 1.6, at);
      sharp.frequency.exponentialRampToValueAtTime(open * 0.7, at + step * 0.96);
      const peak = level * (0.7 + 0.3 * accent) * (0.5 + 0.5 * e.vel), held = step * (0.5 + 0.35 * e.vel);
      g.gain.setValueAtTime(SILENT, at);
      g.gain.linearRampToValueAtTime(peak, at + 0.004);
      g.gain.linearRampToValueAtTime(peak * 0.55, at + held);
      g.gain.linearRampToValueAtTime(SILENT, at + step * 0.97);
    });
    const send = rig.gain(0.4), far = rig.gain(0.14);
    g.connect(send).connect(bounce(rig));
    g.connect(far).connect(rig.room);
    const sources = players.map(({ o }) => o);
    for (const o of sources) {
      o.start(t);
      o.stop(end);
    }
    rig.keep([...players.flatMap(({ nodes }) => nodes), soft, sharp, g, send, far], sources, end);
  };

/** The voice of the theme. It slides into a note from the second one it is given, and trembles when it is held. */
const voice: Instrument = (rig, e, t, len) => {
  const [to, from = to] = e.notes, end = t + len + 0.26;
  const lp = rig.filter('lowpass', 900, 1.5);
  lp.frequency.setValueAtTime(700 + 900 * e.vel, t);
  lp.frequency.linearRampToValueAtTime(1000 + 3600 * e.vel, t + 0.11);
  lp.frequency.linearRampToValueAtTime(800 + 2000 * e.vel, t + Math.max(0.3, len));
  const g = rig.gain();
  rig.gate(g, t, e.vel * 0.15, 0.03, t + len, 0.24);
  const shake = rig.osc('sine', 4.7), depth = rig.gain(0);
  depth.gain.setValueAtTime(0, t + 0.25);
  depth.gain.linearRampToValueAtTime(8, t + 1.1);
  shake.connect(depth);
  const places: AudioNode[] = [];
  const sources = ([['sawtooth', -6, -0.35], ['sawtooth', 6, 0.35], ['triangle', 0, 0]] as const).map(([wave, cents, place]) => {
    const o = rig.osc(wave, hz(to), cents), p = rig.pan(place);
    o.frequency.setValueAtTime(hz(from), t);
    o.frequency.exponentialRampToValueAtTime(hz(to), t + 0.07);
    depth.connect(o.detune);
    o.connect(p).connect(lp);
    places.push(p);
    return o;
  });
  lp.connect(g).connect(rig.mix);
  const far = rig.gain(0.42), send = rig.gain(0.3);
  g.connect(far).connect(rig.room);
  g.connect(send).connect(bounce(rig));
  for (const o of [...sources, shake]) {
    o.start(t);
    o.stop(end);
  }
  rig.keep([...places, lp, g, depth, far, send], [...sources, shake], end);
};

/** Chords from an old string machine: two saws a note, one to each side, that drift against each other. They make way for the kick. */
const haze: Instrument = (rig, e, t, len) => {
  const end = t + len + 1.2, open = 320 * 2 ** (3.6 * e.vel);
  const lp = rig.filter('lowpass', open, 0.8);
  lp.frequency.setValueAtTime(open * 0.6, t);
  lp.frequency.linearRampToValueAtTime(open, t + len * 0.6);
  lp.frequency.linearRampToValueAtTime(open * 0.7, end);
  const g = rig.gain(), sides = [rig.pan(-0.75), rig.pan(0.75)];
  rig.gate(g, t, 0.035 + 0.025 * e.vel, Math.min(0.7, len / 3), t + len, 1.1);
  const drift = rig.osc('sine', 0.6), depth = rig.gain(6);
  drift.connect(depth);
  const sources = e.notes.flatMap((m, i) => sides.map((side, s) => {
    const o = rig.osc('sawtooth', hz(m), (s ? 7 : -7) + i);
    if (s) depth.connect(o.detune);
    o.connect(side);
    o.start(t + ((2 * i + s) * 0.382) % 1 / hz(m));
    o.stop(end);
    return o;
  }));
  drift.start(t);
  drift.stop(end);
  for (const side of sides) side.connect(lp);
  lp.connect(g).connect(rig.pump);
  const far = rig.gain(0.4);
  g.connect(far).connect(rig.room);
  rig.keep([...sides, lp, g, far, depth], [...sources, drift], end);
};

/** A chord struck once and left to its echoes. */
const struck: Instrument = (rig, e, t) => {
  const end = t + 0.3, lp = rig.filter('lowpass', 500, 4);
  lp.frequency.setValueAtTime(700 * 2 ** (2.8 * e.vel), t);
  lp.frequency.exponentialRampToValueAtTime(400, t + 0.24);
  const g = rig.gain();
  rig.pluck(g, t, e.vel * 0.4, 0.28);
  const sources = e.notes.map((m, i) => {
    const o = rig.osc('sawtooth', hz(m), i % 2 ? 6 : -6);
    o.connect(lp);
    o.start(t);
    o.stop(end);
    return o;
  });
  lp.connect(g).connect(rig.mix);
  const far = rig.gain(0.5), send = rig.gain(0.7);
  g.connect(far).connect(rig.room);
  g.connect(send).connect(bounce(rig));
  rig.keep([lp, g, far, send], sources, end);
};

/** A kick with felt on its beater. */
const felt: Instrument = (rig, e, t) => {
  const o = rig.osc('sine', 118);
  o.frequency.setValueAtTime(118, t);
  o.frequency.exponentialRampToValueAtTime(46, t + 0.06);
  const g = rig.gain();
  g.gain.setValueAtTime(SILENT, t);
  g.gain.linearRampToValueAtTime(e.vel * 0.72, t + 0.004);
  g.gain.setValueAtTime(e.vel * 0.72, t + 0.05);
  g.gain.exponentialRampToValueAtTime(SILENT, t + 0.34);
  const tap = rig.noise(t), lp = rig.filter('lowpass', 1500), tg = rig.gain();
  rig.pluck(tg, t, e.vel * 0.3, 0.025);
  o.connect(g).connect(rig.mix);
  tap.connect(lp).connect(tg).connect(rig.mix);
  o.start(t);
  o.stop(t + 0.35);
  tap.stop(t + 0.03);
  rig.keep([g, lp, tg], [o, tap], t + 0.35);
  rig.duck(t, 0.5 * e.vel, 0.26);
};

/** One tooth of a ratchet: somebody is still at work in the garage. */
const tooth: Instrument = (rig, e, t) => {
  const n = rig.noise(t), bp = rig.filter('bandpass', 3100, 4), g = rig.gain(), p = rig.pan(0.6);
  rig.pluck(g, t, e.vel * 2.2, 0.03);
  n.connect(bp).connect(g).connect(p).connect(rig.mix);
  const far = rig.gain(0.5);
  g.connect(far).connect(rig.room);
  n.stop(t + 0.035);
  rig.keep([bp, g, p, far], [n], t + 0.035);
};

// ───────────────────────────── parts ─────────────────────────────

/** Bar of the section and of the piece, step in the bar, the bar's lowest note and chord → events. */
interface Now {
  b: number;
  bar: number;
  k: number;
  low: number;
  tones: readonly number[];
}
type Part = (now: Now) => MusicEvent[];

const ev = (name: string, notes: readonly number[], dur: number, vel: number, late?: number): MusicEvent => ({ voice: name, notes, dur, vel, ...(late && { late }) });
/** parts that play from bar `from` of the section on, up to bar `to`; for them bar `from` is the first */
const bars =
  (from: number, to: number, ...parts: Part[]): Part =>
  (now) =>
    now.b >= from && now.b < to ? parts.flatMap((part) => part({ ...now, b: now.b - from })) : [];
/** air that leads into what comes after so many bars */
const rise = (vel: number, length = 1): Part => ({ b, k }) => (b || k ? [] : [ev('swell', [], length * STEPS_PER_BAR, vel)]);

/** A line of the table for the machines. Over the dominant its B is a leading note. */
const tuned = (line: number, tones: readonly number[], octave: number): number[] => LINES[line].map((n) => (n % 12 === 11 && tones.includes(60) ? n + 1 : n) + 12 * octave);
/** The sequence goes through `order` of the table, a line each half bar. At the end of every fourth bar it takes a breath. */
const sequence =
  (...order: number[]): Part =>
  ({ b, bar, k, tones }) => {
    if (k % 8) return [];
    const line = tuned(order[(2 * b + (k >> 3)) % order.length], tones, -1), length = b % 4 === 3 && k ? 5 : 8;
    return [ev('row', line.slice(0, length), length, opening(bar + k / STEPS_PER_BAR))];
  };
/** The same a dotted eighth later, two octaves up: a canon that glitters above the end. */
const glitter =
  (vel: number): Part =>
  ({ b, k, tones }) =>
    k % 8 === 3 ? [ev('glitter', tuned((2 * b + (k >> 3)) % 4, tones, 1), 8, vel)] : [];

/** The table sung, a velocity for each line: a line in two bars, or in four at `pace` 2. */
const sung =
  (name: string, pace: number, vels: readonly number[], first = 0, octave = 0): Part =>
  ({ b, k }) => {
    const at = b * STEPS_PER_BAR + k, nth = Math.floor(at / (32 * pace)), line = LINES[(first + nth) % 4];
    const i = SUNG.findIndex(([from]) => from * pace === at % (32 * pace));
    if (i < 0) return [];
    const [, dur, weight] = SUNG[i], slides = name === 'voice' && i > 2 && i !== 6;
    return [ev(name, [line[i], ...(slides ? [line[i - 1]] : [])].map((n) => n + 12 * octave), dur * pace - 0.3, vels[nth % vels.length] * weight)];
  };
const written =
  (melody: readonly (readonly [number, number, string, number])[], name: string, vel: number): Part =>
  ({ b, k }) =>
    melody.filter(([bar, at]) => bar === b && at === k).map(([, , n, dur]) => ev(name, [note(n)], dur - 0.3, vel));

/** the chord, held until it changes */
const chords =
  (...vels: number[]): Part =>
  ({ bar, b, k, tones }) => {
    if (k || (b && HARMONY[bar - 1] === HARMONY[bar])) return [];
    let long = 1;
    while (HARMONY[bar + long] === HARMONY[bar]) long++;
    return [ev('haze', tones, long * STEPS_PER_BAR, vels[Math.floor(b / 4) % vels.length])];
  };
/** The bass, a pattern for each bar: [step, length, velocity]. */
const bass =
  (...patterns: (readonly (readonly [number, number, number])[])[]): Part =>
  ({ b, k, low }) =>
    patterns[b % patterns.length].filter(([at]) => at === k).map(([, dur, vel]) => ev('sub', [low], dur, vel));
const growl =
  (vel: number, ...steps: readonly number[]): Part =>
  ({ k, low }) =>
    steps.includes(k) ? [ev('growl', [low + (k === 11 ? 24 : 12)], 1.6, k ? vel * 0.85 : vel)] : [];
const stab =
  (vel: number, ...patterns: (readonly number[])[]): Part =>
  ({ b, k, tones }) =>
    patterns[b % patterns.length].includes(k) ? [ev('struck', tones.map((m) => m + 12), 2, vel)] : [];

/** Drums as a machine shows them: a text for each bar, a digit is a hit and how hard it is. */
const beat =
  (name: string, ...patterns: string[]): Part =>
  ({ b, k }) => {
    const vel = Number(patterns[b % patterns.length][k]) / 9;
    return vel ? [ev(name, [], 1, vel, name === 'shaker' && k % 2 ? 0.1 : 0)] : [];
  };
const heart = beat('kick', '5..3............');
/** thirty-seconds that wind up to the end of the bar */
const ratchet: Part = ({ k }) => (k < 11 ? [] : [ev('tooth', [], 0.5, 0.1 * (k - 7)), ev('tooth', [], 0.5, 0.1 * (k - 6.5), 0.5)]);

const LONG = [[0, 13, 0.42], [14, 2, 0.3]] as const;
const SLOW = [[0, 5.5, 0.55], [6, 5.5, 0.44], [12, 3.5, 0.5]] as const;
/** 3-3-2 twice, and once it runs on into the next bar */
const PUSH = [[0, 2.7, 0.6], [3, 2.7, 0.5], [6, 1.8, 0.54], [8, 2.7, 0.58], [11, 2.7, 0.48], [14, 1.8, 0.54]] as const;
const RUNS = [[0, 2.7, 0.6], [3, 2.7, 0.5], [6, 1.8, 0.54], [8, 1.8, 0.58], [10, 0.9, 0.4], [11, 0.9, 0.48], [12, 1.8, 0.5], [14, 0.9, 0.54], [15, 0.9, 0.44]] as const;
const SECTIONS: readonly { name: string; bars: number; parts: readonly Part[] }[] = [
  { name: 'sequence', bars: 4, parts: [sequence(0), rise(0.25, 2), bars(1, 4, heart), bars(2, 4, chords(0.3), bass(LONG)), bars(3, 4, rise(0.45))] },
  {
    name: 'theme',
    bars: 16,
    parts: [
      sung('voice', 2, [0.52, 0.6, 0.68, 0.78]), chords(0.36, 0.45, 0.54, 0.62), bars(7, 8, ratchet), bars(15, 16, ratchet, rise(0.5)),
      bars(0, 4, sequence(0), heart, bass(LONG)),
      bars(
        4, 8,
        sequence(0, 1), bass(SLOW), stab(0.5, [], [6], [], [6]),
        beat('kick', '6...5...6...5...', '6...5...6...5..3', '6...5...6...5...', '6...5...6..35...'),
        beat('tick', '..4...4...4...4.', '..4...4...4..24.', '..4..24...4...4.', '..4...4.2.4.....'),
      ),
      bars(
        8, 12,
        sequence(0, 1, 0, 2), bass(PUSH, PUSH, PUSH, RUNS), stab(0.5, [6], [6, 14]), beat('tick', '..5...5...5...5.', '..5...5..25...52'),
        beat('kick', '6...6...6...6...', '6...6...6...6.3.', '6...6...6...6...', '6...6...6..46...'),
        beat('shaker', '3.6.3.6.3.6.3.6.', '3.6.3.6.3.6236.3', '3.6.3.6236.3.6.3', '3.6236.3.6.3....'),
      ),
      bars(
        12, 16,
        sequence(0, 1, 2, 3), bass(PUSH, RUNS), stab(0.55, [6, 14], [3, 11]),
        beat('kick', '7...6...7...6...', '7...6...7...6..3', '7...6...7.4.6...', '7...6...7.......'),
        beat('clap', '....4.......4...', '....4.......4..2', '....4..2....4...', '....4...........'),
        beat('shaker', '4263426342634263', '4263426342632463', '4263246342634263', '42634263........'),
        beat('tick', '..5...5...5...5.', '..5..25...5...52', '..52..5...5..25.', '..5...5.........'),
      ),
      // while the slow line holds its long notes the glass has the quick one already
      bars(8, 16, (now) => (now.b % 2 ? sung('glass', 1, [0.5], now.b >> 1, 1)({ ...now, b: 0 }) : [])),
    ],
  },
  {
    name: 'bridge',
    bars: 8,
    parts: [
      sequence(3, 2, 1, 0), chords(0.66, 0.74), written(FALLING, 'voice', 0.8), written(RISING, 'horns', 0.62), bars(4, 8, stab(0.5, [6], [14])),
      bass([[0, 9.5, 0.6], [10, 5.5, 0.5]], [[0, 6.5, 0.6], [7, 2.5, 0.42], [10, 5.5, 0.5]]),
      beat('clap', '........5.......', '........5.....2.'), beat('ride', '4...3...4...3...', '4...3...4...3.2.'),
      bars(
        0, 7,
        beat('kick', '8.........6.....', '8......4..6.....', '8.........6.....', '8......4..6..4..'),
        beat('shaker', '4.6.4.6.4.6.4.6.', '4.6.4.624.6.4.62', '4.6.4.6.4.624.6.', '4.624.6.4.6.4.62'),
      ),
    ],
  },
  {
    name: 'hush',
    bars: 4,
    parts: [chords(0.3), bars(0, 1, bass([[0, 15, 0.4]])), bars(1, 4, sequence(0)), bars(1, 3, sung('glass', 2, [0.6])), bars(2, 4, heart), bars(3, 4, rise(0.6), ratchet)],
  },
  {
    name: 'double',
    bars: 16,
    parts: [
      sequence(0, 1, 2, 3), chords(0.42, 0.46, 0.5, 0.54), bass(PUSH, PUSH, PUSH, RUNS), bars(15, 16, ratchet),
      sung('voice', 1, [0.8, 0.84, 0.88, 0.94]), sung('horns', 2, [0.74], 0, -1),
      beat(
        'kick', '8...7...8...7...', '8...7...8...7..4', '8...7...8...7...', '8...7...8.4.7.4.',
        '8...7...8...7...', '8...7..48...7...', '8...7...8...7..4', '8...7...8.......',
      ),
      beat('shaker', '4364436443644364', '4364436443644634', '4364463443644364', '4364436446344364'), beat('open', '..5...5...5...5.', '..5...5...5...52'),
      bars(4, 16, stab(0.5, [3, 11], [6, 14]), beat('clap', '....6.......6...', '....6.......6..2', '....6..2....6...', '....6..2....6.23')),
      bars(8, 16, glitter(0.62), growl(0.6, 0, 3, 6, 8, 11, 14), beat('ride', '5...4...5...4...', '5...4...5...4.3.')),
    ],
  },
  {
    name: 'home',
    bars: 4,
    parts: [
      sequence(0, 1, 0, 0), chords(0.45), bass(LONG), ({ b, k }) => (b || k ? [] : [ev('voice', [note('C#5'), note('D#5')], 28, 0.72)]),
      bars(0, 2, beat('kick', '7...5...6...5...'), beat('tick', '..4...4...4...4.', '..4...4...4..24.')),
      bars(2, 4, heart, sung('glass', 1, [0.45], 0, 1)), bars(3, 4, rise(0.45)),
    ],
  },
];
const BARS = HARMONY.length;
const layout = sectionLayout(SECTIONS);

export const CURFEW: Score = {
  scene: 'menu',
  title: 'Curfew',
  bpm: BPM,
  stepSeconds: STEP,
  totalSteps: BARS * STEPS_PER_BAR,
  layout,
  loopBar: 4,
  level: 1.5,
  instruments: {
    row: row(0.2, 0.5), glitter: row(0.085, 0.8), voice, haze, struck, kick: felt, tooth, sub: subBass, growl: growlBass, glass, horns,
    clap: arenaSnare, shaker: shaker(0.4), tick: metal(0.05, -0.35), open: metal(0.17, 0.25), ride: metal(0.3, -0.3), swell,
  },
  at: loopEvents(BARS * STEPS_PER_BAR, (step) => {
    const bar = Math.floor(step / STEPS_PER_BAR), k = step % STEPS_PER_BAR;
    const i = layout.findIndex(({ startBar, bars: n }) => bar < startBar + n), [low, tones] = CHORDS[HARMONY[bar]];
    return SECTIONS[i].parts.flatMap((part) => part({ b: bar - layout[i].startBar, bar, k, low, tones }));
  }),
};
