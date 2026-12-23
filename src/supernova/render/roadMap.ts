import type { BuiltTrack } from '../../core/types';
import { GRADE_CLEARANCE } from '../../track/crossings';
import { asphaltOf } from './lapMap';
import { uniformStruct } from './uniform';

/** Metres between two texels, and how far from the tarmac the map knows more than the nearest height. */
const STEP = 4, REACH = 90;
/** Metres from the eye over which things stop being mirrored at the height of the road beside them. */
const NEAR = 200, FAR = 700;
/** The map in the world, for wgsl/roadMap.wgsl: its first texel, and 1 / metres per texel. For wgsl/road.wgsl: 1 / metres of the lap, and its asphalt. */
const PLACE = uniformStruct('RoadMap', { corner: 'vec2f', step: 'f32', lap: 'f32', dust: 'vec3f', tar: 'f32', age: 'f32' });
export const ROAD_MAP_WGSL = `${PLACE.wgsl}
const MIRROR_NEAR = f32(${NEAR});
const MIRROR_FAR = f32(${FAR});`;

/** Things within this distance of a bridge stand on it (m beyond its edge). */
const BESIDE = 9;

/**
 * Where the lap crosses over itself. `beneath`: the samples that the bridge hides. `over`: those from which the lap gets to the
 * bridge sooner than to the road beneath it, so that a car there sees the upper road. Undefined without a crossing.
 */
export function crossing(t: BuiltTrack) {
  const decks = [...t.deck.keys()].filter(i => t.deck[i]);
  if (!decks.length) return;
  const beneath = Uint8Array.from(t.deck, (deck, i) => +(!deck && decks.some(j => t.py[j] - t.py[i] > GRADE_CLEARANCE / 2
    && Math.hypot(t.px[j] - t.px[i], t.pz[j] - t.pz[i]) < 2 * (t.halfWidth[j] + BESIDE))));
  const hidden = [...beneath.keys()].filter(i => beneath[i]);
  const nearest = (samples: number[], i: number) => Math.min(...samples.map(j => Math.min(Math.abs(i - j), t.count - Math.abs(i - j))));
  return { beneath, over: Uint8Array.from(t.deck, (_, i) => +(nearest(decks, i) < nearest(hidden, i))) };
}

/**
 * The road seen from above: how high it lies at every place beside the lap, and how far that place is inside its edge. The wet
 * road mirrors each thing at the height of the road below it, and car paint shows the road under the car. Where the lap crosses
 * over itself there are two roads: a view sees the one its car drives on (`bridge` in frame.ts).
 */
export class RoadMap {
  readonly width: number;
  readonly depth: number;
  /** Height of the road and metres from its edge (negative outside), first as seen from beneath a bridge and then from on top. */
  readonly roads: Float32Array<ArrayBuffer>;
  readonly place = new Float32Array(PLACE.floats);
  private readonly left: number;
  private readonly top: number;

  /** Without a layout: level tarmac everywhere. */
  constructor(readonly layout?: BuiltTrack) {
    const { minX, maxX, minZ, maxZ } = layout?.bounds ?? { minX: 0, maxX: 0, minZ: 0, maxZ: 0 };
    this.left = minX - REACH;
    this.top = minZ - REACH;
    this.width = Math.ceil((maxX + REACH - this.left) / STEP) + 1;
    this.depth = Math.ceil((maxZ + REACH - this.top) / STEP) + 1;
    PLACE.set(this.place, { corner: [this.left, this.top], step: 1 / STEP, lap: 1 / (layout?.length ?? 1), ...asphaltOf(layout) });
    this.roads = new Float32Array(4 * this.width * this.depth);
    if (!layout) { for (let i = 1; i < this.roads.length; i += 2) this.roads[i] = REACH; return; }
    const levels = crossing(layout);
    this.fill(layout, 0, layout.deck);
    if (levels) this.fill(layout, 2, levels.beneath);
    else for (let i = 0; i < this.roads.length; i += 4) this.roads.copyWithin(i + 2, i, i + 2);
  }

  /** `at`: which pair of `roads`. `hidden`: samples that are not seen from there. */
  private fill(t: BuiltTrack, at: number, hidden: Uint8Array) {
    const { width, depth, left, top, roads } = this;
    /** Metres beyond the edge of the nearest road, negative on it. */
    const beyond = new Float32Array(width * depth).fill(Infinity);
    for (let i = 0; i < t.count; i++) {
      if (hidden[i]) continue;
      const j = (i + 1) % t.count, dx = t.px[j] - t.px[i], dz = t.pz[j] - t.pz[i], length = dx * dx + dz * dz || 1;
      const range = (a: number, b: number, from: number, count: number) =>
        [Math.max(0, Math.ceil((Math.min(a, b) - REACH - from) / STEP)), Math.min(count - 1, Math.floor((Math.max(a, b) + REACH - from) / STEP))];
      const [x0, x1] = range(t.px[i], t.px[j], left, width), [z0, z1] = range(t.pz[i], t.pz[j], top, depth);
      for (let v = z0; v <= z1; v++) for (let u = x0; u <= x1; u++) {
        const x = left + u * STEP - t.px[i], z = top + v * STEP - t.pz[i], texel = v * width + u;
        const k = Math.min(1, Math.max(0, (x * dx + z * dz) / length));
        const off = Math.hypot(x - k * dx, z - k * dz) - t.halfWidth[i] - k * (t.halfWidth[j] - t.halfWidth[i]);
        if (off >= beyond[texel]) continue;
        beyond[texel] = off;
        roads[4 * texel + at] = t.py[i] + k * (t.py[j] - t.py[i]);
      }
    }
    // Farther away the height of the nearest place counts that has one.
    const pull = (to: number, from: number) => {
      if (beyond[from] + STEP >= beyond[to]) return;
      beyond[to] = beyond[from] + STEP;
      roads[4 * to + at] = roads[4 * from + at];
    };
    for (let to = 0; to < beyond.length; to++) {
      if (to % width) pull(to, to - 1);
      if (to >= width) pull(to, to - width);
    }
    for (let to = beyond.length - 1; to >= 0; to--) {
      if ((to + 1) % width) pull(to, to + 1);
      if (to + width < beyond.length) pull(to, to + width);
    }
    beyond.forEach((off, texel) => { roads[4 * texel + at + 1] = -off; });
  }

  /** Height of the road beside (x, z) and metres from its edge, beneath a bridge or from `over` it. As roadAt() in wgsl/roadMap.wgsl. */
  roadAt(x: number, z: number, over: boolean): [height: number, inside: number] {
    const { width, depth, roads } = this;
    const u = Math.min(width - 1.001, Math.max(0, (x - this.left) / STEP)), v = Math.min(depth - 1.001, Math.max(0, (z - this.top) / STEP));
    const i = Math.floor(u), j = Math.floor(v), s = u - i, t = v - j, first = 4 * (j * width + i) + 2 * +over, below = first + 4 * width;
    const mix = (k: number) => (1 - t) * ((1 - s) * roads[first + k] + s * roads[first + 4 + k]) + t * ((1 - s) * roads[below + k] + s * roads[below + 4 + k]);
    return [mix(0), mix(1)];
  }

  /** The height at which the wet road mirrors what stands at (x, z), for an eye above a car at `car`. As mirrorHeight() in wgsl/roadMap.wgsl. */
  mirrorHeight(x: number, z: number, car: { x: number; y: number; z: number }, over: boolean): number {
    const [road] = this.roadAt(x, z, over);
    const k = Math.min(1, Math.max(0, (Math.hypot(x - car.x, z - car.z) - NEAR) / (FAR - NEAR)));
    return road + (car.y - road) * k * k * (3 - 2 * k);
  }
}
