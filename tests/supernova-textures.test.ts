import { afterAll, beforeAll, expect, test } from 'bun:test';
import { getLayout } from '../src/data/tracks';
import { pack } from '../src/supernova/mesh';
import { POSE_FLOATS, RACE_CAPACITY, SceneData } from '../src/supernova/pose';
import { createSceneGpu } from '../src/supernova/render/gpu';
import type { Stage } from '../src/supernova/render/layer';
import { LAYERS } from '../src/supernova/render/layers';
import { renderTier } from '../src/supernova/render/quality';
import { createRoadInputs } from '../src/supernova/render/roadInputs';
import { landOf } from './supernova-circuit/land';

/** What every WebGPU device grants, and all that this renderer asks for. */
const LIMIT = 16;
/** What the shared bind groups leave of them, as render/layer.ts tells whoever writes a layer. */
const FREE: Record<Stage, number> = { probe: 16, shadow: 16, mirror: 16, opaque: 10, road: 10, cutout: 10, sky: 10, transparent: 10, occlusion: 15, air: 9, near: 9 };

const globals = globalThis as unknown as Record<string, unknown>, names = ['GPUBufferUsage', 'GPUTextureUsage', 'fetch', 'createImageBitmap', 'OffscreenCanvas'];
const before = names.map(name => globals[name]);
beforeAll(() => {
  const flags = new Proxy({}, { get: () => 1 });
  Object.assign(globals, { GPUBufferUsage: flags, GPUTextureUsage: flags, fetch: async (url: string) => { const file = Bun.file(new URL(url, new URL('../public/', import.meta.url))); return { ok: true, blob: async () => ({}), arrayBuffer: () => file.arrayBuffer(), json: () => file.json() }; },
    createImageBitmap: async () => ({ close() {} }), OffscreenCanvas: class { getContext() { return { drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(4) }) }; } } });
});
afterAll(() => names.forEach((name, i) => { globals[name] = before[i]; }));

/** Takes every call and answers with itself. */
const anything: unknown = new Proxy(() => {}, { get: (_, key) => key === 'then' ? undefined : anything, apply: () => anything });
/** A device that counts the textures of every pipeline made with it, the bytes sent to it and what is not freed. */
function recorder() {
  const pipelines: { label: string; textures: number }[] = [], alive = new Map<object, string>(), sent = { bytes: 0 };
  const resource = ({ label = '', size }: { label?: string; size?: number | number[] }) => {
    const [width, height] = Array.isArray(size) ? size : [1, 1];
    const one = { width, height, createView: () => ({}), destroy() { alive.delete(one); }, unmap() {}, getMappedRange: () => new ArrayBuffer(typeof size === 'number' ? size : 0) };
    alive.set(one, label);
    return one;
  };
  const made = ({ label = '', layout }: { label?: string; layout: number }) => { pipelines.push({ label, textures: layout }); return Promise.resolve({}); };
  const device = {
    createBuffer: resource, createTexture: resource, createSampler: () => ({}), createShaderModule: () => ({}), createBindGroup: () => ({}),
    createBindGroupLayout: ({ entries }: GPUBindGroupLayoutDescriptor) => [...entries].filter(({ texture }) => texture).length,
    createPipelineLayout: ({ bindGroupLayouts }: { bindGroupLayouts: number[] }) => bindGroupLayouts.reduce((sum, textures) => sum + textures, 0),
    createRenderPipelineAsync: made, createComputePipelineAsync: made,
    createCommandEncoder: () => anything, queue: { submit() {}, copyExternalImageToTexture() {},
      writeBuffer(_: object, __: number, data: Float32Array, ___ = 0, count?: number) { sent.bytes += count === undefined ? data.byteLength : count * data.BYTES_PER_ELEMENT; },
      writeTexture(_: object, data: Uint8Array) { sent.bytes += data.byteLength; } },
  } as unknown as GPUDevice;
  return { device, pipelines, alive, sent };
}

test('no shader reads more textures than every device grants, and the shared groups leave a layer what layer.ts promises', async () => {
  for (const quality of ['low', 'ultra'] as const) {
    const { device, pipelines } = recorder();
    const { gpu } = createSceneGpu(device, renderTier({ quality, graphics: {} }), {} as GPUBuffer, {} as GPUBuffer);
    const module = {} as GPUShaderModule;
    for (const stage of Object.keys(FREE) as Stage[]) await gpu.pipeline(stage, { label: stage, module, vertex: 'v' });
    expect(Object.fromEntries(pipelines.map(({ label, textures }) => [label, LIMIT - textures]))).toEqual(FREE);
    pipelines.length = 0;
    // With a race on a circuit, for the layers that draw nothing in the showroom.
    const track = { ...pack([]), batches: [] }, race = { cars: new Map(), full: pack([]) };
    const models = { teams: [], circuits: [], track, lamps: new Float32Array(), layout: getLayout('silverstone'), race };
    const data = new SceneData(models.lamps, undefined, RACE_CAPACITY), lap = await createRoadInputs(gpu, data.road);
    await Promise.all(LAYERS.map(create => create(gpu, { models, data, lap })));
    for (const label of ['props', 'marks', 'puffs', 'confetti', 'people', 'crowd']) expect(pipelines.map(p => p.label)).toContain(label);
    expect(pipelines.length).toBeGreaterThan(50);
    expect(pipelines.filter(({ textures }) => textures > LIMIT)).toEqual([]);
  }
});

test('monaco: a renderer for other settings takes over what the circuit decides, and the last of the two frees it', async () => {
  const layout = getLayout('monaco'), { device, alive, sent } = recorder(), race = { cars: new Map(), full: pack([]) };
  const models = { teams: [], circuits: [], track: { ...pack([]), batches: [] }, lamps: new Float32Array(), layout, race, land: await landOf(layout) };
  const build = async (quality: 'high' | 'medium') => {
    const before = sent.bytes, { gpu, dispose } = createSceneGpu(device, renderTier({ quality, graphics: {} }), {} as GPUBuffer, {} as GPUBuffer);
    const data = new SceneData(models.lamps, layout, RACE_CAPACITY), lap = await createRoadInputs(gpu, data.road), layers = await Promise.all(LAYERS.map(create => create(gpu, { models, data, lap })));
    return { bytes: sent.bytes - before, dispose() { for (const part of [...layers, lap]) part.dispose(); dispose(); } };
  };
  const first = await build('high'), fleet = [...alive.values()].filter(label => label === 'boats').length, second = await build('medium');
  // 73 MB, then 7.
  expect(second.bytes).toBeLessThan(first.bytes / 5);
  first.dispose();
  expect([...alive.values()].filter(label => label === 'boats').length).toBe(fleet);
  second.dispose();
  expect([...alive.values()]).toEqual([]);
}, 60_000);
