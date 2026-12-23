import { bindings } from './bindings';
import { imageTexture, uploadImage } from './images';
import type { SceneGpu } from './layer';
import { lapMap } from './lapMap';
import { ROAD_MAP_WGSL, type RoadMap } from './roadMap';
import { uniformStruct } from './uniform';
import paveSource from './wgsl/pave.wgsl?raw';

/**
 * The scans of tools/supernova/road-scans.py, one layer each: edge of the tile (m), how high and deep it is (mm), the steepest slope
 * the layer keeps, and the variance of its slopes, both as that script prints them.
 */
const SCANS = {
  worn: { metres: 1, reach: 1.6, lean: .6, varies: .0115 },
  laid: { metres: 1, reach: 1, lean: .35, varies: .0029 },
  gravel: { metres: 1, reach: 8, lean: 2.4, varies: .262 },
  concrete: { metres: .703, reach: .6, lean: .2, varies: .0006 },
};
/** Metres across and along the lap that one tile of tyre tracks covers. */
const LANE = [8, 96];
/** Of the scan in hand: as above, and the edge of its texels (mm). */
const CUT = uniformStruct('Cut', { reach: 'f32', texel: 'f32', lean: 'f32' });
const constants = `struct Scan { layer: i32, metres: f32, lean: f32, varies: f32 }
${Object.entries(SCANS).map(([name, { metres, lean, varies }], i) => `const SCAN_${name.toUpperCase()} = Scan(${i}, ${metres}, ${lean}, ${varies});`).join('\n')}
const WIDE = ${Object.keys(SCANS).length};
const LANE = vec2f(${LANE});`;

/** Group 3 of everything that lies on the road or that it mirrors: the lap seen from above and unrolled, and what it is made of. */
export async function createRoadInputs(gpu: SceneGpu, map: RoadMap) {
  const { device, tier } = gpu, { width, depth } = map;
  const inputs = bindings(device, 3, 'road', {
    roadMap: 'uniform RoadMap', roads: 'unfilterable texture_2d<f32>', unrolled: 'texture_2d<f32>', gritty: 'texture_2d_array<f32>',
  });
  const place = device.createBuffer({ label: 'road map', size: map.place.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(place, 0, map.place);
  const roads = device.createTexture({ label: 'road map', size: [width, depth], format: 'rgba32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  device.queue.writeTexture({ texture: roads }, map.roads, { bytesPerRow: width * 16 }, [width, depth]);

  const lap = map.layout ? lapMap(map.layout) : { width: 1, height: 1, data: new Uint8Array(4) }, lapLevels = Math.log2(lap.width) + 1;
  const written = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
  const unrolled = device.createTexture({ label: 'unrolled lap', size: [lap.width, lap.height], format: 'rgba8unorm', mipLevelCount: lapLevels, usage: written | GPUTextureUsage.COPY_DST });
  device.queue.writeTexture({ texture: unrolled }, lap.data, { bytesPerRow: 4 * lap.width }, [lap.width, lap.height]);

  const names = Object.keys(SCANS) as (keyof typeof SCANS)[], size = tier.fineSurfaces ? 1024 : 512, levels = Math.log2(size) + 1;
  const grit = device.createTexture({ label: 'grit', size: [size, size, names.length + 1], format: 'rgba8unorm', mipLevelCount: levels, usage: written });
  const making = bindings(device, 2, 'pave', { cut: 'uniform Cut', source: 'texture_2d<f32>', written: 'texture_storage_2d<rgba8unorm, write>' });
  const pictures = [...names.map(() => imageTexture(device, 1024, 1, 2048, 'rgba8unorm')), imageTexture(device, 1024, 1)];
  const module = gpu.module('pave', CUT.wgsl, making.wgsl, `${constants}\nconst AERIAL_MEAN = .1265;`, paveSource);
  const [[unpack, widen, halve]] = await Promise.all([
    Promise.all(['unpacked', 'widened', 'halved'].map(entry => gpu.compute({ label: 'pave', module, entry, groups: [making.layout] }))),
    ...pictures.map((texture, i) => uploadImage(device, texture, names[i] ? `road/${names[i]}.jpg` : 'asphalt.jpg')),
  ]);
  const cuts = pictures.map((_, i) => {
    const data = new Float32Array(CUT.floats), buffer = device.createBuffer({ label: 'pave', size: data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    // The picture from the air needs none of it.
    const { metres, reach, lean } = SCANS[names[i] ?? 'worn'];
    CUT.set(data, { reach, texel: metres * 1000 / 1024, lean });
    device.queue.writeBuffer(buffer, 0, data);
    return buffer;
  });
  const encoder = device.createCommandEncoder(), pass = gpu.computePass(encoder, 'pave');
  const run = (pipeline: GPUComputePipeline, cut: GPUBuffer, source: GPUTextureView, to: GPUTextureView, width: number, height: number) => {
    pass.setPipeline(pipeline);
    pass.setBindGroup(2, making.bind({ cut: { buffer: cut }, source, written: to }));
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
  };
  const level = (texture: GPUTexture, baseMipLevel: number, baseArrayLayer = 0) =>
    texture.createView({ dimension: '2d', baseMipLevel, mipLevelCount: 1, baseArrayLayer, arrayLayerCount: 1 });
  pictures.forEach((picture, layer) => {
    run(names[layer] ? unpack : widen, cuts[layer], picture.createView(), level(grit, 0, layer), size, size);
    for (let i = 1; i < levels; i++) run(halve, cuts[layer], level(grit, i - 1, layer), level(grit, i, layer), size >> i, size >> i);
  });
  for (let i = 1; i < lapLevels; i++) run(halve, cuts[0], level(unrolled, i - 1), level(unrolled, i), lap.width >> i, lap.height >> i);
  pass.end();
  device.queue.submit([encoder.finish()]);
  for (const resource of [...pictures, ...cuts]) resource.destroy();
  return {
    layout: inputs.layout, wgsl: `${ROAD_MAP_WGSL}\n${constants}\n${inputs.wgsl}`,
    group: inputs.bind({ roadMap: { buffer: place }, roads: roads.createView(), unrolled: unrolled.createView(), gritty: grit.createView() }),
    dispose() { for (const resource of [place, roads, unrolled, grit]) resource.destroy(); },
  };
}
export type RoadInputs = Awaited<ReturnType<typeof createRoadInputs>>;