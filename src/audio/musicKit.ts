/**
 * Instruments for pieces that want more than bare oscillators: layered, in stereo, with the room and the pump of their
 * rig (musicInstruments.ts). A piece names those it plays in Score.instruments, under the voice names of its events;
 * the bundler leaves out what no piece names.
 */
import { hz, SILENT, type Instrument, type Rig } from './musicInstruments';

/** White noise in stereo that already runs from `t` on. */
function hiss(rig: Rig, t: number): AudioBufferSourceNode {
  const n = rig.ctx.createBufferSource();
  n.buffer = rig.sample('hiss', 2, (left, right) => {
    for (const out of [left, right]) for (let i = 0; i < out.length; i++) out[i] = Math.random() * 2 - 1;
  });
  n.loop = true;
  n.start(t, (t * 0.37) % 1.7);
  return n;
}

/**
 * An oscillator for every note and every member of `section` ([cents, place from left to right]), into `into`. They
 * start a part of a wave apart: in step they would sound like one that is out of tune.
 */
function unison(rig: Rig, notes: readonly number[], section: readonly (readonly [number, number])[], t: number, end: number, into: AudioNode): { places: AudioNode[]; sources: OscillatorNode[] } {
  const sources: OscillatorNode[] = [];
  const places = section.map(([cents, place]) => {
    const p = rig.pan(place);
    p.connect(into);
    for (const m of notes) {
      const o = rig.osc('sawtooth', hz(m), cents);
      o.connect(p);
      o.start(t + ((sources.length * 0.382) % 1) / hz(m));
      o.stop(end);
      sources.push(o);
    }
    return p;
  });
  return { places, sources };
}

/** A held note begins to live: `oscillators` bend up and down by `cents`, more and more from a third of a second on. Short notes go without: it costs CPU. */
function vibrato(rig: Rig, oscillators: readonly OscillatorNode[], t: number, end: number, cents: number): { nodes: AudioNode[]; sources: OscillatorNode[] } {
  if (end - t < 0.8) return { nodes: [], sources: [] };
  const shake = rig.osc('sine', 5.1);
  const depth = rig.gain(0);
  depth.gain.setValueAtTime(0, t + 0.3);
  depth.gain.linearRampToValueAtTime(cents, t + 0.8);
  shake.connect(depth);
  for (const o of oscillators) depth.connect(o.detune);
  shake.start(t);
  shake.stop(end);
  return { nodes: [depth], sources: [shake] };
}

/** `from` also goes to `bus`, this much of it. */
function send(rig: Rig, from: AudioNode, bus: GainNode, amount: number): GainNode {
  const s = rig.gain(amount);
  from.connect(s).connect(bus);
  return s;
}

// ───────────────────────────── drums ─────────────────────────────

/** Body, knock and click; pushes the pump down. */
export const deepKick: Instrument = (rig, e, t) => {
  const body = rig.osc('sine', 150);
  body.frequency.setValueAtTime(150, t);
  body.frequency.exponentialRampToValueAtTime(48, t + 0.07);
  const bg = rig.gain();
  bg.gain.setValueAtTime(SILENT, t);
  bg.gain.linearRampToValueAtTime(e.vel * 0.8, t + 0.002);
  bg.gain.setValueAtTime(e.vel * 0.8, t + 0.05);
  bg.gain.exponentialRampToValueAtTime(SILENT, t + 0.36);
  const knock = rig.osc('triangle', 420);
  knock.frequency.setValueAtTime(420, t);
  knock.frequency.exponentialRampToValueAtTime(90, t + 0.03);
  const kg = rig.gain();
  rig.pluck(kg, t, e.vel * 0.4, 0.07);
  const click = rig.noise(t);
  const hp = rig.filter('highpass', 2500);
  const cg = rig.gain();
  rig.pluck(cg, t, e.vel * 0.25, 0.014);
  body.connect(bg).connect(rig.mix);
  knock.connect(kg).connect(rig.mix);
  click.connect(hp).connect(cg).connect(rig.mix);
  body.start(t);
  knock.start(t);
  body.stop(t + 0.37);
  knock.stop(t + 0.08);
  click.stop(t + 0.02);
  rig.keep([bg, kg, hp, cg], [body, knock, click], t + 0.37);
  rig.duck(t, 0.55 * e.vel, 0.24);
};

/** Skin, wires and three hands clapping, in the room. */
export const arenaSnare: Instrument = (rig, e, t) => {
  const wires = hiss(rig, t);
  const bp = rig.filter('bandpass', 2300, 0.45);
  const g = rig.gain();
  for (const [after, level] of [[0, 0.7], [0.011, 0.6], [0.024, 1]] as const) {
    g.gain.setValueAtTime(e.vel * 0.62 * level, t + after);
    g.gain.exponentialRampToValueAtTime(e.vel * 0.1, t + after + 0.01);
  }
  g.gain.setValueAtTime(e.vel * 0.5, t + 0.035);
  g.gain.exponentialRampToValueAtTime(SILENT, t + 0.24);
  wires.connect(bp).connect(g).connect(rig.mix);
  const skin = rig.osc('triangle', 250);
  skin.frequency.setValueAtTime(250, t);
  skin.frequency.exponentialRampToValueAtTime(172, t + 0.05);
  const sg = rig.gain();
  rig.pluck(sg, t, e.vel * 0.5, 0.14);
  skin.connect(sg).connect(rig.mix);
  skin.start(t);
  skin.stop(t + 0.25);
  wires.stop(t + 0.25);
  rig.keep([bp, g, sg, send(rig, g, rig.room, 0.45), send(rig, sg, rig.room, 0.2)], [wires, skin], t + 0.25);
};

/** A shaker at `place`: a soft start, as beads have. */
export const shaker =
  (place: number): Instrument =>
  (rig, e, t) => {
    const n = rig.noise(t);
    const bp = rig.filter('bandpass', 8200, 1.1);
    const g = rig.gain();
    g.gain.setValueAtTime(SILENT, t);
    g.gain.linearRampToValueAtTime(e.vel * 0.5, t + 0.012);
    g.gain.exponentialRampToValueAtTime(SILENT, t + 0.075);
    const p = rig.pan(place);
    n.connect(bp).connect(g).connect(p).connect(rig.mix);
    n.stop(t + 0.08);
    rig.keep([bp, g, p], [n], t + 0.08);
  };

/** Struck metal for `ring` seconds: six square waves that share no root, and noise. */
export const metal =
  (ring: number, place: number): Instrument =>
  (rig, e, t) => {
    const n = rig.ctx.createBufferSource();
    n.buffer = rig.sample('metal', 0.5, (left, right, rate) => {
      for (const out of [left, right]) {
        for (let i = 0; i < out.length; i++) out[i] = (Math.random() - 0.5) * 0.7;
        for (const f of [2053, 3044, 3696, 5227, 5402, 8001]) {
          for (let i = 0, phase = 0; i < out.length; i++, phase += f / rate) {
            if (phase >= 1) phase -= 1;
            out[i] = (out[i] as number) + (phase < 0.5 ? 0.1 : -0.1);
          }
        }
      }
    });
    const hp = rig.filter('highpass', 6800, 0.9);
    const g = rig.gain();
    rig.pluck(g, t, e.vel * 0.55, ring);
    const p = rig.pan(place);
    n.connect(hp).connect(g).connect(p).connect(rig.mix);
    n.start(t);
    n.stop(t + ring + 0.01);
    rig.keep([hp, g, p], [n], t + ring + 0.01);
  };

const SPLASH_SECONDS = 2.2;
/** A cymbal: noise without its bottom that dies away, the top first. */
const splash = (rig: Rig): AudioBuffer => rig.sample('splash', SPLASH_SECONDS, (left, right) => {
  for (const out of [left, right]) {
    const fades = 10 ** (-2.6 / out.length);
    for (let i = 0, level = 1, low = 0, dark = 0; i < out.length; i++) {
      const x = Math.random() * 2 - 1;
      low += 0.35 * (x - low);
      dark += (0.95 - (0.75 * i) / out.length) * (x - low - dark);
      out[i] = dark * level * Math.min(1, i / 100);
      level *= fades;
    }
  }
});

export const wideCrash: Instrument = (rig, e, t) => {
  const n = rig.ctx.createBufferSource();
  n.buffer = splash(rig);
  const g = rig.gain(e.vel * 0.5);
  n.connect(g).connect(rig.mix);
  n.start(t);
  n.stop(t + SPLASH_SECONDS);
  rig.keep([g, send(rig, g, rig.room, 0.25)], [n], t + SPLASH_SECONDS);
};

/** A cymbal that swells and breaks off at the end of its length: into the next bar line. */
export const swell: Instrument = (rig, e, t, len) => {
  const n = rig.ctx.createBufferSource();
  n.buffer = rig.sample('swell', SPLASH_SECONDS, (left, right) => {
    left.set(splash(rig).getChannelData(0));
    right.set(splash(rig).getChannelData(1));
    left.reverse();
    right.reverse();
  });
  const g = rig.gain(e.vel * 0.5);
  n.connect(g).connect(rig.mix);
  const lasts = Math.min(SPLASH_SECONDS, len);
  n.start(t + len - lasts, SPLASH_SECONDS - lasts);
  n.stop(t + len);
  rig.keep([g, send(rig, g, rig.room, 0.3)], [n], t + len);
};

/** A big drum on its note, wide in the room; the higher, the further right. */
export const taiko: Instrument = (rig, e, t) => {
  const f = hz(e.notes[0] as number);
  const body = rig.osc('sine', f);
  body.frequency.setValueAtTime(f * 1.9, t);
  body.frequency.exponentialRampToValueAtTime(f, t + 0.05);
  const rim = rig.osc('sine', f * 1.59);
  const g = rig.gain();
  g.gain.setValueAtTime(SILENT, t);
  g.gain.linearRampToValueAtTime(e.vel * 0.62, t + 0.004);
  g.gain.exponentialRampToValueAtTime(SILENT, t + 0.75);
  const rg = rig.gain();
  rig.pluck(rg, t, e.vel * 0.25, 0.22);
  const skin = rig.noise(t);
  const lp = rig.filter('lowpass', 1500);
  const sg = rig.gain();
  rig.pluck(sg, t, e.vel * 0.5, 0.05);
  const p = rig.pan(Math.max(-0.6, Math.min(0.6, ((e.notes[0] as number) - 43) / 14)));
  body.connect(g).connect(p);
  rim.connect(rg).connect(p);
  skin.connect(lp).connect(sg).connect(p);
  p.connect(rig.mix);
  for (const o of [body, rim]) o.start(t);
  body.stop(t + 0.76);
  rim.stop(t + 0.24);
  skin.stop(t + 0.06);
  rig.keep([g, rg, lp, sg, p, send(rig, p, rig.room, 0.5)], [body, rim, skin], t + 0.76);
};

/** The floor falls: a low tone that sinks, and rubble. */
export const impact: Instrument = (rig, e, t) => {
  const boom = rig.osc('sine', 92);
  boom.frequency.setValueAtTime(92, t);
  boom.frequency.exponentialRampToValueAtTime(34, t + 0.8);
  const g = rig.gain();
  rig.pluck(g, t, e.vel * 0.75, 1.5);
  const rubble = hiss(rig, t);
  const lp = rig.filter('lowpass', 2600);
  lp.frequency.setValueAtTime(2600, t);
  lp.frequency.exponentialRampToValueAtTime(180, t + 0.6);
  const rg = rig.gain();
  rig.pluck(rg, t, e.vel * 0.5, 0.7);
  boom.connect(g).connect(rig.mix);
  rubble.connect(lp).connect(rg).connect(rig.mix);
  boom.start(t);
  boom.stop(t + 1.5);
  rubble.stop(t + 0.72);
  rig.keep([g, lp, rg, send(rig, rg, rig.room, 0.7)], [boom, rubble], t + 1.5);
};

/** Wind that rises over its length. */
export const riser: Instrument = (rig, e, t, len) => {
  const n = hiss(rig, t);
  const bp = rig.filter('bandpass', 350, 1.4);
  bp.frequency.setValueAtTime(350, t);
  bp.frequency.exponentialRampToValueAtTime(7000, t + len);
  const g = rig.gain();
  g.gain.setValueAtTime(0.004, t);
  g.gain.exponentialRampToValueAtTime(e.vel * 0.4, t + len);
  g.gain.linearRampToValueAtTime(0, t + len + 0.02);
  n.connect(bp).connect(g).connect(rig.mix);
  n.stop(t + len + 0.03);
  rig.keep([bp, g, send(rig, g, rig.room, 0.3)], [n], t + len + 0.03);
};

// ───────────────────────────── low end ─────────────────────────────

/** The lowest octave alone, with enough of the next one to be heard on small speakers. */
export const subBass: Instrument = (rig, e, t, len) => {
  const f = hz(e.notes[0] as number);
  const low = rig.osc('sine', f);
  const next = rig.osc('triangle', f * 2);
  const share = rig.gain(0.22);
  const g = rig.gain();
  rig.gate(g, t, e.vel * 0.42, 0.012, t + len, 0.06);
  low.connect(g);
  next.connect(share).connect(g);
  g.connect(rig.pump);
  for (const o of [low, next]) {
    o.start(t);
    o.stop(t + len + 0.08);
  }
  rig.keep([share, g], [low, next], t + len + 0.08);
};

/** A growl that opens with the velocity; leaves the lowest octave to `subBass`. */
export const growlBass: Instrument = (rig, e, t, len) => {
  const end = t + len + 0.07;
  const lp = rig.filter('lowpass', 300, 4);
  lp.frequency.setValueAtTime(350 + 2300 * e.vel, t);
  lp.frequency.exponentialRampToValueAtTime(320, t + 0.16);
  const hp = rig.filter('highpass', 95);
  const g = rig.gain();
  rig.gate(g, t, e.vel * 0.22, 0.004, t + len, 0.05);
  const { places, sources } = unison(rig, e.notes, [[-9, -0.45], [9, 0.45]], t, end, lp);
  lp.connect(hp).connect(g).connect(rig.pump);
  rig.keep([...places, lp, hp, g], sources, end);
};

// ───────────────────────────── sections ─────────────────────────────

/** Seven players for every note would be the trance classic; three, spread wide, cost less and leave air. */
const WIDE = [[-13, -0.8], [0, 0], [12, 0.8]] as const;
const PAIR = [[-7, -0.55], [8, 0.55]] as const;

/** Chords as a wall, making way for the kick. */
export const wideSaws: Instrument = (rig, e, t, len) => {
  const end = t + len + 0.2;
  const hp = rig.filter('highpass', 180);
  const lp = rig.filter('lowpass', 1200, 0.6);
  lp.frequency.setValueAtTime(1200 + 5000 * e.vel, t);
  lp.frequency.exponentialRampToValueAtTime(1100 + 2200 * e.vel, t + Math.max(0.12, len));
  const g = rig.gain();
  rig.gate(g, t, (e.vel * 0.2) / Math.sqrt(e.notes.length), 0.006, t + len, 0.18);
  const { places, sources } = unison(rig, e.notes, WIDE, t, end, hp);
  hp.connect(lp).connect(g).connect(rig.pump);
  rig.keep([...places, hp, lp, g, send(rig, g, rig.room, 0.22)], sources, end);
};

/** Bows that bounce: short, the harder the brighter. */
export const spiccato: Instrument = (rig, e, t, len) => {
  const hold = Math.max(0.05, len * 0.55);
  const end = t + hold + 0.13;
  const lp = rig.filter('lowpass', 700 + 3600 * e.vel * e.vel, 0.8);
  const g = rig.gain();
  rig.gate(g, t, e.vel * 0.19, 0.007, t + hold * 0.3, hold * 0.7 + 0.1);
  const { places, sources } = unison(rig, e.notes, PAIR, t, end, lp);
  lp.connect(g).connect(rig.mix);
  rig.keep([...places, lp, g, send(rig, g, rig.room, 0.4)], sources, end);
};

/** Horns: they reach their note from below and open up as they are blown. */
export const horns: Instrument = (rig, e, t, len) => {
  const end = t + len + 0.2;
  const lp = rig.filter('lowpass', 500, 0.9);
  const open = 700 + 3400 * e.vel * e.vel;
  lp.frequency.setValueAtTime(450, t);
  lp.frequency.linearRampToValueAtTime(open, t + 0.075);
  lp.frequency.linearRampToValueAtTime(open * 0.62, t + Math.max(0.2, len));
  const g = rig.gain();
  rig.gate(g, t, (e.vel * 0.2) / Math.sqrt(e.notes.length), 0.03, t + len, 0.16);
  const { places, sources } = unison(rig, e.notes, WIDE, t, end, lp);
  for (const o of sources) {
    const cents = o.detune.value;
    o.detune.setValueAtTime(cents - 45, t);
    o.detune.linearRampToValueAtTime(cents, t + 0.06);
  }
  lp.connect(g).connect(rig.mix);
  const life = vibrato(rig, sources, t, end, 9);
  rig.keep([...places, lp, g, send(rig, g, rig.room, 0.42), ...life.nodes], [...sources, ...life.sources], end);
};

/** A held chord through the resonances of an open mouth. */
export const choir: Instrument = (rig, e, t, len) => {
  const swells = Math.min(0.7, len / 3);
  const end = t + len + 0.9;
  const into = rig.gain((e.vel * 0.42) / Math.sqrt(e.notes.length));
  const g = rig.gain();
  rig.gate(g, t, 1, swells, t + len, 0.85);
  const { places, sources } = unison(rig, e.notes, [[-12, -0.7], [11, 0.7]], t, end, into);
  const mouth = ([[620, 4, 1], [1080, 6, 0.6], [2500, 7, 0.28]] as const).flatMap(([freq, q, level]) => {
    const bp = rig.filter('bandpass', freq, q);
    const amount = rig.gain(level);
    into.connect(bp).connect(amount).connect(g);
    return [bp, amount];
  });
  g.connect(rig.pump);
  rig.keep([...places, into, ...mouth, g, send(rig, g, rig.room, 0.6)], sources, end);
};

// ───────────────────────────── single notes ─────────────────────────────

/** A line on top: two saws and the octave below. */
export const soaring: Instrument = (rig, e, t, len) => {
  const end = t + len + 0.14;
  const lp = rig.filter('lowpass', 1800 + 3800 * e.vel, 1);
  const g = rig.gain();
  rig.gate(g, t, e.vel * 0.17, 0.014, t + len, 0.12);
  const { places, sources } = unison(rig, e.notes, [[-6, -0.3], [7, 0.3]], t, end, lp);
  const below = rig.osc('square', hz(e.notes[0] as number) / 2);
  const share = rig.gain(0.35);
  below.connect(share).connect(lp);
  below.start(t);
  below.stop(end);
  lp.connect(g).connect(rig.mix);
  const life = vibrato(rig, [...sources, below], t, end, 12);
  rig.keep([...places, lp, share, g, send(rig, g, rig.echo, 0.24), send(rig, g, rig.room, 0.28), ...life.nodes], [...sources, below, ...life.sources], end);
};

/** A plucked string at `place`, answered by the echo. */
export const plucked =
  (place: number): Instrument =>
  (rig, e, t) => {
    const f = hz(e.notes[0] as number);
    const o = rig.osc('sawtooth', f);
    const lp = rig.filter('lowpass', 500, 5);
    lp.frequency.setValueAtTime(900 + 5200 * e.vel, t);
    lp.frequency.exponentialRampToValueAtTime(500, t + 0.14);
    const g = rig.gain();
    rig.pluck(g, t, e.vel * 0.22, 0.24);
    const p = rig.pan(place);
    o.connect(lp).connect(g).connect(p).connect(rig.mix);
    o.start(t);
    o.stop(t + 0.25);
    rig.keep([lp, g, p, send(rig, g, rig.echo, 0.35)], [o], t + 0.25);
  };

/** Glass: a sine whose colour is another sine that fades first. */
export const glass: Instrument = (rig, e, t, len) => {
  const f = hz(e.notes[0] as number);
  const rings = Math.max(1.2, len + 0.6);
  const o = rig.osc('sine', f);
  const colour = rig.osc('sine', f * 3.5);
  const depth = rig.gain();
  depth.gain.setValueAtTime(f * 2.2 * e.vel, t);
  depth.gain.exponentialRampToValueAtTime(1, t + 0.5);
  colour.connect(depth).connect(o.frequency);
  const g = rig.gain();
  rig.pluck(g, t, e.vel * 0.25, rings);
  o.connect(g).connect(rig.mix);
  for (const source of [o, colour]) {
    source.start(t);
    source.stop(t + rings);
  }
  rig.keep([depth, g, send(rig, g, rig.echo, 0.4), send(rig, g, rig.room, 0.5)], [o, colour], t + rings);
};
