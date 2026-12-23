/**
 * The people in the stands. A circuit gives a list of seats; who sits there, in what clothes and doing what, follows from the seed of the seat alone.
 * Near ones are drawn as bodies, the others as pictures of the same bodies in the same clothes (layers/people.ts).
 */
import { CROWD, type CrowdPose } from './poses';
import { dice, dress, type Look } from './wardrobe';

/** One place in a stand: the floor under the feet (m, world), which way it faces (rad, 0 is +Z, positive to the left), and 0..1. */
export interface Seat { x: number; y: number; z: number; yaw: number; seed: number }
type Place = { x: number; y: number; z: number };

/** From one person to the next in a row (m): shoulder to shoulder, as in the photographs (.45 to .5). */
export const PITCH = .47;
/** Share of the places that stay free. */
const FREE = .02;
/**
 * People side by side on a bench from one place to another. Those who came together sit together and mostly do the same.
 * `luck`: 0..1, another number at each call.
 */
export function fillRow(seats: Seat[], from: Place, to: Place, yaw: number, luck: () => number, pitch = PITCH) {
  const length = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z), count = Math.floor(length / pitch), rest = (length - count * pitch) / 2;
  let left = 0, mood = 0;
  for (let i = 0; i < count; i++) {
    if (left-- <= 0) { left = Math.floor(1 + 7 * luck() * luck()); mood = luck(); }
    const free = luck() < FREE, seed = luck() < .4 ? (mood + .07 * luck()) % 1 : luck(), k = (rest + (i + .5) * pitch) / length;
    if (!free) seats.push({ x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k, z: from.z + (to.z - from.z) * k, yaw, seed });
  }
}

/** What a picture shows: a pose, a figure and what it has in its hand. Each look belongs to one. */
export const CAST: readonly { pose: CrowdPose; lady: boolean; share: number; wet?: 'poncho' | 'umbrella'; holds?: 'phone' | 'flag' }[] = [
  { pose: 'sit', lady: false, share: .19 }, { pose: 'sit', lady: true, share: .13 }, { pose: 'lean', lady: false, share: .13 }, { pose: 'phone', lady: true, share: .07, holds: 'phone' }, { pose: 'phone', lady: false, share: .06, holds: 'phone' },
  { pose: 'folded', lady: false, share: .12 }, { pose: 'wave', lady: false, share: .03, holds: 'flag' }, { pose: 'cheer', lady: true, share: .025, holds: 'flag' }, { pose: 'cheer', lady: false, share: .03, holds: 'phone' }, { pose: 'stand', lady: false, share: .085 }, { pose: 'clap', lady: true, share: .06 },
  { pose: 'film', lady: false, share: .045, holds: 'phone' }, { pose: 'film', lady: true, share: .035, holds: 'phone' },
  { pose: 'shelter', lady: false, share: .42, wet: 'poncho' }, { pose: 'shelter', lady: true, share: .28, wet: 'poncho' }, { pose: 'umbrella', lady: false, share: .3, wet: 'umbrella' },
];

/** How the crowd of a place dresses: the colour that most of it supports (sRGB) with the share of it that wears that, and how many come in a coat. */
export interface Style { colour: string; share: number; coats: number }
const COLD = .62, MILD = .34, HOT = .06;
/** By circuit. The shares are estimates; at Monza the photographs show red on 15 to 28 % of the picture (.audit/film/judges/people-1.md). */
const STYLES: Record<string, readonly [colour: string, share: number, coats?: number]> = {
  monza: ['#b2141c', .36, .15], imola: ['#b2141c', .16], mugello: ['#b2141c', .16], zandvoort: ['#d8641a', .5, COLD], spa: ['#d8641a', .2, COLD], spielberg: ['#d8641a', .4], 'mexico-city': ['#1d6b48', .16], interlagos: ['#d9b41f', .16],
  silverstone: ['#d9761f', .1, COLD], melbourne: ['#d9761f', .14], barcelona: ['#1a6f60', .12, HOT], bahrain: ['#dcdcd8', .3, HOT], jeddah: ['#dcdcd8', .3, HOT], lusail: ['#dcdcd8', .3, HOT], 'yas-marina': ['#dcdcd8', .22, HOT],
  sepang: ['#c9b42a', .06, HOT], singapore: ['#dcdcd8', .06, HOT], 'las-vegas': ['#1d1c1e', .1, COLD], montreal: ['#b2141c', .08], miami: ['#dcdcd8', .1, HOT], budapest: ['#d8641a', .1, HOT],
};
export function styleOf(circuit?: string): Style { const [colour, share, coats = MILD] = STYLES[circuit ?? ''] ?? ['#2f558f', .06]; return { colour, share, coats }; }

/** So many different people for dry weather, and as many for rain after them. */
export const LOOKS = 240;
export interface Spectator extends Look { cast: number; scale: number }
export function spectators(style: Style = styleOf()): Spectator[] {
  const all: Spectator[] = [];
  for (const wet of [false, true]) {
    const cast = CAST.map((one, i) => ({ ...one, i })).filter(one => !!one.wet === wet), sum = cast.reduce((s, { share }) => s + share, 0);
    for (let n = 0; n < LOOKS; n++) {
      // Every pose in its share, whatever the dice say.
      let at = (n + .5) / LOOKS * sum;
      const one = cast.find(({ share }) => (at -= share) < 0) ?? cast[0], seed = (n * .61803399 + (wet ? .37 : .11)) % 1, roll = dice(seed + .013);
      all.push({ ...dress('fan', seed, undefined, { ...one, style }), cast: one.i, scale: (one.lady ? .885 : .95) + .1 * roll() });
    }
  }
  return all;
}
/** Which of the LOOKS sits on a seat: none of those before it. The next in line mostly does the same in other clothes. */
export function lookOf(seed: number, before: readonly number[]) {
  let look = Math.min(LOOKS - 1, Math.floor(seed * LOOKS));
  while (before.includes(look)) look = (look + 1) % LOOKS;
  return look;
}

/** A flag on a pole that somebody waves over the others. */
export interface Flag { x: number; y: number; z: number; yaw: number; seed: number }
/** One of so many seats has one: four to eight in a stand. */
const FLAGGED = 260;
export const flagsOf = (seats: readonly Seat[]): Flag[] => seats.filter((_, i) => i % FLAGGED === (Math.floor(i / FLAGGED) * 97 + 41) % FLAGGED);
export { CROWD };
