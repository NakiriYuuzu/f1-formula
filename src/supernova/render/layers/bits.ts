import { BIT, BIT_LIFE, LITTER_LIFE, type EffectsRecorder } from '../../effects/recorder';
import { bindings } from '../bindings';
import type { FrameView, SceneGpu } from '../layer';
import { LIGHTING } from '../shaders';
import bitSource from '../wgsl/bits.wgsl?raw';
import dropSource from '../wgsl/drop.wgsl?raw';
import type { EffectsUniform } from './effects';

/** Light on top of what is there, which takes no ambient occlusion: alpha 0 is for what shines itself. */
const SHINES: GPUBlendState = { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { operation: 'min', srcFactor: 'one', dstFactor: 'one' } };

/** Sparks, stones and clods of turf, and the splinters that stay on the road. */
export async function createBits(gpu: SceneGpu, { bits, litter }: EffectsRecorder, fx: EffectsUniform) {
  const { device } = gpu, { capacity, data } = bits;
  const storage = (label: string, size: number) => device.createBuffer({ label, size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const births = storage('bits', data.byteLength), order = storage('bit order', capacity * 4);
  const lying = storage('litter', litter.data.byteLength), litterOrder = storage('litter order', litter.capacity * 4);
  // Solid ones, flung drops and light on the road, and hot metal, one after the other.
  const slots = new Uint32Array(capacity);
  const seen = bindings(device, 2, 'bits', { fx: 'uniform Fx', bits: 'read array<Bit>', order: 'read array<u32>' });
  const module = gpu.module('bits', fx.wgsl, gpu.lighting.wgsl, seen.wgsl, LIGHTING, dropSource, bitSource);
  const groups = [seen.layout];
  const strip = { topology: 'triangle-strip' } as const;
  const [stony, glowing, metal, mirrored] = await Promise.all([
    gpu.litPipelines('opaque', { label: 'bits', module, vertex: 'solid', fragment: 'stony', groups }),
    gpu.pipeline('transparent', { label: 'drops', module, vertex: 'streak', fragment: 'glowing', groups, primitive: strip }),
    gpu.pipeline('transparent', { label: 'sparks', module, vertex: 'streak', fragment: 'glowing', groups, primitive: strip, blend: SHINES }),
    gpu.tier.mirrorScale ? gpu.pipeline('mirrorOver', { label: 'sparks mirrored', module, vertex: 'streakMirrored', fragment: 'glowing', groups, primitive: strip }) : undefined,
  ]);
  const group = seen.bind({ fx: fx.resource, bits: { buffer: births }, order: { buffer: order } });
  const litterGroup = seen.bind({ fx: fx.resource, bits: { buffer: lying }, order: { buffer: litterOrder } });
  // Litter is drawn as it lies in its ring.
  device.queue.writeBuffer(litterOrder, 0, Uint32Array.from({ length: litter.capacity }, (_, i) => i));
  const kinds = [[BIT.stone, BIT.clod], [BIT.drop, BIT.flash, BIT.glow], [BIT.spark, BIT.metal]] as const, counts = [0, 0, 0];
  let now = 0;
  return {
    upload({ view: { time } }: FrameView) {
      bits.upload(device.queue, births);
      litter.upload(device.queue, lying);
      now = time;
      const first = bits.since(time, BIT_LIFE);
      let end = 0;
      kinds.forEach((group, k) => {
        const start = end;
        for (let i = first; i < bits.head; i++) {
          const o = bits.at(i);
          if ((group as readonly number[]).includes(data[o + 16]) && time - data[o + 3] <= data[o + 7]) slots[end++] = i % capacity;
        }
        counts[k] = end - start;
      });
      if (end) device.queue.writeBuffer(order, 0, slots, 0, end);
    },
    opaque(pass: GPURenderPassEncoder, { floodlit }: FrameView) {
      const [solid] = counts, first = litter.since(now, LITTER_LIFE), count = litter.head - first, from = first % litter.capacity, straight = Math.min(count, litter.capacity - from);
      if (!solid && !count) return;
      pass.setPipeline(stony[+floodlit]);
      if (solid) { pass.setBindGroup(2, group); pass.draw(24, solid); }
      if (!count) return;
      pass.setBindGroup(2, litterGroup);
      pass.draw(24, straight, 0, from);
      if (count > straight) pass.draw(24, count - straight);
    },
    transparent(pass: GPURenderPassEncoder) {
      const [solid, flung, hot] = counts;
      pass.setBindGroup(2, group);
      if (flung) { pass.setPipeline(glowing); pass.draw(4, flung, 0, solid); }
      if (hot) { pass.setPipeline(metal); pass.draw(4, hot, 0, solid + flung); }
    },
    /** In the picture of the wet road. */
    mirror(pass: GPURenderPassEncoder) {
      const [solid, flung, hot] = counts;
      if (!hot || !mirrored) return;
      pass.setPipeline(mirrored);
      pass.setBindGroup(2, group);
      pass.draw(4, hot, 0, solid + flung);
    },
    dispose() { for (const buffer of [births, order, lying, litterOrder]) buffer.destroy(); },
  };
}
