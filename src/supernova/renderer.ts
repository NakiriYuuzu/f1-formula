/** The frame graph: which passes a view takes and in what order. What they draw is in render/layers, see render/layer.ts. */
import { Frustum, Matrix4, Sphere, WebGPUCoordinateSystem } from 'three';
import type { crewInstances } from './crew';
import { JOINTS, type Models } from './mesh';
import { SceneData, FLEET, RACE_CAPACITY, POSE_FLOATS, type DrawCar, type RaceView, type View } from './pose';
import { FRAME } from './render/frame';
import { createSceneGpu, DEPTH, HDR, SAMPLES, SHADOW_DEPTH } from './render/gpu';
import { imageTexture, uploadImage } from './render/images';
import type { FrameView, Sees, Stage } from './render/layer';
import { LAYERS } from './render/layers';

const SHADOW_SIZE = 2048;
const PROBE_SIZE = 256;

export async function createRenderer(device: GPUDevice, format: GPUTextureFormat, models: Models, crew?: ReturnType<typeof crewInstances>) {
  const data = new SceneData(models.lamps, models.layout, models.race ? RACE_CAPACITY : FLEET);
  const uniforms = device.createBuffer({ size: data.frame.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const poses = device.createBuffer({ size: data.poses.byteLength + (crew?.poses.byteLength ?? 0), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const { gpu, frame, none } = createSceneGpu(device, format, uniforms, poses);
  const target = (width: number, height: number, kind: GPUTextureFormat, samples = 1, read = false) => device.createTexture({
    size: [width, height], format: kind, sampleCount: samples,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | (read ? GPUTextureUsage.TEXTURE_BINDING : 0),
  });
  const shadowMap = target(SHADOW_SIZE, SHADOW_SIZE, SHADOW_DEPTH, 1, true);
  const probe = target(PROBE_SIZE, PROBE_SIZE, HDR, 1, true), probeDepth = target(PROBE_SIZE, PROBE_SIZE, DEPTH);
  const panorama = imageTexture(device, 4096, 1, 1024);
  const [layers] = await Promise.all([
    Promise.all(LAYERS.map(create => create(gpu, { models, data, crew }))), uploadImage(device, panorama, 'sky.jpg'),
  ]);

  function resize(width: number, height: number) {
    const w = Math.ceil(width / 2), h = Math.ceil(height / 2);
    const color = target(width, height, format, SAMPLES), depth = target(width, height, DEPTH, SAMPLES);
    const mirror = target(w, h, HDR, 1, true), mirrorDepth = target(w, h, DEPTH);
    const reflection = mirror.createView();
    return {
      width, height, color: color.createView(), depth: depth.createView(), reflection, mirrorDepth: mirrorDepth.createView(),
      lighting: gpu.lighting.bind({ shadowMap: shadowMap.createView(), reflection, surroundings: probe.createView(), panorama: panorama.createView() }),
      destroy() { for (const texture of [color, depth, mirror, mirrorDepth]) texture.destroy(); },
    };
  }
  let targets: ReturnType<typeof resize> | undefined;
  let previousTime = -1;

  const clip = new Matrix4(), bounds = new Sphere();
  /** Culls against a matrix of the uniform. */
  function culler(matrix: 'clip' | 'lightClip'): Sees {
    const frustum = new Frustum().setFromProjectionMatrix(clip.fromArray(data.frame, FRAME[matrix]), WebGPUCoordinateSystem);
    return ({ x, y, z }, radius) => frustum.intersectsSphere(bounds.set(bounds.center.set(x, y, z), radius));
  }
  function run(pass: GPURenderPassEncoder, inputs: GPUBindGroup, view: FrameView, sees: Sees, ...stages: Stage[]) {
    pass.setBindGroup(0, frame);
    pass.setBindGroup(1, inputs);
    for (const stage of stages) for (const layer of layers) layer.draw[stage]?.(pass, view, sees);
  }

  function draw(output: GPUTexture, cars: readonly DrawCar[], view: View | RaceView) {
    if (targets?.width !== output.width || targets.height !== output.height) {
      targets?.destroy();
      targets = resize(output.width, output.height);
    }
    const race = 'target' in view ? view : undefined;
    const first = race?.first ?? true, last = race?.last ?? true;
    const width = race?.rect.w ?? output.width, height = race?.rect.h ?? output.height;
    data.update(cars, view, width, height);
    device.queue.writeBuffer(uniforms, 0, data.frame);
    device.queue.writeBuffer(poses, 0, data.poses, 0, (1 + cars.length * JOINTS) * POSE_FLOATS);
    const current: FrameView = { slot: 0, first, seek: race?.seek ?? view.time < previousTime, width, height, cars, focus: race?.target ?? cars[0], view };
    previousTime = view.time;

    const encoder = device.createCommandEncoder();
    for (const layer of layers) layer.before?.(encoder, current);
    // One sky-facing hemisphere per view. Only nearby scenery contributes to the car's clear coat.
    const local = encoder.beginRenderPass({ label: 'probe',
      colorAttachments: [{ view: probe.createView(), loadOp: 'clear', clearValue: [0, 0, 0, 0], storeOp: 'store' }],
      depthStencilAttachment: { view: probeDepth.createView(), depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'discard' } });
    run(local, none, current, () => true, 'probe');
    local.end();
    const light = encoder.beginRenderPass({ label: 'shadow', colorAttachments: [],
      depthStencilAttachment: { view: shadowMap.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' } });
    run(light, none, current, culler('lightClip'), 'shadow');
    light.end();
    const sees = culler('clip');
    if (view.wet) {
      const mirror = encoder.beginRenderPass({ label: 'mirror',
        colorAttachments: [{ view: targets.reflection, loadOp: 'clear', clearValue: [0, 0, 0, 0], storeOp: 'store' }],
        depthStencilAttachment: { view: targets.mirrorDepth, depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'discard' } });
      const { ground } = data, image = new Sphere();
      run(mirror, none, current, ({ x, y, z }, radius) => {
        image.center.set(x, y, z);
        return sees(image.center.addScaledVector(ground.normal, -2 * ground.distanceToPoint(image.center)), radius);
      }, 'mirror');
      mirror.end();
    }
    const scene = encoder.beginRenderPass({ label: 'scene',
      colorAttachments: [{ view: targets.color, resolveTarget: last ? output.createView() : undefined,
        loadOp: first ? 'clear' : 'load', storeOp: last ? 'discard' : 'store' }],
      depthStencilAttachment: { view: targets.depth, depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'discard' } });
    if (race) {
      const { x, y, w, h } = race.rect;
      scene.setViewport(x, y, w, h, 0, 1);
      scene.setScissorRect(x, y, w, h);
    }
    run(scene, targets.lighting, current, sees, 'opaque', 'cutout', 'sky', 'transparent');
    scene.end();
    device.queue.submit([encoder.finish()]);
  }
  draw.dispose = () => {
    targets?.destroy();
    for (const resource of [shadowMap, probe, probeDepth, panorama, uniforms, poses]) resource.destroy();
    for (const layer of layers) layer.dispose();
  };
  return draw;
}
