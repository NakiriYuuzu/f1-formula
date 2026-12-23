import { bindings } from '../bindings';
import type { SceneGpu } from '../layer';
import billow from '../wgsl/billow.wgsl?raw';
import billowLight from '../wgsl/billowLight.wgsl?raw';
import noise from '../wgsl/noise.wgsl?raw';

const SIZE = 128, VOLUME = 64, LEVELS = 5;
/** Two billowing clouds and two torn ones, each seen from two sides. */
const SPRITES = 8;
/** Scales the noise that tears the spray to a spread of 1/6 around a half: measured on the texture. */
const TEAR_GAIN = .764;
const CONSTANTS = `const SIZE = ${SIZE}u; const VOLUME = ${VOLUME}.; const TEAR_GAIN = ${TEAR_GAIN};`;

/** The sprites of smoke and spray: two layered pictures of light from the near and the far sides, and the noise that tears spray. Made once, on the GPU. */
export async function createBillows(gpu: SceneGpu) {
  const { device } = gpu;
  const usage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
  const cube = () => device.createTexture({ label: 'billows', dimension: '3d', size: [VOLUME, VOLUME, VOLUME], format: 'rgba8unorm', usage });
  const clouds = cube(), tears = cube();
  const sheet = () => device.createTexture({ label: 'billows', size: [SIZE, SIZE, SPRITES], mipLevelCount: LEVELS, format: 'rgba8unorm', usage });
  const near = sheet(), far = sheet();
  const target = 'texture_storage_2d_array<rgba8unorm, write>', source = 'texture_2d_array<f32>';
  const volume = bindings(device, 2, 'billow volume', { written: 'texture_storage_3d<rgba8unorm, write>' });
  const sheets = bindings(device, 2, 'billow sheets', { clouds: 'texture_3d<f32>', nearSide: target, farSide: target });
  const larger = bindings(device, 3, 'larger billows', { nearSource: source, farSource: source });
  const fill = gpu.module('billow volume', CONSTANTS, volume.wgsl, noise, billow);
  const light = gpu.module('billow sheets', CONSTANTS, sheets.wgsl, larger.wgsl, billowLight);
  const [fillClouds, fillTears, lightSprites, halveSprites] = await Promise.all([
    gpu.compute({ label: 'billows', module: fill, entry: 'fillClouds', groups: [volume.layout] }),
    gpu.compute({ label: 'billows', module: fill, entry: 'fillTears', groups: [volume.layout] }),
    gpu.compute({ label: 'billows', module: light, entry: 'lightSprites', groups: [sheets.layout] }),
    gpu.compute({ label: 'billows', module: light, entry: 'halveSprites', groups: [sheets.layout, larger.layout] }),
  ]);
  const level = (texture: GPUTexture, baseMipLevel: number) => texture.createView({ dimension: '2d-array', baseMipLevel, mipLevelCount: 1 });
  const encoder = device.createCommandEncoder();
  const pass = gpu.computePass(encoder, 'billows');
  for (const [pipeline, texture] of [[fillClouds, clouds], [fillTears, tears]] as const) {
    pass.setPipeline(pipeline);
    pass.setBindGroup(2, volume.bind({ written: texture.createView() }));
    pass.dispatchWorkgroups(VOLUME / 4, VOLUME / 4, VOLUME / 4);
  }
  for (let i = 0; i < LEVELS; i++) {
    pass.setPipeline(i ? halveSprites : lightSprites);
    pass.setBindGroup(2, sheets.bind({ clouds: clouds.createView(), nearSide: level(near, i), farSide: level(far, i) }));
    if (i) pass.setBindGroup(3, larger.bind({ nearSource: level(near, i - 1), farSource: level(far, i - 1) }));
    pass.dispatchWorkgroups((SIZE >> i) / 8, (SIZE >> i) / 8, SPRITES);
  }
  pass.end();
  device.queue.submit([encoder.finish()]);
  clouds.destroy();
  return { near, far, tears, dispose() { near.destroy(); far.destroy(); tears.destroy(); } };
}
