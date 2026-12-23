import { smoothstep } from '../../core/math';
import { LOOK, PUFF_LIFE, type EffectsRecorder } from './recorder';

/** The air moves near the ground, east and south (m/s): as the clouds drift (render/layers/clouds.ts), slowed. */
export const WIND = [1.9, 1.2];
/** No puff reaches farther from the point its throw and the wind take it to, and none shows farther away (m). */
const LARGEST = 6.5, FARTHEST = 900;
/** Spray this near wets the lens (m), and so many puffs of it all of it. */
const NEAR = 4, SOAKED = 14;
/** Half the width of what is looked at through the puffs (m), how dense a puff is on average where it is densest at 1, and the most that all of them together may be. */
const SUBJECT = 1, DENSE = 1.6, VEIL = .45;
/** The least share of the puffs that is drawn, however far they are. As in wgsl/puffs.wgsl. */
const FEWEST = .3;

export interface Gathered {
  count: number;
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
 * same order. `subject`, from the eye: what has to be seen in spite of all the puffs before it.
 */
export function createGather(recorder: EffectsRecorder) {
  const { puffs } = recorder, { capacity, data } = puffs;
  const order = new Uint32Array(capacity);
  const keys = new Uint16Array(capacity), slots = new Uint32Array(capacity), starts = new Uint32Array(257);
  let ranks = new Uint32Array(capacity), sorted = new Uint32Array(capacity);

  function gather(time: number, eye: ArrayLike<number>, clip: ArrayLike<number>, reach: number, own?: number, subject?: ArrayLike<number>): Gathered {
    const far = subject ? Math.hypot(subject[0], subject[1], subject[2]) : 0;
    const rx = LARGEST * Math.hypot(clip[0], clip[4], clip[8]), ry = LARGEST * Math.hypot(clip[1], clip[5], clip[9]);
    const rect: Gathered['rect'] = [1, -1, 1, -1];
    let count = 0, near = 0, veil = 0;
    for (let i = puffs.since(time, PUFF_LIFE); i < puffs.head; i++) {
      const o = puffs.at(i), age = time - data[o + 3];
      if (age < 0 || age > data[o + 7]) continue;
      const drag = data[o + 14], thrown = (1 - Math.exp(-drag * age)) / drag, adrift = age - thrown;
      const x = data[o] + data[o + 4] * thrown + WIND[0] * adrift - eye[0], y = data[o + 1] + data[o + 5] * thrown - eye[1];
      const z = data[o + 2] + data[o + 6] * thrown + WIND[1] * adrift - eye[2];
      const distance = Math.hypot(x, y, z);
      if (distance < NEAR && data[o + 21] === LOOK.mist && data[o + 22] !== own) near += (1 - distance / NEAR) * (1 - age / data[o + 7]);
      if (subject && distance < far + LARGEST) veil += before(o, age, x, y, z, subject, far);
      const w = clip[3] * x + clip[7] * y + clip[11] * z;
      if (w < -LARGEST || w > FARTHEST) continue;
      if (data[o + 23] * 91.7 % 1 > Math.max(FEWEST, reach / distance)) continue;
      const px = clip[0] * x + clip[4] * y + clip[8] * z, py = clip[1] * x + clip[5] * y + clip[9] * z;
      if (Math.abs(px) - rx > Math.max(w, LARGEST) || Math.abs(py) - ry > Math.max(w, LARGEST)) continue;
      if (w < LARGEST + 1) { rect[0] = rect[2] = -1; rect[1] = rect[3] = 1; }
      else {
        rect[0] = Math.min(rect[0], (px - rx) / w); rect[1] = Math.max(rect[1], (px + rx) / w);
        rect[2] = Math.min(rect[2], (py - ry) / w); rect[3] = Math.max(rect[3], (py + ry) / w);
      }
      slots[count] = i % capacity;
      ranks[count] = count;
      keys[count++] = 65535 * (1 - Math.sqrt((w + LARGEST) / (FARTHEST + LARGEST)));
    }
    // A counting sort by the lower, then the upper half of the key keeps puffs at one distance in the order of their birth.
    for (const shift of [0, 8]) {
      starts.fill(0);
      for (let i = 0; i < count; i++) starts[(keys[i] >> shift & 255) + 1]++;
      for (let i = 1; i < 256; i++) starts[i] += starts[i - 1];
      for (let i = 0; i < count; i++) sorted[starts[keys[ranks[i]] >> shift & 255]++] = ranks[i];
      [ranks, sorted] = [sorted, ranks];
    }
    for (let i = 0; i < count; i++) order[i] = slots[ranks[i]];
    return { count, rect, spray: Math.min(1, near / SOAKED), clear: VEIL / (VEIL + veil) };
  }
  /** Optical depth that puff `o` lays over the subject, much as wgsl/puffs.wgsl places and thins it. */
  function before(o: number, age: number, x: number, y: number, z: number, subject: ArrayLike<number>, far: number) {
    const radius = data[o + 12] + data[o + 13] * age ** .55, vx = data[o + 4], vz = data[o + 6], fast = Math.sqrt(vx * vx + vz * vz);
    if (data[o + 20] && fast > .1) {
      const left = data[o + 18] * (1 + .3 * age) / fast;
      x += vz * left; y += data[o + 19] + .6 * age; z -= vx * left;
    }
    const along = (x * subject[0] + y * subject[1] + z * subject[2]) / far, distance = Math.sqrt(x * x + y * y + z * z);
    // The part of it that is nearer than the subject.
    const share = (Math.min(along + radius, far) - Math.max(along - radius, 0)) / (2 * radius);
    const seen = SUBJECT * Math.max(.15, along / far), off = Math.sqrt(Math.max(0, distance * distance - along * along));
    if (share <= 0 || off >= radius + seen) return 0;
    const covers = (1 - smoothstep(Math.abs(radius - seen), radius + seen, off)) * Math.min(1, (radius / seen) ** 2);
    const lens = smoothstep(.25, 2.6, distance - .3 * radius);
    return DENSE * data[o + 11] * 1.35 / (Math.PI * radius * radius) * smoothstep(0, .05, age) * (1 - smoothstep(.25, 1, age / data[o + 7])) * share * covers * lens;
  }
  return Object.assign(gather, { order });
}
