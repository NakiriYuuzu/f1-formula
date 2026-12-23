import { bindings } from './bindings';
import { createBlur } from './blur';
import { HDR } from './gpu';
import type { FrameView, SceneGpu } from './layer';
import bloomSource from './wgsl/bloom.wgsl?raw';
import compositeSource from './wgsl/composite.wgsl?raw';
import exposureSource from './wgsl/exposure.wgsl?raw';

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
  const input = bindings(device, 2, 'bloom', { source: 'texture_2d<f32>', level: 'texture_2d<f32>', written: 'texture_storage_2d<rgba16float, write>' });
  const metering = bindings(device, 2, 'exposure', { smallest: 'texture_2d<f32>', exposure: 'read_write array<f32>' });
  const output = bindings(device, 1, 'composite', { scene: 'texture_2d<f32>', smeared: 'texture_2d<f32>', bloom: 'texture_2d<f32>', soft: 'texture_2d<f32>', lens: 'texture_2d<f32>', exposure: 'read array<f32>',
    sceneDepth: gpu.depthType, halfDepth: 'unfilterable texture_2d<f32>', openness: 'texture_2d<f32>', nearest: 'nearest sampler' });
  const bloom = gpu.module('bloom', `const SPREAD = ${SPREAD};`, input.wgsl, bloomSource);
  const adapt = gpu.module('exposure', metering.wgsl, exposureSource);
  const composite = gpu.module('composite', output.wgsl, compositeSource);
  const glow = (entry: string) => gpu.compute({ label: 'bloom', module: bloom, entry, groups: [input.layout] });
  const [quarter, halve, double, meter, final, blur] = await Promise.all([
    glow('quarter'), glow('halve'), glow('double'),
    gpu.compute({ label: 'exposure', module: adapt, entry: 'adapt', groups: [metering.layout] }),
    gpu.screen({ label: 'composite', module: composite, vertex: 'fullscreen', fragment: 'composite', input: output.layout }, { format }),
    tier.blurTaps ? createBlur(gpu) : undefined,
  ]);
  const nearest = device.createSampler();
  // Zero means not set yet: the first frame of a view takes its exposure at once.
  const exposure = device.createBuffer({ label: 'exposure', size: 4 * VIEWS, usage: GPUBufferUsage.STORAGE });
  /** Zero: nothing between the scene and the eye, and nothing that blurs. */
  const clear = device.createTexture({ label: 'lens', size: [1, 1], format: HDR, usage: GPUTextureUsage.TEXTURE_BINDING });
  const clearView = clear.createView();

  /** What depends on the size of a view. */
  function targets(inputs: Record<'scene' | 'sceneDepth' | 'halfDepth' | 'openness', GPUTextureView>, width: number, height: number) {
    const sizes = Array.from({ length: tier.bloomLevels }, (_, i) => [Math.max(1, width >> (FIRST_SHIFT + i)), Math.max(1, height >> (FIRST_SHIFT + i))]), last = sizes.length - 1;
    const levels = [...sizes, ...sizes.slice(0, -1)].map(size => device.createTexture({ label: 'bloom', format: HDR, size, usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING }));
    // Halved, and added back up: the smallest is the same.
    const views = levels.map(level => level.createView()), halved = views.slice(0, last + 1), added = [...views.slice(last + 1), views[last]];
    const step = (pipeline: GPUComputePipeline, source: GPUTextureView, i: number, written: GPUTextureView, level = clearView) => ({ pipeline, group: input.bind({ source, level, written }), x: Math.ceil(sizes[i][0] / 8), y: Math.ceil(sizes[i][1] / 8) });
    const metered = { pipeline: meter, group: metering.bind({ smallest: views[last], exposure: { buffer: exposure } }), x: 1, y: 1 };
    const glows = [...halved.map((view, i) => step(i ? halve : quarter, i ? views[i - 1] : inputs.scene, i, view)), metered,
      ...sizes.slice(0, -1).map((_, i) => step(double, added[i + 1], i, added[i], views[i])).reverse()];
    const outputs = new Map<string, GPUBindGroup>(), lenses = [clearView], opened = blur?.targets(inputs, width, height);
    return {
      opened, glows,
      output(open: boolean, lens = clearView) {
        if (!lenses.includes(lens)) lenses.push(lens);
        const key = `${lenses.indexOf(lens)} ${open}`;
        let group = outputs.get(key);
        if (!group) outputs.set(key, group = output.bind({ ...inputs, smeared: open && opened?.blurred || clearView, bloom: added[0], soft: added[Math.min(SOFT, last)], lens, exposure: { buffer: exposure }, nearest }));
        return group;
      },
      dispose() { opened?.dispose(); for (const level of levels) level.destroy(); },
    };
  }

  /** `open`: something blurs while the shutter is open. */
  function encode(encoder: GPUCommandEncoder, { glows, output, opened }: ReturnType<typeof targets>, canvas: GPUTextureView,
    { first, cars }: FrameView, open: boolean, rect: { x: number; y: number; w: number; h: number }, timestampWrites?: GPURenderPassTimestampWrites) {
    const pass = gpu.computePass(encoder, 'bloom');
    for (const { pipeline, group, x, y } of glows) {
      pass.setPipeline(pipeline);
      pass.setBindGroup(2, group);
      pass.dispatchWorkgroups(x, y);
    }
    pass.end();
    if (opened && open) blur!.encode(encoder, opened, cars.length);
    const show = gpu.screenPass(encoder, { label: 'composite', timestampWrites, colorAttachments: [{ view: canvas, loadOp: first ? 'clear' : 'load', storeOp: 'store' }] });
    show.setViewport(rect.x, rect.y, rect.w, rect.h, 0, 1);
    show.setScissorRect(rect.x, rect.y, rect.w, rect.h);
    show.setPipeline(final);
    show.setBindGroup(1, output(open, gpu.lens.view));
    gpu.lens.view = undefined;
    show.draw(3);
    show.end();
  }
  return { targets, encode, dispose() { exposure.destroy(); clear.destroy(); } };
}