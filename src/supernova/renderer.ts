/** The frame graph: which passes a view takes and in what order. What they draw is in render/layers, see render/layer.ts. */
import { Frustum, Matrix4, Sphere, Vector3, WebGPUCoordinateSystem } from 'three';
import type { crewInstances } from './crew';
import { JOINTS, type Models } from './mesh';
import { SceneData, FLEET, RACE_CAPACITY, POSE_FLOATS, type DrawCar, type RaceView, type View } from './pose';
import { FRAME, NO_MIRROR, setFrame } from './render/frame';
import { createSceneGpu, DEPTH, HDR, SHADOW_DEPTH } from './render/gpu';
import type { FrameView, Sees, Stage } from './render/layer';
import { LAYERS } from './render/layers';
import { perSize } from './render/perSize';
import { createPost } from './render/post';
import type { RenderTier } from './render/quality';
import { createTimer } from './render/timer';

/** The eye may move this far on its own between two frames (m), and turn this far (cosine), before it counts as a cut. */
const CUT_DISTANCE = 2, CUT_TURN = .6;

export async function createRenderer(device: GPUDevice, format: GPUTextureFormat, models: Models, tier: RenderTier, crew?: ReturnType<typeof crewInstances>) {
  const shadowSize = Math.max(1, tier.shadowSize);
  const data = new SceneData(models.lamps, models.layout, models.race ? RACE_CAPACITY : FLEET, shadowSize);
  const uniforms = device.createBuffer({ size: data.frame.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const poses = device.createBuffer({ size: data.poses.byteLength + (crew?.poses.byteLength ?? 0), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const { gpu, none, dispose: disposeShared } = createSceneGpu(device, tier, uniforms, poses);
  const target = (label: string, width: number, height: number, format: GPUTextureFormat, samples = 1, use = GPUTextureUsage.TEXTURE_BINDING) =>
    device.createTexture({ label, size: [width, height], format, sampleCount: samples, usage: GPUTextureUsage.RENDER_ATTACHMENT | use });
  const shadowMap = target('shadow', shadowSize, shadowSize, SHADOW_DEPTH);
  const probe = target('probe', tier.probeSize, tier.probeSize, HDR), probeDepth = target('probe', tier.probeSize, tier.probeSize, DEPTH);
  const timer = createTimer(device);
  const [post, layers] = await Promise.all([
    createPost(gpu, format), Promise.all(LAYERS.map(create => create(gpu, { models, data, crew }))),
  ]);

  const sized = perSize((width, height) => {
    const { samples, mirrorScale } = tier;
    const w = Math.max(1, Math.ceil(width * mirrorScale)), h = Math.max(1, Math.ceil(height * mirrorScale));
    // The samples of the main pass are resolved inside it and never leave the tile memory of a mobile or Apple GPU.
    const color = samples > 1 ? target('scene samples', width, height, HDR, samples, GPUTextureUsage.TRANSIENT_ATTACHMENT ?? 0) : undefined;
    const depth = target('scene depth', width, height, DEPTH, samples), scene = target('scene', width, height, HDR);
    const mirror = target('mirror', w, h, HDR), mirrorDepth = target('mirror', w, h, DEPTH);
    const views = { depth: depth.createView(), scene: scene.createView(), reflection: mirror.createView(), mirrorDepth: mirrorDepth.createView() };
    const lit = { shadowMap: shadowMap.createView(), reflection: views.reflection, surroundings: probe.createView(), dome: gpu.dome.createView(),
      horizon: gpu.horizon.createView({ dimension: '2d-array' }) };
    const glow = post.targets(views.scene, width, height);
    return {
      ...views, glow, lighting: gpu.lighting.bind(lit), air: gpu.air.bind({ ...lit, sceneDepth: views.depth }),
      color: (color ? { view: color.createView(), resolveTarget: views.scene, storeOp: 'discard' } : { view: views.scene, storeOp: 'store' }) as Pick<GPURenderPassColorAttachment, 'view' | 'resolveTarget' | 'storeOp'>,
      dispose() { glow.dispose(); for (const texture of [color, depth, scene, mirror, mirrorDepth]) texture?.destroy(); },
    };
  });
  let previousTime = -1;

  const clip = new Matrix4(), bounds = new Sphere();
  /** Culls against a matrix of the uniform. */
  function culler(matrix: 'clip' | 'lightClip'): Sees {
    const frustum = new Frustum().setFromProjectionMatrix(clip.fromArray(data.frame, FRAME[matrix]), WebGPUCoordinateSystem);
    // The view has no far end: the mountains are 30 km away.
    if (matrix === 'clip') frustum.planes[4].constant = Infinity;
    return ({ x, y, z }, radius) => frustum.intersectsSphere(bounds.set(bounds.center.set(x, y, z), radius));
  }

  const cameras: { eye: Vector3; ahead: Vector3; focus: Vector3 }[] = [];
  /** Riding along with the car or standing beside the track is no cut. Neither at once is. */
  function jumped(slot: number, { x, y, z }: DrawCar) {
    const { frame } = data, { clip } = FRAME;
    const now = { eye: new Vector3().fromArray(frame, FRAME.eye), ahead: new Vector3(frame[clip + 3], frame[clip + 7], frame[clip + 11]), focus: new Vector3(x, y, z) };
    const last = cameras[slot];
    cameras[slot] = now;
    if (!last) return true;
    const moved = now.eye.clone().sub(last.eye), ridden = moved.clone().sub(now.focus).add(last.focus);
    return Math.min(moved.length(), ridden.length()) > CUT_DISTANCE || now.ahead.dot(last.ahead) < CUT_TURN;
  }

  function draw(output: GPUTexture, cars: readonly DrawCar[], view: View | RaceView) {
    const race = 'target' in view ? view : undefined;
    const rect = race?.rect ?? { x: 0, y: 0, w: output.width, h: output.height };
    const scale = race?.scale ?? 1, slot = race?.slot ?? 0;
    const width = Math.max(1, Math.round(rect.w * scale)), height = Math.max(1, Math.round(rect.h * scale));
    const focus = race?.target ?? cars[0];
    const sky = data.update(cars, view, width, height);
    const seek = race?.seek ?? view.time < previousTime, cut = jumped(slot, focus) || seek;
    previousTime = view.time;
    setFrame(data.frame, { slot, cut: +cut, rect: [rect.x, rect.y, rect.w, rect.h], sharpen: tier.sharpen,
      glow: .035 + .045 * sky.night, saturation: 1.05 - .08 * +view.wet, contrast: .12 - .06 * +view.wet, key: sky.key });
    const eye = new Vector3().fromArray(data.frame, FRAME.eye);
    const current: FrameView = { slot, first: race?.first ?? true, seek, cut, width, height, cars, focus, eye, sky, view };
    const targets = sized.get(current), sees = culler('clip'), { ground } = data;
    // The road needs the mirror when it is wet, water in sight of a dry one may have it.
    let level: number | undefined;
    if (!view.wet && tier.mirrorScale) for (const layer of layers) level ??= layer.mirrorLevel?.(current, sees);
    if (level !== undefined) setFrame(data.frame, { roadPlane: [...ground.setComponents(0, 1, 0, -level).normal.toArray(), -level] });
    setFrame(data.frame, { mirrorLevel: level ?? NO_MIRROR });
    device.queue.writeBuffer(uniforms, 0, data.frame);
    device.queue.writeBuffer(poses, 0, data.poses, 0, (1 + cars.length * JOINTS) * POSE_FLOATS);

    const encoder = device.createCommandEncoder();
    function pass(inputs: GPUBindGroup, sees: Sees, stages: Stage[], descriptor: GPURenderPassDescriptor) {
      const pass = gpu.screenPass(encoder, descriptor);
      pass.setBindGroup(1, inputs);
      for (const stage of stages) for (const layer of layers) layer.draw[stage]?.(pass, current, sees);
      pass.end();
    }
    const cleared = (view: GPUTextureView, stored: GPUStoreOp = 'discard', far = 0): GPURenderPassDepthStencilAttachment =>
      ({ view, depthClearValue: far, depthLoadOp: 'clear', depthStoreOp: stored });
    const black = { loadOp: 'clear', storeOp: 'store' } as const;

    for (const layer of layers) layer.before?.(encoder, current);
    // One sky-facing hemisphere per view. Only nearby scenery contributes to the car's clear coat.
    pass(none, () => true, ['probe'], { label: 'probe', timestampWrites: current.first ? timer?.start : undefined,
      colorAttachments: [{ view: probe.createView(), ...black }], depthStencilAttachment: cleared(probeDepth.createView()) });
    // Without shadows a single texel at the far end lights everything.
    pass(none, culler('lightClip'), tier.shadowSize ? ['shadow'] : [], { label: 'shadow', colorAttachments: [],
      depthStencilAttachment: cleared(shadowMap.createView(), 'store', 1) });
    if (view.wet && tier.mirrorScale || level !== undefined) {
      const image = new Vector3();
      pass(none, (center, radius) => {
        image.set(center.x, center.y, center.z);
        return sees(image.addScaledVector(ground.normal, -2 * ground.distanceToPoint(image)), radius);
      }, ['mirror'], { label: 'mirror', colorAttachments: [{ view: targets.reflection, ...black }], depthStencilAttachment: cleared(targets.mirrorDepth) });
    }
    pass(targets.lighting, sees, ['opaque', 'cutout', 'sky', 'transparent'], { label: 'scene',
      colorAttachments: [{ ...black, ...targets.color }], depthStencilAttachment: cleared(targets.depth, 'store') });
    for (const layer of layers) layer.after?.(encoder, current, targets.depth);
    pass(targets.air, sees, ['air'], { label: 'air', colorAttachments: [{ view: targets.scene, loadOp: 'load', storeOp: 'store' }] });

    const last = race?.last ?? true;
    post.encode(encoder, targets.glow, output.createView(), current, rect, last ? timer?.stop : undefined);
    if (last && timer) timer.submit(encoder);
    else device.queue.submit([encoder.finish()]);
  }
  /** GPU time of a recent frame in ms. Undefined until there is a new one, and always where the device cannot tell. */
  draw.gpuTime = () => timer?.take();
  draw.timed = !!timer;
  draw.dispose = () => {
    sized.dispose();
    post.dispose();
    timer?.dispose();
    for (const layer of layers) layer.dispose();
    disposeShared();
    for (const resource of [shadowMap, probe, probeDepth, uniforms, poses]) resource.destroy();
  };
  return draw;
}
