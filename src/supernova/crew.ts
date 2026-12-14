import { InstancedMesh } from 'three';
import type { PitCrew } from '../render/track/pitCrew';
import { pack } from './mesh';
import { corners } from './car/corners';
import { POSE_FLOATS } from './pose';

/** Pack the rig once. Only joint transforms and team colours change during a stop. */
export function crewInstances(crew: PitCrew) {
  const batches = crew.group.children.filter((m): m is InstancedMesh => m instanceof InstancedMesh).map(source => {
    if (source.name === 'crewTyres') {
      const parts = corners(10);
      const wheel = parts.filter(p => p.corner === 0 && p.group === 'wheel');
      for (const part of wheel) {
        part.geometry.rotateY(-Math.PI / 2);
        part.finish = 'crew';
      }
      const mesh = pack(wheel, true);
      for (const part of parts) part.geometry.dispose();
      return { source, mesh, first: 0 };
    }
    const tool = !source.name.startsWith('crewRig-');
    const mesh = pack([{ name: source.name, geometry: source.geometry, color: 0xffffff, finish: 'crew',
      roughness: tool ? .47 : .72, metalness: tool ? .25 : .02 }]);
    return { source, mesh, first: 0 };
  });
  const capacity = batches.reduce((total, b) => total + b.source.instanceMatrix.count, 0);
  const poses = new Float32Array(capacity * POSE_FLOATS);
  function update() {
    let count = 0;
    if (!crew.group.visible) return 0;
    for (const batch of batches) {
      const { source } = batch;
      const matrices = source.instanceMatrix.array, colors = source.instanceColor?.array;
      batch.first = count;
      for (let i = 0; i < source.count; i++) {
        const start = count++ * POSE_FLOATS;
        for (let k = 0; k < 16; k++) poses[start + k] = matrices[16 * i + k];
        for (let k = 0; k < 3; k++) poses[start + 16 + k] = colors?.[3 * i + k] ?? 1;
      }
    }
    return count;
  }
  return { batches, poses, update };
}
