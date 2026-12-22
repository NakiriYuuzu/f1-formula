import { WET_LIFE, type EffectsRecorder } from '../../effects/recorder';
import type { Ring } from '../../effects/ring';
import { bindings } from '../bindings';
import type { FrameView, SceneGpu } from '../layer';
import { LIGHTING } from '../shaders';
import markSource from '../wgsl/marks.wgsl?raw';
import type { EffectsUniform } from './effects';

/** Tyre marks: the lasting ones of the whole race, and the tracks in the wet of the last seconds. */
export async function createMarks(gpu: SceneGpu, recorder: EffectsRecorder, fx: EffectsUniform) {
  const { device } = gpu;
  const seen = bindings(device, 2, 'marks', { fx: 'uniform Fx', marks: 'read array<Mark>' });
  const pipeline = await gpu.pipeline('transparent', { label: 'marks', module: gpu.module('marks', `const WET_LIFE = ${WET_LIFE}.;`, fx.wgsl, gpu.lighting.wgsl, seen.wgsl, LIGHTING, markSource),
    vertex: 'trail', fragment: 'worn', groups: [seen.layout], primitive: { topology: 'triangle-strip' } });
  const parts = [{ ring: recorder.tracks, age: WET_LIFE }, { ring: recorder.marks, age: Infinity }].map(({ ring, age }) => {
    const buffer = device.createBuffer({ label: 'marks', size: ring.data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    return { ring, age, buffer, group: seen.bind({ fx: fx.resource, marks: { buffer } }) };
  });
  /** A ring is drawn in two pieces when it has gone round. */
  function draw(pass: GPURenderPassEncoder, { capacity, head }: Ring, first: number) {
    const from = first % capacity, count = head - first;
    pass.draw(4, Math.min(count, capacity - from), 0, from);
    if (count > capacity - from) pass.draw(4, count - capacity + from);
  }
  return {
    upload() { for (const { ring, buffer } of parts) ring.upload(device.queue, buffer); },
    transparent(pass: GPURenderPassEncoder, { view: { time } }: FrameView) {
      for (const { ring, age, group } of parts) {
        const first = ring.since(time, age);
        if (first === ring.head) continue;
        pass.setPipeline(pipeline);
        pass.setBindGroup(2, group);
        draw(pass, ring, first);
      }
    },
    dispose() { for (const { buffer } of parts) buffer.destroy(); },
  };
}
