/**
 * "Undercut": a race piece in C minor at 130 BPM, built on one riff: G F D Eb F, long long short short short.
 *
 * The riff is three beats long in bars of four. So it comes a beat earlier every time, against the drums, and is back
 * on the one in the fourth bar: an undercut. All melodies are the riff again, half as fast, from another note: on the
 * way into the box a line falls from C to G, on the way out one climbs from C to B. Under it the bass stays on C, goes
 * down into the box, and then climbs a step every two bars, from A flat to G; at last the riff climbs too. It never
 * touches its root, until it lands on it when the climb is over.
 *
 *   grid (4)  stint (12)  in lap (8)  box (4)  out lap (4)  attack (16)  clear (8), then on from the stint
 *
 * Written for a race: bass and kick lie under 100 Hz, the riff at 300 to 400 Hz, where the engines leave room.
 * Composed for this game: it quotes no existing song, film score or broadcast theme.
 */
import { hz, SILENT, type Instrument } from './musicInstruments';
import { arenaSnare, choir, deepKick, glass, horns, impact, metal, riser, shaker, soaring, swell, taiko, wideCrash, wideSaws } from './musicKit';
import { loopEvents, note, sectionLayout, STEPS_PER_BAR, type MusicEvent, type Score } from './musicScore';

const BPM = 130;

const notes = (names: string): number[] => names.split(' ').map(note);
const RIFF = notes('G4 F4 D4 Eb4 F4');
/** the same from a third higher: first it answers, later it takes over */
const THIRD = notes('Bb4 Ab4 F4 G4 Ab4');
/** and from the leading note, at the top of the climb */
const LEADING = notes('B4 A4 F4 G4 A4');
/** the riff that lands */
const HOME = notes('G4 F4 D4 Eb4 C4');
/** the step at which each note of the riff begins, and its weight */
const HITS = [[0, 1], [3, 0.88], [6, 0.72], [8, 0.8], [10, 0.86]] as const;
/** The bass has two more, soft ones: there it touches the root. */
const DEEP_HITS = [[0, 1], [2, 0.55], [3, 0.88], [5, 0.55], [6, 0.72], [8, 0.8], [10, 0.86]] as const;
/** Where the riff begins in a phrase of four bars: every three beats, the last beat is free ... */
const TURNS = [0, 12, 24, 36, 48, 60];
/** ... or the last turn takes it too. */
const LANDING = [0, 12, 24, 36, 48, 64];
/** On the out lap it loses its end again and again. */
const SHORTER = [0, 12, 24, 32, 40, 46, 52, 56, 60];

/** The riff from other notes, two bars each: down, and up. */
const DOWN = ['C5 Bb4 G4 Ab4 Bb4 C5', 'Bb4 Ab4 F4 G4 Ab4 Bb4', 'Ab4 G4 Eb4 F4 G4 Ab4', 'G4 F4 D4 Eb4 F4 G4'].map(notes);
const UP = [
  'C5 Bb4 G4 Ab4 Bb4 C5', 'D5 C5 Ab4 Bb4 C5 D5', 'Eb5 D5 Bb4 C5 D5 Eb5', 'F5 Eb5 C5 D5 Eb5 F5',
  'G5 F5 D5 Eb5 F5 G5', 'Ab5 G5 Eb5 F5 G5 Ab5', 'B5 A5 F5 G5 A5 B5', 'B5 C6 D6 C6 B5 D6',
].map(notes);
const SLOW = [[0, 6], [6, 6], [12, 4], [16, 4], [20, 4], [24, 8]] as const;

const CHORDS: Readonly<Record<string, readonly number[]>> = {
  Cm: [51, 55, 58, 62],
  Ab: [51, 55, 58, 60],
  Bb: [50, 53, 58, 60],
  Eb: [51, 55, 58, 62],
  Fm: [51, 56, 60],
  Gs: [53, 55, 60, 62],
  G: [53, 55, 59, 62],
};
/** bass and chord of every bar */
const HARMONY = [
  'C2 Cm*12', 'C2 Cm', 'C2 Ab', 'C2 Fm', 'C2 Gs', // grid, stint
  'Ab1 Ab*2', 'G1 Eb*2', 'F1 Fm*2', 'G1 Gs', 'G1 G', // in lap
  'C2 Cm*8', // box, out lap
  'Ab1 Ab*2', 'Bb1 Bb*2', 'C2 Cm*2', 'D2 Bb*2', 'Eb2 Eb*2', 'F2 Fm*2', 'G2 G*4', // attack
  'C2 Cm*4', 'Ab1 Ab', 'Bb1 Bb', 'C2 Cm*2', // clear
].flatMap((entry) => {
  const [low, name, times = '1'] = entry.split(/[ *]/);
  return Array<{ low: number; tones: readonly number[] }>(Number(times)).fill({ low: note(low), tones: CHORDS[name] });
});

/** How far the riff is open: its filter opens and closes over whole sections. [bar, 0 to 1] */
const OPENING = [[0, 0.2], [3, 0.4], [4, 0.28], [15, 0.8], [16, 0.35], [24, 0.45], [28, 0.12], [31.5, 0.7], [32, 0.5], [47, 0.9], [48, 1], [52, 0.85], [56, 0.28]] as const;
function opening(bar: number): number {
  const i = OPENING.findIndex(([at]) => at > bar), [from, a] = OPENING[i - 1], [to, b] = OPENING[i];
  return a + ((b - a) * (bar - from)) / (to - from);
}

// ───────────────────────────── instruments ─────────────────────────────

/** The notes of an event, for a machine that plays them one after the other: [when, note, weight, seconds until the next]. */
function hitsOf(hits: readonly (readonly [number, number])[], e: MusicEvent, t: number, len: number): (readonly [number, number, number, number])[] {
  const step = len / e.dur;
  return e.notes.map((m, i) => {
    const [at, weight] = hits[i], next = i + 1 < e.notes.length ? hits[i + 1][0] : e.dur;
    return [t + at * step, m, weight, (next - at) * step];
  });
}

/**
 * The bass. An event is one turn of the riff, or a single note. The lowest octave is a sine in the middle; what growls
 * above it stands apart and opens with the velocity.
 */
const motor: Instrument = (rig, e, t, len) => {
  const end = t + len + 0.02;
  const deep = rig.osc('sine', 60), g = rig.gain(0), body = rig.gain(0.65);
  const lp = rig.filter('lowpass', 300, 6), hp = rig.filter('highpass', 100), sides = [rig.pan(-0.6), rig.pan(0.6)];
  const saws = sides.map((side, i) => {
    const o = rig.osc('sawtooth', 120, i ? 9 : -9);
    o.connect(side).connect(lp);
    return o;
  });
  deep.connect(g);
  lp.connect(hp).connect(body).connect(g);
  g.connect(rig.pump);
  for (const [at, m, weight, lasts] of hitsOf(DEEP_HITS, e, t, len)) {
    const peak = (0.28 + 0.1 * e.vel) * weight, open = 260 * 2 ** (3.4 * e.vel * weight);
    deep.frequency.setValueAtTime(hz(m), at);
    for (const o of saws) o.frequency.setValueAtTime(hz(m + 12), at);
    lp.frequency.setValueAtTime(open * 1.7, at);
    lp.frequency.exponentialRampToValueAtTime(open * 0.6, at + Math.min(lasts * 0.95, 0.18));
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(peak, at + 0.006);
    g.gain.setValueAtTime(peak, at + lasts * 0.72);
    g.gain.linearRampToValueAtTime(0, at + lasts * 0.72 + (lasts > 1 ? lasts / 4 : 0.03));
  }
  for (const o of [deep, ...saws]) {
    o.start(t);
    o.stop(end);
  }
  rig.keep([g, body, lp, hp, ...sides], [deep, ...saws], end);
};

/** The riff in the gap of the engines: a hollow wave and a saw at `place`, through one filter that the velocity opens. An event is one turn. */
const edge =
  (place: number): Instrument =>
  (rig, e, t, len) => {
    const end = t + len + 0.02;
    const hollow = rig.osc('square', 300, -5), saw = rig.osc('sawtooth', 300, 6), share = rig.gain(0.6);
    const lp = rig.filter('lowpass', 500, 8), g = rig.gain(0), side = rig.pan(place);
    hollow.connect(lp);
    saw.connect(share).connect(lp);
    lp.connect(g).connect(side).connect(rig.pump);
    for (const [at, m, weight, lasts] of hitsOf(HITS, e, t, len)) {
      const open = 380 * 2 ** (3.8 * e.vel * weight), peak = (0.17 + 0.03 * e.vel) * weight;
      for (const o of [hollow, saw]) o.frequency.setValueAtTime(hz(m), at);
      lp.frequency.setValueAtTime(open * 1.9, at);
      lp.frequency.exponentialRampToValueAtTime(open * 0.7, at + lasts * 0.9);
      g.gain.setValueAtTime(SILENT, at);
      g.gain.linearRampToValueAtTime(peak, at + 0.004);
      g.gain.exponentialRampToValueAtTime(peak * 0.4, at + lasts * (0.6 + 0.25 * e.vel));
      g.gain.linearRampToValueAtTime(SILENT, at + lasts * 0.96);
    }
    // it comes back from the other side
    const back = rig.ctx.createDelay(1), send = rig.gain(0.42), other = rig.pan(-place), far = rig.gain(0.18);
    back.delayTime.value = (3 * len) / e.dur;
    g.connect(send).connect(back).connect(other).connect(rig.mix);
    send.connect(rig.echo);
    g.connect(far).connect(rig.room);
    for (const o of [hollow, saw]) {
      o.start(t);
      o.stop(end);
    }
    rig.keep([share, lp, g, side, send, back, other, far], [hollow, saw], end + 0.4);
  };

// ───────────────────────────── parts ─────────────────────────────

/** Bar of the section and of the piece, step in the bar, bass and chord of the bar → events. */
interface Now {
  b: number;
  bar: number;
  k: number;
  low: number;
  tones: readonly number[];
}
type Part = (now: Now) => MusicEvent[];

const ev = (voice: string, tones: readonly number[], dur: number, vel: number, late?: number): MusicEvent => ({ voice, notes: tones, dur, vel, ...(late && { late }) });
const bars =
  (from: number, to: number, ...parts: Part[]): Part =>
  (now) =>
    now.b >= from && now.b < to ? parts.flatMap((part) => part({ ...now, b: now.b - from })) : [];

/** One turn of the riff begins here: which one, how long it is, and its notes. The turns take the `forms` one after the other. */
function turnAt({ b, k }: Now, turns: readonly number[], forms: readonly number[][] = [RIFF]): { turn: number; dur: number; riff: number[] } | null {
  const at = (b % 4) * STEPS_PER_BAR + k, turn = turns.indexOf(at);
  if (turn < 0 || turn === turns.length - 1) return null;
  const dur = turns[turn + 1] - at, tones = turns === LANDING && turn === 4 ? HOME : forms[turn % forms.length];
  return { turn, dur, riff: tones.filter((_, i) => HITS[i][0] < dur) };
}
const riff =
  (turns = TURNS, ...forms: number[][]): Part =>
  (now) => {
    const next = turnAt(now, turns, forms.length ? forms : undefined);
    return next ? [ev(next.turn % 2 ? 'right' : 'left', next.riff, next.dur, opening(now.bar + now.k / STEPS_PER_BAR))] : [];
  };
/** The riff in the bass, two octaves down, or only its rhythm on the lowest note of the bar. */
const bass =
  (vel: number, turns = TURNS, onRoot = false): Part =>
  (now) => {
    const next = turnAt(now, turns);
    if (!next) return [];
    const deep = DEEP_HITS.filter(([at]) => at < next.dur).map(([at]) => {
      const i = onRoot ? -1 : HITS.findIndex(([on]) => on === at);
      return i < 0 ? HARMONY[now.bar + Math.floor((now.k + at) / STEPS_PER_BAR)].low : next.riff[i] - 24;
    });
    return [ev('motor', deep, next.dur, vel)];
  };
/** a single note of the bass */
const pedal =
  (vel: number, at: number, dur: number): Part =>
  ({ k, low }) =>
    k === at ? [ev('motor', [low], dur, vel)] : [];
/** The riff note by note, for a voice that sings. */
const sungRiff =
  (voice: string, vel: number, octave: number): Part =>
  ({ b, k }) => {
    const at = (b % 4) * STEPS_PER_BAR + k, turn = LANDING.findIndex((from) => from > at) - 1, i = HITS.findIndex(([on]) => on === at - LANDING[turn]);
    if (i < 0) return [];
    const dur = i < 4 ? HITS[i + 1][0] - HITS[i][0] : LANDING[turn + 1] - at;
    return [ev(voice, [(turn === 4 ? HOME : RIFF)[i] + 12 * octave], dur - 0.3, vel * HITS[i][1])];
  };
/** A line of two bars, note by note. */
const line =
  (lines: readonly number[][], voice: string, vel: number, octave = 0): Part =>
  ({ b, k }) => {
    const i = SLOW.findIndex(([at]) => at === (b % 2) * STEPS_PER_BAR + k);
    return i < 0 ? [] : [ev(voice, [lines[b >> 1][i] + 12 * octave], SLOW[i][1] - 0.3, vel * (i % 5 ? 0.88 : 1))];
  };

/** the chord, held until it changes */
const held =
  (voice: string, vel: number): Part =>
  ({ bar, b, k, tones }) => {
    if (k || (b && HARMONY[bar - 1].tones === tones)) return [];
    let long = 1;
    while (HARMONY[bar + long]?.tones === tones) long++;
    return [ev(voice, tones, long * STEPS_PER_BAR, vel)];
  };
const stabs =
  (vel: number, ...steps: number[]): Part =>
  ({ k, tones }) =>
    steps.includes(k) ? [ev('saws', tones.map((m) => m + 12), 1.2, vel)] : [];

/** Drums as a machine shows them: a text for each bar, a digit is a hit and how hard it is. */
const beat =
  (voice: string, ...patterns: string[]): Part =>
  ({ b, k }) => {
    const vel = Number(patterns[b % patterns.length][k]) / 9;
    return vel ? [ev(voice, [], 1, vel, voice === 'shaker' && k % 2 ? 0.08 : 0)] : [];
  };
const mark = (bar: number, voice: string, vel: number, dur = STEPS_PER_BAR): Part => ({ b, k }) => (b === bar && !k ? [ev(voice, [], dur, vel)] : []);
const entry = (vel: number): Part => (now) => [...mark(0, 'impact', vel, 8)(now), ...mark(0, 'crash', vel * 0.9, 8)(now)];
/** the bass on its way from the second phrase into the third */
const pickup: Part = ({ b, k }) => (b === 7 ? notes('Ab1 Bb1').flatMap((m, i) => (k === 12 + 2 * i ? [ev('motor', [m], 2, 0.4)] : [])) : []);
/** the free beat at the end of a phrase */
const toms: Part = ({ b, k }) => (b % 4 === 3 && k > 11 ? [ev('tom', [[50, 50, 46, 43][k - 12]], 1, 0.22 + 0.06 * (k - 12))] : []);

const FOUR = ['9...8...9...8...', '9...8...9...8..4', '9...8...9...8.5.', '9...8...9...8...'];
const BACK = ['....7.......7...', '....7.......7..3', '....7..2....7...', '....7.......7.24'];
const BEADS = ['4364436443644364', '4364436443644634', '4364463443644364', '436443644364....'];
const SECTIONS: readonly { name: string; bars: number; parts: readonly Part[] }[] = [
  {
    name: 'grid',
    bars: 4,
    parts: [
      riff(), beat('tick', '..3...3...3...3.', '..3...3...3...32'), mark(0, 'swell', 0.3, 32), mark(3, 'swell', 0.5),
      bars(2, 4, (now) => bass(0.12)({ ...now, b: now.b + 2 }), beat('kick', '5...5...5...5...', '5...5...5...5.3.')),
    ],
  },
  {
    name: 'stint',
    bars: 12,
    parts: [
      entry(0.55), bass(0.4), pickup, beat('kick', ...FOUR), mark(11, 'swell', 0.6),
      beat('tick', '..5...5...5...5.', '..5...5...5..25.', '..52..5...5...5.', '..5...5...5...52'),
      bars(0, 4, riff()), bars(4, 8, riff(TURNS, RIFF, RIFF, RIFF, THIRD)), bars(8, 12, riff(TURNS, RIFF, THIRD)),
      bars(4, 12, beat('snare', ...BACK), beat('shaker', '4.6.4.6.4.6.4.6.', '4.6.4.624.6.4.6.', '4.624.6.4.6.4.6.', '4.6.4.6.4.6.....')),
      bars(8, 12, held('choir', 0.7), beat('ride', '..6...6...6...6.', '..6...6...6.3.6.'), bars(0, 2, stabs(0.62, 3, 11)), bars(2, 4, stabs(0.62, 6, 14))),
    ],
  },
  {
    name: 'in lap',
    bars: 8,
    parts: [
      entry(0.5), line(DOWN, 'lead', 0.82), held('choir', 0.8),
      bars(
        0, 6,
        riff(), bass(0.5, TURNS, true), beat('shaker', ...BEADS), beat('tick', '..5...5...5...5.', '..5...5..25...5.'),
        beat('kick', '9..5......8.....', '9.....7...8..5..', '9..5......8.....', '9.....7..58.....'),
        beat('snare', '....8.......8...', '....8..2....8..3', '....8.......8.2.', '....8..3....8.24'),
      ),
      // Down to the speed of the pit lane: the lead has the riff, half as fast, and the drums go with it.
      bars(
        6, 8,
        bars(0, 1, pedal(0.5, 4, 2), pedal(0.45, 6, 5), pedal(0.5, 12, 4)),
        bars(1, 2, pedal(0.5, 0, 4), pedal(0.45, 4, 4), pedal(0.4, 8, 8)),
        beat('kick', '9...............', '8.........5.....'), beat('snare', '........8.......', '........7......2'),
        beat('shaker', '4...4...4...4...', '4...3...3...2...'), beat('tick', '....5.......5...', '....4.......3...'),
      ),
    ],
  },
  { name: 'box', bars: 4, parts: [bars(0, 1, pedal(0.1, 0, 16)), held('choir', 0.5), beat('tick', '5...3...3...3...'), bars(1, 4, sungRiff('glass', 0.55, 1))] },
  {
    name: 'out lap',
    bars: 4,
    parts: [
      riff(SHORTER), bass(0.45, SHORTER), (now) => (turnAt(now, SHORTER) ? [ev('kick', [], 1, 0.85)] : []),
      mark(0, 'riser', 0.55, 60), mark(3, 'swell', 0.7),
    ],
  },
  {
    name: 'attack',
    bars: 16,
    parts: [
      entry(0.6), held('choir', 0.85), line(UP, 'lead', 0.88), beat('shaker', ...BEADS), mark(15, 'swell', 0.6),
      bars(0, 15, beat('kick', ...FOUR), bass(0.55, TURNS, true)), bars(4, 15, beat('snare', ...BACK)),
      bars(0, 8, riff(), beat('open', '..6...6...6...6.', '..6...6...6...63')),
      bars(8, 16, line(UP.slice(4), 'horns', 0.7, -1), beat('open', '..6...6..36...6.', '..63..6...6..36.'), beat('ride', '5...4...5...4...', '5...4...5...4.3.')),
      bars(8, 12, riff(TURNS, THIRD), toms), bars(12, 16, riff(TURNS, LEADING)),
      bars(4, 8, stabs(0.64, 3, 11)), bars(8, 12, stabs(0.7, 6, 14)), bars(12, 16, stabs(0.74, 3, 6, 11, 14)),
      // the floor goes away for a bar before the last section
      bars(15, 16, pedal(0.5, 0, 3), beat('kick', '9...............'), beat('snare', '....5...5.5.5677')),
    ],
  },
  {
    name: 'clear',
    bars: 8,
    parts: [
      entry(0.75), beat('kick', ...FOUR), bars(0, 6, beat('snare', ...BACK)), (now) => bass(0.65, LANDING, now.low !== note('C2'))(now),
      bars(
        0, 4,
        riff(LANDING), sungRiff('lead', 0.9, 1), sungRiff('horns', 0.78, 0), beat('shaker', ...BEADS), toms,
        beat('ride', '7...6...7...6...', '7...6...7...6.4.'), beat('open', '..6...6...6...6.'),
      ),
      bars(4, 8, riff(LANDING, THIRD, RIFF), held('choir', 0.7), stabs(0.62, 3, 11), beat('tick', '..5...5...5...5.', '..5...5..25...5.')),
    ],
  },
];
const BARS = HARMONY.length;
const layout = sectionLayout(SECTIONS);

export const UNDERCUT: Score = {
  scene: 'race',
  title: 'Undercut',
  bpm: BPM,
  stepSeconds: 60 / BPM / 4,
  totalSteps: BARS * STEPS_PER_BAR,
  layout,
  loopBar: 4,
  level: 1.2,
  instruments: {
    kick: deepKick, snare: arenaSnare, shaker: shaker(-0.35), tick: metal(0.05, 0.3), open: metal(0.16, 0.25), ride: metal(0.3, -0.3),
    crash: wideCrash, tom: taiko, swell, riser, impact,
    motor, left: edge(-0.6), right: edge(0.6), saws: wideSaws, choir, lead: soaring, horns, glass,
  },
  at: loopEvents(BARS * STEPS_PER_BAR, (step) => {
    const bar = Math.floor(step / STEPS_PER_BAR), k = step % STEPS_PER_BAR;
    const i = layout.findIndex(({ startBar, bars: n }) => bar < startBar + n);
    return SECTIONS[i].parts.flatMap((part) => part({ b: bar - layout[i].startBar, bar, k, ...HARMONY[bar] }));
  }),
};
