import { afterAll, beforeAll, expect, test } from 'bun:test';
import { getLayout } from '../src/data/tracks';
import { pack } from '../src/supernova/mesh';
import { POSE_FLOATS, RACE_CAPACITY, SceneData } from '../src/supernova/pose';
import { createSceneGpu } from '../src/supernova/render/gpu';
import type { Stage } from '../src/supernova/render/layer';
import { LAYERS } from '../src/supernova/render/layers';
import { renderTier } from '../src/supernova/render/quality';
import { createRoadInputs } from '../src/supernova/render/roadInputs';

/** What every WebGPU device grants, and all that this renderer asks for. */
const LIMIT = 16;
/** What the shared bind groups leave of them, as render/layer.ts tells whoever writes a layer. */
const FREE: Record<Stage, number> = { probe: 16, shadow: 16, mirror: 16, opaque: 10, road: 10, cutout: 10, sky: 10, transparent: 10, occlusion: 15, air: 9, near: 9 };

const globals = globalThis as unknown as Record<string, unknown>, names = ['GPUBufferUsage', 'GPUTextureUsage', 'fetch', 'createImageBitmap', 'OffscreenCanvas'];
const before = names.map(name => globals[name]);
beforeAll(() => {
  const flags = new Proxy({}, { get: () => 1 });
  Object.assign(globals, { GPUBufferUsage: flags, GPUTextureUsage: flags, fetch: async (url: string) => ({ ok: true, blob: async () => ({}), arrayBuffer: () => Bun.file(url.replace('./', 'public/')).arrayBuffer() }),
    createImageBitmap: async () => ({ close() {} }), OffscreenCanvas: class { getContext() { return { drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(4) }) }; } } });
});
afterAll(() => names.forEach((name, i) => { globals[name] = before[i]; }));

/** Takes every call and answers with itself. */
const anything: unknown = new Proxy(() => {}, { get: (_, key) => key === 'then' ? undefined : anything, apply: () => anything });
/** A device that counts the textures of every pipeline made with it. */
function recorder() {
  const pipelines: { label: string; textures: number }[] = [];
  const resource = ({ size }: { size?: number | number[] }) => {
    const [width, height] = Array.isArray(size) ? size : [1, 1];
    return { width, height, createView: () => ({}), destroy() {}, unmap() {}, getMappedRange: () => new ArrayBuffer(typeof size === 'number' ? size : 0) };
  };
  const made = ({ label = '', layout }: { label?: string; layout: number }) => { pipelines.push({ label, textures: layout }); return Promise.resolve({}); };
  const device = {
    createBuffer: resource, createTexture: resource, createSampler: () => ({}), createShaderModule: () => ({}), createBindGroup: () => ({}),
    createBindGroupLayout: ({ entries }: GPUBindGroupLayoutDescriptor) => [...entries].filter(({ texture }) => texture).length,
    createPipelineLayout: ({ bindGroupLayouts }: { bindGroupLayouts: number[] }) => bindGroupLayouts.reduce((sum, textures) => sum + textures, 0),
    createRenderPipelineAsync: made, createComputePipelineAsync: made,
    createCommandEncoder: () => anything, queue: anything,
  } as unknown as GPUDevice;
  return { device, pipelines };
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
