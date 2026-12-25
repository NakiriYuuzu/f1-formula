/**
 * Original background-music scores (pure data + a tiny sequencer, no WebAudio). A `Score` is a loop of 16th-note
 * steps; musicThemes.ts holds the menu / podium themes, this file the shared helpers, the sequencer and the race
 * track "Pole Position Anthem", an upbeat electronic stadium-anthem piece in D minor at 132 BPM. 40 bars in six
 * sections that loop seamlessly (the last chorus ends on the A major dominant, which resolves into the intro's D minor):
 *
 *   intro (4)  verse (8)  chorus (8)  break (4)  verse 2 (8)  final chorus (8)
 *
 * The chord progressions and melodies below are composed for this game; they quote no existing song.
 * Everything is a deterministic function of the step number (16th notes): `eventsAtStep(step)`.
 */

import type { Instrument } from './musicInstruments';

export const BPM = 132;
export const STEPS_PER_BAR = 16;
/** seconds per 16th note */
export const STEP_SECONDS = 60 / BPM / 4;

/** The voices every piece may use (musicInstruments.ts). */
export type MusicVoice =
  | 'kick'
  | 'snare'
  | 'hat'
  | 'openHat'
  | 'bass'
  | 'stab'
  | 'pad'
  | 'lead'
  | 'arp'
  /** detuned-saw section with a filter swell: chords or an octave-doubled horn line */
  | 'brass'
  /** short bowed-saw 16th / 8th ostinato note */
  | 'strings'
  /** pitched drum (toms, timpani) */
  | 'tom'
  | 'crash';

export interface MusicEvent {
  /** a MusicVoice, or the name of an instrument the piece brings along */
  voice: string;
  /** MIDI notes (one for bass / lead / arp, the triad for stab / pad, empty for drums) */
  notes: readonly number[];
  /** length in steps (may be fractional) */
  dur: number;
  /** 0..1 */
  vel: number;
  /** part of a step (0..1) that it starts after the step: swing, triplets, a hand that is no machine */
  late?: number;
}

/** Where music plays: menus (and loading), sessions / replays, the results screen. */
export type MusicScene = 'menu' | 'race' | 'results';

/** How the race stands for the car the player watches (musicRace.ts). */
export type RaceMood = 'alone' | 'fight' | 'neutral' | 'lastLaps' | 'finish';

/** A looping piece: `at(step)` = the events starting on that step, from 0 to `totalSteps` - 1. */
export interface Score {
  /** the scene it is written for */
  scene: MusicScene;
  /** shown to the player */
  title: string;
  bpm: number;
  /** seconds per 16th note */
  stepSeconds: number;
  totalSteps: number;
  layout: readonly { name: string; startBar: number; bars: number }[];
  /** `mood` and the bars it has lasted: for a piece that follows the race */
  at(step: number, mood?: RaceMood, since?: number): readonly MusicEvent[];
  /** the bar it goes back to after its last one (default 0): what comes before is played once */
  loopBar?: number;
  /** loudness of the piece against the others (default 1) */
  level?: number;
  /** instruments the piece brings along, by voice name; they go before the shared ones */
  instruments?: Readonly<Record<string, Instrument>>;
  /** its parts come and go with the race: `at` is asked with the mood (none outside a race: the piece as a plain loop) */
  follows?: true;
}

export type SectionName = 'intro' | 'verse' | 'chorus' | 'break' | 'verse2' | 'chorus2';

const NOTE_PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** 'C#5' / 'Bb4' → MIDI note number */
export function note(name: string): number {
  const m = /^([A-G])([#b]?)(-?\d)$/.exec(name);
  if (!m) throw new Error(`bad note ${name}`);
  const pc = (NOTE_PC[m[1] as string] as number) + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
  return (Number(m[3]) + 1) * 12 + pc;
}

export interface Chord {
  bass: number;
  triad: readonly [number, number, number];
}

/** 'Dm' / 'Bb' / 'F#m' → bass root in A1..G#2, triad in root position inside A3..G#4. */
export function chord(name: string): Chord {
  const m = /^([A-G])([#b]?)(m?)$/.exec(name);
  if (!m) throw new Error(`bad chord ${name}`);
  const pc = (NOTE_PC[m[1] as string] as number) + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
  const minor = m[3] === 'm';
  const base = 57 + ((((pc - 57) % 12) + 12) % 12);
  return { bass: 33 + ((((pc - 33) % 12) + 12) % 12), triad: [base, base + (minor ? 3 : 4), base + 7] };
}

/** [step in bar, note, length in steps] */
export type Phrase = readonly (readonly [number, string, number])[];

/** Section list (name + first bar + bar count) of sections given as [name, bar count]. */
export function sectionLayout(sections: readonly { name: string; bars: number }[]): Score['layout'] {
  let bar = 0;
  return sections.map((s) => {
    const entry = { name: s.name, startBar: bar, bars: s.bars };
    bar += s.bars;
    return entry;
  });
}

/** Precompute every step of a loop; `at` wraps any integer step into it. */
export function loopEvents(totalSteps: number, build: (step: number) => MusicEvent[]): (step: number) => readonly MusicEvent[] {
  const events: readonly (readonly MusicEvent[])[] = Array.from({ length: totalSteps }, (_, step) => build(step));
  return (step) => events[((Math.floor(step) % totalSteps) + totalSteps) % totalSteps] as readonly MusicEvent[];
}

type ChordName = 'Dm' | 'Bb' | 'Gm' | 'A' | 'C' | 'F';

const VERSE_CHORDS: ChordName[] = ['Dm', 'Dm', 'Bb', 'Bb', 'Gm', 'Gm', 'A', 'A'];
const CHORUS_CHORDS: ChordName[] = ['Bb', 'C', 'Dm', 'F', 'Bb', 'C', 'A', 'A'];

const VERSE_LEAD: Phrase[] = [
  [[2, 'A4', 2], [6, 'D5', 2], [10, 'F5', 2], [14, 'E5', 2]],
  [[2, 'D5', 2], [6, 'A4', 2], [10, 'C5', 4]],
  [[2, 'D5', 2], [6, 'F5', 2], [10, 'D5', 2], [14, 'C5', 2]],
  [[2, 'Bb4', 2], [6, 'D5', 2], [10, 'F5', 4]],
  [[2, 'G4', 2], [6, 'Bb4', 2], [10, 'D5', 2], [14, 'C5', 2]],
  [[2, 'Bb4', 2], [6, 'D5', 2], [10, 'G5', 4]],
  [[0, 'E5', 2], [4, 'A4', 2], [8, 'C#5', 2], [12, 'E5', 2]],
  [[0, 'E5', 4], [8, 'A4', 6]],
];

const CHORUS_LEAD: Phrase[] = [
  [[0, 'F5', 3], [4, 'F5', 2], [6, 'D5', 2], [8, 'F5', 4], [12, 'G5', 4]],
  [[0, 'E5', 3], [4, 'E5', 2], [6, 'C5', 2], [8, 'E5', 4], [12, 'G5', 4]],
  [[0, 'A5', 6], [8, 'F5', 2], [10, 'D5', 2], [12, 'F5', 4]],
  [[0, 'A5', 3], [4, 'G5', 2], [6, 'F5', 2], [8, 'C5', 8]],
  [[0, 'F5', 3], [4, 'F5', 2], [6, 'D5', 2], [8, 'F5', 4], [12, 'A5', 4]],
  [[0, 'G5', 3], [4, 'G5', 2], [6, 'E5', 2], [8, 'G5', 4], [12, 'C6', 4]],
  [[0, 'A5', 2], [2, 'G5', 2], [4, 'F5', 2], [6, 'E5', 2], [8, 'C#5', 2], [10, 'E5', 2], [12, 'A5', 4]],
  [[0, 'A5', 8], [12, 'E5', 2], [14, 'A5', 2]],
];

const BREAK_LEAD: Phrase[] = [
  [[0, 'D5', 8], [8, 'F5', 8]],
  [[0, 'G5', 8], [8, 'F5', 4], [12, 'D5', 4]],
  [[0, 'C5', 8], [8, 'F5', 8]],
  [[0, 'E5', 4], [4, 'C#5', 4], [8, 'A4', 8]],
];

type DrumStyle = 'none' | 'hats' | 'light' | 'verse' | 'drop' | 'fill' | 'roll';
type BassStyle = 'sparse' | 'drive';

interface SectionDef {
  name: SectionName;
  chords: readonly ChordName[];
  lead: readonly Phrase[] | null;
  /** drum style of bar `b` of the section */
  drums: (b: number) => DrumStyle;
  bass: BassStyle | null;
  stabs: boolean;
  arp: boolean;
  /** lead loudness */
  leadVel: number;
}

const SECTIONS: readonly SectionDef[] = [
  { name: 'intro', chords: ['Dm', 'Bb', 'Gm', 'A'], lead: null, drums: (b) => (b < 2 ? 'hats' : 'light'), bass: null, stabs: false, arp: true, leadVel: 0 },
  { name: 'verse', chords: VERSE_CHORDS, lead: VERSE_LEAD, drums: () => 'verse', bass: 'sparse', stabs: false, arp: false, leadVel: 0.55 },
  { name: 'chorus', chords: CHORUS_CHORDS, lead: CHORUS_LEAD, drums: (b) => (b % 4 === 3 ? 'fill' : 'drop'), bass: 'drive', stabs: true, arp: false, leadVel: 0.85 },
  { name: 'break', chords: ['Bb', 'Gm', 'F', 'A'], lead: BREAK_LEAD, drums: (b) => (b === 3 ? 'roll' : 'none'), bass: null, stabs: false, arp: false, leadVel: 0.6 },
  { name: 'verse2', chords: VERSE_CHORDS, lead: VERSE_LEAD, drums: () => 'verse', bass: 'drive', stabs: true, arp: true, leadVel: 0.7 },
  { name: 'chorus2', chords: CHORUS_CHORDS, lead: CHORUS_LEAD, drums: (b) => (b % 4 === 3 ? 'fill' : 'drop'), bass: 'drive', stabs: true, arp: true, leadVel: 0.95 },
];

export const TOTAL_BARS = SECTIONS.reduce((n, s) => n + s.chords.length, 0);
export const TOTAL_STEPS = TOTAL_BARS * STEPS_PER_BAR;

/** Section list for tests / documentation: name + first bar + bar count. */
export const SECTION_LAYOUT = sectionLayout(SECTIONS.map((s) => ({ name: s.name, bars: s.chords.length })));

const ARP_PATTERN = [0, 1, 2, 3, 2, 1, 2, 3, 0, 1, 2, 3, 2, 1, 2, 3];
const STAB_STEPS: readonly (readonly [number, number])[] = [[0, 0.9], [3, 0.6], [6, 0.7], [10, 0.7]];

function drumEvents(style: DrumStyle, k: number): MusicEvent[] {
  const out: MusicEvent[] = [];
  const ev = (voice: MusicVoice, vel: number, dur = 1): void => {
    out.push({ voice, notes: [], dur, vel });
  };
  switch (style) {
    case 'hats':
      if (k % 2 === 0) ev('hat', k % 4 === 0 ? 0.3 : 0.2);
      break;
    case 'light':
      if (k % 4 === 0) ev('kick', 0.7);
      if (k % 2 === 0) ev('hat', k % 4 === 0 ? 0.3 : 0.2);
      break;
    case 'verse':
      if (k === 0 || k === 8) ev('kick', 0.9);
      if (k === 4 || k === 12) ev('snare', 0.6);
      if (k % 4 === 2) ev('hat', 0.3);
      break;
    case 'drop':
    case 'fill': {
      if (k % 4 === 0) ev('kick', 1);
      if (k === 4 || k === 12) ev('snare', 0.85);
      if (k % 4 === 2) ev('openHat', 0.4, 2);
      else if (k % 4 === 3) ev('hat', 0.2);
      if (style === 'fill' && k >= 12 && k !== 12) ev('snare', 0.45 + 0.1 * (k - 12));
      break;
    }
    case 'roll':
      ev('snare', 0.3 + (0.6 * k) / 15);
      if (k % 2 === 0) ev('hat', 0.2);
      break;
    case 'none':
      break;
  }
  return out;
}

function bassEvents(style: BassStyle, root: number, k: number): MusicEvent[] {
  const bassNote = (m: number, dur: number, vel: number): MusicEvent => ({ voice: 'bass', notes: [m], dur, vel });
  if (style === 'sparse') {
    if (k === 0 || k === 8) return [bassNote(root, 3, 0.9)];
    if (k === 6 || k === 14) return [bassNote(root, 2, 0.7)];
    return [];
  }
  if (k % 2 !== 0) return [];
  return [bassNote(k === 6 || k === 14 ? root + 12 : root, 1.6, k % 8 === 0 ? 1 : 0.8)];
}

function buildEvents(step: number): MusicEvent[] {
  const bar = Math.floor(step / STEPS_PER_BAR);
  const k = step % STEPS_PER_BAR;
  let first = 0;
  let section = SECTIONS[0] as SectionDef;
  for (const s of SECTIONS) {
    if (bar < first + s.chords.length) {
      section = s;
      break;
    }
    first += s.chords.length;
  }
  const b = bar - first;
  const c = chord(section.chords[b] as ChordName);
  const out = drumEvents(section.drums(b), k);
  if (section.bass) out.push(...bassEvents(section.bass, c.bass, k));
  if (k === 0) out.push({ voice: 'pad', notes: c.triad, dur: STEPS_PER_BAR, vel: 0.8 });
  if (section.stabs) {
    for (const [at, vel] of STAB_STEPS) if (k === at) out.push({ voice: 'stab', notes: c.triad.map((n) => n + 12), dur: 1.5, vel });
  }
  if (section.arp) {
    const pool = [c.triad[0], c.triad[1], c.triad[2], c.triad[0] + 12];
    out.push({ voice: 'arp', notes: [pool[ARP_PATTERN[k] as number] as number], dur: 1, vel: 0.5 });
  }
  const phrase = section.lead?.[b % section.lead.length];
  if (phrase) {
    for (const [at, name, dur] of phrase) {
      if (at === k) out.push({ voice: 'lead', notes: [note(name)], dur: Math.min(dur, STEPS_PER_BAR - k), vel: section.leadVel });
    }
  }
  return out;
}

/** Events of "Pole Position Anthem" starting on `step` (any integer; the score loops every TOTAL_STEPS). */
export const eventsAtStep = loopEvents(TOTAL_STEPS, buildEvents);

/** The race track (plays during sessions / replays when 比賽中播放 is on). */
export const POLE_POSITION: Score = {
  scene: 'race',
  title: 'Pole Position Anthem',
  bpm: BPM,
  stepSeconds: STEP_SECONDS,
  totalSteps: TOTAL_STEPS,
  layout: SECTION_LAYOUT,
  at: eventsAtStep,
};

/** a phrase is four bars long */
const STEPS_PER_PHRASE = 4 * STEPS_PER_BAR;

/**
 * Look-ahead sequencer: `advance(now, lookahead, emit)` emits every step that starts in [now, now + lookahead)
 * exactly once, in order, with its start time. Falling behind (throttled timers) skips ahead instead of bursting.
 */
export class MusicSequencer {
  private step = 0;
  private nextTime = 0;
  /** steps emitted so far */
  private played = 0;
  /** the mood of the bar being played and the bars it has lasted, for a piece that follows the race */
  private mood: RaceMood | undefined;
  private since = 0;

  constructor(readonly score: Score = POLE_POSITION) {}

  /** Begin (or resume) at the next bar line at or after the stored position, first step at `time`. */
  start(time: number): void {
    this.step = Math.ceil(this.step / STEPS_PER_BAR) * STEPS_PER_BAR;
    this.nextTime = time;
  }

  get position(): number {
    return this.step;
  }

  /**
   * `mood` = how the race stands now. A piece that has played for `turn` seconds stops after its last bar: returns the
   * time of that bar line, else null.
   */
  advance(now: number, lookahead: number, emit: (event: MusicEvent, time: number) => void, mood?: RaceMood, turn = Infinity): number | null {
    const score = this.score;
    if (this.nextTime < now) this.nextTime = now;
    while (this.nextTime < now + lookahead) {
      if (this.step === score.totalSteps) {
        if (this.played * score.stepSeconds >= turn) return this.nextTime;
        this.step = (score.loopBar ?? 0) * STEPS_PER_BAR;
      }
      if (score.follows && this.step % STEPS_PER_BAR === 0) this.follow(mood);
      for (const e of score.at(this.step, this.mood, this.since)) emit(e, this.nextTime);
      this.step += 1;
      this.played += 1;
      this.nextTime += score.stepSeconds;
    }
    return null;
  }

  /** At a bar line: parts enter at once, those of a fight stay to the end of their phrase, the finish has its own first bar. */
  private follow(mood: RaceMood | undefined): void {
    this.since += 1;
    if (mood === this.mood || (this.mood === 'fight' && mood === 'alone' && this.step % STEPS_PER_PHRASE !== 0)) return;
    if (mood === 'finish') this.step = 0;
    this.mood = mood;
    this.since = 0;
  }
}
