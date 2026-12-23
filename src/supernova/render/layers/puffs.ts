import type { EffectsRecorder } from '../../effects/recorder';
import { createGather, LAMP, type Gathered } from '../../effects/gather';
import type { SceneData } from '../../pose';
import { bindings } from '../bindings';
import { FRAME } from '../frame';
import { DEPTH, HDR } from '../gpu';
import type { FrameView, SceneGpu } from '../layer';
import { perSize } from '../perSize';
import type { RoadInputs } from '../roadInputs';
import { LIGHTING } from '../shaders';
import mistOverSource from '../wgsl/mistOver.wgsl?raw';
import puffShapeSource from '../wgsl/puffShape.wgsl?raw';
import puffSource from '../wgsl/puffs.wgsl?raw';
import puffMirroredSource from '../wgsl/puffsMirrored.wgsl?raw';
import roadMapSource from '../wgsl/roadMap.wgsl?raw';
import { createBillows } from './billows';
import type { EffectsUniform } from './effects';

/** Size of the picture the puffs are drawn in. They have no detail that would need more, and overlap many times over. */
export const smallSize = ({ width, height }: Pick<FrameView, 'width' | 'height'>, scale: number): [number, number] =>
  [Math.max(1, Math.ceil(width * scale)), Math.max(1, Math.ceil(height * scale))];

/** The red lights at the back of a car: metres to its left, above the road and ahead of its middle. As in wgsl/puffs.wgsl. */
const LIGHTS = [[0, .36, -2.5], [-.51, .71, -2.56], [.51, .71, -2.56]];

/** Smoke, dust and spray. */
export async function createPuffs(gpu: SceneGpu, recorder: EffectsRecorder, { frame }: SceneData, fx: EffectsUniform, lap: RoadInputs) {
  const { device, tier } = gpu;
  const gather = createGather(recorder);
  const storage = (label: string, size: number) => device.createBuffer({ label, size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const births = storage('puffs', recorder.puffs.data.byteLength), order = storage('puff order', gather.order.byteLength);
  const seen = bindings(device, 2, 'puffs', { fx: 'uniform Fx', puffs: 'read array<Puff>', order: 'read array<u32>', nearSprites: 'texture_2d_array<f32>', farSprites: 'texture_2d_array<f32>', tears: 'texture_3d<f32>' });
  const behind = bindings(device, 3, 'puffs depth', { smallDepth: 'texture_depth_2d' });
  const over = bindings(device, 2, 'puffs over', { fx: 'uniform Fx', smallDepth: 'texture_depth_2d', smallMist: 'texture_2d<f32>' });
  const module = gpu.module('puffs', `const LAMP = ${LAMP}u;`, fx.wgsl, gpu.air.wgsl, seen.wgsl, behind.wgsl, LIGHTING, puffShapeSource, puffSource);
  const primitive = { topology: 'triangle-strip' } as const;
  const blend: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' };
  const [billows, shrink, puff, compose, mirrored] = await Promise.all([
    createBillows(gpu),
    gpu.screen({ label: 'puffs depth', module, vertex: 'fullscreen', fragment: 'shrinkDepth', input: gpu.air.layout, groups: [seen.layout],
      depthStencil: { format: DEPTH, depthWriteEnabled: true, depthCompare: 'always' } }),
    gpu.screen({ label: 'puffs', module, vertex: 'puff', fragment: 'billow', input: gpu.air.layout, groups: [seen.layout, behind.layout],
      primitive, depthStencil: { format: DEPTH, depthWriteEnabled: false, depthCompare: 'greater' } },
    { format: HDR, blend: { color: blend, alpha: blend } }),
    gpu.pipeline('air', { label: 'puffs over', module: gpu.module('puffs over', fx.wgsl, gpu.air.wgsl, over.wgsl, mistOverSource), vertex: 'fullscreen', fragment: 'mistOver', groups: [over.layout] }),
    tier.puffMirror ? gpu.pipeline('mirrorOver', { label: 'puffs mirrored', module: gpu.module('puffs mirrored', fx.wgsl, seen.wgsl, lap.wgsl, roadMapSource, puffShapeSource, puffMirroredSource),
      vertex: 'puffMirrored', fragment: 'billowMirrored', groups: [seen.layout, lap.layout], primitive }) : undefined,
  ]);
  const seenGroup = seen.bind({ fx: fx.resource, puffs: { buffer: births }, order: { buffer: order },
    nearSprites: billows.near.createView({ dimension: '2d-array' }), farSprites: billows.far.createView({ dimension: '2d-array' }), tears: billows.tears.createView() });
  const sized = perSize((width, height) => {
    const size = smallSize({ width, height }, tier.puffScale), usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    const depth = device.createTexture({ label: 'puffs', size, format: DEPTH, usage }), mist = device.createTexture({ label: 'puffs', size, format: HDR, usage });
    const smallDepth = depth.createView(), smallMist = mist.createView();
    return { size, smallDepth, smallMist, behind: behind.bind({ smallDepth }), over: over.bind({ fx: fx.resource, smallDepth, smallMist }),
      dispose() { depth.destroy(); mist.destroy(); } };
  });
  let gathered: Gathered, targets: ReturnType<typeof sized.get> | undefined;

  /** Only the part of the picture with puffs in it is drawn. */
  function confine(pass: GPURenderPassEncoder, width: number, height: number) {
    const [left, right, bottom, top] = gathered.rect.map(v => .5 + .5 * Math.min(1, Math.max(-1, v)));
    const x = Math.floor(left * width), y = Math.floor((1 - top) * height);
    pass.setScissorRect(x, y, Math.ceil(right * width) - x, Math.ceil((1 - bottom) * height) - y);
  }
  return {
    upload() { recorder.puffs.upload(device.queue, births); },
    /** Chooses what this view shows. */
    gather(view: FrameView, own?: number, subject?: ArrayLike<number>) {
      const lamps = view.cars.flatMap(({ x, y, z, yaw }) => LIGHTS.flatMap(([left, up, ahead]) => [x + Math.cos(yaw) * left + Math.sin(yaw) * ahead, y + up, z + Math.cos(yaw) * ahead - Math.sin(yaw) * left]));
      gathered = gather(view.view.time, frame.subarray(FRAME.eye), frame.subarray(FRAME.clip), tier.puffReach, own, subject, lamps, view.view.wet ? tier.puffMirror : 0, view.cars);
      if (gathered.count) device.queue.writeBuffer(order, 0, gather.order, 0, gathered.count + gathered.mirrored);
      return gathered;
    },
    /** In the picture of the wet road. */
    mirror(pass: GPURenderPassEncoder) {
      if (!gathered.mirrored || !mirrored) return;
      pass.setPipeline(mirrored);
      pass.setBindGroup(2, seenGroup);
      pass.setBindGroup(3, lap.group);
      pass.draw(4, gathered.mirrored, 0, gathered.count);
    },
    draw(encoder: GPUCommandEncoder, view: FrameView, inputs: GPUBindGroup) {
      targets = sized.get(view);
      if (!gathered.count) return;
      const { size: [width, height], smallDepth, smallMist, behind } = targets;
      const depth = gpu.screenPass(encoder, { label: 'puffs depth', colorAttachments: [],
        depthStencilAttachment: { view: smallDepth, depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'store' } });
      depth.setPipeline(shrink);
      depth.setBindGroup(1, inputs);
      depth.setBindGroup(2, seenGroup);
      confine(depth, width, height);
      depth.draw(3);
      depth.end();
      const pass = gpu.screenPass(encoder, { label: 'puffs', colorAttachments: [{ view: smallMist, loadOp: 'clear', storeOp: 'store' }],
        depthStencilAttachment: { view: smallDepth, depthReadOnly: true } });
      pass.setPipeline(puff);
      pass.setBindGroup(1, inputs);
      pass.setBindGroup(2, seenGroup);
      pass.setBindGroup(3, behind);
      confine(pass, width, height);
      pass.draw(4, gathered.count);
      pass.end();
    },
    /** Lays them over the scene, in the air stage. */
    compose(pass: GPURenderPassEncoder, { width, height }: FrameView) {
      if (!gathered.count || !targets) return;
      pass.setPipeline(compose);
      pass.setBindGroup(2, targets.over);
      confine(pass, width, height);
      pass.draw(3);
      pass.setScissorRect(0, 0, width, height);
    },
    dispose() {
      sized.dispose();
      billows.dispose();
      births.destroy();
      order.destroy();
    },
  };
}
