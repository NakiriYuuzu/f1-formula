/** Where boats lie: stern to the quays of a harbour, along the walls of a canal, and at anchor. Nothing moves away. */
import type { GroundData } from './ground';
import { SIZES, type BoatKind } from './hulls';
import { BODIES } from './water';
import { WIND } from './waterMaps';

export interface Boat { kind: BoatKind; x: number; y: number; z: number; /** as the yaw of a car: the bow points to (sin, cos) */ yaw: number; scale: number; seed: number }

type Fleet = Partial<Record<BoatKind, number>>;
interface Harbour {
  /** how often each kind lies at a quay, and how much of the quays is taken */
  moored: Fleet;
  taken: number;
  /** side to the wall instead of stern to it */
  alongside?: boolean;
  /** how many of each lie at anchor in the basin, and out at sea */
  anchored: Fleet;
  offshore: Fleet;
}
const HARBOURS: Record<string, Harbour> = {
  monaco: { moored: { superyacht: 5, cruiser: 8, dayboat: 3, sailboat: 4 }, taken: .86, anchored: { superyacht: 3, cruiser: 6, sailboat: 5 }, offshore: { superyacht: 6, sailboat: 5, cruiser: 5 } },
  'yas-marina': { moored: { superyacht: 4, cruiser: 8, dayboat: 4, sailboat: 1 }, taken: .74, anchored: { cruiser: 3, dayboat: 3 }, offshore: { cruiser: 2, dayboat: 3 } },
  singapore: { moored: { launch: 4, dayboat: 1 }, taken: .1, alongside: true, anchored: { launch: 9, dayboat: 3 }, offshore: { superyacht: 2, cruiser: 4, sailboat: 4 } },
  miami: { moored: { dayboat: 6, cruiser: 2, sailboat: 1 }, taken: .3, alongside: true, anchored: { dayboat: 4 }, offshore: {} },
};
/** Boats keep this far from a wall and from each other (m). */
const FENDER = .7;
/** Most boats of a harbour. */
const MOST = 260;

export function boatsOf(id: string, { corridor, near, shores, quays }: Pick<GroundData, 'corridor' | 'near' | 'shores' | 'quays'>): Boat[] {
  const plan = HARBOURS[id];
  if (!plan) return [];
  let state = 7919;
  const dice = () => { state = state * 16807 % 2147483647; return state / 2147483647; };
  const pick = (fleet: Fleet): BoatKind => {
    const list = Object.entries(fleet) as [BoatKind, number][];
    let at = dice() * list.reduce((sum, [, n]) => sum + n, 0);
    return (list.find(([, n]) => (at -= n) < 0) ?? list[0])[0];
  };
  /** The nearest node of the finest grid there is. */
  const node = (x: number, z: number) => {
    for (const [field, on] of [[corridor, shores.corridor], [near, shores.near]] as const) {
      const i = Math.round((x - field.x0) / field.step), j = Math.round((z - field.z0) / field.step);
      if (i >= 0 && j >= 0 && i < field.width && j < field.depth) return { k: j * field.width + i, on };
    }
  };
  /** Metres to the shore, on land and beyond the survey negative. */
  const room = (x: number, z: number) => { const at = node(x, z); return at ? -at.on.shore[at.k] : -1; };
  /** Shelter: from how many of 16 directions no swell can come. */
  const sheltered = (x: number, z: number) => {
    let closed = 0;
    for (let n = 0; n < 16; n++) for (let d = 30; d < 800; d += 30) if (room(x + Math.cos(n * Math.PI / 8) * d, z + Math.sin(n * Math.PI / 8) * d) < 0) { closed++; break; }
    return closed;
  };
  const boats: Boat[] = [], circles: [x: number, z: number, r: number][] = [];
  /** Puts a boat there if its whole length floats free. `wall`: the stern may come close to the shore. */
  function berth(kind: BoatKind, x: number, z: number, yaw: number, scale: number, wall: 'stern' | 'side' | undefined): boolean {
    const [length, beam] = SIZES[kind].map(v => v * scale), own: typeof circles = [], steps = Math.ceil(length / beam);
    for (let i = 0; i <= steps; i++) {
      const along = (i / steps - .5) * (length - beam), px = x + Math.sin(yaw) * along, pz = z + Math.cos(yaw) * along;
      const need = wall === 'side' || wall === 'stern' && i === 0 ? beam / 2 + .3 : beam / 2 + 2;
      if (room(px, pz) < need || circles.some(([a, b, r]) => Math.hypot(a - px, b - pz) < r + beam / 2 + FENDER)) return false;
      own.push([px, pz, beam / 2]);
    }
    const at = node(x, z)!, level = at.on.level[at.k];
    if (Number.isNaN(level) || at.on.body[at.k] === BODIES.pool) return false;
    circles.push(...own);
    boats.push({ kind, x, y: level, z, yaw, scale, seed: dice() });
    return true;
  }

  for (const { places, tops } of quays) {
    let since = 0, next = 6;
    for (let i = 1; i < places.length && boats.length < MOST; i++) {
      const { x, z, inland: [a, b], body } = places[i];
      since += Math.hypot(x - places[i - 1].x, z - places[i - 1].z);
      if (since < next || Number.isNaN(tops[i]) || body === BODIES.pool) continue;
      const kind = pick(plan.moored), scale = .86 + .3 * dice(), [length, beam] = SIZES[kind].map(v => v * scale);
      since = 0;
      next = 3;
      if (sheltered(x - 25 * a, z - 25 * b) < 11 || dice() > plan.taken) { next = beam; continue; }
      const off = plan.alongside ? beam / 2 + FENDER : length / 2 + 1.6, yaw = Math.atan2(-a, -b) + (plan.alongside ? Math.PI / 2 * (dice() < .5 ? 1 : -1) : .05 * (dice() - .5));
      if (berth(kind, x - a * off, z - b * off, yaw, scale, plan.alongside ? 'side' : 'stern')) next = plan.alongside ? length + 6 + 30 * dice() : beam + .9;
    }
  }
  // At anchor they all point into the wind, more or less.
  const wind = Math.atan2(-WIND[0], -WIND[1]), cx = corridor.x0 + (corridor.width - 1) * corridor.step / 2, cz = corridor.z0 + (corridor.depth - 1) * corridor.step / 2;
  for (const [fleet, calm] of [[plan.anchored, true], [plan.offshore, false]] as const) for (const [kind, count] of Object.entries(fleet) as [BoatKind, number][]) {
    for (let placed = 0, tries = 0; placed < count && tries < 3000; tries++) {
      const reach = calm ? 1 : 1.5, x = cx + (dice() - .5) * reach * (corridor.width - 1) * corridor.step, z = cz + (dice() - .5) * reach * (corridor.depth - 1) * corridor.step;
      if (room(x, z) < (calm ? 34 : 90) || sheltered(x, z) >= 13 !== calm) continue;
      if (berth(kind, x, z, wind + .5 * (dice() - .5), .86 + .3 * dice(), undefined)) placed++;
    }
  }
  return boats;
}
