import { expect, test } from 'bun:test';
import { bindings } from '../src/supernova/render/bindings';
import { FRAME, FRAME_FLOATS, FRAME_WGSL, setFrame } from '../src/supernova/render/frame';
import { VERTEX_FLOATS, finishes } from '../src/supernova/mesh';
import { batchTrack } from '../src/supernova/trackBatches';

test('Frame offsets follow the WGSL uniform rules, and the struct names every field', () => {
  // A vec3f starts on 16 bytes and the scalar after it fills the gap; matrices and arrays start on 16 bytes.
  expect(FRAME.unproject).toBe(32);
  expect([FRAME.eye, FRAME.time, FRAME.sun, FRAME.night]).toEqual([48, 51, 52, 55]);
  expect([FRAME.size, FRAME.wet, FRAME.dt, FRAME.cars]).toEqual([56, 58, 59, 60]);
  expect([FRAME.lamps, FRAME.roadPlane]).toEqual([64, 96]);
  for (const field of ['eye', 'sun', 'probe', 'earth', 'lamps', 'roadPlane'] as const) expect(FRAME[field] % 4).toBe(0);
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
    seen: 'read_write array<u32>', output: 'texture_storage_3d<rgba16float, write>', wind: 'uniform Wind' });
  expect(own.wgsl.split('\n')).toEqual([
    '@group(2) @binding(0) var height: texture_2d<f32>;',
    '@group(2) @binding(1) var depth: texture_depth_multisampled_2d;',
    '@group(2) @binding(2) var<storage, read> trees: array<Tree>;',
    '@group(2) @binding(3) var<storage, read_write> seen: array<u32>;',
    '@group(2) @binding(4) var output: texture_storage_3d<rgba16float, write>;',
    '@group(2) @binding(5) var<uniform> wind: Wind;',
  ]);
  expect(made).toMatchObject([
    { binding: 0, texture: { viewDimension: '2d' } }, { binding: 1, texture: { sampleType: 'depth', multisampled: true } },
    { binding: 2, visibility: 7, buffer: { type: 'read-only-storage' } }, { binding: 3, visibility: 6, buffer: { type: 'storage' } },
    { binding: 4, storageTexture: { format: 'rgba16float', viewDimension: '3d' } }, { binding: 5, buffer: { type: 'uniform' } },
  ]);
  const resource = {} as GPUTextureView;
  const group = own.bind({ height: resource, depth: resource, trees: resource, seen: resource, output: resource, wind: resource });
  expect((group as unknown as GPUBindGroupDescriptor).entries).toHaveLength(6);
  expect(() => bindings(device, 2, 'wrong', { height: 'texture_2d<i32>' })).toThrow('texture_2d<i32>');
});

test('track batches keep every triangle once and never mix solid with cut-out finishes', () => {
  const kinds = [finishes.asphalt, finishes.leaves, finishes.meshFence, finishes.spectator, finishes.barrier, finishes.leaves];
  const vertices = new Float32Array(kinds.length * 3 * VERTEX_FLOATS);
  kinds.forEach((kind, i) => { for (let v = 3 * i; v < 3 * i + 3; v++) vertices.set([v, 0, i < 5 ? 0 : 900], v * VERTEX_FLOATS), vertices[v * VERTEX_FLOATS + 11] = kind; });
  const mesh = batchTrack({ vertices, indices: Uint32Array.from({ length: kinds.length * 3 }, (_, i) => i) });
  expect([...mesh.indices].sort((a, b) => a - b)).toEqual(Array.from({ length: kinds.length * 3 }, (_, i) => i));
  const drawn = mesh.batches.map(({ group, start, count }) => ({ group,
    kinds: [...new Set(Array.from(mesh.indices.subarray(start, start + count), v => vertices[v * VERTEX_FLOATS + 11]))] }));
  expect(drawn).toEqual([
    { group: 'solid', kinds: [finishes.asphalt, finishes.barrier] }, { group: 'leaves', kinds: [finishes.leaves] },
    { group: 'fence', kinds: [finishes.meshFence] }, { group: 'crowd', kinds: [finishes.spectator] }, { group: 'leaves', kinds: [finishes.leaves] },
  ]);
});
