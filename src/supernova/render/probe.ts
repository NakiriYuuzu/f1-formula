import { bindings } from './bindings';
import { DEPTH, HDR } from './gpu';
import type { SceneGpu } from './layer';
import softenSource from './wgsl/soften.wgsl?raw';

/** What stands around the followed car, as its paint mirrors it: one map of the upper hemisphere, blurred step by step for rough surfaces. */
export async function createProbe(gpu: SceneGpu) {
  const { device, tier } = gpu, size = tier.probeSize, levels = Math.log2(size) - 2;
  const map = device.createTexture({ label: 'probe', size: [size, size], format: HDR, mipLevelCount: levels,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
  const depth = device.createTexture({ label: 'probe', size: [size, size], format: DEPTH, usage: GPUTextureUsage.RENDER_ATTACHMENT });
  const soften = await createSoften(gpu);
  const steps = soften.steps(map);
  const target = map.createView({ baseMipLevel: 0, mipLevelCount: 1 }), depthView = depth.createView();
  return {
    view: map.createView(), target, depth: depthView,
    /** After the pass that fills it. */
    finish(encoder: GPUCommandEncoder) { soften.encode(encoder, 'probe', steps); },
    dispose() { map.destroy(); depth.destroy(); },
  };
}

type Step = { group: GPUBindGroup; x: number; y: number };
/** Fills the mip levels of a picture, each a wider blur of the one before it than plain halving gives. */
export async function createSoften(gpu: SceneGpu) {
  const { device } = gpu;
  const inputs = bindings(device, 2, 'soften', { source: 'texture_2d<f32>', written: 'texture_storage_2d<rgba16float, write>' });
  const module = gpu.module('soften', inputs.wgsl, softenSource);
  const pipeline = await gpu.compute({ label: 'soften', module, entry: 'soften', groups: [inputs.layout] });
  return {
    steps(texture: GPUTexture): Step[] {
      const level = (baseMipLevel: number) => texture.createView({ baseMipLevel, mipLevelCount: 1 });
      return Array.from({ length: texture.mipLevelCount - 1 }, (_, i) => ({ group: inputs.bind({ source: level(i), written: level(i + 1) }),
        x: Math.max(1, texture.width >> (i + 1)), y: Math.max(1, texture.height >> (i + 1)) }));
    },
    encode(encoder: GPUCommandEncoder, label: string, steps: readonly Step[]) {
      const pass = gpu.computePass(encoder, label);
      pass.setPipeline(pipeline);
      for (const { group, x, y } of steps) {
        pass.setBindGroup(2, group);
        pass.dispatchWorkgroups(Math.ceil(x / 8), Math.ceil(y / 8));
      }
      pass.end();
    },
  };
}
