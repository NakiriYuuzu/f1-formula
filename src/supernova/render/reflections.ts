import { bindings } from './bindings';
import { HDR } from './gpu';
import type { SceneGpu } from './layer';
import { createMirror } from './mirror';
import { createSoften } from './probe';
import type { RoadInputs } from './roadInputs';
import type { RoadMap } from './roadMap';
import rangesSource from './wgsl/ranges.wgsl?raw';
import reflect from './wgsl/reflect.wgsl?raw';
import searchSource from './wgsl/search.wgsl?raw';
import tiltsSource from './wgsl/tilts.wgsl?raw';
import wetOver from './wgsl/wetOver.wgsl?raw';

/** Most blurs of the picture, for rough wet asphalt. */
const LEVELS = 6;
/** Levels of squares that a ray may step over, above the depth of half size: COARSEST in wgsl/search.wgsl. */
const RANGES = 7;
/** Metres from the eye to the farthest thing in the mirror where the road also searches the picture. Things beyond reach no higher than the picture does. */
const REACH = 60;

/**
 * What the wet road mirrors. Each place on the road looks for it in the finished picture and its depth (search.wgsl). What the picture
 * does not show comes from the mirror (mirror.ts) in the tiers that have one, otherwise from the map of what stands around the car
 * (probe.ts), or it is the dark side of what hides it. The result is one picture as a smooth road would show it, with blurred levels.
 * Over the scene it is laid pixel by pixel, as rough as the water lies there (wetOver.wgsl).
 */
export async function createReflections(gpu: SceneGpu, lap: RoadInputs, { width, depth }: RoadMap) {
  const { device, tier } = gpu, searching = tier.searchScale > 0;
  const shrink = bindings(device, 2, 'ranges', { finer: 'unfilterable texture_2d<f32>', coarser: 'texture_storage_2d<rg32float, write>' });
  const input = bindings(device, 2, 'search', { sceneDepth: gpu.depthType, scene: 'texture_2d<f32>', water: 'unfilterable texture_2d<f32>', halfDepth: 'unfilterable texture_2d<f32>',
    ranges: 'unfilterable texture_2d<f32>', mirror: 'texture_2d<f32>', surroundings: 'texture_2d_array<f32>', tilts: 'texture_2d<f32>', written: 'texture_storage_2d<rgba16float, write>' });
  const own = bindings(device, 2, 'wet over', { water: 'unfilterable texture_2d<f32>', streaks: 'sampler' });
  const ranging = gpu.module('ranges', shrink.wgsl, rangesSource);
  const [mirror, soften, over, firstRange, nextRange, search] = await Promise.all([
    createMirror(gpu, searching ? 1 : LEVELS), createSoften(gpu),
    gpu.screen({ label: 'wet over', module: gpu.module('wet over', gpu.air.wgsl, own.wgsl, wetOver), vertex: 'fullscreen', fragment: 'wetOver', input: gpu.air.layout, groups: [own.layout] },
      { format: HDR, blend: { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'zero', dstFactor: 'one-minus-src-alpha' } } }),
    gpu.compute({ label: 'ranges', module: ranging, entry: 'firstRange', groups: [shrink.layout] }),
    gpu.compute({ label: 'ranges', module: ranging, entry: 'nextRange', groups: [shrink.layout] }),
    gpu.compute({ label: 'search', module: gpu.module('search', `const MIRROR_REACH = f32(${REACH});`, input.wgsl, lap.wgsl, reflect, searchSource), entry: 'search', groups: [input.layout, lap.layout] }),
  ]);
  const tilts = searching ? await createTilts(gpu, lap, width, depth) : undefined;
  const streaks = device.createSampler({ minFilter: 'linear', magFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy: tier.fineSurfaces ? 8 : 4 });
  const surroundings = gpu.surroundings.createView();

  /** What depends on the size of a view. */
  function targets({ depth, scene, water, halfDepth }: Record<'depth' | 'scene' | 'water' | 'halfDepth', GPUTextureView>, width: number, height: number) {
    const flat = mirror.targets(width, height), wet = own.bind({ water, streaks });
    if (!searching) return { mirror: flat, view: flat.view, wet, steps: soften.steps(flat.picture), search: undefined, dispose: flat.dispose };
    const storage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
    // Half as many rows: even still water draws every image out over some of them.
    const size = [width * tier.searchScale, height * tier.searchScale / 2].map(n => Math.max(1, Math.ceil(n)));
    const picture = device.createTexture({ label: 'reflections', size, format: HDR, mipLevelCount: Math.min(LEVELS, 1 + Math.floor(Math.log2(Math.min(...size)))), usage: storage });
    const half = [width, height].map(n => Math.ceil(n / 2)), first = half.map(n => Math.max(1, n >> 1));
    const ranges = device.createTexture({ label: 'ranges', size: first, format: 'rg32float', mipLevelCount: Math.min(RANGES, 1 + Math.floor(Math.log2(Math.max(...first)))), usage: storage });
    const level = (texture: GPUTexture, baseMipLevel: number) => texture.createView({ baseMipLevel, mipLevelCount: 1 });
    return {
      mirror: flat, view: picture.createView(), wet, steps: soften.steps(picture),
      search: {
        size, group: input.bind({ sceneDepth: depth, scene, water, halfDepth, ranges: ranges.createView(), mirror: flat.view, surroundings, tilts: tilts!.createView(), written: level(picture, 0) }),
        ranges: Array.from({ length: ranges.mipLevelCount }, (_, i) => ({ x: Math.max(1, first[0] >> i), y: Math.max(1, first[1] >> i),
          group: shrink.bind({ finer: i ? level(ranges, i - 1) : halfDepth, coarser: level(ranges, i) }) })),
      },
      dispose() { flat.dispose(); picture.destroy(); ranges.destroy(); },
    };
  }
  type Targets = ReturnType<typeof targets>;

  return {
    targets, reach: searching ? REACH : Infinity,
    /** At the end of the pass that draws the scene turned over. */
    drawSky: mirror.drawSky,
    /** After the main pass, once there is a depth of half size. */
    find(encoder: GPUCommandEncoder, { search: own, steps }: Targets) {
      if (own) {
        const pass = gpu.computePass(encoder, 'search');
        own.ranges.forEach(({ x, y, group }, i) => {
          pass.setPipeline(i ? nextRange : firstRange);
          pass.setBindGroup(2, group);
          pass.dispatchWorkgroups(Math.ceil(x / 8), Math.ceil(y / 8));
        });
        pass.setPipeline(search);
        pass.setBindGroup(2, own.group);
        pass.setBindGroup(3, lap.group);
        pass.dispatchWorkgroups(Math.ceil(own.size[0] / 8), Math.ceil(own.size[1] / 8));
        pass.end();
      }
      soften.encode(encoder, 'reflections', steps);
    },
    /** First of all in the air pass: before the haze between the road and the eye. */
    lay(pass: GPURenderPassEncoder, { wet }: Targets) {
      pass.setPipeline(over);
      pass.setBindGroup(2, wet);
      pass.draw(3);
    },
    dispose() { tilts?.destroy(); },
  };
}

/** Which way the road leans at each point of its map. */
async function createTilts(gpu: SceneGpu, lap: RoadInputs, width: number, depth: number) {
  const { device } = gpu, output = bindings(device, 2, 'tilts', { written: 'texture_storage_2d<rgba16float, write>' });
  const pipeline = await gpu.compute({ label: 'tilts', module: gpu.module('tilts', output.wgsl, lap.wgsl, tiltsSource), entry: 'tilted', groups: [output.layout, lap.layout] });
  const tilts = device.createTexture({ label: 'tilts', size: [width, depth], format: HDR, usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
  const encoder = device.createCommandEncoder(), pass = gpu.computePass(encoder, 'tilts');
  pass.setPipeline(pipeline);
  pass.setBindGroup(2, output.bind({ written: tilts.createView() }));
  pass.setBindGroup(3, lap.group);
  pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(depth / 8));
  pass.end();
  device.queue.submit([encoder.finish()]);
  return tilts;
}
