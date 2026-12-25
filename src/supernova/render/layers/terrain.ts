import { CANOPY_FROM } from '../../circuit/ground';
import { climateOf, LEVELS, PATCH, RING, ROADS, TINT, type Picture } from '../../circuit/landMaps';
import { SHORE_REACH } from '../../circuit/water';
import { STREET_LIGHT } from '../../city/streets';
import type { Models } from '../../mesh';
import { bindings } from '../bindings';
import { uploadImage } from '../images';
import { setFrame } from '../frame';
import type { FrameView, LayerFactory, Sees } from '../layer';
import { GROUND_TILES, LIGHTING } from '../shaders';
import { shared } from '../shared';
import { uniformStruct } from '../uniform';
import heightsSource from '../wgsl/heights.wgsl?raw';
import hillsSource from '../wgsl/hills.wgsl?raw';
import roadMap from '../wgsl/roadMap.wgsl?raw';
import terrainSource from '../wgsl/terrain.wgsl?raw';

const LAND = uniformStruct('Land', {
  levels: `array<vec4f, ${LEVELS}>`, // first node of the level's map, node spacing (m), distance at which the next level takes over (m)
  origin: 'vec4f', // north-west corner of the horizon, share of a range after which nodes slide to the next level
  heights: 'vec4f', // base and step of the near land, then of the horizon
  beside: 'vec4f', // first texel of the maps beside the lap, texels to coordinates
  rings: 'array<vec4f, 2>', // the same for the two rings
  roads: 'vec4f', // coordinates of the near ring to those of the map of roads
  colours: 'array<vec4f, 9>', // of the kinds of land in the order of LAND, then of the verge
  tiles: 'vec4f', // of the climate, then 1 where grass covers embankments between buildings
  streets: 'vec4f', // direction of most of them
});
const SWEEP = uniformStruct('Sweep', { sun: 'vec2f', row: 'f32', size: 'f32' });
/** The shade of the hills is renewed when the sun has moved this far around (radians), over this many frames. */
const DRIFT = .006, SLICES = 32;
/** Pieces of ground one stage of one view may draw. */
const MOST = 3000;

/** The maps of the land around a circuit. */
const createMaps = shared((device: GPUDevice, { land }: Models) => {
  const { maps } = land!, { heights } = maps, held: GPUTexture[] = [];
  const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST;
  const texture = (label: string, format: GPUTextureFormat, [width, height, layers]: number[], mipLevelCount: number, bytes: number, at: (mipLevel: number, layer: number) => ArrayBufferView<ArrayBuffer>) => {
    const made = device.createTexture({ label, size: [width, height, layers], format, mipLevelCount, usage });
    held.push(made);
    for (let mipLevel = 0; mipLevel < mipLevelCount; mipLevel++) for (let layer = 0; layer < layers; layer++) {
      device.queue.writeTexture({ texture: made, mipLevel, origin: [0, 0, layer] }, at(mipLevel, layer), { bytesPerRow: (width >> mipLevel) * bytes }, [width >> mipLevel, height >> mipLevel]);
    }
    return made;
  };
  const pictures = (label: string, list: Picture[], format: GPUTextureFormat = 'rgba8unorm', bytes = 4) =>
    texture(label, format, [list[0].width, list[0].height, list.length], list[0].mips.length, bytes, (mip, layer) => list[layer].mips[mip]);
  return {
    besideHeights: texture('ground beside the lap', 'r16uint', [heights[0].width, heights[0].height, 1], 2, 2, mip => heights[mip].data),
    ringHeights: texture('ground', 'r16uint', [RING, RING, 2], 3, 2, (mip, layer) => heights[2 + 3 * layer + mip].data),
    beside: pictures('slopes beside the lap', [maps.beside]), roads: pictures('local roads', [maps.roads], 'r8unorm', 1),
    relief: pictures('slopes', maps.relief), cover: pictures('land', maps.cover), tint: pictures('land colour', maps.tint),
    dispose() { for (const map of held) map.destroy(); },
  };
});

/** The land around the lap from ../../circuit/ground.ts, in a quadtree of square pieces that all have ${PATCH} x ${PATCH} cells. */
export const terrain: LayerFactory = async (gpu, { models, data, lap }) => {
  const photographs = Promise.all([uploadImage(gpu.device, gpu.tiles, 'ground.webp'), uploadImage(gpu.device, gpu.tileRelief, 'ground-relief.webp')]);
  if (!models.land || !models.layout) { await photographs; return { draw: {}, dispose() {} }; }
  const { device, tier } = gpu, { data: ground, maps } = models.land, { heights } = maps, array = { dimension: '2d-array' } as const;
  const textures = createMaps(device, models), { besideHeights, ringHeights, beside, roads, relief, cover, tint } = textures;

  const materials = bindings(device, 2, 'land', {
    land: 'uniform Land', besideHeights: 'texture_2d<u32>', ringHeights: 'texture_2d_array<u32>', beside: 'texture_2d<f32>', relief: 'texture_2d_array<f32>',
    cover: 'texture_2d_array<f32>', tint: 'texture_2d_array<f32>', localRoads: 'texture_2d<f32>', tiles: 'texture_2d_array<f32>', tileRelief: 'texture_2d_array<f32>', mapSampler: 'sampler',
  });
  const module = gpu.module('terrain', gpu.lighting.wgsl, LAND.wgsl, materials.wgsl, lap.wgsl,
    `const LEVELS = ${LEVELS}u;\nconst CANOPY_FROM = ${CANOPY_FROM[0]}.;\nconst CANOPY_TO = ${CANOPY_FROM[1]}.;\nconst TINT = ${TINT};\nconst SHORE_REACH = vec2f(${SHORE_REACH});\nconst TREES_END = ${tier.treeDetail[2]}.;\nconst STREET_LIGHT = vec3f(${STREET_LIGHT});`, LIGHTING, GROUND_TILES, roadMap, heightsSource, terrainSource);
  const buffers: GPUVertexBufferLayout[] = [{ arrayStride: 16, stepMode: 'instance', attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }];
  const [solid, mirrored] = await Promise.all([
    gpu.litPipelines('road', { label: 'terrain', module, vertex: 'ground', fragment: 'terrain', water: true, groups: [materials.layout], primitive: { cullMode: 'back' }, buffers }),
    gpu.pipeline('mirror', { label: 'reflectedGround', module, vertex: 'mirroredGround', fragment: 'reflectedGround', groups: [materials.layout, lap.layout], primitive: { cullMode: 'front' }, buffers }),
    photographs,
  ]);

  // The hills between every place and the sun.
  const sweeps = bindings(device, 2, 'hills', { land: 'uniform Land', besideHeights: 'texture_2d<u32>', ringHeights: 'texture_2d_array<u32>', sweep: 'uniform Sweep', horizon: 'texture_storage_2d_array<rgba16float, write>' });
  const shade = await gpu.compute({ label: 'hills', entry: 'hills', groups: [sweeps.layout],
    module: gpu.module('hills', LAND.wgsl, SWEEP.wgsl, sweeps.wgsl, `const LEVELS = ${LEVELS}u;`, heightsSource, hillsSource) });
  const sweep = device.createBuffer({ label: 'hills', size: SWEEP.floats * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

  // Where every level starts, in nodes of its own from the corner of the horizon.
  const { corridor, near, far } = ground, spacing = corridor.step;
  const levels = Array.from({ length: LEVELS }, (_, level) => {
    const field = level < 2 ? corridor : level < 5 ? near : far, step = spacing * 2 ** level;
    return { step, x: Math.round((field.x0 - far.x0) / step), z: Math.round((field.z0 - far.z0) / step),
      across: Math.round((field.width - 1) * field.step / step / PATCH), down: Math.round((field.depth - 1) * field.step / step / PATCH),
      range: tier.landDetail * PATCH * step };
  });
  const slide = Math.min(.92, .5 + 1.6 / tier.landDetail), climate = climateOf(models.layout.def);
  const uniform = device.createBuffer({ label: 'land', size: LAND.floats * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const values = new Float32Array(LAND.floats), texel = (x0: number, z0: number, step: number, w: number, h = w) => [x0 - step / 2, z0 - step / 2, 1 / (w * step), 1 / (h * step)];
  const road = (near.width - 1) * near.step / ROADS;
  LAND.set(values, {
    levels: levels.flatMap(({ x, z, step, range }) => [x, z, step, range]), origin: [far.x0, far.z0, slide, ground.scale],
    heights: [maps.base[0], maps.step[0], maps.base[1], maps.step[1]],
    beside: texel(corridor.x0, corridor.z0, corridor.step, maps.beside.width, maps.beside.height),
    rings: [near, far].flatMap(({ x0, z0, step }) => texel(x0, z0, step, RING)),
    roads: [RING * near.step / (ROADS * road), -near.step / 2 / (ROADS * road)],
    colours: [...maps.colours, climate.verge].flatMap(colour => [...colour, 0]), tiles: [...climate.tiles, +(climate.green[1] > 0)], streets: [...maps.streets, 0, 0],
  });
  device.queue.writeBuffer(uniform, 0, values);
  const group = materials.bind({ land: { buffer: uniform }, besideHeights: besideHeights.createView({ dimension: '2d' }), ringHeights: ringHeights.createView(array), beside: beside.createView({ dimension: '2d' }),
    relief: relief.createView(array), cover: cover.createView(array), tint: tint.createView(array), localRoads: roads.createView({ dimension: '2d' }),
    tiles: gpu.tiles.createView(array), tileRelief: gpu.tileRelief.createView(array),
    mapSampler: device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy: Math.min(4, tier.anisotropy) }) });

  setFrame(data.frame, { land: [far.x0 + (far.width - 1) * far.step / 2, far.z0 + (far.depth - 1) * far.step / 2, 1 / ((near.width - 1) * near.step), 1 / ((far.width - 1) * far.step)] });
  const shades = sweeps.bind({ land: { buffer: uniform }, besideHeights: besideHeights.createView({ dimension: '2d' }), ringHeights: ringHeights.createView(array),
    sweep: { buffer: sweep }, horizon: gpu.horizon.createView(array) });
  let shaded = Infinity, slice = SLICES;
  function before(encoder: GPUCommandEncoder, { first, sky: { light: [x, , z] } }: FrameView) {
    if (!first) return;
    const angle = Math.atan2(z, x), turned = Math.abs(Math.atan2(Math.sin(angle - shaded), Math.cos(angle - shaded)));
    // A small turn goes unseen while it spreads over the map. Another time of day, or the moon after the sun, does not.
    const whole = !(turned < 5 * DRIFT);
    if (slice === SLICES && turned > DRIFT) slice = 0;
    if (whole) slice = 0;
    if (slice === SLICES) return;
    if (!slice) shaded = angle;
    const size = gpu.horizon.width, rows = whole ? size : size / SLICES;
    device.queue.writeBuffer(sweep, 0, new Float32Array([Math.cos(shaded), Math.sin(shaded), slice * rows, size]));
    const pass = gpu.computePass(encoder, 'hills');
    pass.setPipeline(shade);
    pass.setBindGroup(2, shades);
    pass.dispatchWorkgroups(size / 8, rows / 8, 2);
    pass.end();
    slice = whole ? SLICES : slice + 1;
  }

  const row = PATCH + 1, cells = Array.from({ length: PATCH * PATCH }, (_, k) => Math.floor(k / PATCH) * row + k % PATCH);
  const triangles = new Uint16Array(cells.flatMap(a => [a, a + row, a + row + 1, a, a + row + 1, a + 1]));
  const index = device.createBuffer({ label: 'land', size: triangles.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(index, 0, triangles);
  const stages = ['mirror', 'behind', 'road'], pieces = device.createBuffer({ label: 'land pieces', size: stages.length * MOST * 16, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  const list = new Float32Array(MOST * 4);

  /** The pieces a stage sees, the near ones first. */
  function choose({ eye }: FrameView, sees: Sees) {
    const chosen: number[][] = Array.from({ length: LEVELS }, () => []);
    function visit(level: number, p: number, q: number) {
      const { step, x, z, across } = levels[level], size = PATCH * step, { extents } = heights[level];
      const k = 2 * (q * across + p), low = extents[k], high = extents[k + 1];
      const x0 = far.x0 + (x + p * PATCH) * step, z0 = far.z0 + (z + q * PATCH) * step;
      const center = { x: x0 + size / 2, y: (low + high) / 2, z: z0 + size / 2 };
      if (!sees(center, Math.hypot(size * Math.SQRT1_2, (high - low) / 2 + 1))) return;
      const outside = (v: number, a: number, b: number) => Math.max(a - v, 0, v - b);
      const distance = Math.hypot(outside(eye.x, x0, x0 + size), outside(eye.y, low, high), outside(eye.z, z0, z0 + size));
      if (level && distance < levels[level - 1].range) {
        const finer = levels[level - 1], a = (x + p * PATCH) * 2 - finer.x, b = (z + q * PATCH) * 2 - finer.z;
        const i = a / PATCH, j = b / PATCH;
        if (i >= 0 && j >= 0 && i < finer.across && j < finer.down) {
          for (const [m, n] of [[0, 0], [1, 0], [0, 1], [1, 1]]) visit(level - 1, i + m, j + n);
          return;
        }
      }
      chosen[level].push(x + p * PATCH, z + q * PATCH, level, 0);
    }
    const { across, down } = levels[LEVELS - 1];
    for (let q = 0; q < down; q++) for (let p = 0; p < across; p++) visit(LEVELS - 1, p, q);
    let count = 0;
    for (const nodes of chosen) for (let i = 0; i < nodes.length && count < MOST; i += 4) list.set(nodes.slice(i, i + 4), 4 * count++);
    return count;
  }
  function draw(pass: GPURenderPassEncoder, view: FrameView, sees: Sees, stage: string, pipe: GPURenderPipeline) {
    const count = choose(view, sees), offset = stages.indexOf(stage) * MOST * 16;
    if (!count) return;
    device.queue.writeBuffer(pieces, offset, list, 0, 4 * count);
    pass.setPipeline(pipe);
    pass.setBindGroup(2, group);
    if (stage !== 'road') pass.setBindGroup(3, lap.group);
    pass.setVertexBuffer(0, pieces, offset);
    pass.setIndexBuffer(index, 'uint16');
    pass.drawIndexed(triangles.length, count);
  }
  return {
    before,
    draw: {
      mirror: (pass, view, sees) => draw(pass, view, sees, 'mirror', mirrored),
      road: (pass, view, sees) => draw(pass, view, sees, 'road', solid[+view.floodlit]),
    },
    behind: (pass, view, sees) => draw(pass, view, sees, 'behind', mirrored),
    dispose() { textures.dispose(); for (const buffer of [uniform, sweep, index, pieces]) buffer.destroy(); },
  };
};
