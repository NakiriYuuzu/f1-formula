import { CylinderGeometry, Sphere, Vector3, type BufferGeometry } from 'three';
import { BONE } from '../render/track/pitCrewPose';
import { buildRigGeometry, SEGMENTS, type Segment } from '../render/track/pitCrewRig';
import { pack, type Mesh } from './mesh';
import { JOINT_FLOATS, JOINTS, type Joint } from './people/skeleton';
import { TOOLS, type PitLane } from './people/motion/pitLane';
import { toolParts } from './people/motion/tools';
import { POSE_FLOATS } from './pose';

interface Batch { mesh: Mesh; /** its place among the matrices of the frame, and how many there are */ first: number; source: { count: number; boundingSphere: Sphere }; write(poses: Float32Array, from: number): number }
/** Wheels wrapped in blankets, two stacks beside each garage door. */
export interface Stack { x: number; y: number; z: number; colour: readonly [number, number, number] }

/** What stands and moves in the pit lane, but the wheels: those are drawn with the cars. The people go to render/layers/people.ts when that is there. */
export function crewInstances(lane: PitLane, stacks: readonly Stack[]) {
  const { x, y, z, radius } = lane.bounds, boundingSphere = new Sphere(new Vector3(x, y, z), radius);
  const batches: Batch[] = [...segments(lane, boundingSphere), ...TOOLS.map((name): Batch => {
    const parts = toolParts[name](), mesh = pack(parts, true);
    for (const { geometry } of parts) geometry.dispose();
    return { mesh, first: 0, source: { count: 0, boundingSphere }, write(poses, from) {
      const { count, matrices } = lane.tools[name];
      for (let i = 0; i < count; i++) for (let k = 0; k < 19; k++) poses[(from + i) * POSE_FLOATS + k] = k < 16 ? matrices[i * 16 + k] : 1;
      return count;
    } };
  }), {
    mesh: pack([{ name: 'blankets', geometry: new CylinderGeometry(.37, .37, .4, 18), color: 0xffffff, finish: 'crew', roughness: .92 }]), first: 0, source: { count: 0, boundingSphere },
    write(poses, from) {
      stacks.forEach(({ x, y, z, colour }, i) => poses.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1, ...colour], (from + i) * POSE_FLOATS));
      return stacks.length;
    },
  }];
  const poses = new Float32Array((lane.capacity * 10 + Object.values(lane.tools).reduce((n, { matrices }) => n + matrices.length / 16, 0) + stacks.length) * POSE_FLOATS);
  function update() {
    let count = 0;
    for (const batch of batches) {
      batch.first = count;
      count += batch.source.count = batch.write(poses, count);
    }
    return count;
  }
  return { batches, poses, update };
}

const of = (name: Joint) => JOINTS.indexOf(name) * JOINT_FLOATS;
/** Each segment: its joints from and to, left first, and the length its mesh was made for. */
const BONES: Record<Segment, { length?: number; ends: readonly (readonly [number, number])[] }> = {
  torso: { ends: [[of('pelvis'), of('chest')]] }, head: { ends: [[of('head'), of('head')]] },
  upperArm: { length: BONE.upperArm, ends: [[of('upperArmL'), of('foreArmL')], [of('upperArmR'), of('foreArmR')]] }, foreArm: { length: BONE.foreArm, ends: [[of('foreArmL'), of('handL')], [of('foreArmR'), of('handR')]] },
  thigh: { length: BONE.thigh, ends: [[of('thighL'), of('shinL')], [of('thighR'), of('shinR')]] }, shin: { length: BONE.shin, ends: [[of('shinL'), of('footL')], [of('shinR'), of('footR')]] },
};
/** The people as ten rigid segments, until they have bodies. */
function segments(lane: PitLane, boundingSphere: Sphere): Batch[] {
  const geometry: Record<Segment, BufferGeometry> = buildRigGeometry('high', true);
  return SEGMENTS.map((name): Batch => {
    const { length, ends } = BONES[name], mesh = pack([{ name, geometry: geometry[name], color: 0xffffff, finish: 'crew', roughness: .72, metalness: .02 }]);
    return { mesh, first: 0, source: { count: 0, boundingSphere }, write(poses, from) {
      let n = from;
      for (const { figure: f, x, y, z, yaw, scale, kit } of lane.people) for (const [a, b] of ends) {
        const o = n++ * POSE_FLOATS, cos = Math.cos(yaw) * scale, sin = Math.sin(yaw) * scale, own = a === b || !length;
        // A limb runs along its bone and faces the way its upper joint does; trunk and head turn with the chest and the skull.
        const q = own ? b : a, qx = f[q + 4], qy = f[q + 5], qz = f[q + 6], qw = f[q + 7];
        let yx = 2 * (qx * qy - qz * qw), yy = 1 - 2 * (qx * qx + qz * qz), yz = 2 * (qy * qz + qx * qw);
        let zx = 2 * (qx * qz + qy * qw), zy = 2 * (qy * qz - qx * qw), zz = 1 - 2 * (qx * qx + qy * qy);
        if (!own || name === 'torso') {
          const dx = f[b] - f[a], dy = f[b + 1] - f[a + 1], dz = f[b + 2] - f[a + 2], l = Math.hypot(dx, dy, dz);
          yx = dx / l; yy = dy / l; yz = dz / l;
          const along = zx * yx + zy * yy + zz * yz;
          zx -= along * yx; zy -= along * yy; zz -= along * yz;
          const k = 1 / Math.hypot(zx, zy, zz);
          zx *= k; zy *= k; zz *= k;
        }
        const xx = yy * zz - yz * zy, xy = yz * zx - yx * zz, xz = yx * zy - yy * zx, up = name === 'head' ? .09 : 0;
        const put = (c: number, ax: number, ay: number, az: number) => { poses[o + c] = ax * cos + az * sin; poses[o + c + 1] = ay * scale; poses[o + c + 2] = az * cos - ax * sin; poses[o + c + 3] = 0; };
        put(0, xx, xy, xz); put(4, yx, yy, yz); put(8, zx, zy, zz); put(12, f[a] + yx * up, f[a + 1] + yy * up, f[a + 2] + yz * up);
        poses[o + 12] += x; poses[o + 13] += y; poses[o + 14] += z; poses[o + 15] = 1;
        poses[o + 16] = kit?.suit.r ?? .5; poses[o + 17] = kit?.suit.g ?? .5; poses[o + 18] = kit?.suit.b ?? .5;
      }
      return n - from;
    } };
  });
}
