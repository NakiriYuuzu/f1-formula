import { bindings } from '../bindings';
import { HDR } from '../gpu';
import type { FrameView, SceneGpu } from '../layer';
import { perSize } from '../perSize';
import { LIGHTING } from '../shaders';
import dropSource from '../wgsl/drop.wgsl?raw';
import lensSource from '../wgsl/lens.wgsl?raw';
import rainSource from '../wgsl/rain.wgsl?raw';
import type { EffectsUniform } from './effects';

/** The box the drops fill, how fast they fall (m, m/s): as in wgsl/rain.wgsl. */
const BOX = [18, 10, 18], FALL = 8.6;
/** How far all drops have moved against the eye, modulo the box: small numbers for the shader, hours into a race. */
export const fallen = (time: number, eye: ArrayLike<number>, wind: readonly number[]) =>
  [wind[0], -FALL, wind[1]].map((v, i) => ((v * time - eye[i]) % BOX[i] + BOX[i]) % BOX[i]);

/** Hot air: metres behind the exhaust, size and strength of each cloud. */
const PLUME = [[.35, .3, 1], [1.05, .45, .65], [2, .62, .35]];
const EXHAUST = { back: 2.45, height: .5 };
const FARTHEST = 55, PLUMES = 24, PLUME_FLOATS = 8;
export const lensSize = ({ width, height }: Pick<FrameView, 'width' | 'height'>): [number, number] => [Math.ceil(width / 2), Math.ceil(height / 2)];

/** Rain in the air, drops on the lens and the visor, and the shimmer behind exhausts. */
export async function createWeather(gpu: SceneGpu, fx: EffectsUniform) {
  const { device, tier } = gpu;
  const plumes = device.createBuffer({ label: 'plumes', size: PLUMES * PLUME_FLOATS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const own = bindings(device, 2, 'rain', { fx: 'uniform Fx' });
  const hot = bindings(device, 2, 'lens', { fx: 'uniform Fx', plumes: 'read array<Plume>' });
  const module = gpu.module('lens', fx.wgsl, gpu.air.wgsl, hot.wgsl, lensSource);
  const add: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one' }, target: GPUColorTargetState = { format: HDR, blend: { color: add, alpha: add } };
  const [falling, shimmer, wetLens] = await Promise.all([
    gpu.pipeline('transparent', { label: 'rain', module: gpu.module('rain', fx.wgsl, gpu.lighting.wgsl, own.wgsl, LIGHTING, dropSource, rainSource),
      vertex: 'raindrop', fragment: 'wetLine', groups: [own.layout], primitive: { topology: 'triangle-strip' } }),
    gpu.screen({ label: 'hot air', module, vertex: 'shimmer', fragment: 'hotAir', input: gpu.air.layout, groups: [hot.layout], primitive: { topology: 'triangle-strip' } }, target),
    gpu.screen({ label: 'wet lens', module, vertex: 'fullscreen', fragment: 'wetLens', input: gpu.air.layout, groups: [hot.layout] }, target),
  ]);
  const rainGroup = own.bind({ fx: fx.resource }), lensGroup = hot.bind({ fx: fx.resource, plumes: { buffer: plumes } });
  const sized = perSize((width, height) => {
    const texture = device.createTexture({ label: 'lens', size: lensSize({ width, height }), format: HDR, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    return { view: texture.createView(), dispose() { texture.destroy(); } };
  });
  const list = new Float32Array(PLUMES * PLUME_FLOATS);

  function hotAir({ cars }: FrameView, eye: ArrayLike<number>) {
    let count = 0;
    const away = (car: { x: number; z: number }) => Math.hypot(car.x - eye[0], car.z - eye[2]);
    for (const car of cars) {
      if (!('throttle' in car) || !car.visible || car.ghost || away(car) > FARTHEST || count + PLUME.length > PLUMES) continue;
      const sin = Math.sin(car.yaw), cos = Math.cos(car.yaw), power = (.4 + .6 * car.throttle) * (1 - .5 * Math.min(1, car.speed / 80));
      for (const [behind, radius, strength] of PLUME) {
        const back = EXHAUST.back + behind;
        list.set([car.x - back * sin, car.y + EXHAUST.height + .12 * behind, car.z - back * cos, radius, power * strength * (1 - away(car) / FARTHEST), car.carId % 17 + behind], count++ * PLUME_FLOATS);
      }
    }
    return count;
  }
  return {
    transparent(pass: GPURenderPassEncoder, rain: number) {
      const drops = Math.round(tier.rainDrops * Math.min(1, 1.3 * rain));
      if (!drops) return;
      pass.setPipeline(falling);
      pass.setBindGroup(2, rainGroup);
      pass.draw(4, drops);
    },
    /** `soaked`: how wet the lens is, 0..1. */
    draw(encoder: GPUCommandEncoder, view: FrameView, inputs: GPUBindGroup, eye: ArrayLike<number>, soaked: number) {
      const count = tier.heatHaze ? hotAir(view, eye) : 0, wet = tier.lensDrops && soaked >= .01;
      if (!count && !wet) return;
      device.queue.writeBuffer(plumes, 0, list, 0, count * PLUME_FLOATS);
      const lens = sized.get(view).view;
      const pass = gpu.screenPass(encoder, { label: 'lens', colorAttachments: [{ view: lens, loadOp: 'clear', storeOp: 'store' }] });
      pass.setBindGroup(1, inputs);
      pass.setBindGroup(2, lensGroup);
      if (count) { pass.setPipeline(shimmer); pass.draw(4, count); }
      if (wet) { pass.setPipeline(wetLens); pass.draw(3); }
      pass.end();
      gpu.lens.view = lens;
    },
    dispose() { sized.dispose(); plumes.destroy(); },
  };
}
