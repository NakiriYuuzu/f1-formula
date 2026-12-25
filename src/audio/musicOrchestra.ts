/**
 * The orchestra of the film-score pieces (musicClosingSpeed.ts, musicVisorUp.ts): sections recorded once, then played at
 * every pitch.
 */
import { hz, SILENT, type Instrument, type Rig } from './musicInstruments';
import type { MusicEvent } from './musicScore';

/** What one player does on tape. */
interface Tone {
  /** waves a second; sways a little, so many times over the length */
  pitch: number;
  turns?: number;
  level: number;
  /** seconds to fade, and of the onset: it scratches (grain: how dark) and sags onto the note */
  fade?: number;
  onset?: number;
  scratch?: number;
  grain?: number;
  sag?: number;
  /** the round wave of a skin instead of a string's saw */
  round?: boolean;
}
/** Recordings of `seconds` one after the other, on `base` Hz. */
export interface Tape {
  name: string;
  base: number;
  takes: number;
  seconds: number;
  loop?: boolean;
  /** seconds from the first player to the last */
  apart: number;
  tones(luck: number, n: number): readonly Tone[];
}

/** Adds a tone to `out` from sample `i` on. The saw has no edge that folds back into the treble (PolyBLEP). */
function add(out: Float32Array, rate: number, i: number, end: number, luck: number, { pitch, turns = 0, level, fade, onset, scratch = 0, grain = 3, sag = 0, round }: Tone): void {
  const after = (seconds: number): number => Math.exp(-1 / (seconds * rate));
  const first = i, turn = (2 * Math.PI * turns) / (end - i), fades = fade ? after(fade) : 1, settles = onset ? after(onset) : 0;
  let x = round ? 0.5 : luck, ring = 0.3 * level, rise = onset ? ring : 0, hiss = 0;
  while (i < end) {
    const dx = (pitch / rate) * (1 + (turns && 0.005 * Math.sin(turn * (i - first) + turns)) + sag * rise);
    for (const stop = Math.min(end, i + 50); i < stop; i++) {
      let y = 2 * x - 1;
      if (round) y *= 4 * (1 - Math.abs(y));
      else if (x < dx) y += (x / dx - 1) ** 2;
      else if (x > 1 - dx) y -= ((x - 1) / dx + 1) ** 2;
      if (scratch && !(i & grain)) hiss = (Math.random() - 0.5) * scratch;
      out[i] = (out[i] as number) + y * (ring - rise) + hiss * rise;
      ring *= fades;
      rise *= settles;
      if ((x += dx) >= 1) x -= 1;
    }
  }
}

/** Five players from left to right; the third sits on both sides. `luck` is what sets one apart from the next. */
const record = (rig: Rig, { name, takes, seconds, apart, tones }: Tape): AudioBuffer =>
  rig.sample(name, takes * seconds, (left, right, rate) => {
    for (let i = 0; i < 6 * takes; i++) {
      const take = Math.floor(i / 6), n = (i % 2) * 2 + (Math.floor(i / 2) % 3), luck = (n * 0.618 + take * 0.29) % 1;
      const from = Math.round((take * seconds + luck * apart) * rate);
      for (const tone of tones(luck, n)) add(i % 2 ? right : left, rate, from, from + Math.floor((tone.fade ? Math.min(seconds - apart, tone.fade * 5) : seconds) * rate), luck, tone);
    }
  });
/** Strings hold A4: a loop without a seam, each with a slow hand of his own. */
export const BOWED: Tape = { name: 'bowed', base: 440, takes: 1, seconds: 1, loop: true, apart: 0, tones: (_, n) => [{ pitch: 438 + n, turns: 2 + (n % 3), level: 1 }] };
/** Brass holds it too, nearer together and without a sway, one ahead on either side. */
export const BLOWN: Tape = { name: 'blown', base: 440, takes: 1, seconds: 1, loop: true, apart: 0, tones: (_, n) => [{ pitch: 439 + (n % 3), level: n % 4 ? 0.6 : 1.5 }] };
/** They strike the string together, or nearly: on A2 for the basses, on A4 for the violins. */
export const strokes = (base: number): Tape => ({ name: `strokes ${base}`, base, takes: 3, seconds: 0.35, apart: 0.02, tones: (luck) => [{ pitch: base * (0.996 + 0.008 * luck), level: 1, fade: 0.05 + 0.02 * luck, onset: 0.004, scratch: 1.6 }] });
/** They hit the big drums, each on a skin of his own: the note, what rings above it, the stick. */
export const SKINS: Tape = {
  name: 'skins', base: 60, takes: 2, seconds: 0.62, apart: 0.013,
  tones: (luck, n) => [
    { pitch: 58 + 4 * luck, level: 1.2, fade: 0.11, onset: 0.004, sag: 1.2, round: true },
    { pitch: 90 + 18 * n, level: 1.7, fade: 0.05, onset: 0.003, sag: 0.5, round: true },
    { pitch: 180 + 33 * n, level: 0.7, fade: 0.028, onset: 0.012, scratch: 9, grain: 15, round: true },
  ],
};

/** Draws loudness and brightness of a note; gives back when it ends. */
type Hand = (loud: GainNode, bright: AudioParam, e: MusicEvent, t: number, len: number, rig: Rig) => number;
/** A section in its place and in the hall. `body`: what the instrument adds, where it rings (peaking) and where it ends (highpass). */
export const section =
  (tape: Tape, hand: Hand, place: number, hall: number, ...body: readonly (readonly [BiquadFilterType, number])[]): Instrument =>
  (rig, e, t, len) => {
    const { base, takes, seconds, loop } = tape;
    const lp = rig.filter('lowpass', 300), loud = rig.gain(), seat = rig.pan(place), far = rig.gain(hall);
    const wood = body.map(([type, freq]) => {
      const f = rig.filter(type, freq);
      f.gain.value = 7;
      return f;
    });
    const path: AudioNode[] = [lp, ...wood, loud, seat, rig.mix];
    path.reduce((from, to) => from.connect(to));
    seat.connect(far).connect(rig.room);
    const end = hand(loud, lp.frequency, e, t, len, rig);
    const players = e.notes.map((m, i) => {
      const n = rig.ctx.createBufferSource(), rate = hz(m) / base;
      n.buffer = record(rig, tape);
      n.loop = !!loop;
      n.playbackRate.setValueAtTime(loop ? rate * 0.975 : rate, t);
      n.playbackRate.linearRampToValueAtTime(rate, t + 0.05);
      n.connect(lp);
      n.start(t, loop ? (t * 0.37 + i * 0.3 + place + 1) % 1 : seconds * (Math.floor(t * 9.7 + i) % takes));
      n.stop(loop ? end : Math.min(end, t + (seconds - 0.01) / rate));
      return n;
    });
    rig.keep([lp, ...wood, loud, seat, far], players, end);
  };

/** Bows that bounce: short, the harder the brighter. */
export const bounce: Hand = (loud, bright, e, t, len, rig) => {
  const until = t + Math.max(0.05, len * 0.7);
  bright.setValueAtTime(1200 + 4600 * e.vel * e.vel, t);
  rig.gate(loud, t, (e.vel * 0.95) / Math.sqrt(e.notes.length), 0.002, until, 0.08);
  return until + 0.09;
};
/** Brass opens as it is blown (to `shine` Hz and more), the softer the slower, and a long note swells again. */
export const blow = (shine: number, level: number): Hand => (loud, bright, e, t, len) => {
  const g = loud.gain, peak = (e.vel * level) / Math.sqrt(e.notes.length), open = shine * (1 + 4 * e.vel * e.vel), speaks = 0.1 - 0.07 * e.vel;
  bright.setValueAtTime(300, t);
  bright.linearRampToValueAtTime(open, t + 0.05);
  bright.linearRampToValueAtTime(open * 0.5, t + Math.max(0.12, Math.min(0.35, len)));
  g.setValueAtTime(SILENT, t);
  g.linearRampToValueAtTime(peak, t + speaks);
  if (len > 0.6) {
    g.linearRampToValueAtTime(peak * 0.7, t + 0.3);
    bright.linearRampToValueAtTime(open * 0.8, t + len);
    g.linearRampToValueAtTime(peak * 0.95, t + len);
  } else g.setValueAtTime(peak, t + Math.max(speaks, len));
  g.linearRampToValueAtTime(0, t + len + 0.2);
  return t + len + 0.2;
};
/** Violins that sing: a soft bow, most weight late in the note. */
export const draw = (level: number): Hand => (loud, bright, e, t, len) => {
  const g = loud.gain, peak = (e.vel * level) / Math.sqrt(e.notes.length);
  bright.setValueAtTime(1200 + 2000 * e.vel, t);
  g.setValueAtTime(SILENT, t);
  g.linearRampToValueAtTime(peak * 0.8, t + 0.06);
  g.linearRampToValueAtTime(peak, t + Math.max(0.07, len));
  g.linearRampToValueAtTime(0, t + len + 0.25);
  return t + len + 0.25;
};
export const hit: Hand = (loud, bright, e, t) => {
  bright.setValueAtTime(400 + 2800 * e.vel * e.vel, t);
  loud.gain.setValueAtTime(e.vel * 0.9, t);
  return t + 2;
};
