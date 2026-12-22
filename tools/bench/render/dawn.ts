/** Dawn device plus the browser APIs the renderer calls to load images: fetch, createImageBitmap, OffscreenCanvas. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { create, globals } from 'webgpu';
import { PNG } from 'pngjs';

// The DOM lib has the WebGPU interfaces but not these WebIDL namespaces. openDevice() puts Dawn's on globalThis.
declare global {
  var GPUBufferUsage: Record<'VERTEX' | 'INDEX' | 'STORAGE' | 'UNIFORM' | 'QUERY_RESOLVE' | 'COPY_SRC' | 'COPY_DST' | 'MAP_READ', number>;
  var GPUTextureUsage: Record<'RENDER_ATTACHMENT' | 'COPY_SRC', number>;
  var GPUMapMode: Record<'READ', number>;
}

interface Pixels { width: number; height: number; data: Uint8Array | Uint8ClampedArray }
const cache = join(process.env.DAWN_HOME!, 'images');
const decoded = new Map<string, Pixels>();

/** PNG is read directly. JPEG, WebP and the rest go through macOS sips once and stay cached by content. */
function decode(bytes: Buffer): Pixels {
  const key = createHash('sha1').update(bytes).digest('hex');
  let image = decoded.get(key);
  if (!image) {
    if (bytes.readUInt32BE(0) !== 0x89504e47) {
      const png = join(cache, `${key}.png`);
      if (!existsSync(png)) {
        const source = join(cache, `${key}-${process.pid}`), output = `${source}.png`;
        writeFileSync(source, bytes);
        execFileSync('sips', ['-s', 'format', 'png', source, '--out', output], { stdio: ['ignore', 'ignore', 'inherit'] });
        renameSync(output, png);
        rmSync(source);
      }
      bytes = readFileSync(png);
    }
    const { width, height, data } = PNG.sync.read(bytes);
    decoded.set(key, image = { width, height, data });
  }
  return image;
}

/** The game asks for paths relative to its page. All of them live in public/. */
async function fetchAsset(url: string | URL) {
  const path = join('public', String(url).replace(/^(\.{0,2}\/)+/, '').replace(/[?#].*$/, ''));
  return existsSync(path) ? new Response(readFileSync(path)) : new Response(null, { status: 404 });
}

/** The part of a 2D canvas the renderer uses. Anything else throws, because it is not there. */
class Context2D {
  imageSmoothingQuality = 'low';
  private ring: [number, number][] = [];
  constructor(readonly canvas: Canvas) {}

  set fillStyle(value: string) { assert.equal(value, 'white', 'Only white fills are implemented'); }

  /** Box filter over premultiplied colour when shrinking, nearest when growing. */
  drawImage(image: Pixels, ...a: number[]) {
    const { canvas } = this;
    const [sx, sy, sw, sh, dx, dy, dw, dh] = a.length === 8 ? a
      : [0, 0, image.width, image.height, a[0], a[1], a[2] ?? image.width, a[3] ?? image.height];
    const to = canvas.data, from = image === canvas ? to.slice() : image.data, stride = image.width;
    const kx = sw / dw, ky = sh / dh;
    const nx = Math.max(1, Math.round(kx)), ny = Math.max(1, Math.round(ky)), n = nx * ny;
    for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) {
      let r = 0, g = 0, b = 0, alpha = 0;
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const u = Math.min(sx + sw - 1, Math.floor(sx + (x + (i + .5) / nx) * kx));
        const v = Math.min(sy + sh - 1, Math.floor(sy + (y + (j + .5) / ny) * ky));
        const o = 4 * (v * stride + u), q = from[o + 3];
        r += from[o] * q; g += from[o + 1] * q; b += from[o + 2] * q; alpha += q;
      }
      const o = 4 * ((dy + y) * canvas.width + dx + x), k = alpha && 1 / alpha;
      to[o] = r * k; to[o + 1] = g * k; to[o + 2] = b * k; to[o + 3] = alpha / n;
    }
  }

  beginPath() { this.ring = []; }
  lineTo(x: number, y: number) { this.ring.push([x, y]); }

  /** Even-odd scanline fill, no antialiasing. */
  fill() {
    const { ring, canvas: { width, height, data } } = this;
    const ys = ring.map(p => p[1]);
    for (let y = Math.max(0, Math.floor(Math.min(...ys))); y < Math.min(height, Math.max(...ys)); y++) {
      const xs: number[] = [];
      ring.forEach(([ax, ay], i) => {
        const [bx, by] = ring[(i + 1) % ring.length];
        if ((ay > y + .5) !== (by > y + .5)) xs.push(ax + (y + .5 - ay) * (bx - ax) / (by - ay));
      });
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const start = Math.min(width, Math.max(0, Math.round(xs[k]))), end = Math.min(width, Math.max(start, Math.round(xs[k + 1])));
        data.fill(255, 4 * (y * width + start), 4 * (y * width + end));
      }
    }
  }

  getImageData(x: number, y: number, width: number, height: number) {
    const { canvas } = this, data = new Uint8ClampedArray(4 * width * height);
    for (let row = 0; row < height; row++) {
      const start = 4 * ((y + row) * canvas.width + x);
      data.set(canvas.data.subarray(start, start + 4 * width), 4 * row * width);
    }
    return { width, height, data };
  }
}

class Canvas implements Pixels {
  readonly data: Uint8ClampedArray;
  private readonly context = new Context2D(this);
  constructor(readonly width: number, readonly height: number) { this.data = new Uint8ClampedArray(4 * width * height); }
  getContext(kind: string) { assert.equal(kind, '2d'); return this.context; }
}

function copyImage(this: GPUQueue, { source, origin, flipY }: any, target: any, size: [number, number?]) {
  const [width, height = 1] = size, [x = 0, y = 0] = origin ?? [];
  assert(!flipY && /^(rgba8unorm|rgba8unorm-srgb)$/.test(target.texture.format), 'Image copy not implemented');
  const rows = new Uint8Array(4 * width * height);
  for (let row = 0; row < height; row++) {
    const start = 4 * ((y + row) * source.width + x);
    rows.set(source.data.subarray(start, start + 4 * width), 4 * row * width);
  }
  const { texture, mipLevel, origin: to } = target;
  this.writeTexture({ texture, mipLevel, origin: to }, rows, { bytesPerRow: 4 * width }, [width, height]);
}

let gpu: GPU; // Dawn's instance must outlive the device.

/** A hardware device with default limits, as the game requests it, plus GPU timestamps. */
export async function openDevice() {
  Object.assign(globalThis, globals, { fetch: fetchAsset, OffscreenCanvas: Canvas,
    createImageBitmap: async (blob: Blob) => ({ ...decode(Buffer.from(await blob.arrayBuffer())), close() {} }) });
  globals.GPUQueue.prototype.copyExternalImageToTexture = copyImage;
  gpu = create(['disable-dawn-features=timestamp_quantization']);
  const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  assert(adapter && !adapter.info.isFallbackAdapter, 'No hardware WebGPU device');
  const device: GPUDevice = await adapter.requestDevice({ requiredFeatures: ['timestamp-query'] });
  const errors: string[] = [];
  device.addEventListener('uncapturederror', e => errors.push(e.error.message));
  return { adapter: adapter as GPUAdapter, device, errors };
}
