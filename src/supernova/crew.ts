import { CylinderGeometry, Sphere, Vector3 } from 'three';
import { pack, type Mesh } from './mesh';
import { TOOLS, type PitLane } from './people/motion/pitLane';
import { toolParts } from './people/motion/tools';
import { POSE_FLOATS } from './pose';

interface Batch { mesh: Mesh; /** its place among the matrices of the frame, and how many there are */ first: number; source: { count: number; boundingSphere: Sphere }; write(poses: Float32Array, from: number): number }
/** Wheels wrapped in blankets, two stacks beside each garage door. */
export interface Stack { x: number; y: number; z: number; colour: readonly [number, number, number] }

/** What stands and moves in the pit lane, but the wheels: those are drawn with the cars. The people are drawn by render/layers/people.ts. */
export function crewInstances(lane: PitLane, stacks: readonly Stack[]) {
  const { x, y, z, radius } = lane.bounds, boundingSphere = new Sphere(new Vector3(x, y, z), radius);
  const batches: Batch[] = [...TOOLS.map((name): Batch => {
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
  const poses = new Float32Array((Object.values(lane.tools).reduce((n, { matrices }) => n + matrices.length / 16, 0) + stacks.length) * POSE_FLOATS);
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
