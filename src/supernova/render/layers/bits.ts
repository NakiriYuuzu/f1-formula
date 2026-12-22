import { BIT, BIT_LIFE, type EffectsRecorder } from '../../effects/recorder';
import { bindings } from '../bindings';
import type { FrameView, SceneGpu } from '../layer';
import { LIGHTING } from '../shaders';
import bitSource from '../wgsl/bits.wgsl?raw';
import dropSource from '../wgsl/drop.wgsl?raw';
import type { EffectsUniform } from './effects';

/** Sparks, stones and clods of turf. */
export async function createBits(gpu: SceneGpu, { bits }: EffectsRecorder, fx: EffectsUniform) {
  const { device } = gpu, { capacity, data } = bits;
  const storage = (label: string, size: number) => device.createBuffer({ label, size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const births = storage('bits', data.byteLength), order = storage('bit order', capacity * 4);
  // Solid ones from the front, glowing ones from the back.
  const slots = new Uint32Array(capacity);
  const seen = bindings(device, 2, 'bits', { fx: 'uniform Fx', bits: 'read array<Bit>', order: 'read array<u32>' });
  const module = gpu.module('bits', fx.wgsl, gpu.lighting.wgsl, seen.wgsl, LIGHTING, dropSource, bitSource);
  const groups = [seen.layout];
  const [stony, glowing] = await Promise.all([
    gpu.pipeline('opaque', { label: 'bits', module, vertex: 'solid', fragment: 'stony', groups }),
    gpu.pipeline('transparent', { label: 'sparks', module, vertex: 'streak', fragment: 'glowing', groups, primitive: { topology: 'triangle-strip' } }),
  ]);
  const group = seen.bind({ fx: fx.resource, bits: { buffer: births }, order: { buffer: order } });
  let solid = 0, glow = 0;
  return {
    upload({ view: { time } }: FrameView) {
      bits.upload(device.queue, births);
      solid = glow = 0;
      for (let i = bits.since(time, BIT_LIFE); i < bits.head; i++) {
        const o = bits.at(i), kind = data[o + 16];
        if (time - data[o + 3] > data[o + 7]) continue;
        slots[kind === BIT.stone || kind === BIT.clod ? solid++ : capacity - ++glow] = i % capacity;
      }
      if (solid) device.queue.writeBuffer(order, 0, slots, 0, solid);
      if (glow) device.queue.writeBuffer(order, (capacity - glow) * 4, slots, capacity - glow, glow);
    },
    opaque(pass: GPURenderPassEncoder) {
      if (!solid) return;
      pass.setPipeline(stony);
      pass.setBindGroup(2, group);
      pass.draw(24, solid);
    },
    transparent(pass: GPURenderPassEncoder) {
      if (!glow) return;
      pass.setPipeline(glowing);
      pass.setBindGroup(2, group);
      pass.draw(4, glow, 0, capacity - glow);
    },
    dispose() { births.destroy(); order.destroy(); },
  };
}
