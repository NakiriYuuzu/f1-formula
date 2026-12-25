/**
 * The instruments of the original music. An instrument is a function that plays one event of a score with short-lived
 * WebAudio voices; a rig is what one piece plays through: its mix, the sends its instruments ask for, and the voices
 * that still ring.
 *
 *   voices → mix (the piece's level, its fades) → out (music bus)
 *   echo, room, pump: made when an instrument first asks for them, and they end in the mix too
 *
 * INSTRUMENTS holds the voices every piece may use. A piece brings the others along (Score.instruments): those of
 * musicKit.ts, or its own.
 */
import { releaseNodes, type SharedAudio } from './context';
import type { MusicEvent, Score } from './musicScore';

const ORIGINAL_LEVEL = 0.5;
const MAX_VOICES = 40;
/** all but the dispensable voices may exceed MAX_VOICES by this much */
const HEADROOM = 16;
const DISPENSABLE: ReadonlySet<string> = new Set(['hat', 'openHat', 'pad', 'arp', 'crash']);
/** a voice whose `ended` never arrived is reclaimed this long after its scheduled end */
const SWEEP_GRACE = 0.5;
/** where an exponential ramp ends instead of 0 */
export const SILENT = 0.0001;
const ROOM_SECONDS = 1.8;

export const hz = (midi: number): number => 440 * 2 ** ((midi - 69) / 12);

/** Plays `e` at `t` for `len` seconds; every node it makes goes to `rig.keep`. */
export type Instrument = (rig: Rig, e: MusicEvent, t: number, len: number) => void;

interface Voice {
  nodes: AudioNode[];
  sources: AudioScheduledSourceNode[];
  end: number;
}

/** Buffers made here, kept for as long as their context lives. */
const samples = new WeakMap<BaseAudioContext, Map<string, AudioBuffer>>();

export class Rig {
  readonly ctx: AudioContext;
  /** where dry voices go */
  readonly mix: GainNode;
  private readonly level: number;
  private readonly fixed: AudioNode[] = [];
  private readonly voices = new Set<Voice>();
  private echoSend: GainNode | null = null;
  private roomSend: GainNode | null = null;
  private pumped: GainNode | null = null;

  constructor(
    private readonly shared: SharedAudio,
    out: AudioNode,
    private readonly score: Score,
  ) {
    this.ctx = shared.ctx;
    this.level = ORIGINAL_LEVEL * (score.level ?? 1);
    this.mix = this.fix(this.gain(this.level));
    this.mix.connect(out);
  }

  get voiceCount(): number {
    return this.voices.size;
  }

  /** Play one event of the piece; false when too many voices ring already. */
  play(e: MusicEvent, t: number): boolean {
    if (this.voices.size >= (DISPENSABLE.has(e.voice) ? MAX_VOICES : MAX_VOICES + HEADROOM)) return false;
    const instrument = this.score.instruments?.[e.voice] ?? INSTRUMENTS[e.voice];
    instrument?.(this, e, t + (e.late ?? 0) * this.score.stepSeconds, e.dur * this.score.stepSeconds);
    return true;
  }

  // ───────────────────────────── buses ─────────────────────────────

  /** Send: a dotted-eighth echo with a darkening feedback loop. */
  get echo(): GainNode {
    if (this.echoSend) return this.echoSend;
    const send = this.fix(this.gain(1));
    const delay = this.fix(this.ctx.createDelay(1));
    delay.delayTime.value = this.score.stepSeconds * 3;
    const tone = this.fix(this.filter('lowpass', 2800, 1));
    const feedback = this.fix(this.gain(0.32));
    send.connect(delay);
    delay.connect(tone);
    tone.connect(feedback);
    feedback.connect(delay);
    tone.connect(this.mix);
    return (this.echoSend = send);
  }

  /** Send: a hall, in stereo. */
  get room(): GainNode {
    if (this.roomSend) return this.roomSend;
    const send = this.fix(this.gain(1));
    const hall = this.fix(this.ctx.createConvolver());
    hall.buffer = this.sample('room', ROOM_SECONDS, fillRoom);
    send.connect(hall).connect(this.mix);
    return (this.roomSend = send);
  }

  /** Like the mix, but `duck` pushes it down for a moment: what sustains makes room for the kick. */
  get pump(): GainNode {
    if (this.pumped) return this.pumped;
    this.pumped = this.fix(this.gain(1));
    this.pumped.connect(this.mix);
    return this.pumped;
  }

  duck(t: number, depth: number, recovery: number): void {
    const p = this.pump.gain;
    p.setTargetAtTime(1 - depth, t, 0.004);
    p.setTargetAtTime(1, t + 0.04, recovery / 3);
  }

  // ───────────────────────────── voices ─────────────────────────────

  /** Take over what an instrument made: freed when the first source has ended. */
  keep(nodes: AudioNode[], sources: AudioScheduledSourceNode[], end: number): void {
    const voice: Voice = { nodes, sources, end };
    this.voices.add(voice);
    const first = sources[0];
    if (first) first.onended = () => this.reclaim(voice);
  }

  sweep(now: number): void {
    for (const v of this.voices) if (v.end + SWEEP_GRACE < now) this.reclaim(v);
  }

  /** No voice rings past `at`. */
  stop(at: number): void {
    for (const v of this.voices) {
      for (const src of v.sources) {
        try {
          src.stop(Math.min(v.end, at));
        } catch {
          // already stopped
        }
      }
    }
  }

  /** Fade the piece out over `seconds` from `from`. */
  fade(from: number, seconds: number): void {
    const g = this.mix.gain;
    g.setValueAtTime(this.level, from);
    g.linearRampToValueAtTime(0, from + seconds);
    this.stop(from + seconds);
  }

  dispose(): void {
    for (const v of [...this.voices]) this.reclaim(v);
    releaseNodes(this.fixed);
  }

  private reclaim(v: Voice): void {
    if (!this.voices.delete(v)) return;
    releaseNodes([...v.sources, ...v.nodes]);
  }

  private fix<T extends AudioNode>(node: T): T {
    this.fixed.push(node);
    return node;
  }

  // ───────────────────────────── parts of an instrument ─────────────────────────────

  gain(value = 1): GainNode {
    const g = this.ctx.createGain();
    if (value !== 1) g.gain.value = value;
    return g;
  }

  osc(type: OscillatorType, freq: number, detune = 0): OscillatorNode {
    const o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.value = freq;
    if (detune !== 0) o.detune.value = detune;
    return o;
  }

  /** White noise that already runs from `t` on. */
  noise(t: number): AudioBufferSourceNode {
    const n = this.ctx.createBufferSource();
    n.buffer = this.shared.noise;
    n.loop = true;
    n.start(t, (t * 0.37) % Math.max(0.01, this.shared.noise.duration - 0.3));
    return n;
  }

  filter(type: BiquadFilterType, freq: number, q = 0.7): BiquadFilterNode {
    const f = this.ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    return f;
  }

  /** A place between -1 (left) and 1 (right). */
  pan(place: number): StereoPannerNode {
    const p = this.ctx.createStereoPanner();
    p.pan.value = place;
    return p;
  }

  /** attack → hold to `until` → linear release. */
  gate(g: GainNode, t: number, peak: number, attack: number, until: number, release: number): void {
    const p = g.gain;
    p.setValueAtTime(SILENT, t);
    p.linearRampToValueAtTime(peak, t + attack);
    p.setValueAtTime(peak, Math.max(t + attack, until));
    p.linearRampToValueAtTime(0, Math.max(t + attack, until) + release);
  }

  /** instant attack → exponential decay. */
  pluck(g: GainNode, t: number, peak: number, decay: number): void {
    g.gain.setValueAtTime(Math.max(SILENT, peak), t);
    g.gain.exponentialRampToValueAtTime(SILENT, t + decay);
  }

  /** A stereo buffer that `fill` computes once for each context, under a name no other uses. The race waits meanwhile. */
  sample(name: string, seconds: number, fill: (left: Float32Array, right: Float32Array, rate: number) => void): AudioBuffer {
    const kept = samples.get(this.ctx) ?? new Map<string, AudioBuffer>();
    samples.set(this.ctx, kept);
    let buffer = kept.get(name);
    if (!buffer) {
      const rate = this.ctx.sampleRate;
      buffer = this.ctx.createBuffer(2, Math.ceil(seconds * rate), rate);
      fill(buffer.getChannelData(0), buffer.getChannelData(1), rate);
      kept.set(name, buffer);
    }
    return buffer;
  }
}

/** Noise that dies away over the length of the buffer (60 dB), the treble first, after a gap of 12 ms. */
function fillRoom(left: Float32Array, right: Float32Array, rate: number): void {
  for (const out of [left, right]) {
    const fades = 10 ** (-3 / out.length);
    for (let i = Math.round(0.012 * rate), level = 1, low = 0; i < out.length; i++) {
      low += (0.75 - (0.6 * i) / out.length) * ((Math.random() * 2 - 1) * level - low);
      out[i] = low;
      level *= fades;
    }
  }
}

// ───────────────────────────── the voices every piece may use ─────────────────────────────

const kick: Instrument = (rig, e, t) => {
  const o = rig.osc('sine', 160);
  o.frequency.setValueAtTime(160, t);
  o.frequency.exponentialRampToValueAtTime(46, t + 0.11);
  const g = rig.gain();
  g.gain.setValueAtTime(SILENT, t);
  g.gain.linearRampToValueAtTime(e.vel, t + 0.003);
  g.gain.exponentialRampToValueAtTime(SILENT, t + 0.33);
  o.connect(g).connect(rig.mix);
  o.start(t);
  o.stop(t + 0.35);
  rig.keep([g], [o], t + 0.35);
};

const snare: Instrument = (rig, e, t) => {
  const n = rig.noise(t);
  const hp = rig.filter('highpass', 1400);
  const ng = rig.gain();
  rig.pluck(ng, t, e.vel * 0.5, 0.17);
  n.connect(hp).connect(ng).connect(rig.mix);
  const body = rig.osc('triangle', 200);
  body.frequency.setValueAtTime(200, t);
  body.frequency.exponentialRampToValueAtTime(120, t + 0.08);
  const bg = rig.gain();
  rig.pluck(bg, t, e.vel * 0.3, 0.1);
  body.connect(bg).connect(rig.mix);
  body.start(t);
  n.stop(t + 0.19);
  body.stop(t + 0.19);
  rig.keep([hp, ng, bg], [n, body], t + 0.19);
};

const hat =
  (decay: number): Instrument =>
  (rig, e, t) => {
    const n = rig.noise(t);
    const hp = rig.filter('highpass', 7500);
    const g = rig.gain();
    rig.pluck(g, t, e.vel * 0.3, decay);
    n.connect(hp).connect(g).connect(rig.mix);
    n.stop(t + decay + 0.02);
    rig.keep([hp, g], [n], t + decay + 0.02);
  };

const bass: Instrument = (rig, e, t, len) => {
  const root = e.notes[0] as number;
  const saw = rig.osc('sawtooth', hz(root));
  const sub = rig.osc('sine', hz(root));
  const lp = rig.filter('lowpass', 1400, 3);
  lp.frequency.setValueAtTime(1400, t);
  lp.frequency.exponentialRampToValueAtTime(320, t + 0.15);
  const g = rig.gain();
  rig.gate(g, t, e.vel * 0.34, 0.006, t + len, 0.05);
  saw.connect(lp);
  sub.connect(lp);
  lp.connect(g).connect(rig.mix);
  const end = t + len + 0.08;
  saw.start(t);
  sub.start(t);
  saw.stop(end);
  sub.stop(end);
  rig.keep([lp, g], [saw, sub], end);
};

/** a chord: short and bright, or held and dark */
const chordal =
  (held: boolean): Instrument =>
  (rig, e, t, len) => {
    const lp = rig.filter('lowpass', held ? 1000 : 3500, 0.5);
    if (!held) {
      lp.frequency.setValueAtTime(3500, t);
      lp.frequency.exponentialRampToValueAtTime(800, t + len + 0.1);
    }
    const g = rig.gain();
    const release = held ? 0.5 : 0.1;
    rig.gate(g, t, e.vel * (held ? 0.07 : 0.15), held ? 0.35 : 0.004, t + len, release);
    lp.connect(g).connect(rig.mix);
    const end = t + len + release + 0.02;
    const sources = e.notes.map((m, i) => {
      const o = rig.osc('sawtooth', hz(m), (i - 1) * 6);
      o.connect(lp);
      o.start(t);
      o.stop(end);
      return o;
    });
    rig.keep([lp, g], sources, end);
  };

/** one note with some of it in the echo */
const single =
  (lead: boolean): Instrument =>
  (rig, e, t, len) => {
    const m = e.notes[0] as number;
    const a = rig.osc(lead ? 'sawtooth' : 'square', hz(m));
    const lp = rig.filter('lowpass', lead ? 4200 : 2400);
    const g = rig.gain();
    if (lead) rig.gate(g, t, e.vel * 0.16, 0.012, t + len, 0.08);
    else rig.pluck(g, t, e.vel * 0.12, 0.13);
    const sources: OscillatorNode[] = [a];
    a.connect(lp);
    if (lead) {
      const b = rig.osc('square', hz(m), 7);
      b.connect(lp);
      sources.push(b);
    }
    lp.connect(g);
    g.connect(rig.mix);
    const send = rig.gain(lead ? 0.3 : 0.4);
    g.connect(send).connect(rig.echo);
    const end = lead ? t + len + 0.1 : t + 0.16;
    for (const o of sources) {
      o.start(t);
      o.stop(end);
    }
    rig.keep([lp, g, send], sources, end);
  };

/** two detuned saws per note through a filter that swells open like a horn attack */
const brass: Instrument = (rig, e, t, len) => {
  const lp = rig.filter('lowpass', 700, 1.2);
  lp.frequency.setValueAtTime(700, t);
  lp.frequency.linearRampToValueAtTime(2600, t + 0.09);
  lp.frequency.linearRampToValueAtTime(1500, t + Math.max(0.2, len));
  const g = rig.gain();
  rig.gate(g, t, (e.vel * 0.14) / Math.sqrt(e.notes.length), 0.035, t + len, 0.14);
  const end = t + len + 0.16;
  const sources: OscillatorNode[] = [];
  e.notes.forEach((m, i) => {
    for (const detune of [-7, 7]) {
      const o = rig.osc('sawtooth', hz(m), detune + (i - 1) * 2);
      o.connect(lp);
      o.start(t);
      o.stop(end);
      sources.push(o);
    }
  });
  lp.connect(g).connect(rig.mix);
  const nodes: AudioNode[] = [lp, g];
  if (e.notes.length <= 2) {
    // a little room on the horn line
    const send = rig.gain(0.18);
    g.connect(send).connect(rig.echo);
    nodes.push(send);
  }
  rig.keep(nodes, sources, end);
};

const strings: Instrument = (rig, e, t, len) => {
  const m = e.notes[0] as number;
  const a = rig.osc('sawtooth', hz(m), -6);
  const b = rig.osc('sawtooth', hz(m), 6);
  const lp = rig.filter('lowpass', 1800, 0.9);
  const g = rig.gain();
  const hold = Math.max(0.04, len * 0.8);
  rig.gate(g, t, e.vel * 0.09, 0.006, t + hold, 0.05);
  a.connect(lp);
  b.connect(lp);
  lp.connect(g).connect(rig.mix);
  const end = t + hold + 0.07;
  for (const o of [a, b]) {
    o.start(t);
    o.stop(end);
  }
  rig.keep([lp, g], [a, b], end);
};

/** pitched body dropping onto its note, plus a short skin noise */
const tom: Instrument = (rig, e, t, len) => {
  const f = hz(e.notes[0] as number);
  const o = rig.osc('sine', f * 1.6);
  o.frequency.setValueAtTime(f * 1.6, t);
  o.frequency.exponentialRampToValueAtTime(f, t + 0.07);
  const decay = Math.min(1.2, Math.max(0.25, len * 1.2));
  const g = rig.gain();
  g.gain.setValueAtTime(SILENT, t);
  g.gain.linearRampToValueAtTime(e.vel * 0.6, t + 0.004);
  g.gain.exponentialRampToValueAtTime(SILENT, t + decay);
  o.connect(g).connect(rig.mix);
  const n = rig.noise(t);
  const bp = rig.filter('bandpass', Math.min(8000, f * 4), 1.2);
  const ng = rig.gain();
  rig.pluck(ng, t, e.vel * 0.15, 0.06);
  n.connect(bp).connect(ng).connect(rig.mix);
  const end = t + decay + 0.02;
  o.start(t);
  o.stop(end);
  n.stop(t + 0.08);
  rig.keep([g, bp, ng], [o, n], end);
};

const crash: Instrument = (rig, e, t) => {
  const n = rig.noise(t);
  const hp = rig.filter('highpass', 5000, 0.6);
  const g = rig.gain();
  rig.pluck(g, t, e.vel * 0.22, 1.6);
  n.connect(hp).connect(g).connect(rig.mix);
  n.stop(t + 1.65);
  rig.keep([hp, g], [n], t + 1.65);
};

export const INSTRUMENTS: Readonly<Record<string, Instrument>> = {
  kick,
  snare,
  hat: hat(0.045),
  openHat: hat(0.22),
  bass,
  stab: chordal(false),
  pad: chordal(true),
  lead: single(true),
  arp: single(false),
  brass,
  strings,
  tom,
  crash,
};
