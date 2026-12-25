import { carTop, TOP } from '../../effects/carTop';
import { DROPS, DROP_FLOATS, PANES, WetGlass, type Glass } from '../../effects/glass';
import type { Mesh, Models } from '../../mesh';
import { bindings } from '../bindings';
import { HDR } from '../gpu';
import type { FrameView, SceneGpu } from '../layer';
import { perSize } from '../perSize';
import type { RoadInputs } from '../roadInputs';
import { LIGHTING } from '../shaders';
import dropSource from '../wgsl/drop.wgsl?raw';
import lensSource from '../wgsl/lens.wgsl?raw';
import rainSource from '../wgsl/rain.wgsl?raw';
import roadMapSource from '../wgsl/roadMap.wgsl?raw';
import type { EffectsUniform } from './effects';

/** The box the drops fill (m) and how fast those of 1, 1.5, 2 and 3 mm fall (m/s). */
const BOX = [14, 9, 14], FALLS = [4.6, 6, 7.2, 8.4];
const modulo = (v: number, size: number) => (v % size + size) % size;
/** How far all drops have moved against the eye, modulo the box: small numbers for the shader, hours into a race. */
export const fallen = (time: number, eye: ArrayLike<number>, wind: readonly number[]) => ({
  drift: [modulo(wind[0] * time - eye[0], BOX[0]), modulo(wind[1] * time - eye[2], BOX[2])],
  falls: FALLS.map(fall => modulo(-fall * time - eye[1], BOX[1])),
});

/** Marshall and Palmer's sizes: how fast the number of drops falls with their size (per mm), and drops over 1 mm by those of 25 mm in an hour. */
export function rainfall(rain: number) {
  const fineness = 4.1 * Math.max(.05, 30 * rain ** 2.2) ** -.21;
  return { fineness, share: rain && Math.min(1, 16.8 * Math.exp(-fineness) / fineness) };
}

/** What each camera looks through. */
export interface Shower {
  /** 0..1 at the eye: under a roof nothing falls */
  rain: number;
  /** what reaches the glass, spray too, 0..1 */
  soaked: number;
  glass: Glass;
  /** of the car, and of the eye (m/s) */
  speed: number; passing: number;
}
/** Splashes and drips on each of the CARS nearest cars, up to so far away (m). */
const CARS = 4, ON_CAR = 220, DRIPS = 56, WITHIN = 45;
/** Their numbers in `cars`, -1 where there is none. */
export function nearestCars(cars: FrameView['cars'], eye: ArrayLike<number>) {
  const near = cars.map((car, i) => ({ i, away: 'ghost' in car && car.visible && !car.ghost ? Math.hypot(car.x - eye[0], car.z - eye[2]) : Infinity }))
    .filter(({ away }) => away < WITHIN).sort((a, b) => a.away - b.away);
  return Array.from({ length: CARS }, (_, k) => near[k]?.i ?? -1);
}

/** Hot air: metres behind the exhaust, size and strength of each cloud. */
const PLUME = [[.35, .3, 1], [1.05, .45, .65], [2, .62, .35]];
const EXHAUST = { back: 2.45, height: .5 };
const FARTHEST = 55, PLUMES = 24, PLUME_FLOATS = 8;
const RAIN_WGSL = `const BOX = vec3f(${BOX});
const FALLS = array(${FALLS.map(v => `${v}f`)});
const CARS = ${CARS}u;
const TOP_CELLS = vec2f(${TOP.across}, ${TOP.along});
const TOP_SIZE = vec2f(${TOP.width}, ${TOP.length});
const TOP_MIDDLE = f32(${TOP.middle});`;
export const lensSize = ({ width, height }: Pick<FrameView, 'width' | 'height'>): [number, number] => [Math.ceil(width / 2), Math.ceil(height / 2)];

/** The same car for every renderer of a race. */
const seenFromAbove = new WeakMap<Mesh, ReturnType<typeof carTop>>();

/** Rain in the air and where it lands, drops on the lens and the visor, and the shimmer behind exhausts. */
export async function createWeather(gpu: SceneGpu, fx: EffectsUniform, { race }: Models, lap: RoadInputs) {
  const { device, tier } = gpu;
  const storage = (label: string, size: number) => device.createBuffer({ label, size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const car = race?.cars.values().next().value, mesh = car?.mid ?? car?.car, top = mesh ? seenFromAbove.get(mesh) ?? carTop(mesh) : new Float32Array(1);
  if (mesh) seenFromAbove.set(mesh, top);
  const tops = storage('car from above', top.byteLength), glassDrops = storage('drops on the glass', DROPS * DROP_FLOATS * 4);
  device.queue.writeBuffer(tops, 0, top);
  const plumes = device.createBuffer({ label: 'plumes', size: PLUMES * PLUME_FLOATS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const own = bindings(device, 2, 'rain', { fx: 'uniform Fx', tops: 'read array<f32>' });
  const hot = bindings(device, 2, 'lens', { fx: 'uniform Fx', plumes: 'read array<Plume>', drops: 'read array<Drop>' });
  const module = gpu.module('lens', fx.wgsl, gpu.air.wgsl, hot.wgsl, lensSource);
  const add: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one' }, target: GPUColorTargetState = { format: HDR, blend: { color: add, alpha: add } };
  const strip: GPUPrimitiveState = { topology: 'triangle-strip' };
  const rainModule = gpu.module('rain', RAIN_WGSL, fx.wgsl, gpu.lighting.wgsl, own.wgsl, lap.wgsl, LIGHTING, roadMapSource, dropSource, rainSource);
  const [falling, crowns, onCars, drips, shimmer, wetGlass] = await Promise.all([
    ...['raindrop', 'crown', 'onCar', 'drip'].map(vertex => gpu.pipeline('transparent', { label: 'rain', module: rainModule, vertex, fragment: 'wetLine', groups: [own.layout, lap.layout], primitive: strip })),
    gpu.screen({ label: 'hot air', module, vertex: 'shimmer', fragment: 'hotAir', input: gpu.air.layout, groups: [hot.layout], primitive: strip }, target),
    gpu.screen({ label: 'drops on the glass', module, vertex: 'bead', fragment: 'wetGlass', input: gpu.air.layout, groups: [hot.layout], primitive: strip }, target),
  ]);
  const rainGroup = own.bind({ fx: fx.resource, tops: { buffer: tops } });
  const lensGroup = hot.bind({ fx: fx.resource, plumes: { buffer: plumes }, drops: { buffer: glassDrops } });
  const panes: (WetGlass | undefined)[] = [], beads = new Float32Array(DROPS * DROP_FLOATS);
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
    transparent(pass: GPURenderPassEncoder, { floodlit }: FrameView, { rain, passing }: Shower) {
      const { share } = rainfall(rain);
      if (!share) return;
      pass.setBindGroup(2, rainGroup);
      pass.setBindGroup(3, lap.group);
      const onEach = car ? CARS * share : 0;
      // By night three quarters of the drops are at the lamps: 675 at each on high, as many as a photograph of 1/200 s shows there.
      const drops = tier.rainDrops * share * (floodlit ? 2 : 1);
      // An eye that moves fast sees few of the splashes near it.
      const splashes = tier.splashes * share * (1 - .7 * Math.min(1, passing / 50));
      for (const [pipeline, count] of [[crowns, splashes], [onCars, ON_CAR * onEach], [drips, DRIPS * onEach], [falling, drops]] as const) {
        if (count < 1) continue;
        pass.setPipeline(pipeline);
        pass.draw(4, Math.round(count));
      }
    },
    draw(encoder: GPUCommandEncoder, view: FrameView, inputs: GPUBindGroup, eye: ArrayLike<number>, { glass, speed, ...shower }: Shower) {
      const count = tier.heatHaze ? hotAir(view, eye) : 0, soaked = tier.lensDrops ? shower.soaked : 0, { slot, cut, focus, width, height, view: { time } } = view;
      const seed = slot + 4 * ('carId' in focus ? focus.carId : 0), known = panes[slot]?.glass === glass && panes[slot].seed === seed;
      const pane = known ? panes[slot]! : panes[slot] = new WetGlass(glass, seed);
      pane.update({ time, rain: soaked, speed, yaw: focus.yaw, aspect: width / height }, cut || !known);
      const wet = pane.write(beads, time);
      if (!count && !wet && soaked < .01) return;
      device.queue.writeBuffer(plumes, 0, list, 0, count * PLUME_FLOATS);
      device.queue.writeBuffer(glassDrops, 0, beads, 0, wet * DROP_FLOATS);
      const lens = sized.get(view).view, clearValue = [0, 0, PANES[glass].veil * soaked, 0];
      const pass = gpu.screenPass(encoder, { label: 'lens', colorAttachments: [{ view: lens, loadOp: 'clear', storeOp: 'store', clearValue }] });
      pass.setBindGroup(1, inputs);
      pass.setBindGroup(2, lensGroup);
      if (count) { pass.setPipeline(shimmer); pass.draw(4, count); }
      if (wet) { pass.setPipeline(wetGlass); pass.draw(4, wet); }
      pass.end();
      gpu.lens.view = lens;
    },
    dispose() { sized.dispose(); for (const buffer of [plumes, tops, glassDrops]) buffer.destroy(); },
  };
}
