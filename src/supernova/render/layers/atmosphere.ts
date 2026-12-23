import type { Biome } from '../../../core/types';
import type { Sky } from '../../daylight';
import { bindings } from '../bindings';
import { HDR } from '../gpu';
import type { LayerFactory } from '../layer';
import { perSize } from '../perSize';
import { AIR } from '../shaders';
import { SKY, SKYLIGHT_BYTES, SURROUNDINGS_MIPS } from '../skylight';
import { uniformStruct } from '../uniform';
import aroundSource from '../wgsl/around.wgsl?raw';
import atmosphereSource from '../wgsl/atmosphere.wgsl?raw';
import daylight from '../wgsl/daylight.wgsl?raw';
import domeSource from '../wgsl/dome.wgsl?raw';
import heavens from '../wgsl/heavens.wgsl?raw';
import medium from '../wgsl/medium.wgsl?raw';
import scattering from '../wgsl/scattering.wgsl?raw';
import throughSource from '../wgsl/through.wgsl?raw';
import { createClouds } from './clouds';

/** The air over the circuit at one moment, for wgsl/medium.wgsl and what follows it. Kilometres. See Sky in daylight.ts. */
const AIR_AT = uniformStruct('Air', {
  sun: 'vec3f', solar: 'f32',
  moon: 'vec3f', lunar: 'f32',
  light: 'vec3f', night: 'f32',
  glow: 'vec3f', deck: 'f32',
  haze: 'vec3f', mist: 'f32', // scattering per kilometre at the ground
  ground: 'vec3f', altitude: 'f32', // mean colour of the land
  overcast: 'f32',
  // Everything above goes into the tables, what follows only moves the clouds.
  turnover: 'f32', blown: 'vec4f', // share of the second panorama; how far the wind has carried each since it was painted
});
/** Land seen from afar. */
const GROUND: Record<Biome, [number, number, number]> = {
  temperate: [.085, .1, .045], autumn: [.12, .09, .045], tropical: [.06, .09, .04], coastal: [.13, .13, .09], desert: [.36, .28, .19], city: [.15, .15, .14],
};
/** Sizes of the tables, as in wgsl/medium.wgsl. */
const THROUGH = [256, 64], AROUND = [32, 32], SKY_VIEW = [192, 128], HAZE = [48, 64, 32];
/** Glow of the floodlights and the distance it is for. */
const GLOW = 'rg16float';
/** Frames between two reflections of clouds that are changing. */
const DOME_PAUSE = 6;

/** Sky, clouds, haze and the light they give: one model of the air, so that all of them agree at every hour and in all weather. */
export const atmosphere: LayerFactory = async (gpu, { models }) => {
  const { device } = gpu;
  const usage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
  const table = (label: string, size: number[]) => device.createTexture({ label, size, dimension: size[2] ? '3d' : '2d', format: HDR, usage });
  const through = table('air through', THROUGH), around = table('air around', AROUND), sky = table('sky view', SKY_VIEW), haze = table('haze', HAZE);
  const uniform = device.createBuffer({ label: 'air', size: AIR_AT.floats * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const gathered = device.createBuffer({ label: 'skylight', size: SKYLIGHT_BYTES, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });

  const output = 'texture_storage_2d<rgba16float, write>';
  const air = bindings(device, 2, 'air at', { a: 'uniform Air' });
  const lit = bindings(device, 2, 'lit air', { a: 'uniform Air', through: 'texture_2d<f32>', around: 'texture_2d<f32>' });
  const first = bindings(device, 2, 'air through', { a: 'uniform Air', through: 'texture_2d<f32>' });
  const target = bindings(device, 3, 'air table', { written: output });
  const skyTarget = bindings(device, 3, 'sky table', { skyTarget: output });
  const hazeTarget = bindings(device, 3, 'haze table', { hazeTarget: 'texture_storage_3d<rgba16float, write>' });
  const seen = bindings(device, 2, 'atmosphere', { a: 'uniform Air', through: 'texture_2d<f32>', skyView: 'texture_2d<f32>', haze: 'texture_3d<f32>',
    cloudsA: 'texture_2d<f32>', cloudsB: 'texture_2d<f32>' });
  const glowing = bindings(device, 3, 'lamp glow', { glowing: 'texture_2d<f32>' });
  const collect = bindings(device, 3, 'skylight', { gathered: 'read_write Skylight' });
  const paintInto = bindings(device, 3, 'dome', { gathered: 'read_write Skylight', written: output });
  const blurInto = bindings(device, 3, 'dome', { gathered: 'read_write Skylight', written: output, dome: 'texture_2d<f32>' });

  const airGroup = air.bind({ a: { buffer: uniform } });
  const clouds = await createClouds(gpu, { layout: air.layout, wgsl: AIR_AT.wgsl + air.wgsl, group: airGroup });
  const base = [AIR_AT.wgsl, medium];
  const throughModule = gpu.module('air through', ...base, air.wgsl, target.wgsl, throughSource);
  const aroundModule = gpu.module('air around', ...base, first.wgsl, target.wgsl, daylight, aroundSource);
  const tables = gpu.module('sky tables', ...base, lit.wgsl, skyTarget.wgsl, hazeTarget.wgsl, daylight, scattering);
  const domeModule = gpu.module('dome', ...base, seen.wgsl, blurInto.wgsl, daylight, heavens, domeSource);
  const module = gpu.module('atmosphere', gpu.air.wgsl, ...base, seen.wgsl, glowing.wgsl, AIR, daylight, heavens, atmosphereSource);
  const compute = (module: GPUShaderModule, entry: string, ...groups: GPUBindGroupLayout[]) => gpu.compute({ label: entry, module, entry, groups });
  const [throughAir, aroundAir, skyTable, hazeTable, gather, paintDome, blurDome, projectDome, firmament, clearAir, lampGlow] = await Promise.all([
    compute(throughModule, 'throughAir', air.layout, target.layout),
    compute(aroundModule, 'aroundAir', first.layout, target.layout),
    compute(tables, 'skyTable', lit.layout, skyTarget.layout),
    compute(tables, 'hazeTable', lit.layout, hazeTarget.layout),
    compute(domeModule, 'gather', seen.layout, collect.layout),
    compute(domeModule, 'paintDome', seen.layout, paintInto.layout),
    compute(domeModule, 'blurDome', seen.layout, blurInto.layout),
    compute(domeModule, 'projectDome', seen.layout, blurInto.layout),
    gpu.pipeline('sky', { label: 'sky', module, vertex: 'fullscreen', fragment: 'firmament', groups: [seen.layout] }),
    gpu.pipeline('air', { label: 'haze', module, vertex: 'fullscreen', fragment: 'clearAir', groups: [seen.layout, glowing.layout] }),
    gpu.screen({ label: 'lamp glow', module, vertex: 'fullscreen', fragment: 'lampGlow', input: gpu.air.layout, groups: [seen.layout] }, { format: GLOW }),
  ]);

  const a = { buffer: uniform }, throughView = through.createView();
  const litGroup = lit.bind({ a, through: throughView, around: around.createView() });
  const seenGroup = seen.bind({ a, through: throughView, skyView: sky.createView(), haze: haze.createView(), cloudsA: clouds.views[0], cloudsB: clouds.views[1] });
  const level = (baseMipLevel: number) => gpu.surroundings.createView({ dimension: '2d', baseArrayLayer: SKY, arrayLayerCount: 1, baseMipLevel, mipLevelCount: 1 });
  const { width: domeSize } = gpu.surroundings;
  const steps: [GPUComputePipeline, GPUBindGroup, GPUBindGroup, ...number[]][] = [
    [throughAir, airGroup, target.bind({ written: throughView }), ...THROUGH],
    [aroundAir, first.bind({ a, through: throughView }), target.bind({ written: around.createView() }), ...AROUND],
    [skyTable, litGroup, skyTarget.bind({ skyTarget: sky.createView() }), ...SKY_VIEW],
    [hazeTable, litGroup, hazeTarget.bind({ hazeTarget: haze.createView() }), HAZE[0], HAZE[1]],
    [gather, seenGroup, collect.bind({ gathered: { buffer: gathered } }), 1, 1],
  ];
  const domeSteps: typeof steps = [[paintDome, seenGroup, paintInto.bind({ gathered: { buffer: gathered }, written: level(0) }), domeSize, domeSize]];
  for (let i = 1; i < SURROUNDINGS_MIPS; i++) {
    domeSteps.push([blurDome, seenGroup, blurInto.bind({ gathered: { buffer: gathered }, written: level(i), dome: level(0) }), domeSize >> i, domeSize >> i]);
  }
  domeSteps.push([projectDome, seenGroup, blurInto.bind({ gathered: { buffer: gathered }, written: level(SURROUNDINGS_MIPS - 1), dome: level(2) }), 1, 1]);

  const glows = perSize((width, height) => {
    const texture = device.createTexture({ label: 'lamp glow', format: GLOW, size: [Math.max(1, width >> 1), Math.max(1, height >> 1)],
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING }), view = texture.createView();
    return { view, group: glowing.bind({ glowing: view }), dispose() { texture.destroy(); } };
  });

  const values = new Float32Array(AIR_AT.floats);
  const tabled = new Float32Array(AIR_AT.offsets.turnover);
  const ground = GROUND[models.layout?.def.biome ?? 'temperate'];
  let ready = false, sinceDome = 0, glow: ReturnType<typeof glows.get>;
  function describe({ sun, moon, light, night, solar, lunar, glow, deck, overcast, altitude, haze, mist }: Sky) {
    // Fine haze scatters blue more than red, rain and the wet haze under a closed deck all colours alike.
    const blue = 1 - .8 * overcast;
    AIR_AT.set(values, { sun, solar, moon, lunar, light, night, glow, deck, haze: [.79 ** blue * haze, haze, 1.29 ** blue * haze], mist, ground, altitude: altitude / 1000, overcast });
  }
  return {
    before(encoder, current) {
      const { first, view, seek, sky: now } = current;
      glow = glows.get(current);
      if (!first) return;
      describe(now);
      const { fresh, turnover, blown } = clouds.update(encoder, now, view.time, view.dt, seek);
      AIR_AT.set(values, { turnover, blown });
      device.queue.writeBuffer(uniform, 0, values);
      const moved = (limit: number) => tabled.some((old, i) => Math.abs(old - values[i]) > limit * (Math.abs(old) + Math.abs(values[i]) + .1));
      sinceDome++;
      // Drifting light can wait a few frames, a cut cannot.
      const changed = !ready || moved(.03) || (sinceDome >= DOME_PAUSE && moved(.0005));
      const cloudsMoved = fresh || (turnover % 1 > 0 && sinceDome >= DOME_PAUSE);
      if (!changed && !cloudsMoved) return;
      ready = true;
      sinceDome = 0;
      tabled.set(values.subarray(0, tabled.length));
      const pass = gpu.computePass(encoder, 'atmosphere');
      for (const [pipeline, inputs, outputs, x, y] of changed ? [...steps, ...domeSteps] : domeSteps) {
        pass.setPipeline(pipeline);
        pass.setBindGroup(2, inputs);
        pass.setBindGroup(3, outputs);
        const group = pipeline === gather || pipeline === projectDome ? 1 : 8;
        pass.dispatchWorkgroups(Math.ceil(x / group), Math.ceil(y / group));
      }
      pass.end();
      encoder.copyBufferToBuffer(gathered, 0, gpu.skylight, 0, SKYLIGHT_BYTES);
    },
    after(encoder, view, _depth, inputs) {
      if (!view.floodlit) return;
      const pass = gpu.screenPass(encoder, { label: 'lamp glow', colorAttachments: [{ view: glow.view, loadOp: 'clear', storeOp: 'store' }] });
      pass.setPipeline(lampGlow);
      pass.setBindGroup(1, inputs);
      pass.setBindGroup(2, seenGroup);
      pass.draw(3);
      pass.end();
    },
    draw: {
      sky(pass) { pass.setPipeline(firmament); pass.setBindGroup(2, seenGroup); pass.draw(3); },
      air(pass) { pass.setPipeline(clearAir); pass.setBindGroup(2, seenGroup); pass.setBindGroup(3, glow.group); pass.draw(3); },
    },
    dispose() {
      clouds.dispose();
      glows.dispose();
      for (const resource of [through, around, sky, haze, uniform, gathered]) resource.destroy();
    },
  };
};
