/** The frame graph: which passes a view takes and in what order. What they draw is in render/layers, see render/layer.ts. */
import { Frustum, Matrix4, Sphere, Vector3, WebGPUCoordinateSystem } from 'three';
import type { crewInstances } from './crew';
import { JOINTS, type Models } from './mesh';
import { SceneData, FLEET, LAMPS_ON, RACE_CAPACITY, POSE_FLOATS, type DrawCar, type RaceView, type View } from './pose';
import { FRAME, setFrame } from './render/frame';
import { createSceneGpu, DEPTH, HDR, WATER } from './render/gpu';
import type { FrameView, Sees, Stage } from './render/layer';
import { LAYERS } from './render/layers';
import { createOcclusion } from './render/occlusion';
import { perSize } from './render/perSize';
import { createPost } from './render/post';
import { createProbe } from './render/probe';
import { createReflections } from './render/reflections';
import { createRoadInputs } from './render/roadInputs';
import type { RenderTier } from './render/quality';
import { createShadows } from './render/shadows';
import { createTimer } from './render/timer';

/** The eye may move this far on its own between two frames (m), and turn this far (cosine), before it counts as a cut. */
const CUT_DISTANCE = 2, CUT_TURN = .6;
/** How long each picture is exposed (s). What passes the eye in that time is a streak in the picture: the stones of the road are. */
const SHUTTER = 1 / 250;

export async function createRenderer(device: GPUDevice, format: GPUTextureFormat, models: Models, tier: RenderTier, crew?: ReturnType<typeof crewInstances>) {
  const data = new SceneData(models.lamps, models.layout, models.race ? RACE_CAPACITY : FLEET);
  const uniforms = device.createBuffer({ size: data.frame.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const poses = device.createBuffer({ size: data.poses.byteLength + (crew?.poses.byteLength ?? 0), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const { gpu, none, dispose: disposeShared } = createSceneGpu(device, tier, uniforms, poses);
  const target = (label: string, width: number, height: number, format: GPUTextureFormat, samples = 1, use = GPUTextureUsage.TEXTURE_BINDING) =>
    device.createTexture({ label, size: [width, height], format, sampleCount: samples, usage: GPUTextureUsage.RENDER_ATTACHMENT | use });
  const timer = createTimer(device), lap = await createRoadInputs(gpu, data.road);
  const [post, shadows, occlusion, probe, reflections, layers] = await Promise.all([
    createPost(gpu, format), createShadows(gpu, data), createOcclusion(gpu), createProbe(gpu), createReflections(gpu, lap, data.road), Promise.all(LAYERS.map(create => create(gpu, { models, data, crew, lap }))),
  ]);

  /** `samples` are resolved into `view` at the end of a pass. */
  const resolved = (samples: GPUTexture | undefined, view: GPUTextureView): Pick<GPURenderPassColorAttachment, 'view' | 'resolveTarget' | 'storeOp'> =>
    samples ? { view: samples.createView(), resolveTarget: view, storeOp: 'discard' } : { view, storeOp: 'store' };
  const sized = perSize((width, height) => {
    const { samples } = tier;
    // The samples of the main pass are resolved inside it and never leave the tile memory of a mobile or Apple GPU.
    const inTiles = (label: string, format: GPUTextureFormat) => samples > 1 ? target(label, width, height, format, samples, GPUTextureUsage.TRANSIENT_ATTACHMENT ?? 0) : undefined;
    const color = inTiles('scene samples', HDR), waterSamples = inTiles('water samples', WATER), water = target('water', width, height, WATER);
    const depth = target('scene depth', width, height, DEPTH, samples), scene = target('scene', width, height, HDR);
    const views = { depth: depth.createView(), scene: scene.createView(), water: water.createView() };
    const open = occlusion.targets(views.depth, width, height), wet = reflections.targets({ ...views, halfDepth: open.halfDepth }, width, height);
    const lit = { ...shadows.inputs, terrainShade: gpu.terrainShade, reflection: wet.view, surroundings: gpu.surroundings.createView() };
    const glow = post.targets({ scene: views.scene, sceneDepth: views.depth, halfDepth: open.halfDepth, openness: open.openness }, width, height);
    return {
      ...views, wet, open, glow, lighting: gpu.lighting.bind(lit), air: gpu.air.bind({ ...lit, sceneDepth: views.depth }),
      color: resolved(color, views.scene), puddles: resolved(waterSamples, views.water), noPuddles: { view: (waterSamples ?? water).createView(), storeOp: 'discard' } as const,
      dispose() { wet.dispose(); open.dispose(); glow.dispose(); for (const texture of [color, depth, scene, waterSamples, water]) texture?.destroy(); },
    };
  });
  let previousTime = -1;

  const clip = new Matrix4(), bounds = new Sphere();
  /** Culls against the view. */
  function culler(): Sees {
    const frustum = new Frustum().setFromProjectionMatrix(clip.fromArray(data.frame, FRAME.clip), WebGPUCoordinateSystem);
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

  const travels: { eye: Vector3; time: number; moved: Vector3 }[] = [];
  /** How far the eye goes during one exposure (m). After a cut it goes with the car, or stands still. While time stands still the last one counts. */
  function exposed(slot: number, { yaw, speed }: DrawCar, time: number, cut: boolean, rides: boolean) {
    const eye = new Vector3().fromArray(data.frame, FRAME.eye), last = travels[slot], passed = last ? time - last.time : 0;
    let moved = last?.moved;
    if (cut || !moved) moved = new Vector3(Math.sin(yaw), 0, Math.cos(yaw)).multiplyScalar(rides ? speed * SHUTTER : 0);
    else if (passed > 0) moved = eye.clone().sub(last.eye).multiplyScalar(SHUTTER / passed);
    travels[slot] = { eye, time, moved };
    return moved.toArray();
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
    setFrame(data.frame, { slot, cut: +cut, moved: exposed(slot, focus, view.time, cut, race?.rides ?? true), rect: [rect.x, rect.y, rect.w, rect.h], sharpen: tier.sharpen,
      glow: .035 + .045 * sky.night, saturation: 1.05 - .08 * +view.wet, contrast: .12 - .06 * +view.wet, key: sky.key });
    const current: FrameView = { slot, first: race?.first ?? true, seek, cut, width, height, floodlit: sky.night > LAMPS_ON, cars, focus, sky, view };
    const casting = shadows.place(current);
    device.queue.writeBuffer(uniforms, 0, data.frame);
    device.queue.writeBuffer(poses, 0, data.poses, 0, (1 + cars.length * JOINTS) * POSE_FLOATS);
    const targets = sized.get(current);

    const encoder = device.createCommandEncoder();
    function pass(inputs: GPUBindGroup, sees: Sees, stages: Exclude<Stage, 'shadow' | 'occlusion'>[], descriptor: GPURenderPassDescriptor, more?: (pass: GPURenderPassEncoder) => void, sooner?: (pass: GPURenderPassEncoder) => void) {
      const pass = gpu.screenPass(encoder, descriptor);
      pass.setBindGroup(1, inputs);
      sooner?.(pass);
      for (const stage of stages) for (const layer of layers) layer.draw[stage]?.(pass, current, sees);
      more?.(pass);
      pass.end();
    }
    const cleared = (view: GPUTextureView, stored: GPUStoreOp = 'discard', far = 0): GPURenderPassDepthStencilAttachment =>
      ({ view, depthClearValue: far, depthLoadOp: 'clear', depthStoreOp: stored });
    const black = { loadOp: 'clear', storeOp: 'store' } as const;

    for (const layer of layers) layer.before?.(encoder, current);
    // One sky-facing hemisphere per view. Only nearby scenery contributes to the car's clear coat.
    pass(none, () => true, ['probe'], { label: 'probe', timestampWrites: current.first ? timer?.start : undefined,
      colorAttachments: [{ view: probe.target, ...black }], depthStencilAttachment: cleared(probe.depth) });
    probe.finish(encoder);
    for (const { map, sees, target, inputs } of casting) {
      const pass = gpu.screenPass(encoder, { label: `shadow ${map.light} ${map.index}`, colorAttachments: [], depthStencilAttachment: cleared(target, 'store', 1) });
      pass.setBindGroup(1, inputs);
      for (const layer of layers) layer.draw.shadow?.(pass, current, sees, map);
      pass.end();
    }
    shadows.finish(encoder, casting);
    const sees = culler();
    const mirrored = view.wet && (tier.mirrorScale || tier.searchScale);
    if (mirrored && tier.mirrorScale) {
      const [eyeX, , eyeZ] = data.frame.subarray(FRAME.eye);
      pass(none, ({ x, y, z }, radius) => Math.hypot(x - eyeX, z - eyeZ) - radius < reflections.reach && sees({ x, y: 2 * data.road.mirrorHeight(x, z, focus, data.frame[FRAME.bridge] > 0) - y, z }, radius), ['mirror'],
        { label: 'mirror', colorAttachments: [{ view: targets.wet.mirror.target, ...black }], depthStencilAttachment: cleared(targets.wet.mirror.depth) }, reflections.drawSky);
    }
    pass(targets.lighting, sees, ['opaque', 'road', 'cutout', 'sky', 'transparent'], { label: 'scene',
      colorAttachments: [{ ...black, ...targets.color }, { ...black, ...(mirrored ? targets.puddles : targets.noPuddles) }], depthStencilAttachment: cleared(targets.depth, 'store') });
    occlusion.encode(encoder, targets.open, pass => { for (const layer of layers) layer.draw.occlusion?.(pass, current, sees); });
    if (mirrored) reflections.find(encoder, targets.wet);
    for (const layer of layers) layer.after?.(encoder, current, targets.depth, targets.air);
    pass(targets.air, sees, ['air'], { label: 'air', colorAttachments: [{ view: targets.scene, loadOp: 'load', storeOp: 'store' }] },
      undefined, mirrored ? pass => reflections.lay(pass, targets.wet) : undefined);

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
    lap.dispose();
    disposeShared();
    shadows.dispose();
    probe.dispose();
    reflections.dispose();
    for (const resource of [uniforms, poses]) resource.destroy();
  };
  return draw;
}
