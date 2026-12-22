/** Counts what a renderer does to a device: GPU time, draws and triangles per labelled pass, and the memory it holds. */
export interface PassSample { label: string; ms: number; start: number; end: number; draws: number; triangles: number; indirect: number }

const BYTES: Partial<Record<GPUTextureFormat, number>> = {
  r8unorm: 1, rg8unorm: 2, r16float: 2, r16uint: 2, depth16unorm: 2, rgba8unorm: 4, 'rgba8unorm-srgb': 4, rgba8snorm: 4, bgra8unorm: 4,
  'bgra8unorm-srgb': 4, rg16float: 4, r32float: 4, r32uint: 4, rgb10a2unorm: 4, rg11b10ufloat: 4, rgb9e5ufloat: 4,
  depth24plus: 4, depth32float: 4, rgba16float: 8, rg32float: 8, rgba32float: 16,
};
const MAX_PASSES = 256;

function textureBytes({ size, format, mipLevelCount = 1, sampleCount = 1, dimension }: GPUTextureDescriptor) {
  const [width, height = 1, layers = 1] = Symbol.iterator in size ? [...size]
    : [size.width, size.height, size.depthOrArrayLayers];
  const bytes = BYTES[format];
  if (!bytes) throw Error(`Add ${format} to BYTES in meter.ts`);
  let texels = 0;
  for (let mip = 0; mip < mipLevelCount; mip++) {
    texels += Math.max(1, width >> mip) * Math.max(1, height >> mip) * (dimension === '3d' ? Math.max(1, layers >> mip) : layers);
  }
  return { bytes: texels * bytes * sampleCount, name: `${format} ${width}x${height}x${layers} mips${mipLevelCount} msaa${sampleCount}` };
}

export function meter(device: GPUDevice) {
  const createBuffer = device.createBuffer.bind(device), createTexture = device.createTexture.bind(device);
  const createCommandEncoder = device.createCommandEncoder.bind(device);
  const live = new Map<object, { kind: string; name: string; bytes: number }>();
  function hold<T extends { destroy(): void }>(resource: T, kind: string, name: string, bytes: number) {
    live.set(resource, { kind, name, bytes });
    const destroy = resource.destroy.bind(resource);
    resource.destroy = () => { live.delete(resource); destroy(); };
    return resource;
  }
  device.createBuffer = d => {
    const kind = (['VERTEX', 'INDEX', 'STORAGE', 'UNIFORM'] as const).find(k => d.usage & GPUBufferUsage[k])?.toLowerCase() ?? 'other';
    return hold(createBuffer(d), kind, d.label || kind, d.size);
  };
  device.createTexture = d => {
    const { bytes, name } = textureBytes(d);
    return hold(createTexture(d), 'texture', d.label ? `${d.label} ${name}` : name, bytes);
  };

  const querySet = device.createQuerySet({ type: 'timestamp', count: 2 * MAX_PASSES });
  const resolved = createBuffer({ size: 16 * MAX_PASSES, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
  const readable = createBuffer({ size: 16 * MAX_PASSES, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  let passes: Omit<PassSample, 'ms' | 'start' | 'end'>[] = [];
  function open(label: string) {
    const i = passes.length;
    if (i === MAX_PASSES) throw Error('Raise MAX_PASSES in meter.ts');
    const pass = { label, draws: 0, triangles: 0, indirect: 0 };
    passes.push(pass);
    return { pass, timestampWrites: { querySet, beginningOfPassWriteIndex: 2 * i, endOfPassWriteIndex: 2 * i + 1 } };
  }
  let recording = false;
  device.createCommandEncoder = d => {
    const encoder = createCommandEncoder(d);
    if (!recording) return encoder;
    const beginRenderPass = encoder.beginRenderPass.bind(encoder), beginComputePass = encoder.beginComputePass.bind(encoder);
    encoder.beginComputePass = descriptor => {
      const { timestampWrites } = open(descriptor?.label || 'compute');
      return beginComputePass({ ...descriptor, timestampWrites });
    };
    encoder.beginRenderPass = descriptor => {
      const { pass, timestampWrites } = open(descriptor.label || 'render');
      const encoded = beginRenderPass({ ...descriptor, timestampWrites });
      for (const name of ['draw', 'drawIndexed'] as const) {
        const draw: (...args: number[]) => void = encoded[name].bind(encoded);
        encoded[name] = (count: number, instances = 1, ...rest: number[]) => {
          pass.draws++;
          pass.triangles += count / 3 * instances;
          return draw(count, instances, ...rest);
        };
      }
      for (const name of ['drawIndirect', 'drawIndexedIndirect'] as const) {
        const draw = encoded[name].bind(encoded);
        encoded[name] = (buffer: GPUBuffer, offset: number) => { pass.draws++; pass.indirect++; return draw(buffer, offset); };
      }
      return encoded;
    };
    return encoder;
  };

  return {
    begin() { passes = []; recording = true; },
    /**
     * Waits for the GPU. Times are milliseconds since the first pass of the frame. A tile-based GPU starts the vertices of
     * a pass while earlier passes still shade, so `ms` is only the time a pass adds after the last earlier one has ended.
     */
    async end(): Promise<PassSample[]> {
      recording = false;
      const encoder = createCommandEncoder();
      encoder.resolveQuerySet(querySet, 0, 2 * passes.length, resolved, 0);
      encoder.copyBufferToBuffer(resolved, 0, readable, 0, resolved.size);
      device.queue.submit([encoder.finish()]);
      await readable.mapAsync(GPUMapMode.READ);
      const ticks = new BigUint64Array(readable.getMappedRange()).slice(0, 2 * passes.length);
      readable.unmap();
      const origin = ticks.reduce((a, b) => a < b ? a : b);
      const times = Array.from(ticks, t => Number(t - origin) / 1e6);
      let done = 0;
      return passes.map((pass, i) => {
        const start = times[2 * i], end = times[2 * i + 1], ms = Math.max(0, end - Math.max(start, done));
        done = Math.max(done, end);
        return { ...pass, start, end, ms };
      });
    },
    memory() {
      const megabytes = (bytes: number) => +(bytes / 2 ** 20).toFixed(2);
      const kinds: Record<string, number> = { total: 0 };
      const names: Record<string, number> = {};
      for (const { kind, name, bytes } of live.values()) {
        kinds.total += bytes;
        kinds[kind] = (kinds[kind] ?? 0) + bytes;
        names[name] = (names[name] ?? 0) + bytes;
      }
      const largest = Object.entries(names).sort((a, b) => b[1] - a[1]).slice(0, 10);
      return { megabytes: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, megabytes(v)])),
        largest: Object.fromEntries(largest.map(([k, v]) => [k, megabytes(v)])) };
    },
  };
}
