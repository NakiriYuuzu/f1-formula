import { bindings } from './bindings';
import { DEPTH, HDR } from './gpu';
import type { SceneGpu } from './layer';
import mirrorSky from './wgsl/mirrorSky.wgsl?raw';
import reflect from './wgsl/reflect.wgsl?raw';

/** The scene turned over in the wet road, at a part of the size of the view. reflections.ts reads it. `levels`: room for so many blurs of it. */
export async function createMirror(gpu: SceneGpu, levels: number) {
  const { device, tier } = gpu;
  const input = bindings(device, 1, 'mirror sky', { surroundings: 'texture_2d_array<f32>' });
  const module = gpu.module('mirror sky', input.wgsl, reflect, mirrorSky);
  const sky = await device.createRenderPipelineAsync({ label: 'mirror sky', layout: gpu.layout('mirror sky', input.layout),
    vertex: { module, entryPoint: 'fullscreen' }, fragment: { module, entryPoint: 'mirroredSky', targets: [{ format: HDR }] },
    depthStencil: { format: DEPTH, depthWriteEnabled: false, depthCompare: 'greater-equal' } });
  const inputs = input.bind({ surroundings: gpu.surroundings.createView() });
  return {
    targets(width: number, height: number) {
      const size = [width, height].map(n => Math.max(1, Math.ceil(n * tier.mirrorScale)));
      const picture = device.createTexture({ label: 'mirror', size, format: HDR, mipLevelCount: Math.min(levels, 1 + Math.floor(Math.log2(Math.min(...size)))),
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
      const depth = device.createTexture({ label: 'mirror', size, format: DEPTH, usage: GPUTextureUsage.RENDER_ATTACHMENT });
      return { picture, view: picture.createView(), target: picture.createView({ baseMipLevel: 0, mipLevelCount: 1 }), depth: depth.createView(),
        dispose() { picture.destroy(); depth.destroy(); } };
    },
    /** In the mirror pass, after what the layers draw. */
    drawSky(pass: GPURenderPassEncoder) { pass.setPipeline(sky); pass.setBindGroup(1, inputs); pass.draw(3); },
  };
}
