import { WET_LIFE, type EffectsRecorder } from '../../effects/recorder';
import type { Ring } from '../../effects/ring';
import { bindings } from '../bindings';
import type { FrameView, SceneGpu } from '../layer';
import { LIGHTING } from '../shaders';
import type { RoadInputs } from '../roadInputs';
import markSource from '../wgsl/marks.wgsl?raw';
import stones from '../wgsl/stones.wgsl?raw';
import type { EffectsUniform } from './effects';

/** Tyre marks: the lasting ones of the whole race, and the tracks in the wet of the last seconds. */
export async function createMarks(gpu: SceneGpu, recorder: EffectsRecorder, fx: EffectsUniform, lap: RoadInputs) {
  const { device } = gpu;
  const seen = bindings(device, 2, 'marks', { fx: 'uniform Fx', marks: 'read array<Mark>' });
  const shared = { module: gpu.module('marks', `const WET_LIFE = ${WET_LIFE}.;`, fx.wgsl, gpu.lighting.wgsl, seen.wgsl, lap.wgsl, LIGHTING, stones, markSource), vertex: 'trail', groups: [seen.layout, lap.layout], primitive: { topology: 'triangle-strip' } as GPUPrimitiveState, water: true };
  const [worn, pressed] = await Promise.all([gpu.litPipelines('transparent', { ...shared, label: 'marks', fragment: 'worn' }), gpu.litPipelines('transparent', { ...shared, label: 'tracks in the wet', fragment: 'pressed' })]);
  const parts = [{ ring: recorder.tracks, age: WET_LIFE, pipelines: pressed }, { ring: recorder.marks, age: Infinity, pipelines: worn }].map(({ ring, age, pipelines }) => {
    const buffer = device.createBuffer({ label: 'marks', size: ring.data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    return { ring, age, pipelines, buffer, group: seen.bind({ fx: fx.resource, marks: { buffer } }) };
  });
  /** A ring is drawn in two pieces when it has gone round. */
  function draw(pass: GPURenderPassEncoder, { capacity, head }: Ring, first: number) {
    const from = first % capacity, count = head - first;
    pass.draw(4, Math.min(count, capacity - from), 0, from);
    if (count > capacity - from) pass.draw(4, count - capacity + from);
  }
  return {
    upload() { for (const { ring, buffer } of parts) ring.upload(device.queue, buffer); },
    transparent(pass: GPURenderPassEncoder, { floodlit, view: { time } }: FrameView) {
      for (const { ring, age, pipelines, group } of parts) {
        const first = ring.since(time, age);
        if (first === ring.head) continue;
        pass.setPipeline(pipelines[+floodlit]);
        pass.setBindGroup(2, group);
        pass.setBindGroup(3, lap.group);
        draw(pass, ring, first);
      }
    },
    dispose() { for (const { buffer } of parts) buffer.destroy(); },
  };
}
