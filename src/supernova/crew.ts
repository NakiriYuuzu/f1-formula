import { LatheGeometry, Sphere, Vector2, Vector3 } from 'three';
import { pack, type Mesh } from './mesh';
import { TOOLS, type PitLane } from './people/motion/pitLane';
import { toolParts } from './people/motion/tools';
import { POSE_FLOATS } from './pose';

interface Batch { mesh: Mesh; /** its place among the matrices of the frame, and how many there are */ first: number; source: { count: number; boundingSphere: Sphere }; write(poses: Float32Array, from: number): number }
/** Wheels wrapped in blankets, two stacks beside each garage door. */
export interface Stack { x: number; y: number; z: number; colour: readonly [number, number, number] }

/** A wheel that lies flat in its blanket: quilted sleeve with a hem at both ends, open over the rim. */
function wrapped(): Mesh {
  const lathe = (name: string, profile: [number, number][], color: number, roughness: number, finish?: 'crew') => ({ name, geometry: new LatheGeometry(profile.map(([r, y]) => new Vector2(r, y)), 22), color, roughness, finish });
  return pack([
    lathe('sleeve', [[.2, -.17], [.3, -.196], [.345, -.17], [.352, -.13], [.362, -.12], [.366, 0], [.362, .12], [.352, .13], [.345, .17], [.3, .196], [.2, .17]], 0xffffff, .92, 'crew'),
    lathe('straps', [[.3625, -.128], [.367, -.128], [.37, -.1], [.3655, -.1]], 0x0d0e10, .8), lathe('straps', [[.3655, .1], [.37, .1], [.367, .128], [.3625, .128]], 0x0d0e10, .8),
    lathe('tyre', [[.21, -.172], [.2, .1], [.215, .176], [.225, .172]], 0x101114, .85), lathe('rim', [[.001, .06], [.05, .075], [.06, .03], [.17, .04], [.2, .15]], 0x24262a, .4),
  ]);
}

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
    mesh: wrapped(), first: 0, source: { count: 0, boundingSphere },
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
