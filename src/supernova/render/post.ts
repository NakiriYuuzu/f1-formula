import { bindings } from './bindings';
import { HDR } from './gpu';
import type { FrameView, SceneGpu } from './layer';
import bloomSource from './wgsl/bloom.wgsl?raw';
import compositeSource from './wgsl/composite.wgsl?raw';
import exposureSource from './wgsl/exposure.wgsl?raw';
import shutterSource from './wgsl/shutter.wgsl?raw';
import smearSource from './wgsl/smear.wgsl?raw';

/** The first level of the glow is a quarter of the view: the cost of a half-size level is in no proportion to what it adds. */
const FIRST_SHIFT = 2;
/** How far each level leans to the wider one below it. */
const SPREAD = .62;
/** The level that shows what drops on the lens let through: a 64th of the view, each pixel one or two degrees. */
const SOFT = 4;
const VIEWS = 4;

/** From the resolved scene to the canvas: glow, exposure, and one pass for everything else. */
export async function createPost(gpu: SceneGpu, format: GPUTextureFormat) {
  const { device, tier } = gpu;
  const input = bindings(device, 1, 'bloom', { source: 'texture_2d<f32>' });
  const metering = bindings(device, 2, 'exposure', { smallest: 'texture_2d<f32>', exposure: 'read_write array<f32>' });
  const opened = bindings(device, 1, 'shutter', { scene: 'texture_2d<f32>', sceneDepth: gpu.depthType, halfDepth: 'unfilterable texture_2d<f32>' });
  const output = bindings(device, 1, 'composite', { scene: 'texture_2d<f32>', smeared: 'texture_2d<f32>', bloom: 'texture_2d<f32>', soft: 'texture_2d<f32>', lens: 'texture_2d<f32>', exposure: 'read array<f32>',
    sceneDepth: gpu.depthType, halfDepth: 'unfilterable texture_2d<f32>', openness: 'unfilterable texture_2d<f32>', nearest: 'nearest sampler' });
  const bloom = gpu.module('bloom', input.wgsl, bloomSource);
  const adapt = gpu.module('exposure', metering.wgsl, exposureSource);
  const composite = gpu.module('composite', output.wgsl, smearSource, compositeSource);
  // Not made where nothing blurs: its number of looks starts at 4.
  const shutter = tier.blurTaps ? gpu.module('shutter', opened.wgsl, smearSource, shutterSource) : undefined;
  const lean: GPUBlendComponent = { srcFactor: 'constant', dstFactor: 'one-minus-constant' };
  const [quarter, halve, double, meter, final, blur] = await Promise.all([
    gpu.screen({ label: 'bloom quarter', module: bloom, vertex: 'screen', fragment: 'quarter', input: input.layout }, { format: HDR }),
    gpu.screen({ label: 'bloom halve', module: bloom, vertex: 'screen', fragment: 'halve', input: input.layout }, { format: HDR }),
    gpu.screen({ label: 'bloom double', module: bloom, vertex: 'screen', fragment: 'double', input: input.layout }, { format: HDR, blend: { color: lean, alpha: lean } }),
    gpu.compute({ label: 'exposure', module: adapt, entry: 'adapt', groups: [metering.layout] }),
    gpu.screen({ label: 'composite', module: composite, vertex: 'fullscreen', fragment: 'composite', input: output.layout }, { format }),
    shutter && gpu.screen({ label: 'shutter', module: shutter, vertex: 'fullscreen', fragment: 'shutter', input: opened.layout }, { format: HDR }),
  ]);
  const nearest = device.createSampler();
  // Zero means not set yet: the first frame of a view takes its exposure at once.
  const exposure = device.createBuffer({ label: 'exposure', size: 4 * VIEWS, usage: GPUBufferUsage.STORAGE });
  /** Zero: nothing between the scene and the eye. */
  const clear = device.createTexture({ label: 'lens', size: [1, 1], format: HDR, usage: GPUTextureUsage.TEXTURE_BINDING });
  const clearView = clear.createView();

  /** What depends on the size of a view. */
  function targets(inputs: Record<'scene' | 'sceneDepth' | 'halfDepth' | 'openness', GPUTextureView>, width: number, height: number) {
    const levels = Array.from({ length: tier.bloomLevels }, (_, i) => device.createTexture({ label: 'bloom', format: HDR,
      size: [Math.max(1, width >> (FIRST_SHIFT + i)), Math.max(1, height >> (FIRST_SHIFT + i))],
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING }));
    const views = levels.map(level => level.createView());
    const outputs = new Map<GPUTextureView, GPUBindGroup>();
    const half = blur && device.createTexture({ label: 'shutter', format: HDR, size: [Math.max(1, width >> 1), Math.max(1, height >> 1)],
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    const smeared = half?.createView() ?? clearView;
    return {
      views, smeared, opened: opened.bind({ scene: inputs.scene, sceneDepth: inputs.sceneDepth, halfDepth: inputs.halfDepth }), sources: [inputs.scene, ...views].map(source => input.bind({ source })),
      metering: metering.bind({ smallest: views.at(-1)!, exposure: { buffer: exposure } }),
      output(lens = clearView) {
        let group = outputs.get(lens);
        if (!group) outputs.set(lens, group = output.bind({ ...inputs, smeared, bloom: views[0], soft: views[Math.min(SOFT, views.length - 1)], lens, exposure: { buffer: exposure }, nearest }));
        return group;
      },
      dispose() { half?.destroy(); for (const level of levels) level.destroy(); },
    };
  }

  /** `open`: something blurs while the shutter is open. */
  function encode(encoder: GPUCommandEncoder, { views, sources, metering, output, smeared, opened }: ReturnType<typeof targets>, canvas: GPUTextureView,
    { first }: FrameView, open: boolean, rect: { x: number; y: number; w: number; h: number }, timestampWrites?: GPURenderPassTimestampWrites) {
    const fill = (view: GPUTextureView, pipeline: GPURenderPipeline, source: GPUBindGroup, loadOp: GPULoadOp) => {
      const pass = gpu.screenPass(encoder, { label: 'bloom', colorAttachments: [{ view, loadOp, storeOp: 'store' }] });
      pass.setPipeline(pipeline);
      pass.setBindGroup(1, source);
      pass.setBlendConstant([SPREAD, SPREAD, SPREAD, SPREAD]);
      pass.draw(3);
      pass.end();
    };
    views.forEach((view, i) => fill(view, i ? halve : quarter, sources[i], 'clear'));
    const pass = gpu.computePass(encoder, 'exposure');
    pass.setPipeline(meter);
    pass.setBindGroup(2, metering);
    pass.dispatchWorkgroups(1);
    pass.end();
    for (let i = views.length - 2; i >= 0; i--) fill(views[i], double, sources[i + 2], 'load');
    if (blur && open) {
      const pass = gpu.screenPass(encoder, { label: 'shutter', colorAttachments: [{ view: smeared, loadOp: 'clear', storeOp: 'store' }] });
      pass.setPipeline(blur);
      pass.setBindGroup(1, opened);
      pass.draw(3);
      pass.end();
    }
    const show = gpu.screenPass(encoder, { label: 'composite', timestampWrites, colorAttachments: [{ view: canvas, loadOp: first ? 'clear' : 'load', storeOp: 'store' }] });
    show.setViewport(rect.x, rect.y, rect.w, rect.h, 0, 1);
    show.setScissorRect(rect.x, rect.y, rect.w, rect.h);
    show.setPipeline(final);
    show.setBindGroup(1, output(gpu.lens.view));
    gpu.lens.view = undefined;
    show.draw(3);
    show.end();
  }
  return { targets, encode, dispose() { exposure.destroy(); clear.destroy(); } };
}