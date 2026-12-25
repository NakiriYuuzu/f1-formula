import type { Mesh } from '../../mesh';
import { batchTrack, type BatchGroup } from '../../trackBatches';
import { uploadMesh } from '../buffers';
import type { Sees } from '../layer';
import { shared } from '../shared';

/** The static mesh of the circuit, drawn cell by cell. */
export const createCircuit = shared((device: GPUDevice, mesh: Mesh) => {
  const grouped = batchTrack(mesh);
  const gpu = uploadMesh(device, grouped);
  return {
    draw(pass: GPURenderPassEncoder, sees: Sees, ...groups: BatchGroup[]) {
      gpu.bindBuffers(pass);
      for (const { group, start, count, sphere } of grouped.batches) {
        if (groups.includes(group) && sees(sphere.center, sphere.radius)) pass.drawIndexed(count, 1, start);
      }
    },
    dispose: gpu.destroy,
  };
});
