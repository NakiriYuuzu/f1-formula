import { bindings } from './bindings';
import { DEPTH, HDR } from './gpu';
import type { SceneGpu } from './layer';
import { createSoften } from './probe';
import mirrorSky from './wgsl/mirrorSky.wgsl?raw';
import reflect from './wgsl/reflect.wgsl?raw';

/** Most blurs of the picture, for rough wet asphalt. */
const LEVELS = 6;

/** The picture in the wet road, at a part of the size of the view, with its blurred mip levels. wgsl/wet.wgsl reads it. */
export async function createMirror(gpu: SceneGpu) {
  const { device, tier } = gpu;
  const input = bindings(device, 1, 'mirror sky', { surroundings: 'texture_2d_array<f32>' });
  const module = gpu.module('mirror sky', input.wgsl, reflect, mirrorSky);
  const [soften, sky] = await Promise.all([createSoften(gpu), device.createRenderPipelineAsync({ label: 'mirror sky', layout: gpu.layout('mirror sky', input.layout),
    vertex: { module, entryPoint: 'fullscreen' }, fragment: { module, entryPoint: 'mirroredSky', targets: [{ format: HDR }] },
    depthStencil: { format: DEPTH, depthWriteEnabled: false, depthCompare: 'greater-equal' } })]);
  const inputs = input.bind({ surroundings: gpu.surroundings.createView() });
  return {
    targets(width: number, height: number) {
      const size = [width, height].map(n => Math.max(1, Math.ceil(n * tier.mirrorScale)));
      const picture = device.createTexture({ label: 'mirror', size, format: HDR, mipLevelCount: Math.min(LEVELS, 1 + Math.floor(Math.log2(Math.min(...size)))),
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
      const depth = device.createTexture({ label: 'mirror', size, format: DEPTH, usage: GPUTextureUsage.RENDER_ATTACHMENT });
      return { view: picture.createView(), target: picture.createView({ baseMipLevel: 0, mipLevelCount: 1 }), depth: depth.createView(), steps: soften.steps(picture),
        dispose() { picture.destroy(); depth.destroy(); } };
    },
    /** In the mirror pass, after what the layers draw. */
    drawSky(pass: GPURenderPassEncoder) { pass.setPipeline(sky); pass.setBindGroup(1, inputs); pass.draw(3); },
    finish(encoder: GPUCommandEncoder, { steps }: { steps: ReturnType<typeof soften.steps> }) { soften.encode(encoder, 'mirror', steps); },
  };
}
