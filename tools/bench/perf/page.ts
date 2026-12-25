/**
 * As much of a browser page as the HUD, the input and the sound touch, so that a whole session runs in Node as it does in
 * the game. Nothing is laid out, painted or heard: `work` counts what a browser would have to do for it.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FakeAudioContext, fireEnded } from '../../../tests/fakeAudio';

/** `layouts`: sizes read after something changed. A browser answers each of them by laying the page out on the spot. */
export const work = { nodes: 0, writes: 0, layouts: 0, canvas: 0, stored: 0 };
let changed = false;
const wrote = () => { work.writes++; changed = true; };
const measured = () => { if (changed) work.layouts++; changed = false; };

class Style {
  setProperty(name: string, value: string) { (this as Record<string, unknown>)[`--${name}`] = value; wrote(); }
}
for (const name of ['transform', 'width', 'height', 'background', 'strokeDashoffset']) {
  Object.defineProperty(Style.prototype, name, { get() { return this[`--${name}`] ?? ''; }, set(value) { this[`--${name}`] = value; wrote(); } });
}

class Classes {
  private readonly names = new Set<string>();
  add(...names: string[]) { for (const name of names) if (!this.names.has(name)) { this.names.add(name); wrote(); } }
  remove(...names: string[]) { for (const name of names) if (this.names.delete(name)) wrote(); }
  toggle(name: string, on = !this.names.has(name)) { if (on) this.add(name); else this.remove(name); return on; }
  contains(name: string) { return this.names.has(name); }
}

/** A 2D canvas that takes every call. */
class Canvas2D {}
for (const name of ['arc', 'beginPath', 'clearRect', 'clip', 'closePath', 'drawImage', 'fill', 'fillRect', 'fillText', 'lineTo', 'moveTo', 'rect',
  'restore', 'rotate', 'save', 'scale', 'setLineDash', 'setTransform', 'stroke', 'strokeRect', 'translate']) {
  Object.defineProperty(Canvas2D.prototype, name, { value() { work.canvas++; } });
}

class Element {
  readonly style = new Style();
  readonly classList = new Classes();
  readonly dataset: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  children: Element[] = [];
  parentElement: Element | null = null;
  private text = '';
  private readonly context = new Canvas2D();
  constructor(readonly tagName: string) { work.nodes++; }
  get textContent() { return this.text; }
  set textContent(text: string) { this.children = []; this.text = text; wrote(); }
  set className(names: string) { this.classList.add(...names.split(/\s+/).filter(Boolean)); }
  get firstChild() { return this.children[0] ?? null; }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); wrote(); }
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  removeAttribute(name: string) { if (this.attributes.delete(name)) wrote(); }
  toggleAttribute(name: string, on: boolean) { if (on) this.setAttribute(name, ''); else this.removeAttribute(name); }
  appendChild(child: Element) { child.remove(); child.parentElement = this; this.children.push(child); wrote(); return child; }
  removeChild(child: Element) { child.remove(); return child; }
  prepend(child: Element) { child.remove(); child.parentElement = this; this.children.unshift(child); wrote(); }
  replaceChildren(...children: Element[]) { for (const child of this.children) child.parentElement = null; this.children = []; wrote(); for (const child of children) this.appendChild(child); }
  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter(child => child !== this);
    this.parentElement = null;
    wrote();
  }
  closest() { return null; }
  addEventListener() {}
  removeEventListener() {}
  focus() {}
  setPointerCapture() {}
  getContext(kind: string) { return kind === '2d' ? this.context : null; }
  get offsetWidth() { measured(); return 200; }
  /** The minimap's column begins where a full field of 22 rows still fits above it, as in a window of 1080 lines. */
  getBoundingClientRect() { measured(); const top = this.classList.contains('nvh-bl') ? 700 : 60; return { left: 0, top, width: 200, height: 200, right: 200, bottom: top + 200 }; }
  getClientRects() { return [this.getBoundingClientRect()]; }
}

const timers = new Map<number, { every: number; at: number; run: () => void }>();
let time = 0;
/** Puts the page on globalThis. From here on performance.now() is the page's own clock, which only `advance` moves. */
export function openPage() {
  const stored = new Map<string, string>(), body = new Element('body');
  const page = {
    document: { createElement: (tag: string) => new Element(tag), createElementNS: (_: string, tag: string) => new Element(tag), body, documentElement: new Element('html'),
      addEventListener() {}, removeEventListener() {}, visibilityState: 'visible', hidden: false },
    localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem(key: string, value: string) { stored.set(key, value); work.stored += value.length; }, removeItem: (key: string) => stored.delete(key) },
    getComputedStyle: () => { measured(); return { fontSize: '16px' }; },
    HTMLElement: Element, AudioContext: FakeAudioContext, devicePixelRatio: 1, addEventListener() {}, removeEventListener() {},
    setInterval(run: () => void, every: number) { timers.set(timers.size + 1, { every, at: time + every, run }); return timers.size; },
    clearInterval: (id: number) => timers.delete(id),
  };
  Object.assign(globalThis, page, { window: globalThis });
  Object.defineProperty(performance, 'now', { configurable: true, value: () => time });
  return body as unknown as HTMLElement;
}

/** Moves the page's clock by `ms`, plays the timers that are due and tells the sources that have fallen silent. */
export function advance(ms: number) {
  time += ms;
  for (const audio of FakeAudioContext.instances) { audio.currentTime = time / 1000; fireEnded(audio.currentTime); }
  for (const timer of timers.values()) for (; timer.at <= time; timer.at += timer.every) timer.run();
}

/** The numbers of the WebGPU specification: this device never looks at them. */
const USAGE = { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 };
const TEXTURE_USAGE = { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 };

/**
 * A WebGPU device that takes every call and draws nothing. In a browser the calls go to another process, so what is left is what the
 * main thread does itself. Dawn in this process adds its own work to each of them, and its objects to every collection of garbage.
 */
export function openMuteDevice() {
  const nothing = () => {};
  const calls = <T extends object>(names: string[], rest: T) => Object.assign(Object.fromEntries(names.map(name => [name, nothing])), rest);
  const shared = ['setPipeline', 'setBindGroup', 'end'];
  const encoder = () => calls(['copyBufferToBuffer', 'copyTextureToTexture', 'resolveQuerySet'], {
    beginRenderPass: () => calls([...shared, 'setVertexBuffer', 'setIndexBuffer', 'setScissorRect', 'setViewport', 'draw', 'drawIndexed', 'drawIndirect', 'drawIndexedIndirect'], {}),
    beginComputePass: () => calls([...shared, 'dispatchWorkgroups', 'dispatchWorkgroupsIndirect'], {}), finish: () => ({}),
  });
  const queue = calls(['writeBuffer', 'writeTexture', 'copyExternalImageToTexture', 'submit'], { onSubmittedWorkDone: async () => {} });
  const device = calls(['addEventListener', 'destroy'], {
    queue, lost: new Promise(nothing), features: new Set(), limits: { maxTextureDimension2D: 8192 },
    createBuffer({ label, size, mappedAtCreation }: GPUBufferDescriptor) { let mapped = mappedAtCreation ? new ArrayBuffer(size) : undefined; return { label, size, getMappedRange: () => mapped, unmap() { mapped = undefined; }, destroy: nothing }; },
    createTexture({ label, size, mipLevelCount = 1 }: GPUTextureDescriptor) {
      const [width, height = 1, depthOrArrayLayers = 1] = size as number[];
      return { label, width, height, depthOrArrayLayers, mipLevelCount, createView: () => ({}), destroy: nothing };
    },
    createCommandEncoder: encoder,
    ...Object.fromEntries(['createBindGroup', 'createBindGroupLayout', 'createPipelineLayout', 'createSampler', 'createShaderModule', 'createRenderPipeline', 'createComputePipeline', 'createQuerySet'].map(name => [name, () => ({})])),
    ...Object.fromEntries(['createRenderPipelineAsync', 'createComputePipelineAsync'].map(name => [name, async () => ({})])),
  });
  Object.assign(globalThis, {
    GPUBufferUsage: USAGE, GPUTextureUsage: TEXTURE_USAGE, GPUMapMode: { READ: 1 },
    // Files of public/, by the address the page asks for. Pictures are blank, of the size of the photograph of a circuit's land.
    fetch: async (url: string) => { const path = join('public', url.replace(/^(\.{0,2}\/)+/, '')); return existsSync(path) ? new Response(readFileSync(path)) : new Response(null, { status: 404 }); },
    createImageBitmap: async () => ({ width: 768, height: 768, close() {} }),
    OffscreenCanvas: class {
      constructor(readonly width: number, readonly height: number) {}
      getContext() { return { canvas: this, drawImage() {}, getImageData: (_x: number, _y: number, width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(4 * width * height).fill(128) }) }; }
    },
  });
  return { device: device as unknown as GPUDevice, errors: [] as string[] };
}
