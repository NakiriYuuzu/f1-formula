import { bindings } from './bindings';
import type { SceneGpu } from './layer';
import halve from './wgsl/halve.wgsl?raw';

/** Reduces pictures on the GPU. Averages all four channels alike: give it colours that go on beyond an outline, or are multiplied by it. */
export async function halver(gpu: SceneGpu, format: GPUTextureFormat) {
  const input = bindings(gpu.device, 1, 'mips', { larger: 'texture_2d<f32>' });
  const pipeline = await gpu.screen({ label: 'mips', module: gpu.module('mips', input.wgsl, halve), vertex: 'fullscreen', fragment: 'halve', input: input.layout }, { format });
  function reduce(encoder: GPUCommandEncoder, larger: GPUTextureView, view: GPUTextureView) {
    const pass = gpu.screenPass(encoder, { label: 'mips', colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }] });
    pass.setPipeline(pipeline);
    pass.setBindGroup(1, input.bind({ larger }));
    pass.draw(3);
    pass.end();
  }
  return {
    reduce,
    /** Fills the mip levels below the first. */
    fill(encoder: GPUCommandEncoder, texture: GPUTexture) {
      const level = (baseMipLevel: number, baseArrayLayer: number) => texture.createView({ dimension: '2d', baseMipLevel, mipLevelCount: 1, baseArrayLayer, arrayLayerCount: 1 });
      for (let layer = 0; layer < texture.depthOrArrayLayers; layer++) for (let mip = 1; mip < texture.mipLevelCount; mip++) reduce(encoder, level(mip - 1, layer), level(mip, layer));
    },
  };
}
