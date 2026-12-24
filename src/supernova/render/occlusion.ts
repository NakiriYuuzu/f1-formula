import { bindings } from './bindings';
import type { SceneGpu } from './layer';
import occlusionSource from './wgsl/occlusion.wgsl?raw';

/** The share of the light from all around that reaches a pixel. */
export const OPENNESS = 'r8unorm';

/** Ambient occlusion at half size, from the depth of the main pass. composite.wgsl takes it from the light it applies to. */
export async function createOcclusion(gpu: SceneGpu) {
  const { device, tier } = gpu, on = tier.occlusionSlices > 0;
  const whole = bindings(device, 1, 'whole depth', { sceneDepth: gpu.depthType });
  const input = bindings(device, 1, 'occlusion', { halfDepth: 'unfilterable texture_2d<f32>', rawOcclusion: 'unfilterable texture_2d<f32>', nearest: 'nearest sampler' });
  const nearest = device.createSampler();
  const module = gpu.module('occlusion', `const SLICES = ${Math.max(1, tier.occlusionSlices)}u;`, whole.wgsl, input.wgsl, occlusionSource);
  const screen = (fragment: string, layout: GPUBindGroupLayout, format: GPUTextureFormat) =>
    gpu.screen({ label: `occlusion ${fragment}`, module, vertex: 'fullscreen', fragment, input: layout }, { format });
  const [halve, horizons, smoothed, smoother] = await Promise.all([
    screen('halve', whole.layout, 'r32float'), screen('horizons', input.layout, OPENNESS), screen('smoothed', input.layout, OPENNESS), screen('smoother', input.layout, OPENNESS),
  ]);

  /** What depends on the size of a view. */
  function targets(sceneDepth: GPUTextureView, width: number, height: number) {
    // Tiers without occlusion only need something to bind for it.
    const half = [Math.ceil(width / 2), Math.ceil(height / 2)];
    const [depths, between, open] = (['r32float', OPENNESS, OPENNESS] as const).map((format, i) => device.createTexture({ label: 'occlusion', size: on || !i ? half : [1, 1], format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING }));
    const halfDepth = depths.createView(), halfway = between.createView(), openness = open.createView();
    return {
      halfDepth, halfway, openness,
      whole: whole.bind({ sceneDepth }),
      // To and fro: a pass cannot read what it writes.
      intoOpenness: input.bind({ halfDepth, rawOcclusion: halfway, nearest }),
      intoHalfway: input.bind({ halfDepth, rawOcclusion: openness, nearest }),
      stage: gpu.occlusion.bind({ halfDepth }),
      dispose() { for (const texture of [depths, between, open]) texture.destroy(); },
    };
  }

  /** Also makes the depth of half size, for reflections.ts and blur.ts when they `ask`. `more` draws the occlusion stage of the layers. */
  function encode(encoder: GPUCommandEncoder, view: ReturnType<typeof targets>, ask: boolean, more: (pass: GPURenderPassEncoder) => void) {
    if (!on && !ask) return;
    const fill = (target: GPUTextureView, pipeline: GPURenderPipeline, group: GPUBindGroup, then?: (pass: GPURenderPassEncoder) => void) => {
      const pass = gpu.screenPass(encoder, { label: 'occlusion', colorAttachments: [{ view: target, loadOp: 'clear', storeOp: 'store' }] });
      pass.setPipeline(pipeline);
      pass.setBindGroup(1, group);
      pass.draw(3);
      then?.(pass);
      pass.end();
    };
    fill(view.halfDepth, halve, view.whole);
    if (!on) return;
    fill(view.openness, horizons, view.intoOpenness);
    fill(view.halfway, smoothed, view.intoHalfway);
    fill(view.openness, smoother, view.intoOpenness, pass => { pass.setBindGroup(1, view.stage); more(pass); });
  }
  return { targets, encode };
}
