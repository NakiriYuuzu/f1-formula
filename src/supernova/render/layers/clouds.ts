import type { Sky } from '../../daylight';
import { bindings } from '../bindings';
import type { SceneGpu } from '../layer';
import cloudSource from '../wgsl/clouds.wgsl?raw';
import medium from '../wgsl/medium.wgsl?raw';
import noiseSource from '../wgsl/noise.wgsl?raw';
import { uniformStruct } from '../uniform';

/** How the wind moves the clouds, east and south (km/s). */
const WIND = [.0055, .0034] as const;
/** Frames a new panorama is spread over, so that none of them takes long, and the seconds it is blended in for. */
const STRIPS = 128, BLEND = 2.5;
/** A panorama is stale after this many seconds of wind, this turn of the light (cosine) or this change of cover. */
const STALE = { seconds: 150, turn: Math.cos(1.5 * Math.PI / 180), cover: .04 };
/** Changes this large are not weather but another scene: paint it in one go. */
const CUT = { seconds: 1, turn: Math.cos(8 * Math.PI / 180), cover: .2 };

const BRUSH = uniformStruct('Brush', { light: 'vec3f', cover: 'f32', blown: 'vec2f', overcast: 'f32', column: 'f32' });
type Painted = Pick<Sky, 'light' | 'cover' | 'overcast'> & { time: number };

/** Two panoramas of the clouds around the circuit: one is shown while the other is painted. */
export async function createClouds(gpu: SceneGpu, air: { layout: GPUBindGroupLayout; wgsl: string; group: GPUBindGroup }) {
  const { device, tier } = gpu;
  const volume = (size: number) => device.createTexture({ label: 'cloud noise', dimension: '3d', size: [size, size, size], format: 'rgba8unorm',
    usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
  const shape = volume(128), detail = volume(64);
  const width = tier.cloudWidth, height = width * 3 / 16;
  const maps = [0, 1].map(() => device.createTexture({ label: 'clouds', size: [width, height], format: 'rgba8unorm',
    usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING }));
  const brush = device.createBuffer({ label: 'cloud brush', size: BRUSH.floats * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

  const filled = bindings(device, 2, 'noise target', { written: 'texture_storage_3d<rgba8unorm, write>' });
  const palette = bindings(device, 3, 'cloud palette', { b: 'uniform Brush', shape: 'texture_3d<f32>', detail: 'texture_3d<f32>', wrap: 'sampler',
    written: 'texture_storage_2d<rgba8unorm, write>' });
  const noise = gpu.module('cloud noise', filled.wgsl, noiseSource);
  const painter = gpu.module('clouds', BRUSH.wgsl, air.wgsl, palette.wgsl, medium, cloudSource);
  const [shapeNoise, detailNoise, paint] = await Promise.all([
    gpu.compute({ label: 'cloud noise', module: noise, entry: 'shapeNoise', groups: [filled.layout] }),
    gpu.compute({ label: 'cloud noise', module: noise, entry: 'detailNoise', groups: [filled.layout] }),
    gpu.compute({ label: 'clouds', module: painter, entry: 'paintClouds', groups: [air.layout, palette.layout] }),
  ]);
  const encoder = device.createCommandEncoder();
  const making = gpu.computePass(encoder, 'cloud noise');
  for (const [pipeline, texture] of [[shapeNoise, shape], [detailNoise, detail]] as const) {
    making.setPipeline(pipeline);
    making.setBindGroup(2, filled.bind({ written: texture.createView() }));
    making.dispatchWorkgroups(texture.width / 4, texture.width / 4, texture.width / 4);
  }
  making.end();
  device.queue.submit([encoder.finish()]);

  const wrap = device.createSampler({ addressModeU: 'repeat', addressModeV: 'repeat', addressModeW: 'repeat', magFilter: 'linear', minFilter: 'linear' });
  const palettes = maps.map(map => palette.bind({ b: { buffer: brush }, shape: shape.createView(), detail: detail.createView(), wrap, written: map.createView() }));
  const painted: Painted[] = [];
  const data = new Float32Array(BRUSH.floats);
  let shown = 0, strip = -1, blend = 0, lastTime = 0;

  function stroke(encoder: GPUCommandEncoder, map: number, first: number, columns: number) {
    const { light, cover, overcast, time } = painted[map];
    BRUSH.set(data, { light, cover, overcast, blown: [-WIND[0] * time, -WIND[1] * time], column: first });
    device.queue.writeBuffer(brush, 0, data);
    const pass = gpu.computePass(encoder, 'clouds');
    pass.setPipeline(paint);
    pass.setBindGroup(2, air.group);
    pass.setBindGroup(3, palettes[map]);
    pass.dispatchWorkgroups(Math.ceil(columns / 8), Math.ceil(height / 8));
    pass.end();
  }
  return {
    views: maps.map(map => map.createView()) as [GPUTextureView, GPUTextureView],
    /**
     * Call once per frame. `turnover` is the share of the second panorama, `blown` how far the wind has carried both since
     * they were painted (km), `fresh` whether the one on show is a new one.
     */
    update(encoder: GPUCommandEncoder, sky: Sky, time: number, dt: number) {
      const other = 1 - shown, old = painted[shown];
      let fresh = false;
      const scene: Painted = { light: sky.light, cover: sky.cover, overcast: sky.overcast, time };
      const beyond = (limit: typeof STALE) => !old || Math.abs(sky.cover - old.cover) > limit.cover
        || sky.light[0] * old.light[0] + sky.light[1] * old.light[1] + sky.light[2] * old.light[2] < limit.turn;
      if (beyond(CUT) || Math.abs(time - lastTime) > CUT.seconds) {
        painted[shown] = scene;
        strip = -1;
        blend = 0;
        fresh = true;
        stroke(encoder, shown, 0, width);
      } else if (strip < 0 && !blend && (beyond(STALE) || time - old.time > STALE.seconds)) {
        painted[other] = scene;
        strip = 0;
      }
      lastTime = time;
      if (strip >= 0) {
        stroke(encoder, other, strip * width / STRIPS, width / STRIPS);
        if (++strip === STRIPS) { strip = -1; blend = 1e-6; }
      } else if (blend) {
        blend += dt / BLEND;
        if (blend >= 1) { shown = other; blend = 0; fresh = true; }
      }
      const share = shown ? 1 - blend : blend;
      const age = (map: number) => time - (painted[map] ?? painted[shown]).time;
      return { fresh, turnover: share, blown: [age(0) * WIND[0], age(0) * WIND[1], age(1) * WIND[0], age(1) * WIND[1]] };
    },
    dispose() { for (const resource of [shape, detail, ...maps, brush]) resource.destroy(); },
  };
}
