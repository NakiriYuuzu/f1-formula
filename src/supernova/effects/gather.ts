import { smoothstep } from '../../core/math';
import { LOOK, PUFF_LIFE, type EffectsRecorder } from './recorder';

/** The air moves near the ground, east and south (m/s): as the clouds drift (render/layers/clouds.ts), slowed. */
export const WIND = [1.9, 1.2];
/** No puff reaches farther from the point its throw and the wind take it to, and none shows farther away (m). */
const LARGEST = 7, FARTHEST = 900;
/** Spray this near wets the lens (m), and so much of it (square metres of shade) all of it. */
const NEAR = 4, SOAKED = 5;
/** Half the width of what is looked at through the puffs (m), how much denser the middle of a puff is than all of it on average, and the most that all of them together may be. */
const SUBJECT = 1, DENSE = 2, VEIL = .4;
/** From the middle of a car to its axles (m). */
const BESIDE = 1.6;
/** The least share of the puffs that is drawn, however far they are. As in wgsl/puffs.wgsl. */
const FEWEST = .3;
/** Entries of the order from here on are lamps in the spray: 3 for each car, the light in the middle and the two at the ends of the wing. As in wgsl/puffs.wgsl. */
export const LAMP = 1 << 24;
/** Below that an entry holds the place of a puff in the ring in its lower 16 bits, and in 8 above them how much of the puff is there. As in wgsl/puffShape.wgsl. */
export const PLACE = 0xffff, WHOLE = 255;
/** The glow of a lamp in the spray reaches so far (m). */
const GLOW = 3;
/** Drops throw most of a lamp's light straight on: it shines through the first metres of the spray behind the car as if they were not there. */
const GLARE = 4;
/** A car parts the spray that others left, wholly between the inner two of these places along it, up to CLEARED beside it, not at all from UNTOUCHED on (m from its middle). */
const PARTS = [6, 2.5, -2, -7], CLEARED = 2, UNTOUCHED = 4.5;
/** Farther from the eye it does not show (m). */
const PARTED = 90;

/** A car on the road: its middle and the way it points. */
export interface Body { carId?: number; x: number; z: number; yaw: number }

export interface Gathered {
  count: number;
  /** how many of them the wet road mirrors, in the order after the others */
  mirrored: number;
  /** the part of the picture they are in: left, right, bottom, top in -1..1 */
  rect: [left: number, right: number, bottom: number, top: number];
  /** how thick the spray of other cars than `own` stands round the eye, 0..1 */
  spray: number;
  /** what share of the puffs between the eye and `subject` may stay for it to be seen: 1 when there are few */
  clear: number;
}
/**
 * Which puffs a view shows, the farthest first, as places in the ring. `clip` takes an offset from the eye to clip space,
 * column by column. Beyond `reach` metres only a share of the puffs is drawn, each the denser. The same moment gives the
 * same order. `own`: the car whose spray does not wet the lens. `subject`, from the eye: what has to be seen in spite of all
 * the puffs before it. `lamps`: places of the red lights in the spray, three numbers each. `mirror`: the share of the spray
 * that the wet road mirrors. `cars`: they part the spray that they drive into.
 */
export function createGather(recorder: EffectsRecorder) {
  const { puffs } = recorder, { capacity, data } = puffs, most = capacity + 256;
  const order = new Uint32Array(2 * most);
  const keys = new Uint16Array(most), slots = new Uint32Array(most), starts = new Uint32Array(257);
  let ranks = new Uint32Array(most), sorted = new Uint32Array(most);

  function gather(time: number, eye: ArrayLike<number>, clip: ArrayLike<number>, reach: number, own?: number, subject?: ArrayLike<number>, lamps: ArrayLike<number> = [], mirror = 0, cars: readonly Body[] = []): Gathered {
    const far = subject ? Math.hypot(subject[0], subject[1], subject[2]) : 0;
    const wide = Math.hypot(clip[0], clip[4], clip[8]), high = Math.hypot(clip[1], clip[5], clip[9]);
    const rect: Gathered['rect'] = [1, -1, 1, -1];
    let count = 0, near = 0, veil = 0;
    const bodies = cars.map(({ carId, x, z, yaw }) => ({ id: carId, x: x - eye[0], z: z - eye[2], sin: Math.sin(yaw), cos: Math.cos(yaw) })).filter(({ x, z }) => Math.hypot(x, z) < PARTED);
    /** How much of the spray of car `id` the other cars leave at `x`, `z` from the eye. */
    function parted(id: number, x: number, z: number, radius: number) {
      let left = 1;
      for (const car of bodies) {
        const dx = x - car.x, dz = z - car.z, ahead = dx * car.sin + dz * car.cos, side = Math.abs(dx * car.cos - dz * car.sin) - .4 * radius;
        if (car.id === id || ahead > PARTS[0] || ahead < PARTS[3] || side > UNTOUCHED) continue;
        left *= 1 - smoothstep(PARTS[0], PARTS[1], ahead) * smoothstep(PARTS[3], PARTS[2], ahead) * smoothstep(UNTOUCHED, CLEARED, side);
      }
      return left;
    }
    /** Takes what lies `x`, `y`, `z` from the eye and reaches `size` metres, if it is in the picture. */
    function take(slot: number, x: number, y: number, z: number, size: number, before = 0) {
      const w = clip[3] * x + clip[7] * y + clip[11] * z;
      if (w < -size || w > FARTHEST) return;
      const px = clip[0] * x + clip[4] * y + clip[8] * z, py = clip[1] * x + clip[5] * y + clip[9] * z, rx = size * wide, ry = size * high;
      if (Math.abs(px) - rx > Math.max(w, size) || Math.abs(py) - ry > Math.max(w, size)) return;
      if (w < size + 1) { rect[0] = rect[2] = -1; rect[1] = rect[3] = 1; }
      else {
        rect[0] = Math.min(rect[0], (px - rx) / w); rect[1] = Math.max(rect[1], (px + rx) / w);
        rect[2] = Math.min(rect[2], (py - ry) / w); rect[3] = Math.max(rect[3], (py + ry) / w);
      }
      slots[count] = slot;
      ranks[count] = count;
      keys[count++] = 65535 * (1 - Math.sqrt(Math.max(0, w - before + LARGEST) / (FARTHEST + LARGEST)));
    }
    for (let i = puffs.since(time, PUFF_LIFE); i < puffs.head; i++) {
      const o = puffs.at(i), age = time - data[o + 3];
      if (age < 0 || age > data[o + 7]) continue;
      const drag = data[o + 14], thrown = (1 - Math.exp(-drag * age)) / drag, adrift = age - thrown;
      const x = data[o] + data[o + 4] * thrown + WIND[0] * adrift - eye[0], y = data[o + 1] + data[o + 5] * thrown + data[o + 15] * adrift - eye[1];
      const z = data[o + 2] + data[o + 6] * thrown + WIND[1] * adrift - eye[2];
      const distance = Math.sqrt(x * x + y * y + z * z);
      if (distance < NEAR && data[o + 21] === LOOK.mist && data[o + 22] !== own) near += (1 - distance / NEAR) * (1 - age / data[o + 7]) * data[o + 11];
      const radius = radiusOf(o, age), left = data[o + 21] === LOOK.mist ? parted(data[o + 22], x, z, radius) : 1;
      if (left < .02) continue;
      if (subject && distance < far + LARGEST) veil += left * before(o, age, x, y, z, subject, far);
      if (data[o + 23] * 91.7 % 1 <= Math.max(FEWEST, reach / distance)) take(i % capacity + Math.round(WHOLE * left) * (PLACE + 1), x, y, z, Math.min(LARGEST, 1 + 1.6 * radius * data[o + 18]));
    }
    // Lamps only shine where there is something to light up.
    if (count) for (let i = 0; i < lamps.length; i += 3) take(LAMP + i / 3, lamps[i] - eye[0], lamps[i + 1] - eye[1], lamps[i + 2] - eye[2], GLOW, GLARE);
    // A counting sort by the lower, then the upper half of the key keeps puffs at one distance in the order of their birth.
    for (const shift of [0, 8]) {
      starts.fill(0);
      for (let i = 0; i < count; i++) starts[(keys[i] >> shift & 255) + 1]++;
      for (let i = 1; i < 256; i++) starts[i] += starts[i - 1];
      for (let i = 0; i < count; i++) sorted[starts[keys[ranks[i]] >> shift & 255]++] = ranks[i];
      [ranks, sorted] = [sorted, ranks];
    }
    for (let i = 0; i < count; i++) order[i] = slots[ranks[i]];
    let mirrored = 0;
    if (mirror) for (let i = 0; i < count; i++) {
      const o = (order[i] & PLACE) * puffs.floats;
      if (order[i] < LAMP && data[o + 21] === LOOK.mist && data[o + 23] * 37.3 % 1 < mirror) order[count + mirrored++] = order[i];
    }
    return { count, mirrored, rect, spray: Math.min(1, near / SOAKED), clear: VEIL / (VEIL + veil) };
  }
  const radiusOf = (o: number, age: number) => data[o + 12] + data[o + 13] * age ** .55;
  /** Optical depth that puff `o` lays over the subject, much as wgsl/puffs.wgsl places and thins it. */
  function before(o: number, age: number, x: number, y: number, z: number, subject: ArrayLike<number>, far: number) {
    const radius = radiusOf(o, age), along = (x * subject[0] + y * subject[1] + z * subject[2]) / far, distance = Math.sqrt(x * x + y * y + z * z);
    // The part of it that is nearer than the subject. Spray beside the car does not hide it, as thin as it is.
    const share = (Math.min(along + radius, data[o + 21] === LOOK.mist ? far - BESIDE : far) - Math.max(along - radius, 0)) / (2 * radius);
    const seen = SUBJECT * Math.max(.15, along / far), off = Math.sqrt(Math.max(0, distance * distance - along * along));
    if (share <= 0 || off >= radius + seen) return 0;
    const covers = (1 - smoothstep(Math.abs(radius - seen), radius + seen, off)) * Math.min(1, (radius / seen) ** 2);
    const lens = smoothstep(.25, 2.6, distance - .3 * radius);
    return DENSE * data[o + 11] / (Math.PI * radius * radius) * smoothstep(0, .05, age) * (1 - smoothstep(.25, 1, age / data[o + 7])) * share * covers * lens;
  }
  return Object.assign(gather, { order });
}
