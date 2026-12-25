/** What take.ts and follow.ts share: the piece they were given, the game's audio that plays it, and the sound files. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
// The file with the piece: run.ts puts it here.
import * as found from 'score';
import { AudioEngine } from '../../../src/audio/index';
import { raceMood } from '../../../src/audio/musicRace';
import type { Score } from '../../../src/audio/musicScore';
import { SCENE_SCORES } from '../../../src/audio/musicThemes';
import { DEFAULT_SETTINGS } from '../../../src/core/defaults';
import type { Settings } from '../../../src/core/types';
import type { Moment } from './race';
import { perform, RATE, type Compressor, type Recording } from './stage';
import { writeWav } from './wav';

const { positionals: [dir, name], values } = parseArgs({ allowPositionals: true, options: { ship: { type: 'boolean', default: false } } });
export const ship = values.ship;
const isScore = (x: unknown): x is Score => typeof (x as Score)?.at === 'function' && (x as Score).totalSteps > 0;
const scores = Object.entries(found).filter(([key, x]) => isScore(x) && (!name || key === name));
assert(scores.length === 1, `Say which piece with <file>#<NAME>: ${scores.map(([key]) => key).join(', ') || 'the file exports none of that name'}`);
export const score = scores[0][1] as Score;
export const slug = score.title.toLowerCase().replaceAll(' ', '-');
mkdirSync(dir, { recursive: true });

/** when the first note sounds: START_DELAY in music.ts */
export const START = 0.06;
export const OFF: Partial<Settings> = { musicSource: 'off' };

export interface Listening {
  piece?: Score;
  settings?: Partial<Settings>;
  compressor?: Compressor;
  /** in a race: the music at the level it has there */
  scene?: 'menu' | 'session';
  frame?: (audio: AudioEngine, n: number, now: number, dt: number) => void;
}
/** The game's audio for so long; `frame` is what else happens in the game on its nth frame. */
export const listen = (seconds: number, { piece = score, settings, compressor, scene = 'menu', frame }: Listening = {}): Promise<Recording> => perform(seconds, async () => {
  Object.assign(SCENE_SCORES, { menu: [piece], race: [piece], results: [piece] });
  const audio = new AudioEngine({ ...DEFAULT_SETTINGS, musicSource: 'original', musicInRace: true, ...settings }, { youtube: null });
  audio.setMusicScene(scene);
  await audio.resume();
  let n = 0;
  return (now, dt) => frame?.(audio, n++, now, dt);
}, compressor);

/** One car's race, as the race loop of the game hands it to its sound on every frame (SessionRuntime). */
export const driving = (race: readonly Moment[], carId: number, follow = true): Pick<Listening, 'piece' | 'scene' | 'frame'> => {
  // In the game a race is drawn before its music begins. Here the first bar comes before the first frame.
  const begins = follow ? raceMood(race[0].world, carId) : undefined;
  return {
    piece: { ...score, at: (step, mood = begins, since) => score.at(step, mood, since) },
    scene: 'session',
    frame: (audio, n, _, dt) => {
      if (!race[n]) return;
      const { frame, events, world } = race[n];
      const { x, y, z, yaw } = frame.cars.find((c) => c.carId === carId)!;
      audio.handleEvents(events, [carId]);
      // where the chase camera is, or near enough
      audio.update(frame, carId, 'chase', { x: x - 6.5 * Math.sin(yaw), y: y + 2.4, z: z - 6.5 * Math.cos(yaw) }, dt);
      if (follow) audio.followRace(world, carId);
    },
  };
};

export const inDir = (file: string): string => join(dir, file);
export function save(file: string, { channels }: Recording): void {
  const wav = inDir(`${file}.wav`);
  writeWav(wav, channels, RATE);
  execFileSync('afconvert', ['-f', 'm4af', '-d', 'aac', '-b', '192000', wav, wav.replace(/wav$/, 'm4a')]);
}
/** `from` and `to` in seconds */
export const part = (channels: readonly Float32Array[], from: number, to: number): Float32Array[] => channels.map((c) => c.subarray(Math.round(from * RATE), Math.round(to * RATE)));

export const digits = (x: number, n = 1): string => (Number.isFinite(x) ? x.toFixed(n) : '-inf');
