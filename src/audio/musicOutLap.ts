/**
 * "Out Lap": a menu piece in B minor and D major at 146 BPM: straight eighths, held back, as on the lap that warms the tyres.
 *
 * One figure of four notes runs through all of it: up a fourth, back a step, up a third, F# B A C#. For the first third
 * it is a riff: a guitar plays it among muted eighths, always in the same odd place. Then another guitar comes in with it
 * on the beat, an octave higher and six sixteenths earlier, and what was the riff turns out to be its echo: a canon from
 * the first bar to the last. The tune carries the figure up over E minor, F sharp minor and G and comes home in one fall;
 * when it returns it does not come home but climbs on into the riff.
 *
 * The other thing that holds the piece together is the F sharp: every chord has it on top, and on the road a bell strikes
 * it whenever the bass moves away under it. Once, where all is still, that is down to a C, and there the last note of the
 * figure sinks from turn to turn: D, C natural, B, A.
 *
 * Composed for this game: it quotes no existing song or broadcast theme.
 */
import { hz, type Instrument } from './musicInstruments';
import { glass, horns, metal, plucked, shaker, swell, wideCrash } from './musicKit';
import { loopEvents, note, sectionLayout, STEPS_PER_BAR, type MusicEvent, type Phrase, type Score } from './musicScore';

// ───────────────────────────── on paper ─────────────────────────────

/** the root the guitars play, and a chord: F sharp (66) alone on top and three voices under a gap; G major leaves its root to the bass, the riff has F sharp just below it */
const CHORDS = {
  Bm: [47, [50, 54, 59, 66]],
  G: [43, [50, 57, 59, 66]],
  Em: [40, [52, 55, 59, 66]],
  A: [45, [49, 52, 57, 66]],
  'F#m': [42, [49, 54, 57, 66]],
  D: [50, [50, 54, 57, 66]],
  C: [48, [52, 55, 59, 66]],
} as const;
/** a chord for two bars */
const HARMONY = 'Bm Bm G G  Bm Bm G G Em Em A F#m  G A Bm A Em F#m G D  G C Em A  Bm G D A Em F#m G A'.split(/ +/) as (keyof typeof CHORDS)[];
const BARS = HARMONY.length * 2;

/** 'F#5:6 E5:8 -:2': notes and rests with their lengths in steps, an eighth where none is given */
function phrase(text: string): Phrase {
  let at = 0;
  return text.split(' ').flatMap((word) => {
    const [name, length = 2] = word.split(':') as [string, string?];
    const start = at;
    at += Number(length);
    return name === '-' ? [] : [[start, name, Number(length)] as const];
  });
}
const UP = 'F#4:6 B4:8 A4:6', ASKS = '-:4 C#5:12', TURNS = '-:4 D5:8 C#5:4', FALLS = '-:4 D5:4 B4:4 A4:4', RESTS = '-:4 D5:12';
/** the tune, bar by bar; its echo plays it from the first bar on, the lead from the bar before its section on */
const TUNE = [
  UP, ASKS, UP, TURNS, UP, ASKS, UP, FALLS,
  UP, ASKS, UP, TURNS, UP, ASKS, UP, FALLS, 'E4:6 B4:8 A4:6', ASKS, 'E4:6 B4:8 A4:6', '-:4 D5:8 E5:4', 'A4:6 C#5:8 B4:6', '-:4 E5:12', 'C#5:6 B4:6 A4:4', 'C#5:4 A4:4 F#4:4 D4 E4',
  UP, RESTS, UP, '-:4 C#5:8 E5:4', 'A4:6 D5:8 C#5:6', '-:4 F#5:12', 'E5:6 C#5:8 B4:6', '-:4 A4:12',
  'B4:6 E5:8 D5:6', '-:4 F#5:12', 'C#5:6 F#5:8 E5:6', '-:4 A5:12', 'D5:4 G5:4 F#5:4 A5:4', 'B5:8 A5:4 F#5:4', 'A5:6 F#5:8 E5:6', RESTS,
  UP, RESTS, UP, '-:4 C5:12', UP, '-:4 B4:12', 'A4:16', '-:12 D4 E4',
  UP, RESTS, UP, '-:4 D5:8 E5:4', 'A4:6 D5:8 C#5:6', '-:4 F#5:12', 'E5:6 A5:8 F#5:6', '-:4 E5:12',
  'B4:6 E5:8 D5:6', '-:4 F#5:8 E5:4', 'C#5:6 F#5:8 E5:6', '-:4 A5:12', 'D5:6 G5:8 F#5:6', '-:4 B5:12', 'E5:4 A5:4 G5:4 B5:4', 'C#6:16',
].map(phrase);
/** the bass, bar by bar: eighths that walk into the next chord */
const LOW = [
  '-:16', '-:16', '-:16', '-:16', 'G1:14 F#1', 'G1:12 A1 B1', 'G1:14 D2', 'G1:8 -:8',

  'B1 B1 B1 B1 B1 B1 A1 B1', 'D2 D2 D2 B1 B1 A1 F#1 A1', 'B1 B1 B1 B1 B1 B1 A1 B1', 'D2 D2 E2 D2 B1 A1 A1 F#1',
  'G1 G1 G1 G1 G1 G1 F#1 G1', 'B1 B1 B1 G1 G1 A1 B1 A1', 'G1 G1 G1 G1 D2 D2 B1 G1', 'G1 G1 A1 A1 B1 A1 G1 F#1',
  'E1 E1 E1 E1 E1 E1 D2 E1', 'G1 G1 G1 E1 E1 F#1 G1 F#1', 'E1 E1 E1 E1 B1 B1 D2 B1', 'E1 E1 E2 E2 D2 C#2 B1 G#1',
  'A1 A1 A1 A1 A1 A1 G1 A1', 'C#2 C#2 C#2 A1 A1 E1 A1 G1', 'F#1 F#1 F#1 F#1 F#1 F#1 E1 F#1', 'A1 A1 F#1:4 -:8',

  'G1 G1 G1 G1 G1 G1 F#1 G1', 'B1 B1 G1 G1 D2 D2 B1 G#1', 'A1 A1 A1 A1 A1 A1 E1 A1', 'C#2 C#2 A1 A1 E2 E2 C#2 A#1',
  'B1 B1 B1 B1 B1 B1 A1 B1', 'D2 D2 B1 B1 F#2 F#2 D2 B1', 'A1 A1 A1 A1 E2 E2 C#2 A1', 'A1 A1 G1 G1 F#1 F#1 F1 F1',
  'E1 E1 E1 E1 E1 E1 D2 E1', 'G1 G1 E1 E1 B1 B1 G1 F1', 'F#1 F#1 F#1 F#1 F#1 F#1 E1 F#1', 'A1 A1 F#1 F#1 C#2 C#2 A1 F#1',
  'G1 G1 G1 G1 G1 G1 F#1 G1', 'B1 B1 G1 G1 D2 D2 C#2 C#2', 'D2 D2 D2 D2 A1 A1 F#1 A1', 'D2:16',

  'G1:16', 'G1:12 B1:4', 'C2:16', 'C2:12 G1:4', 'E1:16', 'E1:12 G1:4', 'A1:16', '-:16',

  'B1 B1 B1 B1 B1 B1 A1 B1', 'D2 D2 B1 B1 F#2 F#2 D2 A1', 'G1 G1 G1 G1 G1 G1 F#1 G1', 'B1 B1 G1 G1 D2 D2 C#2 C#2',
  'D2 D2 D2 D2 D2 D2 C#2 D2', 'F#2 F#2 D2 D2 A1 A1 B1 G#1', 'A1 A1 A1 A1 E2 E2 C#2 A1', 'A1 A1 G1 G1 F#1 F#1 F1 F1',
  'E1 E1 E1 E1 E1 E1 D2 E1', 'G1 G1 E1 E1 B1 B1 G1 F1', 'F#1 F#1 F#1 F#1 F#1 F#1 E1 F#1', 'A1 A1 F#1 F#1 C#2 C#2 A1 F#1',
  'G1 G1 G1 G1 D2 D2 B1 G1', 'B1 B1 G1 G1 D2 D2 B1 G#1', 'A1 A1 A1 A1 E2 E2 C#2 A1', 'A1 A1 E2 E2 C#2 C#2 A1 A#1',
].map(phrase);

// ───────────────────────────── instruments ─────────────────────────────

const soft = (x: number): number => x / (1 + Math.abs(x));

/** Adds a string of `f` Hz to `out` from sample `from` on, picked at a sixth of its length: a loop that loses its treble first; `keeps` is what is left of it after a turn. */
function string(out: Float32Array, from: number, rate: number, f: number, keeps: number): void {
  const turn = rate / f, line = new Float32Array(Math.round(turn + 0.5));
  // the rest makes the length of a turn true; nearer to 0 or 1 a note would ring brighter than its neighbours
  const mix = Math.min(0.8, Math.max(0.2, line.length - turn));
  for (let i = 0; i < line.length; i++) line[i] = (i < line.length / 6 ? 0.83 : -0.17) + 0.2 * (Math.random() - 0.5);
  for (let i = from, at = 0; i < out.length; i++) {
    const y = line[at] as number, next = at + 1 === line.length ? 0 : at + 1;
    out[i] = (out[i] as number) + y;
    line[at] = keeps * (y + mix * ((line[next] as number) - y));
    at = next;
  }
}

/** What an amplifier makes of it: driven, the bottom gone, the treble rounded off. */
function amplify(out: Float32Array, from: number, drive: number, thin: number, treble: number): void {
  for (let i = from, low = 0, a = 0, b = 0; i < out.length; i++) {
    const x = soft(drive * (out[i] as number));
    low += thin * (x - low);
    a += treble * (x - low - a);
    out[i] = b += treble * (a - b);
  }
}

/** The hand begins to shake once a note is held: `out` later and less late, five times a second. */
function shake(out: Float32Array, rate: number): void {
  const still = out.slice();
  for (let i = Math.round(0.3 * rate); i < out.length - 1; i++) {
    const held = i / rate - 0.3, at = i - 0.0003 * rate * Math.min(1, 2 * held) * (1 - Math.cos(33 * held)), n = Math.floor(at);
    out[i] = (still[n] as number) + (at - n) * ((still[n + 1] as number) - (still[n] as number));
  }
}

/** The first of two players in the middle, the second on both sides of him. */
function inFront(left: Float32Array, right: Float32Array): void {
  for (let i = 0; i < left.length; i++) {
    const front = left[i] as number, around = 0.8 * (right[i] as number);
    left[i] = front + around;
    right[i] = front - around;
  }
}

interface Rigged {
  /** the strings held, over the note, and how long one sample of them lasts */
  strings: readonly number[];
  seconds: number;
  keeps: number;
  /** the lead: a hand that shakes, and one player in front */
  sings?: true;
  /** the amplifier: gain, treble (0 to 1), and how much of the bottom it lets go */
  drive: number;
  treble: number;
  thin: number;
  level: number;
  echo: number;
}
/** Two players, left and right, a little apart in time and tune (`thin` 0: one in the middle). One sample for each note. */
const guitar =
  (name: string, { strings, seconds, keeps, sings, drive, treble, thin, level, echo }: Rigged): Instrument =>
  (rig, e, t, len) => {
    const m = e.notes[0] as number;
    const n = rig.ctx.createBufferSource();
    n.buffer = rig.sample(`${name} ${m}`, seconds, (left, right, rate) => {
      const play = (out: Float32Array, late: number, cents: number): void => {
        const from = Math.round(late * rate);
        for (const up of strings) string(out, from, rate, hz(m + up + cents / 100), keeps);
        amplify(out, from, drive, thin, treble);
        if (sings) shake(out, rate);
      };
      play(left, 0, thin && 3);
      if (thin) play(right, 0.009, -4);
      else right.set(left);
      if (sings) inFront(left, right);
    });
    const lp = rig.filter('lowpass', 500 + 6000 * e.vel * e.vel);
    const g = rig.gain();
    const lasts = Math.min(seconds - 0.05, len);
    rig.gate(g, t, e.vel * level, 0.002, t + lasts, 0.045);
    n.connect(lp).connect(g).connect(rig.pump);
    n.start(t);
    n.stop(t + lasts + 0.05);
    const nodes = [lp, g];
    if (echo) {
      const send = rig.gain(echo), wet = rig.gain(echo * 0.6);
      g.connect(send).connect(rig.echo);
      g.connect(wet).connect(rig.room);
      nodes.push(send, wet);
    }
    rig.keep(nodes, [n], t + lasts + 0.05);
  };

/** One side of a drum: what it does at time t, given a number of white noise. */
function strike(out: Float32Array, rate: number, wave: (t: number, noise: number) => number): void {
  for (let i = 0; i < out.length; i++) out[i] = wave(i / rate, Math.random() * 2 - 1) * Math.min(1, (out.length - i) / 1500);
}
/** A drum, computed once. The softer the hit, the darker. */
const drum =
  (name: string, seconds: number, level: number, wet: number, pump: number, struck: (rate: number) => (t: number, noise: number) => number): Instrument =>
  (rig, e, t) => {
    const n = rig.ctx.createBufferSource();
    n.buffer = rig.sample(name, seconds, (left, right, rate) => {
      for (const out of [left, right]) strike(out, rate, struck(rate));
    });
    const lp = rig.filter('lowpass', 600 + 14000 * e.vel * e.vel);
    const g = rig.gain(e.vel * level), send = rig.gain(wet);
    n.connect(lp).connect(g).connect(rig.mix);
    g.connect(send).connect(rig.room);
    n.start(t);
    n.stop(t + seconds);
    rig.keep([lp, g, send], [n], t + seconds);
    if (pump) rig.duck(t, pump * e.vel, 0.16);
  };
const kick = drum('soft kick', 0.24, 0.62, 0.02, 0.35, (rate) => {
  let turn = 0;
  return (t, noise) => {
    turn += (52 + 110 * Math.exp(-t / 0.02)) / rate;
    return soft(2 * Math.sin(2 * Math.PI * turn) * Math.min(1, Math.exp((0.04 - t) / 0.045))) + 0.15 * noise * Math.exp(-t / 0.003);
  };
});
const snare = drum('dry snare', 0.22, 0.6, 0.35, 0, (rate) => {
  let turn = 0, low = 0, high = 0;
  return (t, noise) => {
    turn += (185 + 90 * Math.exp(-t / 0.012)) / rate;
    high += 0.5 * (noise - high);
    low += 0.1 * (high - low);
    return soft(1.6 * (Math.sin(2 * Math.PI * turn) * Math.exp(-t / 0.04) + 1.7 * (high - low) * Math.exp(-t / 0.045)));
  };
});

// ───────────────────────────── parts ─────────────────────────────

/** Bar of the piece, step in the bar, the root of the guitars and the chord. */
interface Now {
  b: number;
  k: number;
  root: number;
  tones: readonly number[];
}
type Part = (now: Now) => MusicEvent[];

const ev = (voice: string, notes: readonly number[], dur: number, vel: number): MusicEvent => ({ voice, notes, dur, vel });
const during =
  (from: number, to: number, ...parts: Part[]): Part =>
  (now) =>
    now.b >= from && now.b < to ? parts.flatMap((part) => part(now)) : [];

/** the tune as [step of the piece, note, length] */
const NOTES = TUNE.flatMap((bar, b) => bar.map(([at, name, dur]) => [b * STEPS_PER_BAR + at, note(name), dur] as const));
/** every phrase swells toward its last note */
const swells = (at: number): number => Math.min(1, 0.8 + (at % 32) / 100);
/** those that start now, or started `late` steps ago */
const starting = ({ b, k }: Now, late = 0): (readonly [number, number, number])[] => NOTES.filter(([at]) => at === b * STEPS_PER_BAR + k - late);
/** the tune on an instrument, so many octaves away and steps late */
const tune =
  (voice: string, vel: number, octaves = 0, late = 0): Part =>
  (now) =>
    starting(now, late).map(([at, m, dur]) => ev(voice, [m + 12 * octaves], dur, vel * swells(at)));
const LATE = 6;
/** the riff: the echo of the tune, an octave below */
const riff = (vel: number, octaves = -1): Part => tune('clean', vel, octaves, LATE);
/** a second guitar under it, on the next note of the chord that is a third or more below */
const twin =
  (part: Part): Part =>
  (now) =>
    part(now).map((e) => ({ ...e, vel: 0.6 * e.vel, notes: e.notes.map((m) => {
      let under = m - 3;
      while (!now.tones.some((tone) => (tone - under) % 12 === 0)) under--;
      return under;
    }) }));
const bass =
  (vel: number): Part =>
  ({ b, k }) =>
    (LOW[b] as Phrase).filter(([at]) => at === k).map(([, name, dur]) => ev('bass', [note(name)], dur * 0.92, vel * (k % 8 ? 0.86 : 1)));

/** A drummer's tab: a row a bar, a character a sixteenth, 1 to 9 is how hard. */
const tab =
  (voice: string, ...rows: readonly string[]): Part =>
  ({ b, k }) => {
    const hard = Number((rows[b % rows.length] as string).replaceAll(' ', '')[k]);
    return hard ? [{ ...ev(voice, [], 1, hard / 9), late: k % 2 ? 0.1 : 0 }] : [];
  };
/** always the same number between 0 and 1 for the same `n` */
const dice = (n: number): number => {
  const x = Math.sin(n * 127.1 + 3.7) * 43758.5453;
  return x - Math.floor(x);
};
/** Eighths as a hand plays them: the offbeats louder, now and then one left open, now and then a sixteenth between. */
const hats =
  (vel: number, busy: number): Part =>
  ({ b, k }) => {
    const n = dice(16 * b + k);
    if (k % 2) return n < busy ? [{ ...ev('hat', [], 1, vel * 0.45), late: 0.12 }] : [];
    return [ev(k % 4 && n < busy ? 'open' : 'hat', [], 1, vel * (k % 4 ? 0.9 : 0.6) * (0.9 + 0.2 * n))];
  };
/** Soft strokes of the left hand between the backbeats, elsewhere in every bar. */
const ghosts =
  (vel: number): Part =>
  ({ b, k }) => {
    const n = dice(16 * b + k + 0.5);
    return k % 2 && k !== 5 && k !== 13 && n < 0.24 ? [{ ...ev('snare', [], 1, vel * (0.6 + 2 * n)), late: 0.12 }] : [];
  };

/** Muted eighths on the root, silent where the riff sticks out; the hand lifts a little more with every bar of eight. */
const eighths =
  (vel: number): Part =>
  (now) =>
    now.k % 2 || starting(now, LATE).length ? [] : [ev('mute', [now.root], 1.8, vel * (0.85 + 0.03 * (now.b % 8)) * (now.k % 8 ? (now.k % 4 ? 0.78 : 0.88) : 1))];
/** the chord, for its two bars */
const pad =
  (vel: number): Part =>
  ({ b, k, tones }) =>
    k || b % 2 ? [] : [ev('horns', tones, 2 * STEPS_PER_BAR - 1, vel)];
/** the guitars' chord, until the third note of the figure */
const strum =
  (vel: number): Part =>
  ({ b, k, root }) =>
    k || b % 2 ? [] : [ev('strum', [root], 14, vel)];
/** the same guitars in step with the tune */
const inStep =
  (vel: number): Part =>
  (now) =>
    starting(now).map(([, , dur]) => ev('strum', [now.root], dur, vel));
/** Broken chords in threes and a pair, with a hole that moves. */
const ripple =
  (vel: number): Part =>
  ({ b, k, tones }) => {
    const at = [0, 3, 6, 8, 11, 14].indexOf(k);
    if (at < 0 || (b + at) % 5 === 4) return [];
    const m = (tones[(at * 3 + b) % 4] as number) + 12;
    return [ev('left', [m], 1, vel * (at % 3 ? 0.8 : 1)), ev('right', [m + 12], 1, vel * (at % 2 ? 1 : 0.7))];
  };
/** the F sharp on its own, whenever the chord changes under it */
const bell =
  (vel: number): Part =>
  ({ b, k }) =>
    k || b % 2 ? [] : [ev('glass', [note('F#6')], 8, vel)];
/** on the first beat of these bars */
const first =
  (voice: string, vel: number, dur: number, ...bars: readonly number[]): Part =>
  ({ b, k }) =>
    k || !bars.includes(b) ? [] : [ev(voice, [], dur, vel)];

const PARTS: readonly Part[] = [
  // the garage: the riff alone
  during(0, 8, eighths(0.55), riff(0.8)),
  during(2, 7, tab('hat', '5... 4... 5... 4...', '5... 4... 5... 4.3.')),
  during(4, 8, bass(0.7), pad(0.28)),
  during(6, 7, tab('kick', '5... .... 5... ....')),
  during(7, 8, tab('kick', '6... 6... ....'), tab('snare', '.... .... ..5. 5.67')),

  // out on the road
  during(8, 23,
    eighths(0.7), riff(0.85), bass(0.8), hats(0.8, 0.1),
    tab('kick', '9... ..6. 8... ..6.', '9... ..6. 8... ....', '9... ..6. 8... ..6.', '9... ..6. 8.5. ..7.'),
    tab('snare', '.... 7... .... 7...', '.... 7... .... 7...', '.... 7... .... 7...', '.... 7... .... 7..4')),
  during(12, 24, pad(0.3), bell(0.45)),
  during(16, 23, ripple(0.9), ghosts(0.28), tab('shaker', '4.6. 4.6. 4.6. 4.6.')),
  during(23, 24, eighths(0.7), riff(0.85), bass(0.8), tab('kick', '9... ..6. 8...'), tab('snare', '.... 7... 6...')),

  // the tune; from its second half on the bells have it too
  during(23, 40, tune('lead', 0.95)),
  during(24, 40, eighths(0.62), riff(0.8), bass(0.85), pad(0.31), strum(0.5)),
  during(32, 40, tune('glass', 0.6, 1)),
  during(24, 39,
    hats(0.85, 0.16), ghosts(0.3), tab('shaker', '4.7. 4.7. 4.7. 4.7.'),
    tab('kick', '9.5. ..7. 8.5. ..7.', '9.5. ..7. 8... ..7.', '9.5. ..7. 8.5. ..7.', '9.5. ..7. 8.6. ....'),
    tab('snare', '.... 8... .... 8...', '.... 8... .... 8...', '.... 8... .... 8...', '.... 8... .... 8.45')),

  // still
  during(40, 47, pad(0.38), bass(0.6), riff(0.7, 0), tune('glass', 0.5, 1)),

  // and again, wider
  during(47, 64, tune('lead', 0.95)),
  during(48, 64,
    twin(tune('lead', 0.95)), tune('glass', 0.65, 1), eighths(0.7), riff(0.8), bass(0.9), pad(0.34),
    hats(0.9, 0.24), ghosts(0.34), tab('shaker', '4273 4273 4273 4273'),
    tab('kick', '9.5. ..7. 8.5. ..7.', '9.5. ..7. 8... ..7.', '9.5. ..7. 8.5. ..7.', '9.5. ..7. 8.6. ..7.'),
    tab('snare', '.... 9... .... 9...', '.... 9... .... 9...', '.... 9... .... 9...', '.... 9... .... 9.56')),
  during(48, 56, strum(0.62)),
  during(56, 64, inStep(0.7), ripple(0.9)),
  first('crash', 0.25, 8, 0), first('crash', 0.6, 8, 8, 24, 48, 56), first('swell', 0.5, 16, 23, 47),
];

export const OUT_LAP: Score = {
  scene: 'menu',
  title: 'Out Lap',
  bpm: 146,
  stepSeconds: 60 / 146 / 4,
  totalSteps: BARS * STEPS_PER_BAR,
  layout: sectionLayout([{ name: 'garage', bars: 8 }, { name: 'road', bars: 16 }, { name: 'tune', bars: 16 }, { name: 'still', bars: 8 }, { name: 'return', bars: 16 }]),
  loopBar: 8,
  level: 1.3,
  instruments: {
    mute: guitar('muted', { strings: [0, 12], seconds: 0.32, keeps: 0.8, drive: 3, treble: 0.35, thin: 0.012, level: 0.85, echo: 0 }),
    clean: guitar('clean', { strings: [0], seconds: 1.6, keeps: 0.997, drive: 0.8, treble: 0.5, thin: 0.02, level: 0.7, echo: 0.4 }),
    strum: guitar('strum', { strings: [0, 7, 12], seconds: 1.6, keeps: 0.998, drive: 2.5, treble: 0.35, thin: 0.02, level: 0.3, echo: 0.2 }),
    lead: guitar('lead', { strings: [0], seconds: 1.75, keeps: 0.9998, sings: true, drive: 4, treble: 0.4, thin: 0.03, level: 0.3, echo: 0.5 }),
    bass: guitar('bass', { strings: [0], seconds: 1, keeps: 0.995, drive: 1.6, treble: 0.1, thin: 0, level: 0.7, echo: 0 }),
    kick, snare, hat: metal(0.05, 0.2), open: metal(0.18, 0.2), shaker: shaker(-0.35), crash: wideCrash, swell,
    horns, glass, left: plucked(-0.6), right: plucked(0.6),
  },
  at: loopEvents(BARS * STEPS_PER_BAR, (step) => {
    const b = Math.floor(step / STEPS_PER_BAR);
    const [root, tones] = CHORDS[HARMONY[b >> 1] as keyof typeof CHORDS];
    return PARTS.flatMap((part) => part({ b, k: step % STEPS_PER_BAR, root, tones }));
  }),
};
