import { Vector3 } from 'three';
import { MIRROR } from '../car/cockpit';
import { JOINTS } from '../mesh';
import { POSE_FLOATS, type SceneData } from '../pose';
import { FRAME_FLOATS, setFrame } from './frame';
import { DEPTH } from './gpu';
import type { FrameView, SceneGpu, Sees } from './layer';

/** What a mirror shows: how far it looks outwards and down (rad), and the tangents of half its angles. The glass is curved: it shows more than a flat one. */
const OUT = .13, DOWN = .025, WIDE = .27, HIGH = WIDE * MIRROR.size[1] / MIRROR.size[0];
/** What stands lower than this under the car does not show (m). By lamplight the shaders of the still water count the height of the lamps from there. */
const FLOOR = { day: 300, night: 8 };

/** The left mirror (side 0) or the right one of a car with this chassis (a pose), in a frame that mirrors the scene at that level. */
export function mirrored(chassis: ArrayLike<number>, side: number, level: number) {
  const axis = (k: number) => new Vector3().fromArray(chassis, 4 * k), out = side ? -1 : 1;
  const [x, y, z] = [0, 1, 2].map(k => axis(k).normalize()), [mx, my, mz] = MIRROR.at;
  const eye = axis(3).addScaledVector(x, out * mx).addScaledVector(y, my).addScaledVector(z, mz - .01), to = new Vector3();
  const ahead = z.clone().multiplyScalar(-1).addScaledVector(x, out * OUT).addScaledVector(y, -DOWN).normalize(), right = ahead.clone().cross(y).normalize(), up = right.clone().cross(ahead);
  const [r, u, a] = [right, up, ahead].map(v => [v.x, -v.y, v.z]);
  const sees: Sees = (centre, radius) => {
    to.set(centre.x, centre.y, centre.z).sub(eye);
    const w = to.dot(ahead);
    return w > -radius && Math.abs(to.dot(right)) < w * WIDE + radius * (1 + WIDE) && Math.abs(to.dot(up)) < w * HIGH + radius * (1 + HIGH);
  };
  return { sees, fields: {
    // Left and right change places, as in a mirror.
    clip: [0, 1, 2].flatMap(k => [-r[k] / WIDE, u[k] / HIGH, 0, a[k]]).concat(0, 0, 0, 1), unproject: [...r.map(v => -v * WIDE), 0, ...u.map(v => v * HIGH), 0, ...a, 0, 0, 0, 0, 0],
    eye: [eye.x, 2 * level - eye.y, eye.z], mirrorLevel: level,
  } };
}

/**
 * What the driver sees in his mirrors: small pictures of what is behind the car, one mirror drawn in each frame and both after a cut. The layers
 * draw them (SceneLayer.behind) with the pipelines that turn the scene over for still water, so the frame of these passes turns everything back.
 */
export function createBehind({ device, tier, behind }: SceneGpu, bindFrame: (buffer: GPUBufferBinding) => GPUBindGroup) {
  const bytes = Math.ceil(FRAME_FLOATS * 4 / 256) * 256, { width, height } = behind;
  const uniforms = device.createBuffer({ label: 'behind', size: 2 * bytes, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const depth = device.createTexture({ label: 'behind', size: [width, height], format: DEPTH, usage: GPUTextureUsage.RENDER_ATTACHMENT }), depthView = depth.createView();
  const frames = [0, 1].map(side => bindFrame({ buffer: uniforms, offset: side * bytes, size: FRAME_FLOATS * 4 }));
  const targets = Array.from({ length: behind.depthOrArrayLayers }, (_, baseArrayLayer) => behind.createView({ dimension: '2d', baseArrayLayer, arrayLayerCount: 1 }));
  const own = new Float32Array(FRAME_FLOATS), turn: number[] = [];

  return {
    /** The mirrors to draw in this frame. Their passes see what any of them sees: the layers may have one list for both. */
    looks({ frame, poses }: SceneData, { slot, cut, cars, focus, floodlit }: FrameView) {
      const next = turn[slot] = 1 - (turn[slot] ?? 1), sides = cut ? [0, 1] : [next], level = focus.y - (floodlit ? FLOOR.night : FLOOR.day);
      const driven = cars.findIndex(car => car === focus || 'carId' in car && 'carId' in focus && car.carId === focus.carId), at = (1 + driven * JOINTS) * POSE_FLOATS;
      own.set(frame);
      const seen = sides.map(side => {
        const { sees, fields } = mirrored(poses.subarray(at, at + POSE_FLOATS), side, level);
        setFrame(own, { ...fields, size: [width / tier.mirrorScale, height / tier.mirrorScale] });
        device.queue.writeBuffer(uniforms, side * bytes, own);
        return sees;
      });
      const sees: Sees = (centre, radius) => seen.some(sees => sees(centre, radius));
      return sides.map(side => ({ frame: frames[side], target: targets[2 * slot + side], depth: depthView, sees }));
    },
    dispose() { uniforms.destroy(); depth.destroy(); },
  };
}
