import type { BuiltTrack } from '../../core/types';
import { uniformStruct } from './uniform';

/** Metres between two texels, and how far from the tarmac the map knows more than the nearest height. */
const STEP = 4, REACH = 90;
/** Metres from the eye over which things stop being mirrored at the height of the road beside them. */
const NEAR = 200, FAR = 700;
/** The map in the world, for wgsl/roadMap.wgsl: its first corner, 1 / its size in metres, and 1 / metres per texel. */
const PLACE = uniformStruct('RoadMap', { corner: 'vec2f', scale: 'vec2f', step: 'f32' });
export const ROAD_MAP_WGSL = `${PLACE.wgsl}
const MIRROR_NEAR = f32(${NEAR});
const MIRROR_FAR = f32(${FAR});`;

/**
 * The road seen from above: how high it lies at every place beside the lap, and how far that place is inside its edge. The wet
 * road mirrors each thing at the height of the road below it, and car paint shows the road under the car.
 */
export class RoadMap {
  readonly width: number;
  readonly depth: number;
  /** metres */
  readonly height: Float32Array<ArrayBuffer>;
  /** metres from the edge of the tarmac, negative outside */
  readonly edge: Float32Array<ArrayBuffer>;
  readonly place = new Float32Array(PLACE.floats);
  private readonly left: number;
  private readonly top: number;

  /** Without a layout: level tarmac everywhere. */
  constructor(layout?: BuiltTrack) {
    const { minX, maxX, minZ, maxZ } = layout?.bounds ?? { minX: 0, maxX: 0, minZ: 0, maxZ: 0 };
    this.left = minX - REACH;
    this.top = minZ - REACH;
    this.width = Math.ceil((maxX + REACH - this.left) / STEP) + 1;
    this.depth = Math.ceil((maxZ + REACH - this.top) / STEP) + 1;
    PLACE.set(this.place, { corner: [this.left - STEP / 2, this.top - STEP / 2], scale: [1 / (this.width * STEP), 1 / (this.depth * STEP)], step: 1 / STEP });
    this.height = new Float32Array(this.width * this.depth);
    this.edge = new Float32Array(this.width * this.depth).fill(layout ? -REACH : REACH);
    if (layout) this.fill(layout);
  }

  private fill(t: BuiltTrack) {
    const { width, depth, left, top, height, edge } = this, far = new Float32Array(height.length).fill(Infinity);
    for (let i = 0; i < t.count; i++) {
      // The upper road of a crossing is a short bridge: things around it stand on the lower one.
      if (t.deck[i]) continue;
      const j = (i + 1) % t.count, dx = t.px[j] - t.px[i], dz = t.pz[j] - t.pz[i], length = dx * dx + dz * dz || 1;
      const range = (a: number, b: number, from: number, count: number) =>
        [Math.max(0, Math.ceil((Math.min(a, b) - REACH - from) / STEP)), Math.min(count - 1, Math.floor((Math.max(a, b) + REACH - from) / STEP))];
      const [x0, x1] = range(t.px[i], t.px[j], left, width), [z0, z1] = range(t.pz[i], t.pz[j], top, depth);
      for (let v = z0; v <= z1; v++) for (let u = x0; u <= x1; u++) {
        const x = left + u * STEP - t.px[i], z = top + v * STEP - t.pz[i];
        const k = Math.min(1, Math.max(0, (x * dx + z * dz) / length)), off = Math.hypot(x - k * dx, z - k * dz), at = v * width + u;
        if (off >= far[at]) continue;
        far[at] = off;
        height[at] = t.py[i] + k * (t.py[j] - t.py[i]);
        edge[at] = t.halfWidth[i] + k * (t.halfWidth[j] - t.halfWidth[i]) - off;
      }
    }
    // Farther away the height of the nearest place counts that has one.
    const pull = (at: number, from: number, step: number) => { if (far[from] + step < far[at]) { far[at] = far[from] + step; height[at] = height[from]; } };
    for (let at = 0; at < far.length; at++) {
      if (at % width) pull(at, at - 1, STEP);
      if (at >= width) pull(at, at - width, STEP);
    }
    for (let at = far.length - 1; at >= 0; at--) {
      if ((at + 1) % width) pull(at, at + 1, STEP);
      if (at + width < far.length) pull(at, at + width, STEP);
    }
  }

  /** The height at which the wet road mirrors what stands at (x, z), for an eye above a car at `car`. As mirrorHeight() in wgsl/roadMap.wgsl. */
  mirrorHeight(x: number, z: number, car: { x: number; y: number; z: number }): number {
    const { width, depth, height } = this;
    const u = Math.min(width - 1.001, Math.max(0, (x - this.left) / STEP)), v = Math.min(depth - 1.001, Math.max(0, (z - this.top) / STEP));
    const i = Math.floor(u), j = Math.floor(v), s = u - i, t = v - j, at = j * width + i;
    const road = (1 - t) * ((1 - s) * height[at] + s * height[at + 1]) + t * ((1 - s) * height[at + width] + s * height[at + width + 1]);
    const k = Math.min(1, Math.max(0, (Math.hypot(x - car.x, z - car.z) - NEAR) / (FAR - NEAR)));
    return road + (car.y - road) * k * k * (3 - 2 * k);
  }
}
