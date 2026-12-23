/**
 * The people in the stands. A circuit gives a list of seats; who sits there, in what clothes and doing what, follows from the seed of the seat alone.
 * Near ones are drawn as bodies, the others as pictures of the same bodies in the same clothes (layers/people.ts).
 */
import { CROWD, type CrowdPose } from './poses';
import { dice, dress, type Look } from './wardrobe';

/** One place in a stand: the floor under the feet (m, world), which way it faces (rad, 0 is +Z, positive to the left), and 0..1. */
export interface Seat { x: number; y: number; z: number; yaw: number; seed: number }

/** What a picture shows: a pose and a figure. Each look belongs to one. */
export const CAST: readonly { pose: CrowdPose; lady: boolean; share: number; wet?: 'poncho' | 'umbrella' }[] = [
  { pose: 'sit', lady: false, share: .2 }, { pose: 'sit', lady: true, share: .14 }, { pose: 'lean', lady: false, share: .13 }, { pose: 'phone', lady: true, share: .08 }, { pose: 'phone', lady: false, share: .07 },
  { pose: 'folded', lady: false, share: .13 }, { pose: 'wave', lady: false, share: .03 }, { pose: 'cheer', lady: true, share: .02 }, { pose: 'cheer', lady: false, share: .03 }, { pose: 'stand', lady: false, share: .09 }, { pose: 'clap', lady: true, share: .08 },
  { pose: 'shelter', lady: false, share: .42, wet: 'poncho' }, { pose: 'shelter', lady: true, share: .28, wet: 'poncho' }, { pose: 'umbrella', lady: false, share: .3, wet: 'umbrella' },
];
/** So many different people for dry weather, and as many for rain after them. */
export const LOOKS = 192;
export interface Spectator extends Look { cast: number; scale: number }
export function spectators(): Spectator[] {
  const all: Spectator[] = [];
  for (const wet of [false, true]) {
    const cast = CAST.map((one, i) => ({ ...one, i })).filter(one => !!one.wet === wet), sum = cast.reduce((s, { share }) => s + share, 0);
    for (let n = 0; n < LOOKS; n++) {
      // Every pose in its share, whatever the dice say.
      let at = (n + .5) / LOOKS * sum;
      const one = cast.find(({ share }) => (at -= share) < 0) ?? cast[0], seed = (n * .61803399 + (wet ? .37 : .11)) % 1, roll = dice(seed + .013);
      all.push({ ...dress('fan', seed, undefined, one), cast: one.i, scale: (one.lady ? .885 : .95) + .1 * roll() });
    }
  }
  return all;
}
/** Which of the LOOKS sits on a seat: never that of the seat before. */
export function lookOf(seed: number, before: number) {
  const look = Math.min(LOOKS - 1, Math.floor(seed * LOOKS));
  return look === before ? (look + 71) % LOOKS : look;
}
export { CROWD };
