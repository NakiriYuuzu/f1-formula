import { BIT, BIT_LIFE, LITTER_LIFE, type EffectsRecorder } from '../../effects/recorder';
import { bindings } from '../bindings';
import type { FrameView, SceneGpu } from '../layer';
import { LIGHTING } from '../shaders';
import bitSource from '../wgsl/bits.wgsl?raw';
import dropSource from '../wgsl/drop.wgsl?raw';
import type { EffectsUniform } from './effects';

/** Sparks, stones and clods of turf, and the splinters that stay on the road. */
export async function createBits(gpu: SceneGpu, { bits, litter }: EffectsRecorder, fx: EffectsUniform) {
  const { device } = gpu, { capacity, data } = bits;
  const storage = (label: string, size: number) => device.createBuffer({ label, size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const births = storage('bits', data.byteLength), order = storage('bit order', capacity * 4);
  const lying = storage('litter', litter.data.byteLength), litterOrder = storage('litter order', litter.capacity * 4);
  // Solid ones from the front, glowing ones from the back.
  const slots = new Uint32Array(capacity);
  const seen = bindings(device, 2, 'bits', { fx: 'uniform Fx', bits: 'read array<Bit>', order: 'read array<u32>' });
  const module = gpu.module('bits', fx.wgsl, gpu.lighting.wgsl, seen.wgsl, LIGHTING, dropSource, bitSource);
  const groups = [seen.layout];
  const [stony, glowing] = await Promise.all([
    gpu.litPipelines('opaque', { label: 'bits', module, vertex: 'solid', fragment: 'stony', groups }),
    gpu.pipeline('transparent', { label: 'sparks', module, vertex: 'streak', fragment: 'glowing', groups, primitive: { topology: 'triangle-strip' } }),
  ]);
  const group = seen.bind({ fx: fx.resource, bits: { buffer: births }, order: { buffer: order } });
  const litterGroup = seen.bind({ fx: fx.resource, bits: { buffer: lying }, order: { buffer: litterOrder } });
  // Litter is drawn as it lies in its ring.
  device.queue.writeBuffer(litterOrder, 0, Uint32Array.from({ length: litter.capacity }, (_, i) => i));
  let solid = 0, glow = 0, now = 0;
  return {
    upload({ view: { time } }: FrameView) {
      bits.upload(device.queue, births);
      litter.upload(device.queue, lying);
      now = time;
      solid = glow = 0;
      for (let i = bits.since(time, BIT_LIFE); i < bits.head; i++) {
        const o = bits.at(i), kind = data[o + 16];
        if (time - data[o + 3] > data[o + 7]) continue;
        slots[kind === BIT.stone || kind === BIT.clod ? solid++ : capacity - ++glow] = i % capacity;
      }
      if (solid) device.queue.writeBuffer(order, 0, slots, 0, solid);
      if (glow) device.queue.writeBuffer(order, (capacity - glow) * 4, slots, capacity - glow, glow);
    },
    opaque(pass: GPURenderPassEncoder, { floodlit }: FrameView) {
      const first = litter.since(now, LITTER_LIFE), count = litter.head - first, from = first % litter.capacity, straight = Math.min(count, litter.capacity - from);
      if (!solid && !count) return;
      pass.setPipeline(stony[+floodlit]);
      if (solid) { pass.setBindGroup(2, group); pass.draw(24, solid); }
      if (!count) return;
      pass.setBindGroup(2, litterGroup);
      pass.draw(24, straight, 0, from);
      if (count > straight) pass.draw(24, count - straight);
    },
    transparent(pass: GPURenderPassEncoder) {
      if (!glow) return;
      pass.setPipeline(glowing);
      pass.setBindGroup(2, group);
      pass.draw(4, glow, 0, capacity - glow);
    },
    dispose() { for (const buffer of [births, order, lying, litterOrder]) buffer.destroy(); },
  };
}
