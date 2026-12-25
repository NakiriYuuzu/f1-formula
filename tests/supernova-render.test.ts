import { expect, test } from 'bun:test';
import { Matrix4, Vector3 } from 'three';
import { mirrored } from '../src/supernova/render/behind';
import { bindings } from '../src/supernova/render/bindings';
import { CASCADES, FRAME, FRAME_FLOATS, FRAME_WGSL, LAMP_MAPS, setFrame } from '../src/supernova/render/frame';
import { perSize } from '../src/supernova/render/perSize';
import { shared } from '../src/supernova/render/shared';
import { LAYERS } from '../src/supernova/render/layers';
import { byPart, CAR_PARTS } from '../src/supernova/render/layers/cars';
import { atmosphere } from '../src/supernova/render/layers/atmosphere';
import { PRESETS } from '../src/core/graphics';
import { DynamicResolution, renderTier } from '../src/supernova/render/quality';
import { VERTEX_FLOATS, finishes } from '../src/supernova/mesh';
import { batchTrack } from '../src/supernova/trackBatches';

test('Frame offsets follow the WGSL uniform rules, and the struct names every field', () => {
  // A vec3f starts on 16 bytes and the scalar after it fills the gap; matrices and arrays start on 16 bytes.
  expect(FRAME.unproject).toBe(32);
  expect([FRAME.eye, FRAME.time, FRAME.sun, FRAME.night]).toEqual([48, 51, 52, 55]);
  expect([FRAME.size, FRAME.wet, FRAME.dt, FRAME.cars]).toEqual([56, 58, 59, 60]);
  expect([FRAME.cars, FRAME.near, FRAME.sunDepth, FRAME.cascades]).toEqual([60, 61, 62, 64]);
  expect([FRAME.lamps, FRAME.lampShadows, FRAME.lampStrength, FRAME.roadPlane]).toEqual([76, 108, 112, 116]);
  for (const field of ['eye', 'sun', 'probe', 'cascades', 'lamps', 'roadPlane', 'land'] as const) expect(FRAME[field] % 4).toBe(0);
  expect(FRAME_FLOATS % 4).toBe(0);
  for (const name of Object.keys(FRAME)) expect(FRAME_WGSL).toContain(`  ${name}: `);
  const data = new Float32Array(FRAME_FLOATS);
  setFrame(data, { sun: [1, 2, 3], night: 4 });
  expect([...data.subarray(FRAME.sun, FRAME.sun + 5)]).toEqual([1, 2, 3, 4, 0]);
});

test('a bindings table numbers its layout and its WGSL alike, and rejects an unknown type', () => {
  const made: unknown[] = [];
  const device = {
    createBindGroupLayout: (d: GPUBindGroupLayoutDescriptor) => { made.push(...d.entries); return {}; },
    createBindGroup: (d: GPUBindGroupDescriptor) => d,
  } as unknown as GPUDevice;
  const own = bindings(device, 2, 'own', { height: 'texture_2d<f32>', depth: 'texture_depth_multisampled_2d', trees: 'read array<Tree>',
    seen: 'read_write array<u32>', output: 'texture_storage_3d<rgba16float, write>', wind: 'uniform Wind',
    distances: 'unfilterable texture_2d<f32>', nearest: 'nearest sampler' });
  expect(own.wgsl.split('\n')).toEqual([
    '@group(2) @binding(0) var height: texture_2d<f32>;',
    '@group(2) @binding(1) var depth: texture_depth_multisampled_2d;',
    '@group(2) @binding(2) var<storage, read> trees: array<Tree>;',
    '@group(2) @binding(3) var<storage, read_write> seen: array<u32>;',
    '@group(2) @binding(4) var output: texture_storage_3d<rgba16float, write>;',
    '@group(2) @binding(5) var<uniform> wind: Wind;',
    '@group(2) @binding(6) var distances: texture_2d<f32>;',
    '@group(2) @binding(7) var nearest: sampler;',
  ]);
  expect(made).toMatchObject([
    { binding: 0, texture: { viewDimension: '2d' } }, { binding: 1, texture: { sampleType: 'depth', multisampled: true } },
    { binding: 2, visibility: 7, buffer: { type: 'read-only-storage' } }, { binding: 3, visibility: 6, buffer: { type: 'storage' } },
    { binding: 4, storageTexture: { format: 'rgba16float', viewDimension: '3d' } }, { binding: 5, buffer: { type: 'uniform' } },
    { binding: 6, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } }, { binding: 7, sampler: { type: 'non-filtering' } },
  ]);
  const resource = {} as GPUTextureView;
  const group = own.bind({ height: resource, depth: resource, trees: resource, seen: resource, output: resource, wind: resource, distances: resource, nearest: resource });
  expect((group as unknown as GPUBindGroupDescriptor).entries).toHaveLength(8);
  expect(() => bindings(device, 2, 'wrong', { height: 'texture_2d<i32>' })).toThrow('texture_2d<i32>');
});

test('track batches keep every triangle once and never mix solid, road, ground and cut-out finishes', () => {
  const kinds = [finishes.asphalt, finishes.meshFence, finishes.barrier, finishes.sand, finishes.meshFence, finishes.grass, finishes.roadPaint];
  const vertices = new Float32Array(kinds.length * 3 * VERTEX_FLOATS);
  kinds.forEach((kind, i) => { for (let v = 3 * i; v < 3 * i + 3; v++) vertices.set([v, 0, i < 4 ? 0 : 900], v * VERTEX_FLOATS), vertices[v * VERTEX_FLOATS + 11] = kind; });
  const mesh = batchTrack({ vertices, indices: Uint32Array.from({ length: kinds.length * 3 }, (_, i) => i) });
  expect([...mesh.indices].sort((a, b) => a - b)).toEqual(Array.from({ length: kinds.length * 3 }, (_, i) => i));
  const drawn = mesh.batches.map(({ group, start, count }) => ({ group,
    kinds: [...new Set(Array.from(mesh.indices.subarray(start, start + count), v => vertices[v * VERTEX_FLOATS + 11]))] }));
  expect(drawn).toEqual([
    { group: 'road', kinds: [finishes.asphalt] }, { group: 'fence', kinds: [finishes.meshFence] }, { group: 'solid', kinds: [finishes.barrier] },
    { group: 'ground', kinds: [finishes.sand] }, { group: 'fence', kinds: [finishes.meshFence] }, { group: 'ground', kinds: [finishes.grass] },
    { group: 'road', kinds: [finishes.roadPaint] },
  ]);
});

test('a car close by is drawn finish by finish: every triangle once, each by the shader that knows it', () => {
  // Metalness, finish and joint of each triangle. Joints 2 to 5 turn, 6 to 9 only steer.
  const kinds = [[.12, finishes.carbon, 1], [0, finishes.rubber, 2], [.12, finishes.carbon, 3], [.12, finishes.frontWing, 1], [.6, finishes.frontWing, 1],
    [.6, finishes.paint, 1], [.12, finishes.paint, 7], [.8, finishes.brake, 5], [.9, 0, 1], [0, finishes.rainLight, 1]];
  const vertices = new Float32Array(kinds.length * 3 * VERTEX_FLOATS);
  kinds.forEach((kind, i) => { for (let v = 3 * i; v < 3 * i + 3; v++) vertices.set(kind, v * VERTEX_FLOATS + 10); });
  const { mesh, starts } = byPart({ vertices, indices: Uint32Array.from({ length: kinds.length * 3 }, (_, i) => i) });
  const order = [...mesh.indices].filter((_, i) => i % 3 === 0).map(i => i / 3);
  expect(CAR_PARTS.map((part, i) => [part, order.slice(starts[i] / 3, starts[i + 1] / 3)])).toEqual([
    ['carPaint', [5]], ['carCarbon', [0, 3, 6]], ['carWing', [4]], ['carTyre', [1]], ['carWheel', [2, 7]], ['carBody', [8, 9]]]);
  expect([...mesh.indices]).toEqual(order.flatMap(i => [3 * i, 3 * i + 1, 3 * i + 2]));
});

test('graphics settings choose the tier; every item switches on its own', () => {
  const tiers = PRESETS.map(quality => renderTier({ quality, graphics: {} }));
  expect(tiers.every(tier => tier.samples === 4 && tier.shadowSize > 0)).toBe(true);
  expect(tiers.map(tier => tier.shadowReach.length)).toEqual([2, 3, 3, 3, 3]);
  expect(renderTier({ quality: 'ultra', graphics: { sunShadows: 'off', lampShadows: 'off', antialias: 'off' } }))
    .toEqual({ ...tiers[3], shadowSize: 0, shadowReach: [22, 110], shadowTaps: 8, lampShadows: 0, lampShadowSize: 512, samples: 1 });
  // What the shaders and the frame block have room for.
  for (const { shadowReach, lampShadows, maxPixels } of tiers) {
    expect(shadowReach.length).toBeLessThanOrEqual(CASCADES);
    expect(lampShadows).toBeLessThanOrEqual(LAMP_MAPS);
    expect(maxPixels).toBeLessThanOrEqual(3840 * 2160);
  }
});

test('dynamic resolution settles inside the budget, returns when the load is gone and never passes its limits', () => {
  const resolution = new DynamicResolution({ minScale: .6, frameRate: 60 });
  // A frame costs a fixed part and a part for each pixel.
  const run = (fixed: number, pixels: number) => {
    const scales: number[] = [];
    for (let i = 0; i < 1500; i++) {
      resolution.timed(fixed + pixels * resolution.scale ** 2);
      if (scales.at(-1) !== resolution.scale) scales.push(resolution.scale);
    }
    return scales;
  };
  expect(run(2, 8)).toEqual([1]);
  const heavy = run(3, 14);
  expect(3 + 14 * resolution.scale ** 2).toBeLessThan(13.5);
  expect(resolution.scale).toBeGreaterThan(.75);
  expect(heavy.length).toBeLessThan(5);
  run(5, 60);
  expect(resolution.scale).toBe(.6);
  run(1, 5);
  expect(resolution.scale).toBe(1);
  // Another rate moves the budget, and without one every frame is drawn whole, however long it takes.
  resolution.follow({ minScale: .6, frameRate: 120 });
  run(1, 9);
  expect(1 + 9 * resolution.scale ** 2).toBeLessThan(6.75);
  resolution.follow({ minScale: .6, frameRate: 30 });
  expect(run(3, 18).at(-1)).toBe(1);
  resolution.follow({ minScale: .6, frameRate: 0 });
  expect(run(5, 60)).toEqual([1]);
});

test('a view size is kept while a frame uses it, and freed one frame later', () => {
  const freed: string[] = [];
  const sized = perSize((width, height) => ({ dispose() { freed.push(`${width}x${height}`); } }));
  const full = sized.get({ first: true, width: 8, height: 4 });
  expect(sized.get({ first: false, width: 8, height: 4 })).toBe(full);
  const half = sized.get({ first: true, width: 4, height: 4 });
  expect(freed).toEqual([]);
  expect(sized.get({ first: true, width: 4, height: 4 })).toBe(half);
  expect(freed).toEqual(['8x4']);
  sized.dispose();
  expect(freed).toEqual(['8x4', '4x4']);
});

test('what the graphics settings do not change is made once for the renderer that draws and the one that follows it, and freed with the last', () => {
  const said: string[] = [], device = {} as GPUDevice, circuit = { name: 'spa' };
  const create = shared((_, { name }: { name: string }) => { said.push(`make ${name}`); return { draw: () => name, dispose() { said.push(`free ${name}`); } }; });
  const first = create(device, circuit), second = create(device, circuit), other = create(device, { name: 'monza' });
  first.dispose();
  expect([second.draw(), other.draw()]).toEqual(['spa', 'monza']);
  expect(said).toEqual(['make spa', 'make monza']);
  second.dispose();
  expect(said).toEqual(['make spa', 'make monza', 'free spa']);
  // The next race on the same models begins anew.
  create(device, circuit);
  expect(said.at(-1)).toBe('make spa');
});

test('the haze is drawn before the layers that bring their own: over the wire fence it would count a second time', () => {
  expect(LAYERS[0]).toBe(atmosphere);
});

test('the driver sees in each mirror what is behind him on that side: outside out, up up, by the frame that draws a scene turned over', () => {
  const chassis = new Matrix4().makeRotationY(.7).setPosition(1200, 40, -800), level = -260, tyre = { left: new Vector3(.8, .7, -1.95), right: new Vector3(-.8, .7, -1.95) };
  for (const side of [0, 1]) {
    const { sees, fields: { clip, unproject, eye } } = mirrored(chassis.elements, side, level), to = new Matrix4().fromArray(clip), outside = side ? -1 : 1;
    // As turnedOver() and projectWorld() have it.
    const picture = (x: number, y: number, z: number) => {
      const at = new Vector3(x, y, z).applyMatrix4(chassis), [px, py, , w] = [at.x - eye[0], 2 * level - at.y - eye[1], at.z - eye[2]].reduce((sum, v, k) => sum.map((s, i) => s + v * to.elements[4 * k + i]), [0, 0, 0, 0]);
      return { x: px / w, y: py / w, w, seen: sees(at, 0) };
    };
    const beside = picture(outside * 5, .7, -40), farther = picture(outside * 9, .7, -40), higher = picture(outside * 5, 2, -40), own = side ? tyre.right : tyre.left;
    expect(beside).toMatchObject({ seen: true }); expect(farther.seen).toBe(true);
    expect(Math.sign(farther.x - beside.x)).toBe(-outside); expect(higher.y).toBeGreaterThan(beside.y);
    expect(Math.abs(picture(own.x, own.y, own.z).x)).toBeLessThan(.6);
    expect(picture(outside * 5, .7, 30).seen).toBe(false);
    // A pixel's ray leads back to what it shows.
    const ray = new Vector3(...[0, 1, 2].map(k => unproject[k] * beside.x + unproject[4 + k] * beside.y + unproject[8 + k])), at = new Vector3(outside * 5, .7, -40).applyMatrix4(chassis);
    expect(ray.normalize().distanceTo(new Vector3(at.x - eye[0], 2 * level - at.y - eye[1], at.z - eye[2]).normalize())).toBeLessThan(1e-6);
    let some = 0;
    for (let i = 0; i < 400; i++) {
      const p = picture(outside * (i * .377 % 40 - 12), i * .11 % 9, -3 - i * .73 % 90);
      if (Math.max(Math.abs(p.x), Math.abs(p.y)) < 1) some++;
      expect(p.seen).toBe(Math.max(Math.abs(p.x), Math.abs(p.y)) < 1);
    }
    expect(some).toBeGreaterThan(10);
  }
});
