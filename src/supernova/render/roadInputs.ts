import { DataUtils } from 'three';
import { bindings } from './bindings';
import type { SceneGpu } from './layer';
import { ROAD_MAP_WGSL, type RoadMap } from './roadMap';
import gritSource from './wgsl/grit.wgsl?raw';

/** Group 3 of everything that lies on the road or mirrors it: the lap seen from above, and asphalt by the millimetre. */
export async function createRoadInputs(gpu: SceneGpu, map: RoadMap) {
  const { device, tier } = gpu, { width, depth } = map;
  const inputs = bindings(device, 3, 'road', {
    roadMap: 'uniform RoadMap', roadHeight: 'unfilterable texture_2d<f32>', roadEdge: 'texture_2d<f32>', gritty: 'texture_2d<f32>',
  });
  const place = device.createBuffer({ label: 'road map', size: map.place.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(place, 0, map.place);
  const seen = (format: GPUTextureFormat, data: Float32Array<ArrayBuffer> | Uint16Array<ArrayBuffer>) => {
    const texture = device.createTexture({ label: 'road map', size: [width, depth], format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    device.queue.writeTexture({ texture }, data, { bytesPerRow: width * data.BYTES_PER_ELEMENT }, [width, depth]);
    return texture;
  };
  const height = seen('r32float', map.height), edge = seen('r16float', Uint16Array.from(map.edge, DataUtils.toHalfFloat));

  const size = tier.fineSurfaces ? 1024 : 512, levels = Math.log2(size) + 1;
  const grit = device.createTexture({ label: 'grit', size: [size, size], format: 'rgba8unorm', mipLevelCount: levels,
    usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
  const making = bindings(device, 2, 'grit', { source: 'texture_2d<f32>', written: 'texture_storage_2d<rgba8unorm, write>' });
  const module = gpu.module('grit', making.wgsl, gritSource);
  const [first, halve] = await Promise.all(['gravelled', 'halved'].map(entry => gpu.compute({ label: 'grit', module, entry, groups: [making.layout] })));
  const level = (baseMipLevel: number) => grit.createView({ baseMipLevel, mipLevelCount: 1 });
  const encoder = device.createCommandEncoder(), pass = gpu.computePass(encoder, 'grit');
  for (let i = 0; i < levels; i++) {
    pass.setPipeline(i ? halve : first);
    // The first level reads nothing: any other level stands in.
    pass.setBindGroup(2, making.bind({ source: level(i ? i - 1 : 1), written: level(i) }));
    pass.dispatchWorkgroups(Math.ceil((size >> i) / 8), Math.ceil((size >> i) / 8));
  }
  pass.end();
  device.queue.submit([encoder.finish()]);
  return {
    layout: inputs.layout, wgsl: `${ROAD_MAP_WGSL}\n${inputs.wgsl}`,
    group: inputs.bind({ roadMap: { buffer: place }, roadHeight: height.createView(), roadEdge: edge.createView(), gritty: grit.createView() }),
    dispose() { for (const resource of [place, height, edge, grit]) resource.destroy(); },
  };
}
