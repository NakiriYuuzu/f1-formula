/** The frame graph: which passes a view takes and in what order. What they draw is in render/layers, see render/layer.ts. */
import { Frustum, Matrix4, Sphere, Vector3, WebGPUCoordinateSystem } from 'three';
import type { crewInstances } from './crew';
import { JOINTS, type Models } from './mesh';
import { SceneData, FLEET, LAMPS_ON, RACE_CAPACITY, POSE_FLOATS, type DrawCar, type RaceView, type View } from './pose';
import { createBehind } from './render/behind';
import { FRAME, NO_MIRROR, setFrame } from './render/frame';
import { createSceneGpu, DEPTH, HDR, WATER } from './render/gpu';
import type { FrameView, Sees, Stage } from './render/layer';
import { LAYERS } from './render/layers';
import type { PeopleSource } from './render/layers/people';
import { createMirror } from './render/mirror';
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
/** What passes the eye in this time (s) runs together in the picture, however its blur is set: the stones of the road do. */
const SHUTTER = 1 / 250;

/** The road and its lamps stay when the graphics settings change: a new renderer takes those that the last one made. */
const roads = new WeakMap<Models, Pick<SceneData, 'road' | 'floodlights'>>();

export async function createRenderer(device: GPUDevice, format: GPUTextureFormat, models: Models, tier: RenderTier, crew?: ReturnType<typeof crewInstances>,
  who: Pick<PeopleSource, 'gather' | 'kits' | 'teams'> = { gather: [], kits: new Map() }) {
  const known = roads.get(models), data = new SceneData(models.lamps, models.layout, models.race ? RACE_CAPACITY : FLEET, models.garages, known?.floodlights);
  const uniforms = device.createBuffer({ size: data.frame.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const poses = device.createBuffer({ size: data.poses.byteLength + (crew?.poses.byteLength ?? 0), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const { gpu, none, bindFrame, dispose: disposeShared } = createSceneGpu(device, tier, uniforms, poses);
  const target = (label: string, width: number, height: number, format: GPUTextureFormat, samples = 1, use = GPUTextureUsage.TEXTURE_BINDING) =>
    device.createTexture({ label, size: [width, height], format, sampleCount: samples, usage: GPUTextureUsage.RENDER_ATTACHMENT | use });
  const people: PeopleSource = { ...who, seats: models.seats ?? [], beside: [], circuit: models.layout?.def.id };
  const { road, floodlights } = known ?? data;
  roads.set(models, { road, floodlights });
  await gpu.turn();
  const timer = createTimer(device), lap = await createRoadInputs(gpu, road);
  const [post, shadows, mirror, occlusion, probe, reflections, layers] = await Promise.all([
    createPost(gpu, format), createShadows(gpu, data), createMirror(gpu), createOcclusion(gpu), createProbe(gpu), createReflections(gpu, lap, road),
    Promise.all(LAYERS.map(async create => { await gpu.turn(); return create(gpu, { models, data, crew, people, lap }); })),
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
    const views = { depth: depth.createView(), scene: scene.createView(), water: water.createView() }, still = mirror.targets(width, height);
    const open = occlusion.targets(views.depth, width, height), wet = reflections.targets({ ...views, halfDepth: open.halfDepth }, width, height);
    const lit = { ...shadows.inputs, horizon: gpu.horizon.createView({ dimension: '2d-array' }), reflection: still.view, surroundings: gpu.surroundings.createView() };
    const glow = post.targets({ scene: views.scene, sceneDepth: views.depth, halfDepth: open.halfDepth, openness: open.openness }, width, height);
    return {
      ...views, still, wet, open, glow, lighting: gpu.lighting.bind(lit), air: gpu.air.bind({ ...lit, reflection: wet.view, sceneDepth: views.depth }),
      color: resolved(color, views.scene), puddles: resolved(waterSamples, views.water), noPuddles: { view: (waterSamples ?? water).createView(), storeOp: 'discard' } as const,
      dispose() { still.dispose(); wet.dispose(); open.dispose(); glow.dispose(); for (const texture of [color, depth, scene, waterSamples, water]) texture?.destroy(); },
    };
  });
  const behind = tier.mirrorScale ? createBehind(gpu, bindFrame) : undefined;
  let previousTime = -1;

  const clip = new Matrix4(), bounds = new Sphere();
  /** Culls against the view. */
  function culler(): Sees {
    const frustum = new Frustum().setFromProjectionMatrix(clip.fromArray(data.frame, FRAME.clip), WebGPUCoordinateSystem);
    // The view has no far end: the mountains are 30 km away.
    frustum.planes[4].constant = Infinity;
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
  /** How far the eye goes in that time (m). After a cut it goes with the car, or stands still. While time stands still the last one counts. */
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
      glow: tier.glow * (.02 + .03 * sky.night), balance: sky.balance, key: sky.key, candela: sky.candela });
    const eye = new Vector3().fromArray(data.frame, FRAME.eye);
    const current: FrameView = { slot, first: race?.first ?? true, seek, cut, width, height, floodlit: sky.night > LAMPS_ON, cars, focus, eye, sky, view };
    const casting = shadows.place(current);
    const targets = sized.get(current), sees = culler();
    // Still water in sight has the scene in it.
    let level: number | undefined;
    if (tier.mirrorScale) for (const layer of layers) level ??= layer.mirrorLevel?.(current, sees);
    const looks = race?.from === 'head' && behind?.looks(data, current);
    setFrame(data.frame, { mirrorLevel: level ?? NO_MIRROR, behind: +!!looks });
    device.queue.writeBuffer(uniforms, 0, data.frame);
    device.queue.writeBuffer(poses, 0, data.poses, 0, (1 + (cars.length + (race?.sets?.length ?? 0)) * JOINTS) * POSE_FLOATS);
    device.queue.writeBuffer(poses, 4 * data.shades * POSE_FLOATS, data.poses, data.shades * POSE_FLOATS, cars.length * POSE_FLOATS);

    const encoder = device.createCommandEncoder();
    function pass(inputs: GPUBindGroup, sees: Sees, stages: Exclude<Stage, 'shadow' | 'occlusion'>[], descriptor: GPURenderPassDescriptor, sooner?: (pass: GPURenderPassEncoder) => void) {
      const pass = gpu.screenPass(encoder, descriptor);
      pass.setBindGroup(1, inputs);
      sooner?.(pass);
      for (const stage of stages) for (const layer of layers) layer.draw[stage]?.(pass, current, sees);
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
    if (level !== undefined) {
      const twice = 2 * level;
      pass(none, ({ x, y, z }, radius) => sees({ x, y: twice - y, z }, radius), ['mirror'],
        { label: 'mirror', colorAttachments: [{ view: targets.still.target, ...black }], depthStencilAttachment: cleared(targets.still.depth) }, pass => {
          mirror.drawSky(pass);
          pass.setBindGroup(1, none);
        });
      mirror.finish(encoder, targets.still);
    }
    if (looks) for (const { frame, target, depth, sees } of looks) {
      const pass = gpu.screenPass(encoder, { label: 'behind', colorAttachments: [{ view: target, ...black }], depthStencilAttachment: cleared(depth) });
      pass.setBindGroup(0, frame);
      mirror.drawSky(pass);
      pass.setBindGroup(1, none);
      for (const layer of layers) layer.behind?.(pass, current, sees);
      pass.end();
    }
    pass(targets.lighting, sees, ['opaque', 'road', 'cutout', 'sky', 'transparent'], { label: 'scene',
      colorAttachments: [{ ...black, ...targets.color }, { ...black, ...(view.wet ? targets.puddles : targets.noPuddles) }], depthStencilAttachment: cleared(targets.depth, 'store') });
    const open = tier.blurTaps > 0 && ([FRAME.travel, FRAME.turn].some(at => data.frame.subarray(at, at + 3).some(v => Math.abs(v) > 1e-6)) || data.frame[FRAME.aperture] > 0);
    occlusion.encode(encoder, targets.open, !!view.wet || open, pass => { for (const layer of layers) layer.draw.occlusion?.(pass, current, sees); });
    gpu.mist.view = undefined;
    for (const layer of layers) layer.after?.(encoder, current, targets.depth, targets.air);
    if (view.wet) reflections.find(encoder, targets.wet);
    pass(targets.air, sees, ['air', 'near'], { label: 'air', colorAttachments: [{ view: targets.scene, loadOp: 'load', storeOp: 'store' }] },
      view.wet ? pass => reflections.lay(pass, targets.wet) : undefined);

    const last = race?.last ?? true;
    post.encode(encoder, targets.glow, output.createView(), current, open, rect, last ? timer?.stop : undefined);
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
    behind?.dispose();
    for (const resource of [uniforms, poses]) resource.destroy();
  };
  return draw;
}