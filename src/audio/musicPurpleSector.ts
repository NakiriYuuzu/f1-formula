/**
 * "Purple Sector": a race piece in A minor at 174 BPM, drum and bass with a rock band's guitars.
 *
 * It is built on one motif of seven notes. They are spoken like the sentence commentators shout at the start: long, long,
 * two quick, long, short, LONG; the voice falls on the second, climbs, leans back on the sixth and lands on the seventh.
 * That one is always the first beat of the next bar, so every section is entered at a run.
 *
 *   riff     A E G A D C into a low E, F, G: bass and guitars, the bass between 41 and 98 Hz, where a race lets it through
 *   theme    the same on top, on the five tones A C D E G as on a ladder: into E, then a rung higher into G, then into A,
 *            and down again; the bass answers in the bars between
 *   lift     no motif: three long notes a bar, the band in step with them
 *   lights   the motif's five tones A E G D C, one more in every bar; then nothing but a heartbeat; then the run at full speed
 *   climax   the theme with a second voice; then at half the speed on top while the bass plays it at full speed: they set
 *            off apart and arrive together, on the highest note of the piece
 *   half     the other way round: slow in the guitars, fast on top, the drums at half time
 *
 * Composed for this game: it quotes no existing song or broadcast theme.
 */
import { hz, type Instrument, type Rig } from './musicInstruments';
import { choir, glass, metal, subBass, swell, wideCrash, wideSaws } from './musicKit';
import { loopEvents, note, sectionLayout, STEPS_PER_BAR, type MusicEvent, type Phrase, type Score } from './musicScore';

const BPM = 174;
const STEP = 60 / BPM / 4;

// ───────────────────────────── on paper ─────────────────────────────

/** three notes of each chord, the lowest first; its octave is the fourth voice; A has no third: the guitars play A and E under it */
const TRIADS = { A: [57, 59, 64], Am: [57, 60, 64], C: [55, 60, 64], Dm: [57, 62, 65], D: [57, 62, 66], Em: [55, 59, 64], E: [56, 59, 64], F: [57, 60, 65], G: [55, 59, 62] } as const;
/** The upper voices, a chord a bar. The bass has its own roots: A minor over F or D is a seventh or a ninth chord. ^ puts the lowest voice on top. */
const HARMONY = (
  'A Am F F A Am F Am ' +
  'Em Am F Am Em Am G Am  Am Am F Am Dm Dm E G ' +
  'C Am Em Am G Am E Am  F G Em Am F G E Am ' +
  'Am Am F Em Dm E E Am ' +
  'Am A C^ A^ D^ A^ E A  Am^ Am^ Am^ G^ Am^ F^ E Am ' +
  'A Am F Am A Am E Am'
).split(/ +/);
const BARS = HARMONY.length;

const MOTIF = [3, 5, 1, 1, 4, 2];
/** 'E5:10 D5:2 -:4': notes and rests with their lengths in steps; six names alone: in the rhythm of the motif. */
function phrase(text: string): Phrase {
  let at = 0;
  return text.split(' ').flatMap((word, i) => {
    const [name, length = MOTIF[i]] = word.split(':') as [string, string?];
    const start = at;
    at += Number(length);
    return name === '-' ? [] : [[start, name, Number(length)] as const];
  });
}
const RUN = 'A1 E1 G1 A1 D2 C2';
/** the note the run lands on: long, then twice short */
const land = (name: string): string => `${name}:8 -:2 ${name}:3 -:1 ${name}:2`;

/** the bass, bar by bar */
const LOW = [
  'A1:6 E1:10', 'G1:2 A1:2 D2:8 C2:4', 'F1:16', 'F1:10 G1:6', 'A1:6 E1:10', 'G1:2 A1:2 D2:8 C2:4', 'F1:16', RUN,

  land('E1'), RUN, land('F1'), 'A1:3 E1:5 G1:1 A1:1 C2:2 A1:2 G1:2',
  land('E1'), RUN, 'G1:8 -:2 G1:3 -:1 B1:2', 'A1:3 A1:3 C2:2 D2:2 C2:2 -:4',
  land('A1'), RUN, land('F1'), 'A1:3 E1:5 G1:1 A1:1 C2:4 C#2:2',
  land('D2'), 'D2 A1 C2 D2 G2 F2', 'E1:3 E1:5 E2:2 E1:4 E1:2', 'G1:6 G1:6 G1:2 B1:2',

  'C2 G1 A1 C2 D2 C#2', 'D2:6 D2:4 D2:4 D2:2', 'E2 B1 D2 E2 G2 F#2', 'F2:6 F2:4 F2:4 F2:2',
  'G2 D2 E2 G2 G2 G1', 'F1:6 F1:4 F1:4 F1:2', 'E1 B1 D2 E2 B1 G#1', 'A1:6 A1:4 A1:4 A1:2',
  'F1:6 F1:6 F1:4', 'G1:6 G1:6 G1:4', 'E1:6 E1:6 E1:4', 'A1:6 A1:6 G1:4', 'F1:6 F1:6 F1:4', 'G1:6 G1:6 G1:4', 'E1:6 E1:6 G#1:4', 'A1:16',

  'A1:16', 'G1:16', 'F1:16', 'E1:16', 'D2:16', 'E1:16', '-:16', '-:16',

  land('F1'), 'A1 E1 A1 C2 E2 D2', land('C2'), 'A1 E1 C2 D2 G2 E2', land('D2'), 'A1 E2 G2 E2 D2 C2', 'E1:8 -:2 E1:3 -:1 G#1:2', RUN,
  land('A1'), RUN, land('F1'), 'G1:3 G1:5 G1:1 A1:1 C2:4 C#2:2', land('D2'), 'F1:6 F1:2 G1:6 G1:2', 'E1:8 -:2 E1:3 -:1 G#1:2', RUN,

  'A1:6 E1:10', 'G1:2 A1:2 D2:8 C2:4', 'F1:10 F1:6', 'F1:6 -:4 G1:6', 'A1:6 E1:10', 'G1:2 A1:2 D2:8 C2:4', 'E1:12 -:4', RUN,
].map(phrase);

const HEAD = 'A4 E4 G4 A4 D5 C5';
/** the tune from the bar before the theme on, then the lift */
const THEME = [
  HEAD, 'E5:10 D5:2 C5:2 B4:2', 'A4 E4 A4 C5 E5 D5', 'G5:10 E5:2 D5:2 B4:2', 'A4 E4 C5 D5 G5 E5', 'A5:12 G5:4', 'A5 E5 G5 E5 D5 C5', 'B4:6 C5:2 B4:4 G#4:4', 'A4:12 B4:4',
  'C5:6 D5:6 E5:4', 'D5:6 E5:6 G5:4', 'E5:6 G5:6 B5:4', 'A5:6 G5:6 E5:4', 'F5:6 E5:6 C5:4', 'D5:6 G5:6 A5:4', 'G#5:6 B5:6 G#5:4', 'A5:16',
].map(phrase);
const CLIMAX = [
  'E5:10 D5:2 C5:2 B4:2', 'A4 E4 A4 C5 E5 D5', 'G5:10 E5:2 D5:2 B4:2', 'A4 E4 C5 D5 G5 E5', 'A5:12 F#5:4', 'A5 E5 G5 E5 D5 C5', 'B4:8 G#4:4 B4:4', HEAD,
  'A5:6 E5:10', 'G5:2 A5:2 D6:8 C6:4', 'E6:16', 'E6:4 D6:4 C6:4 B5:4', 'A5:6 E5:10', 'G5:2 E5:2 D5:8 C5:4', 'B4:12 G#4:4', HEAD,
  '-:16', '-:16', '-:16', HEAD, 'E5:10 D5:2 C5:2 B4:2', '-:16', '-:16', HEAD,
].map(phrase);
const LIGHTS = ['A4', 'E5', 'G5', 'D6', 'C6'].map(note);

// ───────────────────────────── instruments ─────────────────────────────

const soft = (x: number): number => x / (1 + Math.abs(x));

/** Adds a string of `f` Hz to `out` from sample `from` on, plucked at a seventh of its length: a loop that loses a little treble every time round; `keeps` is what is left of the rest. */
function string(out: Float32Array, from: number, rate: number, f: number, keeps: number): void {
  const turn = rate / f, line = new Float32Array(Math.round(turn + 0.5));
  // makes the length of a turn true; nearer to 0 or 1 a note would ring brighter than its neighbours
  const mix = Math.min(0.8, Math.max(0.2, line.length - turn));
  for (let i = 0; i < line.length; i++) line[i] = (i < line.length / 7 ? 0.86 : -0.14) + 0.16 * (Math.random() - 0.5);
  for (let i = from, at = 0; i < out.length; i++) {
    const y = line[at] as number, next = at + 1 === line.length ? 0 : at + 1;
    out[i] = (out[i] as number) + y;
    line[at] = keeps * (y + mix * ((line[next] as number) - y));
    at = next;
  }
}

/** One guitarist: these strings through a driven amplifier and its cabinet, `late` seconds behind and a little out of tune. */
function amplified(out: Float32Array, rate: number, keys: readonly number[], keeps: number, late: number, cents: number): void {
  const from = Math.round(late * rate);
  keys.forEach((m, i) => string(out, from, rate, hz(m + (i === 1 ? -cents : cents) / 100), keeps));
  for (let i = from, low = 0, a = 0, b = 0, c = 0; i < out.length; i++) {
    const x = soft(6 * (out[i] as number));
    low += 0.013 * (x - low);
    a += 0.42 * (x - low - a);
    b += 0.42 * (a - b);
    out[i] = (c += 0.42 * (b - c)) * Math.min(1, (out.length - i) / 5000);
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
/** Two of them, left and right; for a `solo` one in front. */
function guitarists(rig: Rig, seconds: number, keeps: number, solo: boolean, ...keys: number[]): AudioBufferSourceNode {
  const n = rig.ctx.createBufferSource();
  n.buffer = rig.sample(`guitars ${keys}`, seconds, (left, right, rate) => {
    amplified(left, rate, keys, keeps, 0, 3);
    amplified(right, rate, keys, keeps, 0.007, -4);
    if (solo) inFront(left, right);
  });
  return n;
}

/** Root, fifth and octave. `muted`: with the palm on the strings. */
const guitars =
  (muted: boolean): Instrument =>
  (rig, e, t, len) => {
    const root = e.notes[0] as number;
    const n = guitarists(rig, 1.1, 0.996, false, root, root + 7, root + 12);
    const lp = rig.filter('lowpass', 1200 + 5200 * e.vel, 0.8);
    const g = rig.gain();
    const end = t + (muted ? 0.16 : len + 0.05);
    if (muted) {
      lp.frequency.setValueAtTime(1200 + 5200 * e.vel, t);
      lp.frequency.exponentialRampToValueAtTime(240, t + 0.07);
      rig.pluck(g, t, e.vel * 0.95, 0.16);
    } else rig.gate(g, t, e.vel * 0.24, 0.002, t + len, 0.04);
    n.connect(lp).connect(g).connect(rig.pump);
    n.start(t);
    n.stop(end);
    rig.keep([lp, g], [n], end);
  };

/** What a drum does at time t, given a number of white noise: its length in seconds, and a new stroke of it. */
type Struck = readonly [seconds: number, stroke: (rate: number) => (t: number, noise: number) => number];
/** Falls to the A under the staff within a sixteenth and is gone after three: the bass needs the room. */
const KICK: Struck = [0.26, (rate) => {
  let turn = 0;
  return (t, noise) => {
    turn += (55 + 190 * Math.exp(-t / 0.018) + 900 * Math.exp(-t / 0.003)) / rate;
    return soft(3 * Math.sin(2 * Math.PI * turn) * Math.min(1, Math.exp((0.045 - t) / 0.05))) + 0.35 * noise * Math.exp(-t / 0.0015);
  };
}];
/** Skin on an A, wires, and a hard edge. */
const SNARE: Struck = [0.32, (rate) => {
  let turn = 0, low = 0, high = 0;
  return (t, noise) => {
    turn += (220 + 170 * Math.exp(-t / 0.009)) / rate;
    high += 0.6 * (noise - high);
    low += 0.12 * (high - low);
    const skin = Math.sin(2 * Math.PI * turn) * Math.exp(-t / 0.05) + 0.45 * Math.sin(2 * Math.PI * 1.59 * turn) * Math.exp(-t / 0.03);
    return soft(2.2 * (skin + 1.9 * (high - low) * (Math.exp(-t / 0.009) + 0.5 * Math.exp(-t / 0.07))));
  };
}];
function strike(out: Float32Array, rate: number, wave: (t: number, noise: number) => number): void {
  for (let i = 0; i < out.length; i++) out[i] = wave(i / rate, Math.random() * 2 - 1) * Math.min(1, (out.length - i) / 1500);
}
const recorded = (rig: Rig, name: string, [seconds, stroke]: Struck): AudioBuffer => rig.sample(name, seconds, (left, right, rate) => {
  for (const out of [left, right]) strike(out, rate, stroke(rate));
});

/** The softer the hit, the darker. `push`: how far it presses the pump down, and for how long. */
const drum =
  (name: string, struck: Struck, level: number, wet: number, ...push: [number, number]): Instrument =>
  (rig, e, t) => {
    const end = t + struck[0];
    const n = rig.ctx.createBufferSource();
    n.buffer = recorded(rig, name, struck);
    const lp = rig.filter('lowpass', 700 + 17000 * e.vel * e.vel);
    const g = rig.gain(e.vel * level), send = rig.gain(wet);
    n.connect(lp).connect(g).connect(rig.mix);
    g.connect(send).connect(rig.room);
    n.start(t);
    n.stop(end);
    rig.keep([lp, g, send], [n], end);
    rig.duck(t, push[0] * e.vel, push[1]);
  };

/** A closed hat, no more than a tick. */
const TICK: Struck = [0.07, () => (t, noise) => 0.5 * noise * Math.exp(-t / 0.011)];

/** What another drummer plays in a bar: kick, snare, hat; 1 to 9 is how hard. */
const BREAK = ['9..6 .... ..8. ....', '.... 9..3 .5.. 9..4', '6.92 5.9. 6.9. 5.94'].map((row) => [...row.replaceAll(' ', '')].map((c) => (Number(c) || 0) / 9));
/** His bar, recorded once, thin and overdriven, and cut up: played from any sixteenth on (key 36 is the first) for so many. */
const breakbeat: Instrument = (rig, e, t, len) => {
  const n = rig.ctx.createBufferSource();
  n.buffer = rig.sample('break', 16 * STEP, (left, right, rate) => {
    const drums = [recorded(rig, 'kick', KICK), recorded(rig, 'snare', SNARE), recorded(rig, 'tick', TICK)];
    [left, right].forEach((out, side) => {
      drums.forEach((drum, row) => {
        const struck = drum.getChannelData(side);
        BREAK[row]?.forEach((hard, k) => {
          // what falls between the eighths comes late, and his drums are smaller than ours
          const from = Math.round((k + (k % 2 ? 0.14 : 0)) * STEP * rate), end = hard && Math.min(0.2 * rate, struck.length / 1.25, out.length - from);
          for (let i = 0; i < end; i++) out[from + i] = (out[from + i] as number) + hard * (struck[Math.floor(i * 1.25)] as number);
        });
      });
      for (let i = 0, low = 0, body = 0; i < out.length; i++) {
        const x = 1.6 * soft(out[i] as number);
        low += 0.03 * (x - low);
        body += 0.7 * (x - low - body);
        out[i] = body;
      }
    });
  });
  const g = rig.gain();
  rig.gate(g, t, e.vel * 0.7, 0.001, t + len, 0.006);
  n.connect(g).connect(rig.mix);
  n.start(t, ((e.notes[0] as number) - 36) * STEP);
  n.stop(t + len + 0.006);
  rig.keep([g], [n], t + len + 0.006);
};

/** The lead: a string that holds, with the octave below in the same amplifier. */
const lead: Instrument = (rig, e, t, len) => {
  const m = e.notes[0] as number;
  const end = t + len + 0.07;
  const n = guitarists(rig, 1.5, 0.9998, true, m, m - 12);
  const lp = rig.filter('lowpass', 1600 + 5400 * e.vel);
  const g = rig.gain(), wet = rig.gain(0.3), echo = rig.gain(0.3);
  rig.gate(g, t, e.vel * 0.17, 0.002, t + len, 0.06);
  n.connect(lp).connect(g).connect(rig.mix);
  g.connect(wet).connect(rig.room);
  g.connect(echo).connect(rig.echo);
  n.start(t);
  n.stop(end);
  rig.keep([lp, g, wet, echo], [n], end);
};

const DRIVE = Float32Array.from({ length: 257 }, (_, i) => Math.tanh((i - 128) / 32));
/**
 * The bass: two saws that beat against each other in one driven stage and slide into their note from the one before, the
 * event's second key. Bites, closes, and a long note opens again like a throttle.
 */
const throttle: Instrument = (rig, e, t, len) => {
  const [to, from = to] = e.notes as [number, number?];
  const end = t + len + 0.05;
  const shaper = rig.ctx.createWaveShaper();
  shaper.curve = DRIVE;
  const places: AudioNode[] = [];
  const sources = [1, -1].map((side) => {
    const o = rig.osc('sawtooth', hz(from), 13 * side), p = rig.pan(side / 2);
    o.frequency.setValueAtTime(hz(from), t);
    o.frequency.exponentialRampToValueAtTime(hz(to), t + 0.035);
    o.connect(p).connect(shaper);
    o.start(t);
    o.stop(end);
    places.push(p);
    return o;
  });
  const lp = rig.filter('lowpass', 400, 3.5);
  lp.frequency.setValueAtTime(400 + 2600 * e.vel, t);
  lp.frequency.exponentialRampToValueAtTime(330, t + 0.13);
  if (len > 0.3) lp.frequency.exponentialRampToValueAtTime(400 + 1900 * e.vel, t + len);
  const hp = rig.filter('highpass', 100);
  const g = rig.gain();
  rig.gate(g, t, e.vel * 0.145, 0.003, t + len, 0.04);
  shaper.connect(lp).connect(hp).connect(g).connect(rig.pump);
  rig.keep([shaper, ...places, lp, hp, g], sources, end);
};

// ───────────────────────────── parts ─────────────────────────────

/** Bar of the piece, step in the bar, the chord's four voices. */
interface Now {
  b: number;
  k: number;
  tones: readonly number[];
}
type Part = (now: Now) => MusicEvent[];

const ev = (voice: string, notes: readonly number[], dur: number, vel: number): MusicEvent => ({ voice, notes, dur, vel });
const during =
  (from: number, to: number, ...parts: Part[]): Part =>
  (now) =>
    now.b >= from && now.b < to ? parts.flatMap((part) => part(now)) : [];
/** in every second bar: the even ones are those the run lands in */
const even = (...parts: Part[]): Part => (now) => (now.b % 2 ? [] : parts.flatMap((part) => part(now)));

/** `phrases` from bar `first` on, so many octaves higher, stressed as the motif is spoken: the two quick notes least */
const line =
  (first: number, phrases: readonly Phrase[], voice: string, vel: number, octave = 0): Part =>
  ({ b, k }) =>
    (phrases[b - first] ?? []).flatMap(([at, name, dur], i, bar) =>
      at === k ? [ev(voice, [name, ...(i ? [(bar[i - 1] as Phrase[number])[1]] : [])].map((n) => note(n) + 12 * octave), dur, vel * (k % 5 ? (k >> 1 === 4 ? 0.72 : 0.86) : 1))] : [],
    );
/** a second guitar under it, on the next note of the bar's chord that is a third or more below */
const twin =
  (part: Part): Part =>
  (now) =>
    part(now).map((e) => ({ ...e, vel: 0.6 * e.vel, notes: e.notes.map((m) => {
      let under = m - 3;
      while (!now.tones.some((tone) => (tone - under) % 12 === 0)) under--;
      return under;
    }) }));

/** A drummer's tab: a row a bar, a character a sixteenth, 1 to 9 is how hard. */
const tab =
  (voice: string, ...rows: readonly string[]): Part =>
  ({ b, k }) => {
    const hard = Number((rows[b % rows.length] as string).replaceAll(' ', '')[k]);
    return hard ? [ev(voice, [], 1, hard / 9)] : [];
  };
/** the same for guitar strokes on the lowest note of the bar */
const strokes =
  (voice: string, dur: number, ...rows: readonly string[]): Part =>
  (now) => {
    const root = LOW[now.b]?.[0]?.[1];
    return root ? tab(voice, ...rows)(now).map((e) => ({ ...e, dur, notes: [note(root) + 12] })) : [];
  };
/** The break, a row a bar: from which sixteenth of the recording, for how many. */
const cuts =
  (vel: number, ...rows: readonly string[]): Part =>
  ({ b, k }) => {
    let at = 0;
    return (rows[b % rows.length] as string).split(' ').flatMap((cut) => {
      const [from, steps] = cut.split(':').map(Number) as [number, number];
      const here = at === k;
      at += steps;
      return here ? [ev('break', [36 + from], steps, vel)] : [];
    });
  };

/** the bar's chord, at these steps for so many: all of it by default */
const chords =
  (voice: string, vel: number, ...at: readonly (readonly [number, number])[]): Part =>
  ({ k, tones }) =>
    (at.length ? at : [[0, 15.5] as const]).filter(([step]) => step === k).map(([, dur]) => ev(voice, tones, dur, vel));
/** Broken chords in threes and a pair, up in one bar and down in the next. */
const ripple =
  (vel: number): Part =>
  ({ b, k, tones }) => {
    const at = [0, 3, 6, 8, 11, 14].indexOf(k), i = b % 2 ? 5 - at : at;
    return at < 0 ? [] : [ev('glass', [(tones[i % 3] as number) + (i < 3 ? 12 : 24)], 1, vel * (at % 3 ? 0.7 : 1))];
  };
/** on the first beat of these bars */
const first =
  (voice: string, vel: number, dur: number, ...bars: readonly number[]): Part =>
  ({ b, k }) =>
    k || !bars.includes(b) ? [] : [ev(voice, [], dur, vel)];

/** the five lights: one more note in every bar, after those that are lit already; held until all of them go out */
const lights: Part = ({ b, k }) => {
  const lit = LIGHTS.slice(0, b - 39), now = lit[k / 3];
  return [...(now && b < 45 ? [ev('glass', [now], 3, now === LIGHTS[b - 40] ? 0.95 : 0.55)] : []), ...(k || b > 45 ? [] : [ev('choir', lit.map((n) => n - 12), STEPS_PER_BAR - 1, 0.45)])];
};

const PARTS: readonly Part[] = [
  during(0, 7, line(0, LOW, 'sub', 0.75), line(0, LOW, 'gtr', 0.42, 1), ripple(0.6), chords('choir', 0.55)),
  during(0, 4, tab('kick', '6..4 .... .... ....')),
  during(2, 7, tab('hat', '..3. ..3. ..3. ..3.', '..3. ..4. ..3. ..42')),
  during(3, 4, tab('snare', '.... .... .... ..34')),
  during(4, 7, tab('kick', '8... .... ..7. ....', '8... .... ..7. ..5.'), cuts(0.3, '0:16', '0:10 2:6'), strokes('mute', 1, '.... ..5. .... ..5.', '.... ..56 .... 5.56')),
  during(7, 8, line(0, LOW, 'sub', 0.8), line(0, LOW, 'gtr', 0.8, 1), line(0, LOW, 'bass', 0.8, 1), tab('snare', '.... .... .... ..68')),

  // the riff
  during(8, 24,
    line(0, LOW, 'sub', 0.88), line(0, LOW, 'bass', 0.9, 1), line(0, LOW, 'gtr', 0.8, 1),
    tab('kick', '9... .... ..8. ....', '9... .... ..8. ..6.', '9..6 .... ..8. ....', '9... ...7 ..8. ....')),
  during(8, 23,
    cuts(0.5, '0:16', '0:10 2:6', '0:6 10:2 8:8', '0:12 12:2 12:1 12:1', '0:16', '0:8 2:2 10:6', '0:10 2:6', '0:12 4:1 4:1 4:1 4:1'),
    tab('snare', '.... 9... .... 9...', '.... 9... .... 9...', '.... 9... .... 9...', '.... 9... .... 9..6'),
    strokes('mute', 1, '.... .... 76.. .7..', '', '.... .... .6.. .7..', '')),
  during(12, 24, tab('hat', '..6. ..6. ..6. ..6.', '..6. ..6. ..6. ..64'), ripple(0.5)),
  during(16, 23, even(chords('saws', 0.75, [10, 2.5], [14, 2])), tab('ride', '6... 6... 6... 6...')),
  during(23, 24, tab('snare', '.... 9... 5.5. 6778'), chords('saws', 0.6, [0, 6], [6, 6], [12, 4])),

  // the theme
  during(23, 32, line(23, THEME, 'lead', 1)),
  during(24, 32,
    chords('saws', 0.5), line(0, LOW, 'sub', 0.88), line(0, LOW, 'bass', 0.85, 1), strokes('mute', 1, '', '...6 .... 7... 6...'), tab('ride', '6.4. 6.4. 6.4. 6.4.'),
    cuts(0.6, '0:16', '0:8 10:2 10:6', '0:16', '0:10 2:2 12:4', '0:16', '0:6 0:2 8:8', '0:16', '0:12 12:1 12:1 4:2'),
    tab('kick', '9... .... ..8. ....', '9... ..7. ..8. ....', '9... .... ..8. ..6.', '9..7 .... ..8. ....'),
    tab('snare', '.... 9... .... 9...', '.... 9... .... 9...', '.... 9... .... 9...', '.... 9... .... 9.57')),
  during(28, 32, even(line(0, LOW, 'gtr', 0.7, 1))),

  // the lift
  during(32, 40, line(23, THEME, 'lead', 1), line(0, LOW, 'sub', 0.88), line(0, LOW, 'bass', 0.85, 1)),
  during(32, 39,
    chords('saws', 0.62, [0, 5.5], [6, 5.5], [12, 3.5]), strokes('gtr', 3, '8... ..7. .... 8...'), strokes('mute', 1, '.... 6... .67. ..6.', '.... 6... ..6. ..67'),
    tab('ride', '7... 7... 7... 7...'), tab('open', '..6. ..6. ..6. ..6.'),
    tab('kick', '9... ..8. .... ....', '9... ..8. .... ..6.'),
    tab('snare', '.... 9... .... 9...', '.... 9... .... 9...', '.... 9... .... 9...', '.... 9... .... 9.67')),
  during(36, 40, twin(line(23, THEME, 'lead', 1))),
  during(39, 40, chords('saws', 0.5), strokes('gtr', 16, '7...'), tab('kick', '9... .... .... ....')),

  // the lights; then the run of bar 7 again
  during(40, 47, lights, line(0, LOW, 'sub', 0.65), tab('kick', '6..4 .... .... ....')),
  during(47, 48, line(40, LOW, 'gtr', 0.95, 1), line(40, LOW, 'bass', 0.9, 1), tab('snare', '.... .... .... ..79')),

  // the climax; before each half of it is over the drums let the run go alone
  during(48, 64,
    line(48, CLIMAX, 'lead', 1), line(0, LOW, 'sub', 0.92), line(0, LOW, 'bass', 0.95, 1), line(0, LOW, 'gtr', 0.85, 1), strokes('mute', 1, '.... .... 76.. .7..', '', '.... .... .6.. .7..', ''),
    even(chords('saws', 0.62))),
  ...[48, 56].map((b) => during(b, b + 7,
    tab('ride', '7.5. 7.5. 7.5. 7.5.'),
    cuts(0.62, '0:16', '0:10 2:6', '0:6 10:2 8:8', '0:12 12:2 12:1 12:1', '0:8 10:2 10:6', '0:10 2:6', '0:16'),
    tab('kick', '9..7 .... ..8. ..6.', '9... .... ..8. ..6.', '9.7. .... ..8. ....', '9... ...7 ..8. ..7.'),
    tab('snare', '.... 9... .... 9...', '.... 9... .... 9..5', '.... 9... .... 9...', '.... 9... .... 9.68'))),
  during(55, 56, tab('kick', '9...'), tab('snare', '.... .... .... ..69')),
  during(63, 64, tab('kick', '9... .... ..8.'), tab('snare', '4.4. 4.5. 5.6. 7788')),
  during(48, 56, twin(line(48, CLIMAX, 'lead', 1))),
  during(56, 63, tab('open', '..6. ..6. ..6. ..6.')),
  during(59, 63, twin(line(48, CLIMAX, 'lead', 1))),

  // half the speed
  during(64, 72,
    line(0, LOW, 'sub', 0.92), line(0, LOW, 'bass', 1, 1), line(0, LOW, 'gtr', 0.95, 1), chords('saws', 0.45), line(48, CLIMAX, 'lead', 0.9),
    tab('ride', '7... 6... 7... 6...')),
  during(64, 71, tab('kick', '9... .... ...7 ....', '9..6 .... .... ..7.'), tab('snare', '.... .... 9... ....', '.... .... 9... ..46')),
  during(71, 72, tab('kick', '9... .... ..8. ....'), tab('snare', '..4. 5.5. 6677 788.')),

  first('crash', 0.25, 8, 0), first('crash', 0.6, 8, 8, 16, 32, 39, 52, 56, 64), first('crash', 0.95, 8, 24, 48, 58), first('swell', 0.6, 16, 6, 23, 31, 45, 71),
];

export const PURPLE_SECTOR: Score = {
  scene: 'race',
  title: 'Purple Sector',
  bpm: BPM,
  stepSeconds: STEP,
  totalSteps: BARS * STEPS_PER_BAR,
  layout: sectionLayout([
    { name: 'intro', bars: 8 }, { name: 'riff', bars: 16 }, { name: 'theme', bars: 8 }, { name: 'lift', bars: 8 }, { name: 'lights', bars: 8 }, { name: 'climax', bars: 16 }, { name: 'half', bars: 8 },
  ]),
  loopBar: 8,
  level: 1,
  instruments: {
    kick: drum('kick', KICK, 0.66, 0.02, 0.5, 0.2), snare: drum('snare', SNARE, 0.72, 0.2, 0.25, 0.15), break: breakbeat, hat: metal(0.05, 0.25), open: metal(0.2, 0.25), ride: metal(0.3, -0.35), crash: wideCrash, swell,
    sub: subBass, bass: throttle, gtr: guitars(false), mute: guitars(true), saws: wideSaws, choir, lead, glass,
  },
  at: loopEvents(BARS * STEPS_PER_BAR, (step) => {
    const b = Math.floor(step / STEPS_PER_BAR);
    const [name, up] = (HARMONY[b] as string).split('^');
    const [x, y, z] = TRIADS[name as keyof typeof TRIADS];
    const tones = up === undefined ? [x, y, z, x + 12] : [y, z, x + 12, y + 12];
    return PARTS.flatMap((part) => part({ b, k: step % STEPS_PER_BAR, tones }));
  }),
};
