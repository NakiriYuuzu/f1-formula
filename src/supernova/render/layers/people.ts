import { Color } from 'three';
import type { CarRenderState } from '../../../core/types';
import { gunzip } from '../../../geo/codec';
import { JOINTS as CAR_JOINTS } from '../../mesh';
import { POSE_FLOATS } from '../../pose';
import { BONES } from '../../people/bones';
import { CAST, CROWD, flagsOf, LOOKS, lookOf, spectators, styleOf, type Seat } from '../../people/crowd';
import { KNOTS, PIECES } from '../../people/folds';
import { FOLD, GRID, readPeople, type PartName } from '../../people/format';
import { CELLS, letters } from '../../people/letters';
import { MATERIALS, SHEETS } from '../../people/materials';
import { PALETTE_FLOATS, writePalette } from '../../people/palette';
import { OUTFITS, type Gather, type Kit, type Person } from '../../people/person';
import { handsUp } from '../../people/motion/driver';
import { norm, span } from '../../people/motion/math';
import { CALM, cheering, mingle, turnHead, type Mood, type Stands } from '../../people/motion/stands';
import { DRIVER, drive, headLean } from '../../people/poses';
import { createFigure, JOINT_FLOATS, JOINTS, type Figure } from '../../people/skeleton';
import { dice, dress, type Look } from '../../people/wardrobe';
import { bindings } from '../bindings';
import { FRAME } from '../frame';
import { uploadImage } from '../images';
import type { FrameView, LayerFactory, Sees } from '../layer';
import { CASTING, LIGHTING } from '../shaders';
import peopleSource from '../wgsl/people.wgsl?raw';
import roadMap from '../wgsl/roadMap.wgsl?raw';
import shrinkSource from '../wgsl/shrink.wgsl?raw';

/** Everybody in a scene. */
export interface PeopleSource {
  readonly gather: readonly Gather[];
  /** more of them, put there for each view by a layer that comes before: marshals, see props.ts */
  readonly beside: Person[];
  readonly seats: readonly Seat[];
  /** how those on the seats follow the race */
  readonly stands?: Stands;
  /** the circuit: how its crowd dresses */
  readonly circuit?: string;
  /** what the driver of each car wears */
  readonly kits: ReadonlyMap<number, Kit>;
  /** by team, without a number: the same in the showroom, and what the crews wear in a race */
  readonly teams?: readonly Kit[];
}
/** Smallest height on the picture (pixels, sole to crown, at `people` 1 in quality.ts) for which a body is drawn at the first, the second and the third level, and for which somebody in a stand is a body at all. */
const CLOSE = 600, MIDDLE = 200, FAR = 56, SEATED = 78;
/** A level slides into the next over so much of its last heights. */
const SLIDE = .3;
/** Most bodies in the stands at `people` 1, and most of them on their feet; most people at work; so many moments of each pose of the crowd. */
const FANS = 150, LIVELY = 40, WORKING = 256, MOMENTS = 3;
const AT_WORK = CAST.length * MOMENTS + WORKING;
/** Whoever is out of the picture but nearer than this may still throw a shadow into it (m). */
const AROUND = 16;
/** So large on the picture (pixels) somebody must be for fingers that bend. */
const FINGERS = 90;
/** A flag over the stands: a cloth of 10 x 3 fields and its pole. */
const FLAG_VERTICES = (10 * 3 + 1) * 6;
const BODY_WORDS = 44, BLOCK = 64;
// Pictures of the crowd: half their width and height (m), the height of their middle, sides, and heights of the eye (rad).
const WINDOW = [.77, 1.12] as const, MIDDLE_AT = 1.06, SIDES = 8, HEIGHTS = [-.2, .3, .9];
/** The moment of a pose that the pictures show (s). */
const SHOWN = 1.3;
const COLUMNS = SIDES * HEIGHTS.length, PICTURES = COLUMNS * CAST.length;

const bone = (name: string) => BONES.findIndex(b => b.name === name), vec = (a: readonly number[]) => `vec3f(${a.map(x => x.toFixed(5)).join(', ')})`;
const hinge = (upper: string, lower: string, along: readonly number[]) => `Hinge(${bone(upper)}u, ${bone(lower)}u, ${vec(BONES[bone(lower)].at)}, ${vec(along)})`;
/** The part of a picture somebody fills, from the joints of the pose: half its width, its lower and its upper edge from the middle (m), for each of HEIGHTS. */
function framed(figure: Figure, loose: boolean) {
  return HEIGHTS.map(height => {
    let half = .24, low = -MIDDLE_AT, high = 0;
    for (let j = 0; j < JOINTS.length; j++) {
      const x = figure[j * JOINT_FLOATS], y = figure[j * JOINT_FLOATS + 1] - MIDDLE_AT, z = figure[j * JOINT_FLOATS + 2], name = JOINTS[j], own = name === 'head' ? .22 : name.startsWith('foot') ? .16 : .14, out = Math.hypot(x, z);
      half = Math.max(half, out + own); high = Math.max(high, y * Math.cos(height) + out * Math.sin(Math.abs(height)) + own); low = Math.min(low, y * Math.cos(height) - out * Math.sin(Math.abs(height)) - own);
    }
    return loose ? [...WINDOW, 0].map((x, i) => i === 1 ? -WINDOW[1] : i ? WINDOW[1] : x) : [Math.min(WINDOW[0], half), Math.max(-WINDOW[1], low), Math.min(WINDOW[1], high)];
  });
}
const boxes = CAST.flatMap(({ pose, wet, holds }) => { const figure = createFigure(); CROWD[pose](figure, SHOWN); return framed(figure, !!wet || holds === 'flag'); });
const lively = CAST.flatMap(({ pose }, i) => pose === 'cheer' ? [i] : []);
const CONSTANTS = `const GRID_HALF = ${GRID.half}; const GRID_MIDDLE = ${vec(GRID.middle)}; const GRID_HEAVY = ${GRID.heavy};
${MATERIALS.map((name, i) => `const M_${name.toUpperCase()} = ${i}u;`).join('\n')}
${SHEETS.map((name, i) => `const S_${name.replace(' ', '_').toUpperCase()} = ${i}u;`).join('\n')} const S_LAST = ${SHEETS.length - 1}u; const LETTERS = ${SHEETS.length}u; const CELLS = ${CELLS}u;
const BENDS = ${BONES.length * 2}u; const FOLD = ${FOLD}; const SLEEVES = ${PIECES.sleeves}; const CLOTH_SIZE = vec2f(${PIECES.size.join(', ')});
${Object.entries(KNOTS).map(([name, at]) => `const KNOT_${name.toUpperCase()} = vec${at.length}f(${at.map(x => x.toFixed(4)).join(', ')});`).join(' ')}
struct Hinge { upper: u32, lower: u32, at: vec3f, along: vec3f }
const HINGES = array<Hinge, 4>(${[hinge('upperArmL', 'foreArmL', [Math.SQRT1_2, -Math.SQRT1_2, 0]), hinge('upperArmR', 'foreArmR', [-Math.SQRT1_2, -Math.SQRT1_2, 0]), hinge('thighL', 'shinL', [0, -1, 0]), hinge('thighR', 'shinR', [0, -1, 0])].join(', ')});
struct Contact { bone: u32, at: vec3f, height: f32, half: vec2f }
const CONTACTS = array<Contact, 4>(${(['L', 'R'] as const).flatMap((s, i) => [`Contact(${bone(`foot${s}`)}u, ${vec([i ? -.098 : .098, 0, .045])}, 0, vec2f(.056, .15))`, `Contact(${bone(`shin${s}`)}u, ${vec([i ? -.095 : .095, .47, .07])}, .01, vec2f(.075, .1))`]).join(', ')});
const WINDOW = vec2f(${WINDOW.join(', ')}); const WINDOW_MIDDLE = ${MIDDLE_AT}; const SIDES = ${SIDES}.; const COLUMNS = ${COLUMNS}u; const ROWS = ${CAST.length}u;
const BOXES = array<vec3f, ${boxes.length}>(${boxes.map(vec).join(', ')});
const LIVELY_FROM = ${lively[0]}u; const LIVELY_TO = ${lively[lively.length - 1] + 1}u;`;

/** How the seats of a circuit are taken, and by whom, in blocks that are culled as one. */
function arrange(all: readonly Seat[], circuit?: string) {
  const flags = flagsOf(all);
  // Nobody sits quite in line.
  const seats = all.map(({ x, y, z, yaw, seed }) => { const roll = dice(seed + .71), a = .1 * (roll() - .5), b = .16 * (roll() - .5), c = Math.cos(yaw), s = Math.sin(yaw); return { x: x + a * c + b * s, y, z: z - a * s + b * c, yaw: yaw + .5 * (roll() - .5), seed }; });
  const packed = new ArrayBuffer(Math.max(1, seats.length + flags.length) * 16), places = new Float32Array(packed), bits = new Uint32Array(packed), TURN = 2 * Math.PI;
  const before: number[] = [];
  [...seats, ...flags].forEach(({ x, y, z, yaw, seed }, i) => {
    const look = lookOf(seed, before);
    before.push(look);
    if (before.length > 24) before.shift();
    places.set([x, y, z], i * 4);
    bits[i * 4 + 3] = Math.round((yaw % TURN + TURN) % TURN / TURN * 65535) | look << 16 | Math.floor(seed * 977.3 % 1 * 255.99) << 24;
  });
  const blocks = Array.from({ length: Math.ceil(seats.length / BLOCK) }, (_, n) => {
    const some = seats.slice(n * BLOCK, (n + 1) * BLOCK), middle = (key: 'x' | 'y' | 'z') => (Math.min(...some.map(s => s[key])) + Math.max(...some.map(s => s[key]))) / 2;
    const centre = { x: middle('x'), y: middle('y') + 1, z: middle('z') };
    return { first: n * BLOCK, count: some.length, ...centre, radius: Math.max(...some.map(s => Math.hypot(s.x - centre.x, s.y + 1 - centre.y, s.z - centre.z))) + 1.4 };
  });
  return { flags, seats, packed, bits, blocks, audience: spectators(styleOf(circuit)) };
}
/** The seats stay taken when the graphics settings change. */
const arranged = new WeakMap<readonly Seat[], ReturnType<typeof arrange>>();
/** So do the names on the suits, by the size of their picture. */
const sewn = new WeakMap<PeopleSource['kits'], Map<number, ReturnType<typeof letters>>>();

interface Body { look: Look; record: number; x: number; y: number; z: number; radius: number; pixels: number; driver: boolean }

/** Mechanics, marshals, engineers, drivers and spectators: bodies from people/, near ones in full, the far rows of the stands as pictures of them. */
export const people: LayerFactory = async (gpu, { data, lap, people: source = { gather: [], beside: [], seats: [], kits: new Map() } }) => {
  const style = styleOf(source.circuit), taken = arranged.get(source.seats) ?? arrange(source.seats, source.circuit), { flags, seats, bits, blocks, audience } = taken;
  arranged.set(source.seats, taken);
  const { device, tier } = gpu, share = tier.people, sheetSize = share < 1 ? 512 : 1024, cell = share < .75 ? [64, 96] : [72, 104];
  const response = await fetch('./supernova/people/people.bin');
  if (!response.ok) throw Error('無法載入人物模型');
  const model = readPeople(await gunzip(new Uint8Array(await response.arrayBuffer())));

  const bodiesMost = LOOKS * 2 + Math.max(PICTURES, WORKING + Math.round(FANS * share)), palettesMost = AT_WORK + Math.round(FANS * share), whoMost = 32768;
  const storage = (label: string, size: number, usage = GPUBufferUsage.STORAGE) => device.createBuffer({ label, size, usage: usage | GPUBufferUsage.COPY_DST });
  const buffers = {
    verts: storage('people', model.words.byteLength), index: storage('people indices', model.index.byteLength, GPUBufferUsage.INDEX), bones: storage('people bones', palettesMost * PALETTE_FLOATS * 4),
    bodies: storage('people bodies', bodiesMost * BODY_WORDS * 4), who: storage('people drawn', whoMost * 4), seats: storage('seats', Math.max(1, source.seats.length + flags.length) * 16),
    crowd: storage('crowd', 32, GPUBufferUsage.UNIFORM),
  };
  device.queue.writeBuffer(buffers.verts, 0, model.words);
  device.queue.writeBuffer(buffers.index, 0, model.index);

  const levels = Math.log2(sheetSize) - 2, usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST;
  const sheets = device.createTexture({ label: 'people sheets', size: [sheetSize, sheetSize, SHEETS.length + 1], mipLevelCount: levels, format: 'rgba8unorm', usage });
  const pictures = device.createTexture({ label: 'crowd', size: [cell[0] * COLUMNS, cell[1] * CAST.length, 2], mipLevelCount: 5, format: 'rgba8unorm',
    usage: usage | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.STORAGE_BINDING });
  const nothing = device.createTexture({ label: 'no crowd', size: [1, 1, 2], format: 'rgba8unorm', usage });

  const seen = bindings(device, 2, 'people', { verts: 'read array<Vert>', bones: 'read array<vec4f>', bodies: 'read array<Body>', who: 'read array<u32>', seats: 'read array<Seat>', crowd: 'uniform Crowd',
    sheets: 'texture_2d_array<f32>', pictures: 'texture_2d_array<f32>' });
  const unlit = bindings(device, 1, 'unlit', {});
  const shrinking = bindings(device, 2, 'shrink', { source: 'texture_2d<f32>', written: 'texture_storage_2d<rgba8unorm, write>' });
  const module = gpu.module('people', gpu.lighting.wgsl, gpu.casting.wgsl, gpu.occlusion.wgsl, seen.wgsl, lap.wgsl, CONSTANTS, `const VERTICES = ${model.vertices}u; const CLOTH_VERTICES = ${model.folds}u;`, LIGHTING, CASTING, roadMap, peopleSource);
  const groups = [seen.layout, lap.layout], shared = { module, groups };
  const occluded = !!(tier.occlusionSlices && tier.shadowSize);
  const [shaded, mirrored, solid, touching, hidden, fans, fansMirrored, flying, posing, shrink] = await Promise.all([
    gpu.pipeline('shadow', { ...shared, label: 'people shadows', vertex: 'personShadow' }),
    gpu.pipeline('mirror', { ...shared, label: 'people mirrored', vertex: 'personMirrored', fragment: 'mirroredPeople' }),
    gpu.litPipelines('opaque', { ...shared, label: 'people', vertex: 'person', fragment: 'people' }),
    gpu.pipeline('transparent', { ...shared, label: 'people contact', vertex: 'touching', fragment: occluded ? 'touchSole' : 'touchShade' }),
    occluded ? gpu.pipeline('occlusion', { ...shared, label: 'people occlusion', vertex: 'touching', fragment: 'touchOcclusion' }) : undefined,
    gpu.litPipelines('cutout', { ...shared, label: 'crowd', vertex: 'fan', fragment: 'watching', water: true }),
    gpu.pipeline('mirror', { ...shared, label: 'crowd mirrored', vertex: 'fanMirrored', fragment: 'mirroredFan' }),
    gpu.litPipelines('opaque', { ...shared, label: 'flags', vertex: 'flying', fragment: 'flown' }),
    device.createRenderPipelineAsync({ label: 'crowd pictures', layout: gpu.layout('crowd pictures', unlit.layout, ...groups), vertex: { module, entryPoint: 'posing' },
      fragment: { module, entryPoint: 'pictured', targets: [{ format: 'rgba8unorm' }, { format: 'rgba8unorm' }] },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' }, multisample: { count: 4 } }),
    gpu.compute({ label: 'shrink', module: gpu.module('shrink', shrinking.wgsl, shrinkSource), entry: 'shrink', groups: [shrinking.layout] }),
    ...SHEETS.map(async (name, layer) => {
      const flat = device.createTexture({ size: [sheetSize, sheetSize], mipLevelCount: levels, format: 'rgba8unorm', usage: usage | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
      await uploadImage(device, flat, `people/${name.replace(' ', '-')}.webp`);
      const encoder = device.createCommandEncoder();
      for (let mipLevel = 0; mipLevel < levels; mipLevel++) encoder.copyTextureToTexture({ texture: flat, mipLevel }, { texture: sheets, mipLevel, origin: [0, 0, layer] }, [sheetSize >> mipLevel, sheetSize >> mipLevel]);
      device.queue.submit([encoder.finish()]);
      flat.destroy();
    }),
  ] as const);
  const bound = (shown: GPUTexture) => seen.bind({ verts: { buffer: buffers.verts }, bones: { buffer: buffers.bones }, bodies: { buffer: buffers.bodies }, who: { buffer: buffers.who }, seats: { buffer: buffers.seats },
    crowd: { buffer: buffers.crowd }, sheets: sheets.createView({ dimension: '2d-array' }), pictures: shown.createView({ dimension: '2d-array' }) });
  const group = bound(pictures);

  const words = new ArrayBuffer(bodiesMost * BODY_WORDS * 4), numbers = new Float32Array(words), whole = new Uint32Array(words);
  const palettes = new Float32Array((palettesMost + 1) * PALETTE_FLOATS), who = new Uint32Array(whoMost), figure = createFigure();
  /** Writes one body: its look, its bones, and leaves the place to the caller. */
  function record(at: number, look: Look, palette: number, scale = 1, picture = 0) {
    const o = at * BODY_WORDS;
    numbers.set(look.colours, o + 16);
    whole[o + 40] = palette * PALETTE_FLOATS / 4; whole[o + 41] = picture; numbers[o + 42] = scale;
    whole[o + 43] = look.parts.includes('umbrella') ? 2 : look.parts.includes('cap') ? 1 : 0;
    return o;
  }
  await gpu.turn();
  // The looks of the crowd stand first and do not change.
  audience.forEach((look, i) => record(i, look, 0, look.scale, look.cast));

  let used = 0;
  /** Stretches of the index buffer. Parts that are worn together lie beside each other there: a mechanic is one stretch a level. */
  const runs: { first: number; count: number; entries: number[]; used: number }[] = [], known = new Map<string, number>(), sets = new WeakMap<readonly PartName[], number[][]>();
  function runsOf(parts: readonly PartName[]) {
    let set = sets.get(parts);
    if (!set) sets.set(parts, set = [0, 1, 2, 3].map(level => {
      const own: { first: number; count: number }[] = [];
      for (const { first, count } of parts.map(part => model.parts[part][level]).sort((a, b) => a.first - b.first)) { const last = own[own.length - 1]; if (last && last.first + last.count === first) last.count += count; else own.push({ first, count }); }
      return own.map(({ first, count }) => { const key = `${first}/${count}`; let run = known.get(key); if (run === undefined) { known.set(key, run = runs.length); runs.push({ first, count, entries: [], used: 0 }); } return run; });
    }));
    return set;
  }
  const close = CLOSE / share, middle = MIDDLE / share, distant = FAR / share;
  /** Puts bodies into the draw list: all that share a stretch become one draw. */
  function list(all: readonly Body[], sees: (body: Body) => boolean, coarser: number) {
    const drawn: { run: number; first: number; count: number }[] = [], touched: number[] = [];
    for (const body of all) {
      if (!sees(body)) continue;
      const { pixels } = body, own = pixels >= close ? 0 : pixels >= middle ? 1 : 2, level = pixels < distant ? 3 : Math.min(2, own + coarser);
      const edge = level ? middle : close, slide = coarser || level >= 2 ? 0 : Math.min(1, Math.max(0, 1 - (pixels / edge - 1) / SLIDE));
      const entry = body.record | Math.round(slide * 255) << 16 | level << 24;
      for (const run of runsOf(body.look.parts)[level]) { const own = runs[run]; if (!own.used) touched.push(run); own.entries[own.used++] = entry; }
    }
    const first = used;
    for (const run of touched) {
      const { entries, used: count } = runs[run];
      runs[run].used = 0;
      if (used + count > whoMost) continue;
      for (let i = 0; i < count; i++) who[used + i] = entries[i];
      drawn.push({ run, first: used, count });
      used += count;
    }
    if (used > first) device.queue.writeBuffer(buffers.who, first * 4, who, first, used - first);
    return drawn;
  }
  /** So many stand or kneel in sight: the first of `who`. */
  const feet = { count: 0 };
  function contacts(pass: GPURenderPassEncoder, pipeline: GPURenderPipeline) {
    if (!feet.count) return;
    pass.setPipeline(pipeline);
    pass.setBindGroup(2, group);
    pass.setBindGroup(3, lap.group);
    pass.draw(24, feet.count);
  }
  function draw(pass: GPURenderPassEncoder, pipeline: GPURenderPipeline, drawn: ReturnType<typeof list>, bind = group) {
    if (!drawn.length) return;
    pass.setPipeline(pipeline);
    pass.setBindGroup(2, bind);
    pass.setBindGroup(3, lap.group);
    pass.setIndexBuffer(buffers.index, 'uint16');
    for (const { run, first, count } of drawn) pass.drawIndexed(runs[run].count, count, runs[run].first, 0, first);
  }

  // Take the pictures of the crowd once.
  if (source.seats.length) {
    await gpu.turn();
    const cameras = HEIGHTS.flatMap(height => Array.from({ length: SIDES }, (_, side) => {
      const turned = side / SIDES * 2 * Math.PI, to = [Math.sin(turned) * Math.cos(height), Math.sin(height), Math.cos(turned) * Math.cos(height)], right = [Math.cos(turned), 0, -Math.sin(turned)];
      return { to, right, up: [to[1] * right[2] - to[2] * right[1], to[2] * right[0] - to[0] * right[2], to[0] * right[1] - to[1] * right[0]] };
    }));
    const bodies = CAST.flatMap(({ pose }, row) => {
      CROWD[pose](figure, SHOWN);
      writePalette(figure, palettes, row * PALETTE_FLOATS);
      // The one who shows it: with a cap or without, as most who sit like this.
      const look = audience.find(one => one.cast === row)!;
      return cameras.map(({ to, right, up }, column): Body => {
        const at = LOOKS * 2 + row * COLUMNS + column, o = record(at, look, row, 1, row * COLUMNS + column);
        for (let k = 0; k < 3; k++) numbers.set([right[k], up[k], to[k], 0], o + 4 * k);
        numbers.set([-up[1] * MIDDLE_AT, -up[1] * MIDDLE_AT, -to[1] * MIDDLE_AT, 1], o + 12);
        numbers[o + 12] = -right[1] * MIDDLE_AT;
        return { look, record: at, x: 0, y: 0, z: 0, radius: 1, pixels: MIDDLE / share * 2, driver: false };
      });
    });
    device.queue.writeBuffer(buffers.bodies, 0, words, 0, (LOOKS * 2 + PICTURES) * BODY_WORDS * 4);
    device.queue.writeBuffer(buffers.bones, 0, palettes, 0, CAST.length * PALETTE_FLOATS);
    // Four samples a texel: near a stand the pictures are enlarged, and an outline of whole texels shows its steps.
    const drawn = (format: GPUTextureFormat) => device.createTexture({ size: [pictures.width, pictures.height], format, sampleCount: 4, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    const depth = drawn('depth32float'), fine = [drawn('rgba8unorm'), drawn('rgba8unorm')];
    const level = (layer: number, baseMipLevel: number) => pictures.createView({ dimension: '2d', baseArrayLayer: layer, arrayLayerCount: 1, baseMipLevel, mipLevelCount: 1 });
    const encoder = device.createCommandEncoder();
    const pass = gpu.screenPass(encoder, { label: 'crowd pictures', colorAttachments: fine.map((texture, layer) => ({ view: texture.createView(), resolveTarget: level(layer, 0), loadOp: 'clear', storeOp: 'discard' })),
      depthStencilAttachment: { view: depth.createView(), depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'discard' } });
    pass.setBindGroup(1, unlit.bind({}));
    draw(pass, posing, list(bodies, () => true, 0), bound(nothing));
    pass.end();
    const shrunk = gpu.computePass(encoder, 'shrink');
    shrunk.setPipeline(shrink);
    for (let i = 1; i < pictures.mipLevelCount; i++) for (const layer of [0, 1]) {
      shrunk.setBindGroup(2, shrinking.bind({ source: level(layer, i - 1), written: level(layer, i) }));
      shrunk.dispatchWorkgroups(Math.ceil((pictures.width >> i) / 8), Math.ceil((pictures.height >> i) / 8));
    }
    shrunk.end();
    device.queue.submit([encoder.finish()]);
    for (const texture of [depth, ...fine]) texture.destroy();
  }

  const mood: Mood = { stir: 0, turn: 0 };

  /** A picture and its body change places a little earlier for some than for others, as wgsl/people.wgsl does: no line runs through the stand. */
  const early = (chance: number) => .82 + .18 * chance / 255;
  /** The same clothes, washed more or less often. */
  const faded = (chance: number) => .72 + .5 * (chance * 7.31 / 255 % 1);
  device.queue.writeBuffer(buffers.seats, 0, taken.packed);
  const favourite = new Color(style.colour), uniform = new ArrayBuffer(32);
  new Uint32Array(uniform)[2] = LOOKS;
  new Float32Array(uniform).set([...favourite, .5 + style.share], 4);
  device.queue.writeBuffer(buffers.crowd, 0, uniform);

  // The names on the suits: one cell for each kit, smaller by halves.
  const named = [...new Set([...source.kits.values(), ...source.teams ?? []])].filter(({ name }) => name).slice(0, CELLS * CELLS);
  const names = sewn.get(source.kits) ?? new Map<number, ReturnType<typeof letters>>();
  sewn.set(source.kits, names);
  for (let level = 0; level < levels; level++) {
    await gpu.turn();
    const size = sheetSize >> level, drawn = names.get(size) ?? letters(named, size);
    names.set(size, drawn);
    // Four bytes a texel, of which the first counts.
    device.queue.writeTexture({ texture: sheets, mipLevel: level, origin: [0, 0, SHEETS.length] }, new Uint32Array(drawn), { bytesPerRow: size * 4 }, [size, size]);
  }
  const looks = new Map<number, Look>(), kits = new Map<Kit | undefined, number>(), sorts = [...OUTFITS, 'driver'];
  function lookFor(outfit: Person['outfit'] | 'driver', seed: number, kit?: Kit) {
    if (!kits.has(kit)) kits.set(kit, kits.size);
    const key = seed + sorts.indexOf(outfit) + sorts.length * kits.get(kit)!, known = looks.get(key);
    if (known) return known;
    const look = dress(outfit, seed, kit);
    look.colours[23] = kit ? named.indexOf(kit) + 1 : 0;
    looks.set(key, look);
    return look;
  }
  const own = new Map<Look, Look>();
  function unhooded(look: Look) { let without = own.get(look); if (!without) own.set(look, without = { ...look, parts: look.parts.filter(part => part !== 'yoke') }); return without; }
  const FIRST = LOOKS * 2;
  const ticks = new Float64Array(CAST.length * MOMENTS).fill(NaN);
  let everybody: Person[] = [], bodies: Body[] = [], count = 0, palette = 0;
  /** The bones of those who have not moved since the last frame, as far as their figures are arrays of their own. */
  const still = new WeakMap<Figure, { figure: Figure; bones: Float32Array; fingers: boolean }>();
  function bend(from: Figure, at: number, fingers: boolean) {
    let kept = still.get(from);
    if (!kept) still.set(from, kept = { figure: createFigure(), bones: new Float32Array(PALETTE_FLOATS), fingers: !fingers });
    let same = kept.fingers === fingers;
    for (let i = 0; same && i < from.length; i++) same = kept.figure[i] === from[i];
    if (!same) { writePalette(from, kept.bones, 0, fingers); kept.figure.set(from); kept.fingers = fingers; }
    palettes.set(kept.bones, at);
  }
  function add(look: Look, from: Figure | number, scale: number, at: { x: number; y: number; z: number }, radius: number, pixels: number, driver = false) {
    const number = typeof from === 'number' ? from : palette;
    if (typeof from !== 'number') bend(from, palette++ * PALETTE_FLOATS, pixels * share > FINGERS);
    const index = FIRST + count++;
    bodies.push({ look, record: index, ...at, radius, pixels, driver });
    return record(index, look, number, scale);
  }
  const standing = (o: number, { x, y, z, yaw }: { x: number; y: number; z: number; yaw: number }, scale: number) => {
    const c = Math.cos(yaw) * scale, s = Math.sin(yaw) * scale;
    numbers.set([c, 0, -s, 0, 0, scale, 0, 0, s, 0, c, 0, x, y, z, 1], o);
  };

  function gather(view: FrameView) {
    const { frame, poses } = data, { clip, eye } = FRAME, row = (k: number) => [frame[clip + k], frame[clip + 4 + k], frame[clip + 8 + k]], [across, up, ahead] = [row(0), row(1), row(3)];
    const ex = frame[eye], ey = frame[eye + 1], ez = frame[eye + 2], wide = Math.hypot(...across), high = Math.hypot(...up), perMetre = high * view.height / 2;
    const shows = (x: number, y: number, z: number, r: number) => {
      const dx = x - ex, dy = y - ey, dz = z - ez, w = ahead[0] * dx + ahead[1] * dy + ahead[2] * dz;
      return w > -r && Math.abs(across[0] * dx + across[1] * dy + across[2] * dz) < w + r * (1 + wide) && Math.abs(up[0] * dx + up[1] * dy + up[2] * dz) < w + r * (1 + high);
    };
    if (view.first) everybody = source.gather.flatMap(from => [...from(view)]);
    bodies = []; count = 0; palette = CAST.length * MOMENTS; used = 0;
    for (const person of [...everybody, ...source.beside]) {
      const { x, y, z, scale, outfit, seed, kit } = person, far = norm(x - ex, y + 1 - ey, z - ez), pixels = perMetre * 1.78 * scale / Math.max(.3, far);
      if (pixels < 5 || palette >= AT_WORK - view.cars.length || (far > AROUND && !shows(x, y + 1, z, 1.4))) continue;
      standing(add(lookFor(outfit, seed, kit), person.figure, scale, { x, y: y + .95 * scale, z }, 1.35, pixels), person, scale);
    }
    view.cars.forEach((car, i) => {
      const kit = 'carId' in car ? source.kits.get(car.carId) : 'team' in view.view ? source.teams?.[(view.view.team + (i >> 1)) % source.teams.length] : undefined;
      if (!kit || palette >= AT_WORK || 'visible' in car && !car.visible) return;
      const o = (1 + i * CAR_JOINTS) * POSE_FLOATS, [x, y, z] = [poses[o + 12], poses[o + 13] + .6, poses[o + 14]], far = Math.hypot(x - ex, y - ey, z - ez), pixels = perMetre * 1.78 / Math.max(.3, far);
      if (pixels < 24 || (far > AROUND && !shows(x, y, z, 2.6))) return;
      // As mesh.wgsl turns the wheel: by the angle between the left front upright and the chassis.
      const wheel = (1 + i * CAR_JOINTS + 5) * POSE_FLOATS + 8, unit = (at: number) => { const l = Math.hypot(poses[at], poses[at + 1], poses[at + 2]) || 1; return [poses[at] / l, poses[at + 1] / l, poses[at + 2] / l]; };
      const [a, b] = [unit(o), unit(wheel)], steer = Math.asin(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))), speed = poses[o + 19];
      const look = lookFor('driver', (('carId' in car ? car.carId : 0) * .381 + .17) % 1, kit), [, hy, hz] = DRIVER.head, head = [0, 1, 2].map(k => poses[o + 12 + k] + hy * poses[o + 4 + k] + hz * poses[o + 8 + k]);
      // The camera at the driver's eyes is inside the hood.
      const inside = Math.hypot(head[0] - ex, head[1] - ey, head[2] - ez) < .3;
      const own = o + 7 * POSE_FLOATS + 16;
      drive(figure, -9 * steer, headLean(speed * speed * steer / (3.6 * (1 + (speed / 45) ** 2))),
        { yaw: poses[own], nod: poses[own + 1], bob: poses[own + POSE_FLOATS + 3], up: 'pitService' in car ? handsUp(car) : 0 });
      numbers.set(poses.subarray(o, o + 16), add(inside ? unhooded(look) : look, figure, 1, { x, y, z }, 1.1, pixels, true));
    });
    // The stands: whoever is large enough on the picture is a body, the nearest first when there are too many.
    const rain = 'rain' in view.view ? view.view.rain : 0, wet = .82 * Math.min(1, Math.max(rain, frame[FRAME.wet] * .6) * 3), most = Math.round(FANS * share);
    let reach = Math.min(260, perMetre * 1.35 * share / SEATED);
    const near: { i: number; far: number }[] = [];
    for (const block of blocks) {
      if (norm(block.x - ex, block.y - ey, block.z - ez) > reach + block.radius || !shows(block.x, block.y, block.z, block.radius)) continue;
      for (let i = block.first; i < block.first + block.count; i++) {
        const { x, y, z } = seats[i], size = audience[(bits[i * 4 + 3] >>> 16 & 255) + ((bits[i * 4 + 3] >>> 24) / 255 < wet ? LOOKS : 0)].scale, far = norm(x - ex, y + MIDDLE_AT * size - ey, z - ez) / early(bits[i * 4 + 3] >>> 24);
        if (far < reach && shows(x, y + .8, z, 1)) near.push({ i, far });
      }
    }
    if (near.length > most) { near.sort((a, b) => a.far - b.far); reach = near[most].far; near.length = most; }
    const { time } = view.view, posed = new Set<number>();
    let lively = 0;
    if (view.first && near.length) source.stands?.follow(view.cars.filter((car): car is CarRenderState => 'surface' in car), time);
    for (const { i, far } of near) {
      const word = bits[i * 4 + 3], chance = word >>> 24, look = audience[(word >>> 16 & 255) + (chance / 255 < wet ? LOOKS : 0)], at = look.cast * MOMENTS + chance % MOMENTS, own = palette++ * PALETTE_FLOATS, top = palettesMost * PALETTE_FLOATS, { x, y, z } = seats[i], { pose, wet: shelters } = CAST[look.cast];
      if (!posed.has(at)) {
        posed.add(at);
        // 30 times a second, half of them in each frame.
        const tick = Math.floor(time * 30 + at * .5);
        if (ticks[at] !== tick) { ticks[at] = tick; (CROWD[CALM[pose]] as (f: Figure, t: number, k: number) => void)(figure, tick / 30 + (chance % MOMENTS) * 2.1 + look.cast, chance % MOMENTS); writePalette(figure, palettes, at * PALETTE_FLOATS, perMetre * share / far > 110); }
      }
      palettes.copyWithin(own, at * PALETTE_FLOATS, (at + 1) * PALETTE_FLOATS);
      if (source.stands) {
        source.stands.of(i, mood);
        turnHead(palettes, own, mood.turn);
        if (mood.stir > 0 && !shelters && pose !== 'film' && lively < LIVELY * share) {
          lively++;
          cheering(figure, mood, CALM[pose] !== 'stand', time, source.seats[i].seed);
          writePalette(figure, palettes, top);
          mingle(palettes, own, top, span(mood.stir, 0, .4));
        }
      }
      const o = add(look, own / PALETTE_FLOATS, look.scale, { x, y: y + .8, z }, 1.2, perMetre * 1.78 * look.scale / far), fade = faded(chance);
      for (let k = 16; k < 19; k++) numbers[o + k] *= fade;
      standing(o, seats[i], look.scale);
    }
    device.queue.writeBuffer(buffers.crowd, 0, new Float32Array([source.seats.length ? reach : 0, wet]));
    if (count) device.queue.writeBuffer(buffers.bodies, FIRST * BODY_WORDS * 4, words, FIRST * BODY_WORDS * 4, count * BODY_WORDS * 4);
    device.queue.writeBuffer(buffers.bones, 0, palettes, 0, palette * PALETTE_FLOATS);
    for (const { driver, pixels, record: at } of bodies) if (!driver && pixels > 40 && used < whoMost) who[used++] = at;
    feet.count = used;
    if (used) device.queue.writeBuffer(buffers.who, 0, who, 0, used);
  }
  function drawFans(pass: GPURenderPassEncoder, pipeline: GPURenderPipeline, sees: Sees) {
    const shown = blocks.filter(block => sees(block, block.radius));
    if (!shown.length) return;
    pass.setPipeline(pipeline);
    pass.setBindGroup(2, group);
    pass.setBindGroup(3, lap.group);
    for (let i = 0; i < shown.length; i++) {
      const { first } = shown[i];
      let { count } = shown[i];
      while (i + 1 < shown.length && shown[i + 1].first === first + count) count += shown[++i].count;
      pass.draw(6, count, 0, first);
    }
  }

  return {
    before(_, view) { gather(view); },
    draw: {
      // What is not two texels large leaves no shadow to see. Larger boxes take simpler bodies.
      shadow(pass, _, sees, { texel }) { draw(pass, shaded, list(bodies, body => .5 > 2 * texel && sees(body, body.radius), texel > .02 ? 2 : 1)); },
      mirror(pass, _, sees) { draw(pass, mirrored, list(bodies, body => sees(body, body.radius), 1)); drawFans(pass, fansMirrored, sees); },
      opaque(pass, view, sees) {
        draw(pass, solid[+view.floodlit], list(bodies, body => sees(body, body.radius), 0));
        if (!flags.length) return;
        pass.setPipeline(flying[+view.floodlit]);
        pass.setBindGroup(2, group);
        pass.setBindGroup(3, lap.group);
        pass.draw(FLAG_VERTICES, flags.length, 0, seats.length);
      },
      cutout(pass, view, sees) { drawFans(pass, fans[+view.floodlit], sees); },
      transparent(pass) { contacts(pass, touching); },
      occlusion(pass) { if (hidden) contacts(pass, hidden); },
    },
    dispose() {
      for (const buffer of Object.values(buffers)) buffer.destroy();
      for (const texture of [sheets, pictures, nothing]) texture.destroy();
    },
  };
};
