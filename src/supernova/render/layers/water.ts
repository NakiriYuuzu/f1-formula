import { DEEPEST, FASTEST, FETCHES, tonesOf, WIND } from '../../circuit/waterMaps';
import { RING } from '../../circuit/landMaps';
import { BODIES, SHORE_REACH } from '../../circuit/water';
import type { Models } from '../../mesh';
import { norm } from '../../people/motion/math';
import { bindings } from '../bindings';
import type { FrameView, LayerFactory, Sees } from '../layer';
import { LIGHTING } from '../shaders';
import { shared } from '../shared';
import { uniformStruct } from '../uniform';
import { BANDS, createWaves, ROWS, slopeTable } from '../waves';
import roadMap from '../wgsl/roadMap.wgsl?raw';
import waterSource from '../wgsl/water.wgsl?raw';

const SEA = uniformStruct('Sea', {
  beside: 'vec4f', rings: 'array<vec4f, 2>', steps: 'vec4f', // first texel of the maps beside the lap, near and far, texels to coordinates; metres per texel
  bands: 'array<vec4f, 5>', // of the tiles of waves, see wavesAt(): how far they are turned (cosine, sine), 1 / their edge
  steep: `array<vec4f, ${ROWS}>`, // mean squared slope of each band, and of the ripples, for every second doubling of the fetch
  loss: 'array<vec4f, 4>', deep: 'array<vec4f, 4>', // per metre, and what deep water throws back: pools, streams, inland, the sea
  wind: 'vec4f', flows: 'f32', mirrored: 'f32', // direction; 1 where rivers run; how much of the drawn mirror is used
});
/** A stream hides its bed sooner than a lake of the same depth: the ground map is too coarse to colour it. */
const BROOK = { loss: [4.2, 3.4, 4.4], deep: [.03, .031, .019] };
/** Wind over the water on a fair day, and what overcast and rain add to it (m/s). */
const BREEZE = 4.6, WEATHER = [1.2, 3.2] as const;

/** Share of the light of a picture that water has to mirror to be worth drawing the scene twice. */
const LEAST = .015;
/** Rain that leaves nothing of it but the sky (0..1). */
const DROWNED = .4;

/** The sheets of water of a circuit and the maps of their shores. */
const createSheets = shared((device: GPUDevice, { land }: Models) => {
  const maps = land!.water, held: { destroy(): void }[] = [];
  const buffer = (label: string, data: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>, usage: number) => {
    const made = device.createBuffer({ label, size: data.byteLength, usage: usage | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(made, 0, data);
    held.push(made);
    return made;
  };
  const texture = (label: string, list: typeof maps.rings) => {
    const [{ width, height, mips }] = list, made = device.createTexture({ label, size: [width, height, list.length], format: 'rgba8unorm', mipLevelCount: mips.length, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    for (const [layer, picture] of list.entries()) for (const [mipLevel, data] of picture.mips.entries()) {
      device.queue.writeTexture({ texture: made, mipLevel, origin: [0, 0, layer] }, data, { bytesPerRow: (width >> mipLevel) * 4 }, [width >> mipLevel, height >> mipLevel]);
    }
    held.push(made);
    return made;
  };
  return {
    vertices: buffer('water', maps.vertices, GPUBufferUsage.VERTEX), indices: buffer('water', maps.indices, GPUBufferUsage.INDEX),
    beside: texture('shores beside the lap', [maps.beside]), rings: texture('shores', maps.rings),
    /** Square metres of water in each piece: a brook is narrow, however long. */
    areas: maps.pieces.map(({ first, count }) => {
      const { indices: index, vertices: at } = maps;
      let area = 0;
      for (let k = first; k < first + count; k += 3) {
        const a = 3 * index[k], b = 3 * index[k + 1], c = 3 * index[k + 2];
        area += Math.abs((at[b] - at[a]) * (at[c + 2] - at[a + 2]) - (at[c] - at[a]) * (at[b + 2] - at[a + 2])) / 2;
      }
      return area;
    }),
    dispose() { for (const resource of held) resource.destroy(); },
  };
});

/** Seas, harbours, lakes, rivers and pools, from ../../circuit/waterMaps.ts. */
export const water: LayerFactory = async (gpu, { models, lap }) => {
  if (!models.land || !models.layout || !models.land.water.pieces.length) return { draw: {}, dispose() {} };
  const { device, tier } = gpu, { data: { corridor, near, far }, water: maps } = models.land, { def } = models.layout;
  const sheets = createSheets(device, models), { vertices, indices, beside, rings, areas } = sheets, waves = await createWaves(gpu);

  const own = bindings(device, 2, 'water', { sea: 'uniform Sea', besideShore: 'texture_2d<f32>', rings: 'texture_2d_array<f32>', waves: 'texture_2d_array<f32>', mapSampler: 'sampler' });
  const module = gpu.module('water', gpu.lighting.wgsl, SEA.wgsl, own.wgsl, lap.wgsl,
    `const ROWS = ${ROWS}u;\nconst SHORE_REACH = vec2f(${SHORE_REACH});\nconst DEEPEST = ${DEEPEST}.;\nconst FETCHES = ${FETCHES}.;\nconst FASTEST = f32(${FASTEST});\nconst RAYS = ${tier.probeSize < 256 ? 4 : 8};`, LIGHTING, roadMap, waterSource);
  const surface = await gpu.litPipelines('transparent', { label: 'water', module, vertex: 'sheet', fragment: 'water', groups: [own.layout, lap.layout], primitive: { cullMode: 'back' }, solid: true, water: true,
    buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }] });

  const values = new Float32Array(SEA.floats), [salt, fresh] = tonesOf(def.id, def.biome), place = (x0: number, z0: number, step: number, w: number, h = w) => [x0 - step / 2, z0 - step / 2, 1 / (w * step), 1 / (h * step)];
  SEA.set(values, {
    beside: place(corridor.x0, corridor.z0, corridor.step, maps.beside.width, maps.beside.height), rings: [near, far].flatMap(({ x0, z0, step }) => place(x0, z0, step, RING)), steps: [corridor.step, near.step, far.step, 0],
    bands: [...BANDS, { tile: BANDS[2].tile * 1.37, turn: BANDS[2].turn - 1.3 }, { tile: 1.7, turn: -.2 }].flatMap(({ tile, turn }) => [Math.cos(turn), Math.sin(turn), 1 / tile, 0]), wind: [...WIND, 0, 0], flows: +(models.land.data.shores.near.body.includes(BODIES.river) || models.land.data.streams.length > 0),
    loss: [.35, .06, .035, 0, ...BROOK.loss, 0, ...fresh.loss, 0, ...salt.loss, 0], deep: [.02, .11, .15, 0, ...BROOK.deep, 0, ...fresh.deep, 0, ...salt.deep, 0],
  });
  const uniform = device.createBuffer({ label: 'water', size: values.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(uniform, 0, values);
  const group = own.bind({ sea: { buffer: uniform }, besideShore: beside.createView({ dimension: '2d' }), rings: rings.createView({ dimension: '2d-array' }), waves: waves.view,
    mapSampler: device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' }) });
  let blowing = NaN;
  return {
    before(encoder, { first, view, sky }) {
      if (!first) return;
      const wind = BREEZE + WEATHER[0] * sky.overcast + WEATHER[1] * ('target' in view ? view.rain : 0);
      if (!(Math.abs(wind - blowing) < .02)) device.queue.writeBuffer(uniform, SEA.offsets.steep * 4, new Float32Array(slopeTable(blowing = wind)));
      waves.move(encoder, view.time);
    },
    mirrorLevel({ eye, view }, sees) {
      const calm = 1 - ('target' in view ? view.rain : 0) / DROWNED;
      if (calm <= 0) return;
      // The level of the water that fills most of the picture, unless that is a glint in the distance.
      const seen = new Map<number, { share: number; height: number }>();
      for (let i = 0; i < maps.pieces.length; i++) {
        const piece = maps.pieces[i], { x, y, z, radius } = piece, d = Math.max(radius, norm(x - eye.x, 0, z - eye.z)), height = eye.y - y;
        if (height <= 0 || d > 2500 + radius || !sees(piece, radius)) continue;
        // How large it looks at its slant, and how much of what it throws back it mirrors: little when seen from above.
        const share = areas[i] * height / d ** 3 * (.02 + .98 * (1 - height / Math.hypot(height, d)) ** 5), level = seen.get(Math.round(4 * y)) ?? { share: 0, height: 0 };
        seen.set(Math.round(4 * y), { share: level.share + share, height: level.height + share * y });
      }
      const { share, height } = [...seen.values()].reduce((a, b) => b.share > a.share ? b : a, { share: 0, height: 0 });
      // It comes and goes softly.
      device.queue.writeBuffer(uniform, SEA.offsets.mirrored * 4, new Float32Array([Math.min(calm, Math.max(0, (share - LEAST) / .005))]));
      return share > LEAST ? height / share : undefined;
    },
    draw: {
      transparent(pass: GPURenderPassEncoder, { floodlit }: FrameView, sees: Sees) {
        pass.setPipeline(surface[+floodlit]);
        pass.setBindGroup(2, group);
        pass.setBindGroup(3, lap.group);
        pass.setVertexBuffer(0, vertices);
        pass.setIndexBuffer(indices, 'uint32');
        for (const piece of maps.pieces) if (sees(piece, piece.radius)) pass.drawIndexed(piece.count, 1, piece.first);
      },
    },
    dispose() { waves.dispose(); sheets.dispose(); uniform.destroy(); },
  };
};
