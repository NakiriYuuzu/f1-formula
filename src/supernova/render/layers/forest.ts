import { Frustum, Matrix4, WebGPUCoordinateSystem } from 'three';
import { STREET_LIGHT } from '../../city/streets';
import { HEIGHT_STEP } from '../../flora/planting';
import { PLANT_VERTEX, UV_REACH } from '../../flora/shapes';
import { seasonOf, speciesOf, SPRAY_COUNT, SPRAYS, type Colour } from '../../flora/species';
import type { Models } from '../../mesh';
import { norm } from '../../people/motion/math';
import { bindings } from '../bindings';
import { FRAME } from '../frame';
import { imageTexture } from '../images';
import type { FrameView, LayerFactory, PipelineOptions, SceneGpu, Stage } from '../layer';
import { halver } from '../mips';
import { CASTING, LIGHTING } from '../shaders';
import { shared } from '../shared';
import { uniformStruct } from '../uniform';
import bakeSource from '../wgsl/plantBake.wgsl?raw';
import cullSource from '../wgsl/forestCull.wgsl?raw';
import plantSource from '../wgsl/plants.wgsl?raw';
import roadMap from '../wgsl/roadMap.wgsl?raw';

/** Directions in a row of the pictures of a plant, over the upper hemisphere. */
const VIEWS = 8;
/** Pictures of plants are drawn at this many times their size and then reduced. */
const FINE = 2;
/** Metres: as far as trunks darken the ground, trees throw shadows beyond the shadow maps, water shows them, and car paint mirrors them. */
const ROOTED = 90, CASTS = 900, MIRRORED = 1400, AROUND = 100;
/** Most plants a view draws whole, simplified and into a box of the shadows, of each kind, and in the lists for all kinds. */
const MOST = { near: 500, middle: 3000, casters: 1000, casterPictures: 12000, pictures: 60000, small: 200000, roots: 6000, around: 3000, images: 20000, shades: 20000 };
/** The smallest boxes of the sun take meshes, unless a texel (m) is larger than leaves. The others take pictures, which cost a thousandth. */
const MESHED = 2, LEAF = .15;
/** Tangent of half the angle of a view (25 degrees) that the distances of tier.treeDetail hold for. */
const USUAL = .466;
/** A long lens takes meshes for farther by this power of its zoom, and not beyond where the air hides so much (scattering by the km, times km):
 * there nobody can tell them from pictures, which cost a fifth. */
const ZOOM = .3, HIDDEN = .6;
/** And pictures for no farther than this many times their usual reach: the land behind has the colours of the crowns, see terrain.wgsl. */
const LONGEST = 1.5;

const PLANT = { arrayStride: PLANT_VERTEX, attributes: [
  { shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'snorm8x4' },
  { shaderLocation: 2, offset: 16, format: 'unorm16x2' }, { shaderLocation: 3, offset: 20, format: 'unorm8x4' },
] } satisfies GPUVertexBufferLayout;
const TREE = { arrayStride: 16, stepMode: 'instance', attributes: [{ shaderLocation: 4, offset: 0, format: 'uint32x4' }] } satisfies GPUVertexBufferLayout;
const layerOf = (texture: GPUTexture, baseArrayLayer: number, baseMipLevel = 0) => texture.createView({ dimension: '2d', baseArrayLayer, arrayLayerCount: 1, baseMipLevel, mipLevelCount: 1 });

/** Fills an array texture from a tall picture. Its colours go on beyond the outline in alpha, which a canvas would drop. */
async function stack(device: GPUDevice, texture: GPUTexture, path: string) {
  const response = await fetch(`./supernova/${path}`);
  if (!response.ok) throw Error(`無法載入材質 ${path}`);
  const source = await createImageBitmap(await response.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }), { width, height } = texture;
  for (let layer = 0; layer < texture.depthOrArrayLayers; layer++) device.queue.copyExternalImageToTexture({ source, origin: [0, layer * height] }, { texture, origin: [0, 0, layer] }, [width, height]);
  source.close();
}

/** What grows around a circuit: the meshes of its plants, one after the other, and where each of them stands. */
const createWoods = shared((device: GPUDevice, { land }: Models) => {
  const { woods: { trees, chunks }, plants: shapes } = land!, buffer = (label: string, size: number, usage: number) => device.createBuffer({ label, size, usage: usage | GPUBufferUsage.COPY_DST });
  const firstVertex: number[] = [], firstIndex: number[] = [];
  let vertexBytes = 0, indexCount = 0;
  for (const { vertices, indices } of shapes) {
    firstVertex.push(vertexBytes / PLANT_VERTEX);
    firstIndex.push(indexCount);
    vertexBytes += vertices.length;
    indexCount += indices.length + indices.length % 2;
  }
  const vertices = buffer('plants', vertexBytes, GPUBufferUsage.VERTEX), indices = buffer('plants', indexCount * 2, GPUBufferUsage.INDEX), planted = buffer('trees', trees.byteLength, GPUBufferUsage.STORAGE);
  shapes.forEach((shape, i) => {
    device.queue.writeBuffer(vertices, firstVertex[i] * PLANT_VERTEX, shape.vertices);
    device.queue.writeBuffer(indices, firstIndex[i] * 2, shape.indices.length % 2 ? Uint16Array.from([...shape.indices, 0]) : shape.indices);
  });
  device.queue.writeBuffer(planted, 0, trees);
  return {
    firstVertex, firstIndex, vertices, indices, planted,
    /** The kinds of plants in each square of land, a bit each. */
    mixed: Uint32Array.from({ length: chunks.length / 6 }, (_, i) => { let mask = 0; for (let n = chunks[6 * i], end = n + chunks[6 * i + 1]; n < end; n++) mask |= 1 << (trees[4 * n + 3] >>> 19 & 31); return mask; }),
    dispose() { for (const made of [vertices, indices, planted]) made.destroy(); },
  };
});

/** Every tree and bush around the lap: planted by ../../flora, sorted on the GPU, drawn as meshes, as pictures and into the shadows. */
export const forest: LayerFactory = async (gpu, { models, data, lap }) => {
  const { land, layout } = models, { device, tier } = gpu;
  if (!land || !layout || !land.woods.trees.length) return { draw: {}, dispose() {} };
  const { woods, plants: shapes } = land, kinds = woods.plants.length, held: { destroy(): void }[] = [];
  const buffer = (label: string, usage: number, content: number | ArrayBufferView<ArrayBuffer>) => {
    const size = typeof content === 'number' ? content : content.byteLength, made = device.createBuffer({ label, size: Math.ceil(size / 4) * 4, usage: usage | GPUBufferUsage.COPY_DST });
    if (typeof content !== 'number') device.queue.writeBuffer(made, 0, content);
    held.push(made);
    return made;
  };
  const grown = createWoods(device, models), { firstVertex, firstIndex, vertices, indices, planted, mixed } = grown;

  // What a species looks like on the day of the race.
  const season = seasonOf(layout.def.id, layout.def.biome);
  const frames = shapes.map(({ extent: [half, foot, top] }) => [(foot + top) / 2, Math.max(half, (top - foot) / 2) * 1.06, half * 1.05, 0]);
  const looks = new Float32Array([woods.base, woods.step, 0, 0, ...woods.plants.flatMap(({ name }, i) => {
    const { green, wood, thin, autumn, height } = speciesOf(name), fresh = autumn ? season.fresh : 0;
    const young = (c: Colour) => [c[0] * (1 + .32 * fresh), c[1] * (1 + .2 * fresh), c[2]];
    const [late, last] = autumn?.colours ?? [green, green];
    return [...young(green), thin + .12 * fresh, ...wood, autumn ? season.turned * autumn.share : 0, ...late, 0, ...last, 0, ...shapes[i].crown, height, ...frames[i]];
  })]);
  const looksBuffer = buffer('plants', GPUBufferUsage.UNIFORM, looks);

  // Lists of what a view draws: whole plants of each kind, simple ones, what throws shadows into each of the smallest boxes of
  // the sun. Then those of all kinds together: pictures that throw shadows into each box, and six more.
  const boxes = tier.shadowSize ? tier.shadowReach.length : 0, meshed = Math.min(MESHED, Math.max(0, boxes - 1));
  const lists = [...Array(kinds).fill(MOST.near), ...Array(kinds).fill(MOST.middle), ...Array(meshed * kinds).fill(MOST.casters), ...Array(boxes).fill(MOST.casterPictures), MOST.pictures, MOST.small, MOST.roots, MOST.around, MOST.images, MOST.shades] as number[];
  const starts = lists.map((_, i) => lists.slice(0, i).reduce((a, b) => a + b, 0)), total = starts[starts.length - 1] + lists[lists.length - 1];
  if (lists.length > 64) throw Error('Too many kinds of plants'); // see count() in forestCull.wgsl
  const casterPictures = (2 + meshed) * kinds, pictureList = casterPictures + boxes, smallList = pictureList + 1, rootList = pictureList + 2, aroundList = pictureList + 3, imageList = pictureList + 4, shadeList = pictureList + 5;
  const drawn = buffer('plants in view', GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX, total * 16);
  const places = buffer('plants', GPUBufferUsage.STORAGE, Uint32Array.from(starts.flatMap((start, i) => [start, lists[i]])));
  const empty = device.createBuffer({ label: 'plants', size: lists.length * 20, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
  held.push(empty);
  device.queue.writeBuffer(empty, 0, Uint32Array.from(lists.flatMap((_, i) => {
    if (i >= casterPictures) return [4, 0, 0, 0, 0];
    const kind = i % kinds, mesh = shapes[kind].meshes[i < kinds ? 0 : 1];
    return [mesh.count, 0, firstIndex[kind] + mesh.first, firstVertex[kind], 0];
  })));
  const counts = buffer('plants in view', GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT, lists.length * 20);
  const groups = new Uint32Array(Math.ceil(woods.trees.length / 4 / 64) + woods.chunks.length / 6);
  const jobs = buffer('trees', GPUBufferUsage.STORAGE, groups.byteLength), tally = buffer('trees', GPUBufferUsage.STORAGE, groups.byteLength * lists.length);

  const CULL = uniformStruct('Cull', {
    planes: 'array<vec4f, 4>', // the sides of the view
    levels: 'vec4f', // where whole plants, simple ones and pictures end (m), and how wide the view is
    ground: 'vec4f', // height of 0 and of a step, number of jobs
    focus: 'vec4f', // the followed car and how far its paint mirrors
    plants: `array<vec4f, ${kinds}>`,
  });
  const cull = buffer('plants', GPUBufferUsage.UNIFORM, CULL.floats * 4), values = new Float32Array(CULL.floats);
  CULL.set(values, { plants: woods.plants.flatMap(({ name }, i) => [shapes[i].extent[0] / speciesOf(name).height, +(speciesOf(name).form.kind === 'bush'), 0, 0]) });
  const constants = `const PLANTS = ${kinds};
const LISTS = ${lists.length}u;
const CASTERS = ${2 * kinds}u;
const CASTER_PICTURES = ${casterPictures}u;
const BOXES = ${boxes}u;
const MESHED = ${meshed}u;
const LEAF = ${LEAF};
const PICTURES = ${pictureList}u;
const SMALL = ${smallList}u;
const ROOTS = ${rootList}u;
const AROUND = ${aroundList}u;
const IMAGES = ${imageList}u;
const SHADES = ${shadeList}u;
const LEAVES = ${SPRAYS.leaves};
const HEIGHT_STEP = ${HEIGHT_STEP};
const ROOTED = ${ROOTED}.;
const CASTS = ${CASTS}.;
const MIRRORED = ${MIRRORED}.;
const VIEWS = ${VIEWS}.;
const PICTURE = ${tier.treePicture}.;
const UV_REACH = ${UV_REACH}.;
const STREET_LIGHT = vec3f(${STREET_LIGHT});`;
  const sorting = bindings(device, 2, 'forest', { cull: 'uniform Cull', jobs: 'read array<u32>', trees: 'read array<vec4u>', lists: 'read array<vec2u>', tally: 'read_write array<u32>', counts: 'read_write array<u32>', drawn: 'read_write array<vec4u>' });

  const foliage = imageTexture(device, 512, 8, 512, 'rgba8unorm-srgb', SPRAY_COUNT), relief = imageTexture(device, 256, 7, 256, 'rgba8unorm', SPRAY_COUNT);
  const pictures = imageTexture(device, VIEWS * tier.treePicture, 5, VIEWS * tier.treePicture, 'rgba8unorm', kinds);
  held.push(foliage, relief, pictures);
  const own = bindings(device, 2, 'forest', { forest: 'uniform Forest', foliage: 'texture_2d_array<f32>', foliageRelief: 'texture_2d_array<f32>', pictures: 'texture_2d_array<f32>', leafSampler: 'sampler' });
  const module = gpu.module('forest', gpu.lighting.wgsl, gpu.casting.wgsl, constants, own.wgsl, lap.wgsl, LIGHTING, CASTING, roadMap, plantSource);
  const mesh = [PLANT, TREE], card: Partial<PipelineOptions> = { buffers: [TREE], primitive: { topology: 'triangle-strip' } };
  const pipeline = (stage: Stage, vertex: string, fragment: string, options: Partial<PipelineOptions>) => gpu.pipeline(stage, { label: fragment, module, vertex, fragment, groups: stage === 'mirror' ? [own.layout, lap.layout] : [own.layout], ...options });
  // Leaves say themselves which samples of a pixel they cover, so they take the pipelines of solid things.
  const sorter = gpu.module('forest', constants, CULL.wgsl, sorting.wgsl, lap.wgsl, roadMap, cullSource), step = (entry: string) => gpu.compute({ label: 'forest', entry, groups: [sorting.layout, lap.layout], module: sorter });
  const [count, place, fill, whole, large, small, cast, root, caster, casterPicture, mirrored, probed, plain, coloured] = await Promise.all([
    step('count'), step('place'), step('fill'),
    pipeline('opaque', 'plant', 'leaf', { buffers: mesh, water: true }),
    pipeline('opaque', 'card', 'crown', { ...card, water: true }),
    pipeline('cutout', 'card', 'crownSmall', { ...card, water: true }),
    pipeline('transparent', 'cardCast', 'crownCast', card),
    pipeline('transparent', 'root', 'rootShade', card),
    pipeline('shadow', 'plantShadow', 'leafShadow', { buffers: mesh }),
    pipeline('shadow', 'cardShadow', 'crownShadow', card),
    pipeline('mirror', 'cardMirrored', 'crownMirrored', card),
    pipeline('probe', 'cardAround', 'crownAround', card),
    halver(gpu, 'rgba8unorm'), halver(gpu, 'rgba8unorm-srgb'),
    stack(device, foliage, 'foliage.webp'), stack(device, relief, 'foliage-relief.webp'),
  ]);
  await takePictures(gpu, { foliage, relief, pictures, vertices, indices, frames, plain, coloured, count: shapes.map(({ meshes: [near] }, i) => [near.count, firstIndex[i] + near.first, firstVertex[i]]) });
  const sorted = sorting.bind({ cull: { buffer: cull }, jobs: { buffer: jobs }, trees: { buffer: planted }, lists: { buffer: places }, tally: { buffer: tally }, counts: { buffer: counts }, drawn: { buffer: drawn } });
  const group = own.bind({ forest: { buffer: looksBuffer }, foliage: foliage.createView(), foliageRelief: relief.createView(), pictures: pictures.createView(),
    leafSampler: device.createSampler({ addressModeU: 'repeat', addressModeV: 'repeat', minFilter: 'linear', magFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy: Math.min(4, tier.anisotropy) }) });

  const frustum = new Frustum(), matrix = new Matrix4(), { chunks } = woods, distances = new Float32Array(chunks.length / 6);
  /** The kinds that this view may draw whole, simple, and into the smallest boxes of the sun. The others take no draw. */
  let shown = { whole: 0, simple: 0, casts: 0 };
  /** Squares of land that any of the lists may take plants from, the near ones first. */
  function before(encoder: GPUCommandEncoder, { eye, focus, sky }: FrameView) {
    const { planes } = frustum.setFromProjectionMatrix(matrix.fromArray(data.frame, FRAME.clip), WebGPUCoordinateSystem), { elements: m } = matrix;
    const wide = 1 / (USUAL * Math.hypot(m[1], m[5], m[9])), reach = tier.treeDetail[2] * Math.min(1 / wide, LONGEST), found: number[] = [];
    const [whole, simple] = tier.treeDetail, clear = 1000 * HIDDEN / (sky.haze + sky.mist), meshes = Math.min(1, wide * Math.max(1, Math.min(wide ** -ZOOM, clear / simple)));
    for (let i = 0; i < distances.length; i++) {
      const x = chunks[6 * i + 2], y = chunks[6 * i + 3], z = chunks[6 * i + 4], r = chunks[6 * i + 5], away = distances[i] = norm(x - eye.x, y - eye.y, z - eye.z);
      if (away - r > reach) continue;
      // Shadows and mirrors show what stands beside and behind the view.
      if (away - r < 200 || norm(x - focus.x, 0, z - focus.z) - r < AROUND || planes.every(({ normal: n, constant }, k) => k > 3 || n.x * x + n.y * y + n.z * z + constant > -r)) found.push(i);
    }
    found.sort((a, b) => distances[a] - distances[b]);
    // As sort() in forestCull.wgsl has it: trees up to 1.7 times as large as usual count as so much nearer. The boxes with meshes lie around
    // the car or before the eye, at most twice 60 m to a side while a texel is smaller than a leaf.
    const large = 1.7 * meshes / wide, casts = 270 + 40 / Math.max(.03, sky.light[1]);
    shown = { whole: 0, simple: 0, casts: 0 };
    for (const i of found) {
      const r = chunks[6 * i + 5], away = distances[i] - r;
      if (away < whole * large) shown.whole |= mixed[i];
      if (away < simple * large) shown.simple |= mixed[i];
      if (away < casts || norm(chunks[6 * i + 2] - focus.x, 0, chunks[6 * i + 4] - focus.z) - r < casts) shown.casts |= mixed[i];
    }
    let many = 0;
    for (const i of found) {
      const first = chunks[6 * i], end = first + chunks[6 * i + 1];
      for (let k = first; k < end; k += 64) groups[many++] = (k | Math.min(63, end - k - 1) << 26) >>> 0;
    }
    encoder.copyBufferToBuffer(empty, 0, counts, 0, counts.size);
    if (!many) return;
    CULL.set(values, { planes: planes.slice(0, 4).flatMap(({ normal: n, constant }) => [n.x, n.y, n.z, constant]), levels: [whole * meshes, simple * meshes, reach * wide, wide], ground: [woods.base, woods.step, many, 0], focus: [focus.x, focus.y, focus.z, AROUND] });
    device.queue.writeBuffer(cull, 0, values);
    device.queue.writeBuffer(jobs, 0, groups, 0, many);
    const pass = gpu.computePass(encoder, 'forest');
    pass.setBindGroup(2, sorted);
    pass.setBindGroup(3, lap.group);
    for (const [pipe, size] of [[count, many], [place, lists.length], [fill, many]] as const) {
      pass.setPipeline(pipe);
      pass.dispatchWorkgroups(size);
    }
    pass.end();
  }
  function begin(pass: GPURenderPassEncoder, pipe: GPURenderPipeline) {
    pass.setPipeline(pipe);
    pass.setBindGroup(2, group);
  }
  function drawMeshes(pass: GPURenderPassEncoder, first: number, shown: number) {
    pass.setVertexBuffer(0, vertices);
    pass.setIndexBuffer(indices, 'uint16');
    for (let list = first; list < first + kinds; list++) {
      if (!(shown >>> list - first & 1)) continue;
      pass.setVertexBuffer(1, drawn, starts[list] * 16, lists[list] * 16);
      pass.drawIndexedIndirect(counts, list * 20);
    }
  }
  function drawCards(pass: GPURenderPassEncoder, pipe: GPURenderPipeline, list: number) {
    begin(pass, pipe);
    pass.setVertexBuffer(0, drawn, starts[list] * 16, lists[list] * 16);
    pass.drawIndirect(counts, list * 20);
  }
  return {
    before,
    behind(pass) { pass.setBindGroup(3, lap.group); drawCards(pass, mirrored, aroundList); },
    draw: {
      probe: pass => drawCards(pass, probed, aroundList),
      shadow(pass, _view, _sees, { light, index }) {
        if (light !== 'sun') return;
        if (index < meshed) { begin(pass, caster); drawMeshes(pass, (2 + index) * kinds, shown.casts); }
        drawCards(pass, casterPicture, casterPictures + index);
      },
      mirror(pass) { pass.setBindGroup(3, lap.group); drawCards(pass, mirrored, imageList); },
      cutout(pass) {
        begin(pass, whole);
        drawMeshes(pass, 0, shown.whole);
        drawMeshes(pass, kinds, shown.simple);
        drawCards(pass, large, pictureList);
        drawCards(pass, small, smallList);
      },
      transparent(pass) { drawCards(pass, cast, shadeList); drawCards(pass, root, rootList); },
    },
    dispose() { grown.dispose(); for (const resource of held) resource.destroy(); },
  };
};

type Halver = Awaited<ReturnType<typeof halver>>;
interface Studio {
  foliage: GPUTexture; relief: GPUTexture; pictures: GPUTexture;
  vertices: GPUBuffer; indices: GPUBuffer;
  /** per plant: middle, half the edge of the picture (m) */
  frames: number[][];
  /** per plant: how many indices, the first, the first vertex */
  count: number[][];
  plain: Halver; coloured: Halver;
}
/** Draws every plant from all sides into its layer of `pictures`. */
async function takePictures(gpu: SceneGpu, { foliage, relief, pictures, vertices, indices, frames, count, plain, coloured }: Studio) {
  const { device } = gpu, edge = pictures.width * FINE, format = pictures.format;
  const own = bindings(device, 0, 'plant pictures', { bake: 'uniform vec4f', foliage: 'texture_2d_array<f32>', pictureSampler: 'sampler' });
  const module = device.createShaderModule({ label: 'plant pictures', code: `const VIEWS = ${VIEWS}.;\nconst UV_REACH = ${UV_REACH}.;\n${own.wgsl}\n${bakeSource}` });
  const pipeline = await device.createRenderPipelineAsync({ label: 'plant pictures', layout: device.createPipelineLayout({ bindGroupLayouts: [own.layout] }),
    vertex: { module, entryPoint: 'pose', buffers: [PLANT] }, fragment: { module, entryPoint: 'develop', targets: [{ format }] }, depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' } });
  const target = (format: GPUTextureFormat, usage: number) => device.createTexture({ label: 'plant pictures', size: [edge, edge], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | usage });
  const large = target(format, GPUTextureUsage.TEXTURE_BINDING), depth = target('depth24plus', 0);
  const uniform = device.createBuffer({ label: 'plant pictures', size: 256 * frames.length, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  frames.forEach((frame, i) => device.queue.writeBuffer(uniform, 256 * i, new Float32Array(frame)));
  const pictureSampler = device.createSampler({ addressModeU: 'repeat', addressModeV: 'repeat', minFilter: 'linear', magFilter: 'linear', mipmapFilter: 'linear' });
  const encoder = device.createCommandEncoder();
  coloured.fill(encoder, foliage);
  plain.fill(encoder, relief);
  frames.forEach((_, i) => {
    const pass = encoder.beginRenderPass({ label: 'plant pictures', colorAttachments: [{ view: large.createView(), loadOp: 'clear', storeOp: 'store' }],
      depthStencilAttachment: { view: depth.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' } });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, own.bind({ bake: { buffer: uniform, offset: 256 * i, size: 16 }, foliage: foliage.createView(), pictureSampler }));
    pass.setVertexBuffer(0, vertices);
    pass.setIndexBuffer(indices, 'uint16');
    pass.drawIndexed(count[i][0], VIEWS * VIEWS, count[i][1], count[i][2]);
    pass.end();
    plain.reduce(encoder, large.createView(), layerOf(pictures, i));
  });
  plain.fill(encoder, pictures);
  device.queue.submit([encoder.finish()]);
  for (const resource of [large, depth, uniform]) resource.destroy();
}
