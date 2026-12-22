import { Frustum, Matrix4, Sphere, WebGPUCoordinateSystem } from 'three';
import { lodAt } from './car';
import { JOINTS, VERTEX_FLOATS, type Mesh, type Models } from './mesh';
import { batchTrack } from './trackBatches';
import type { crewInstances } from './crew';
import { SceneData, FLEET, RACE_CAPACITY, POSE_FLOATS, type DrawCar, type RaceView, type View } from './pose';

// The DOM lib includes WebGPU interfaces but not these WebIDL namespaces.
declare const GPUBufferUsage: Record<'VERTEX' | 'INDEX' | 'COPY_DST' | 'STORAGE' | 'UNIFORM', number>;
declare const GPUTextureUsage: Record<'RENDER_ATTACHMENT' | 'TEXTURE_BINDING' | 'COPY_DST', number>;

async function uploadImage(device: GPUDevice, texture: GPUTexture, path: string) {
  const response = await fetch(`../supernova/${path}`);
  if (!response.ok) throw Error(`無法載入材質 ${path}`);
  const image = await createImageBitmap(await response.blob());
  try {
    const canvas = new OffscreenCanvas(texture.width, texture.height);
    const ctx = canvas.getContext('2d')!;
    for (let mipLevel = 0; mipLevel < texture.mipLevelCount; mipLevel++) {
      const size = texture.width >> mipLevel;
      if (mipLevel === 0) ctx.drawImage(image, 0, 0, size, texture.height);
      else ctx.drawImage(canvas, 0, 0, size * 2, size * 2, 0, 0, size, size);
      device.queue.copyExternalImageToTexture({ source: canvas }, { texture, mipLevel }, [size, texture.height >> mipLevel]);
    }
  } finally { image.close(); }
}

const layout: GPUVertexBufferLayout = {
  arrayStride: VERTEX_FLOATS * 4,
  attributes: [
    { shaderLocation: 0, format: 'float32x3', offset: 0 },
    { shaderLocation: 1, format: 'float32x3', offset: 12 },
    { shaderLocation: 2, format: 'float32x3', offset: 24 },
    { shaderLocation: 3, format: 'float32x4', offset: 36 },
    { shaderLocation: 4, format: 'float32', offset: 52 },
  ],
};
const depth: GPUDepthStencilState = { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' };
const shadowDepth: GPUDepthStencilState = { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' };
const transparent: GPUBlendState = {
  color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
};

function upload(device: GPUDevice, mesh: Mesh) {
  const vertices = device.createBuffer({ size: mesh.vertices.byteLength, usage: GPUBufferUsage.VERTEX, mappedAtCreation: true });
  const indices = device.createBuffer({ size: mesh.indices.byteLength, usage: GPUBufferUsage.INDEX, mappedAtCreation: true });
  new Float32Array(vertices.getMappedRange()).set(mesh.vertices);
  new Uint32Array(indices.getMappedRange()).set(mesh.indices);
  vertices.unmap();
  indices.unmap();
  const count = mesh.indices.length;
  function draw(pass: GPURenderPassEncoder, instances: number, first = 0) {
    draw.bindBuffers(pass);
    pass.drawIndexed(count, instances, 0, 0, first);
  }
  draw.bindBuffers = (pass: GPURenderPassEncoder) => {
    pass.setVertexBuffer(0, vertices);
    pass.setIndexBuffer(indices, 'uint32');
  };
  draw.destroy = () => { vertices.destroy(); indices.destroy(); };
  return draw;
}

export async function createRenderer(device: GPUDevice, format: GPUTextureFormat, models: Models, code: string, crew?: ReturnType<typeof crewInstances>) {
  const module = device.createShaderModule({ code, label: 'Supernova' });
  const capacity = models.race ? RACE_CAPACITY : FLEET;
  let data = new SceneData(models.lamps, models.layout, capacity);
  const texture = (width: number, height: number, kind: GPUTextureFormat, samples = 1, read = false) => device.createTexture({
    size: [width, height], format: kind, sampleCount: samples,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | (read ? GPUTextureUsage.TEXTURE_BINDING : 0),
  });
  const comparison = device.createSampler({ compare: 'less-equal', magFilter: 'linear', minFilter: 'linear' });
  const linear = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
  const photo = (width: number, mipLevelCount: number, height = width) => device.createTexture({
    size: [width, height], mipLevelCount, format: 'rgba8unorm-srgb',
    usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  });
  const earth = photo(512, 1), asphalt = photo(1024, 11), oak = photo(512, 10);
  const sky = photo(4096, 1, 1024);
  const detail = device.createTexture({ size: [1024, 1024], mipLevelCount: 11, format: 'rgba8unorm',
    usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
  const streets = device.createTexture({ size: [2048, 2048], format: 'rgba8unorm',
    usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
  const repeat = device.createSampler({ addressModeU: 'repeat', addressModeV: 'repeat', minFilter: 'linear',
    magFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy: 8 });
  function loadEarth(scene: SceneData) {
    if (scene.satelliteId) return Promise.all([
      uploadImage(device, earth, `earth/${scene.satelliteId}.jpg`),
      uploadImage(device, streets, `city/${scene.satelliteId}.png`),
    ]);
  }
  const multisample = { count: 4 };
  const [shadowPipe, mirrorPipe, skyPipe, paintPipe, sprayPipe, compute, contactPipe, probePipe] = await Promise.all([
    device.createRenderPipelineAsync({ layout: 'auto', vertex: { module, entryPoint: 'shadow', buffers: [layout] },
      fragment: { module, entryPoint: 'shadowCutout', targets: [] },
      depthStencil: { ...shadowDepth, depthBias: 2, depthBiasSlopeScale: 1.2 } }),
    device.createRenderPipelineAsync({ layout: 'auto', vertex: { module, entryPoint: 'mirrorScene', buffers: [layout] },
      fragment: { module, entryPoint: 'reflected', targets: [{ format: 'rgba16float' }] }, depthStencil: depth }),
    device.createRenderPipelineAsync({ layout: 'auto', vertex: { module, entryPoint: 'fullscreen' }, multisample,
      fragment: { module, entryPoint: 'atmosphere', targets: [{ format }] },
      depthStencil: { ...depth, depthCompare: 'greater-equal', depthWriteEnabled: false } }),
    device.createRenderPipelineAsync({ layout: 'auto', vertex: { module, entryPoint: 'scene', buffers: [layout] },
      multisample: { ...multisample, alphaToCoverageEnabled: true },
      fragment: { module, entryPoint: 'surface', targets: [{ format }] }, depthStencil: depth }),
    device.createRenderPipelineAsync({ layout: 'auto', vertex: { module, entryPoint: 'billboard' }, multisample,
      fragment: { module, entryPoint: 'mist', targets: [{ format, blend: transparent }] },
      depthStencil: { ...depth, depthWriteEnabled: false } }),
    device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'advect' } }),
    device.createRenderPipelineAsync({ layout: 'auto', vertex: { module, entryPoint: 'chassisShadow' }, multisample,
      fragment: { module, entryPoint: 'contactShade', targets: [{ format, blend: transparent }] },
      depthStencil: { ...depth, depthWriteEnabled: false } }),
    device.createRenderPipelineAsync({ layout: 'auto', vertex: { module, entryPoint: 'probeScene', buffers: [layout] },
      fragment: { module, entryPoint: 'probeLight', targets: [{ format: 'rgba16float' }] }, depthStencil: depth }),
    loadEarth(data), uploadImage(device, asphalt, 'asphalt.jpg'), uploadImage(device, oak, 'oak.webp'),
    uploadImage(device, sky, 'sky.jpg'), uploadImage(device, detail, 'surface.webp'),
  ]);
  function uploadTrack(mesh: Mesh) {
    const grouped = batchTrack(mesh);
    const gpu = upload(device, grouped);
    return { gpu, batches: grouped.batches };
  }
  let track = uploadTrack(models.track);
  const teams = models.teams.map(({ car, numbers }) => ({
    car: upload(device, car), numbers: numbers.map(mesh => upload(device, mesh)),
  }));
  type DrawMesh = ReturnType<typeof upload>;
  const entries = new Map<number, { full: DrawMesh; mid: DrawMesh; far: DrawMesh; decals?: DrawMesh }>();
  const bodies = new Map<Mesh, DrawMesh>();
  const body = (mesh: Mesh) => {
    const shared = bodies.get(mesh) ?? upload(device, mesh);
    bodies.set(mesh, shared);
    return shared;
  };
  for (const [id, { car, mid = car, far = mid, decals }] of models.race?.cars ?? []) {
    entries.set(id, { full: body(car), mid: body(mid), far: body(far), decals: decals && upload(device, decals) });
  }
  bodies.clear();
  const lines = {
    full: models.race && upload(device, models.race.full),
    corners: models.race?.corners && upload(device, models.race.corners),
  };
  const frame = device.createBuffer({ size: data.frame.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const crewBase = data.poses.length / POSE_FLOATS;
  const crewParts = crew?.batches.map(batch => ({ batch, draw: upload(device, batch.mesh) }));
  let crewCount = 0;
  const poses = device.createBuffer({ size: data.poses.byteLength + (crew?.poses.byteLength ?? 0), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const drops = device.createBuffer({ size: capacity * 4 * 64 * 32, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const shadowMap = texture(2048, 2048, shadowDepth.format, 1, true);
  const shadow = shadowMap.createView();
  const bind = (pipeline: GPURenderPipeline | GPUComputePipeline, entries: GPUBindGroupEntry[]) =>
    device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries });
  const uniforms = { binding: 0, resource: { buffer: frame } };
  const common = [uniforms, { binding: 1, resource: { buffer: poses } }];
  const scenery = [...common, { binding: 5, resource: linear }, { binding: 11, resource: oak.createView() }];
  const contactGroup = bind(contactPipe, common);
  const shadowGroup = bind(shadowPipe, scenery);
  const mirrorGroup = bind(mirrorPipe, scenery);
  const localLight = texture(256, 256, 'rgba16float', 1, true), localZ = texture(256, 256, depth.format);
  const probe = localLight.createView(), probeZ = localZ.createView();
  const probeGroup = bind(probePipe, [uniforms, { binding: 5, resource: linear }, { binding: 11, resource: oak.createView() }]);
  const panorama = { binding: 12, resource: sky.createView() };
  const skyGroup = bind(skyPipe, [uniforms, { binding: 5, resource: linear }, panorama]);
  const sprayGroup = bind(sprayPipe, [uniforms, { binding: 7, resource: { buffer: drops } }]);
  const computeGroup = bind(compute, [...common, { binding: 6, resource: { buffer: drops } }]);

  function resize(width: number, height: number) {
    const w = Math.ceil(width / 2), h = Math.ceil(height / 2);
    const color = texture(width, height, format, multisample.count);
    const z = texture(width, height, depth.format, multisample.count);
    const mirror = texture(w, h, 'rgba16float', 1, true);
    const mirrorZ = texture(w, h, depth.format);
    const reflected = mirror.createView();
    const paint = bind(paintPipe, [...scenery, panorama, { binding: 2, resource: shadow }, { binding: 3, resource: comparison },
      { binding: 4, resource: reflected }, { binding: 15, resource: probe },
      { binding: 8, resource: earth.createView() }, { binding: 9, resource: asphalt.createView() }, { binding: 10, resource: repeat },
      { binding: 13, resource: streets.createView() }, { binding: 14, resource: detail.createView() }]);
    return {
      width, height, paint, color: color.createView(), depth: z.createView(), reflected, mirrorZ: mirrorZ.createView(),
      destroy() { for (const target of [color, z, mirror, mirrorZ]) target.destroy(); },
    };
  }
  const frustum = new Frustum();
  const clip = new Matrix4();
  const bounds = new Sphere(undefined, 3.2);
  function visible({ x, y, z }: Pick<DrawCar, 'x' | 'y' | 'z'>, mirror: boolean, radius = 3.2) {
    bounds.center.set(x, y, z);
    bounds.radius = radius;
    if (mirror) bounds.center.addScaledVector(data.ground.normal, -2 * data.ground.distanceToPoint(bounds.center));
    return frustum.intersectsSphere(bounds);
  }
  let targets: ReturnType<typeof resize> | undefined;
  let previousTime = -1;
  let previousWet = false;
  const depthAttachment = (view: GPUTextureView, light = false): GPURenderPassDepthStencilAttachment =>
    ({ view, depthClearValue: light ? 1 : 0, depthLoadOp: 'clear', depthStoreOp: light ? 'store' : 'discard' });

  function draw(output: GPUTexture, cars: readonly DrawCar[], view: View | RaceView) {
    if (!targets || targets.width !== output.width || targets.height !== output.height) {
      targets?.destroy();
      targets = resize(output.width, output.height);
    }
    const race = 'target' in view ? view : undefined;
    const firstView = race?.first ?? true, lastView = race?.last ?? true;
    data.update(cars, view, race?.rect.w ?? output.width, race?.rect.h ?? output.height);
    device.queue.writeBuffer(frame, 0, data.frame);
    device.queue.writeBuffer(poses, 0, data.poses, 0, (1 + cars.length * JOINTS) * POSE_FLOATS);
    if (firstView && crew) {
      crewCount = crew.update();
      if (crewCount) device.queue.writeBuffer(poses, data.poses.byteLength, crew.poses, 0, crewCount * POSE_FLOATS);
    }
    const encoder = device.createCommandEncoder();
    const jumped = race ? race.seek : view.time < previousTime;
    if (firstView && view.wet && (!previousWet || jumped || view.time === 0)) {
      encoder.clearBuffer(drops);
    }
    previousTime = view.time;
    previousWet = !!view.wet;
    if (firstView && view.wet && view.dt > 0) {
      const sim = encoder.beginComputePass();
      sim.setPipeline(compute);
      sim.setBindGroup(0, computeGroup);
      sim.dispatchWorkgroups(cars.length * 4);
      sim.end();
    }
    const drawScene = (pass: GPURenderPassEncoder, pipe: GPURenderPipeline, group: GPUBindGroup) => {
      pass.setPipeline(pipe);
      pass.setBindGroup(0, group);
      frustum.setFromProjectionMatrix(clip.fromArray(data.frame, pipe === shadowPipe ? 16 : 0), WebGPUCoordinateSystem);
      const mirror = pipe === mirrorPipe;
      track.gpu.bindBuffers(pass);
      for (const { start, count, sphere } of track.batches) {
        if (visible(sphere.center, mirror, sphere.radius)) pass.drawIndexed(count, 1, start);
      }
      if ('target' in view) {
        if (pipe === paintPipe && view.line !== 'off') lines[view.line]?.(pass, 1);
        if (crewCount && crewParts) for (const { batch, draw } of crewParts) {
          const sphere = batch.source.boundingSphere;
          if (batch.source.count && (!sphere || visible(sphere.center, mirror, sphere.radius))) {
            draw(pass, batch.source.count, crewBase + batch.first);
          }
        }
        for (let i = 0; i < cars.length; i++) {
          const car = cars[i];
          if (!('carId' in car) || ('visible' in car && (!car.visible || (car.ghost && pipe !== paintPipe)))) continue;
          const entry = entries.get(car.carId);
          if (!entry || !visible(car, mirror)) continue;
          const eye = view.camera.position;
          const lod = lodAt(Math.hypot(car.x - eye.x, car.y - eye.y, car.z - eye.z), view.camera.fov);
          entry[lod](pass, 1, i);
          if (pipe !== shadowPipe && lod !== 'far') entry.decals?.(pass, 1, i);
        }
        return;
      }
      for (let first = 0; first < cars.length; first += 2) {
        const a = visible(cars[first], mirror);
        const b = first + 1 < cars.length && visible(cars[first + 1], mirror);
        if (!a && !b) continue;
        const team = teams[(view.team + first / 2) % teams.length];
        team.car(pass, a && b ? 2 : 1, a ? first : first + 1);
        if (pipe !== shadowPipe) {
          if (a) team.numbers[0](pass, 1, first);
          if (b) team.numbers[1](pass, 1, first + 1);
        }
      }
    };
    // One sky-facing hemisphere per view. Only nearby scenery contributes to the car's clear coat.
    const focus = race?.target ?? cars[0];
    const local = encoder.beginRenderPass({
      colorAttachments: [{ view: probe, loadOp: 'clear', clearValue: [0, 0, 0, 0], storeOp: 'store' }],
      depthStencilAttachment: depthAttachment(probeZ),
    });
    local.setPipeline(probePipe);
    local.setBindGroup(0, probeGroup);
    track.gpu.bindBuffers(local);
    for (const { start, count, sphere } of track.batches) {
      const dx = sphere.center.x - focus.x, dz = sphere.center.z - focus.z;
      if (dx * dx + dz * dz <= (sphere.radius + 100) ** 2) local.drawIndexed(count, 1, start);
    }
    local.end();
    const light = encoder.beginRenderPass({ colorAttachments: [], depthStencilAttachment: depthAttachment(shadow, true) });
    drawScene(light, shadowPipe, shadowGroup);
    light.end();
    if (view.wet) {
      const mirror = encoder.beginRenderPass({
        colorAttachments: [{ view: targets.reflected, loadOp: 'clear', clearValue: [0, 0, 0, 0], storeOp: 'store' }],
        depthStencilAttachment: depthAttachment(targets.mirrorZ),
      });
      drawScene(mirror, mirrorPipe, mirrorGroup);
      mirror.end();
    }
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: targets.color, resolveTarget: lastView ? output.createView() : undefined,
        loadOp: firstView ? 'clear' : 'load', storeOp: lastView ? 'discard' : 'store' }],
      depthStencilAttachment: depthAttachment(targets.depth),
    });
    if (race) {
      const { x, y, w, h } = race.rect;
      pass.setViewport(x, y, w, h, 0, 1);
      pass.setScissorRect(x, y, w, h);
    }
    drawScene(pass, paintPipe, targets.paint);
    pass.setPipeline(contactPipe);
    pass.setBindGroup(0, contactGroup);
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i];
      if ('visible' in car && (!car.visible || car.ghost)) continue;
      if (visible(car, false)) pass.draw(6, 1, 0, i);
    }
    pass.setPipeline(skyPipe);
    pass.setBindGroup(0, skyGroup);
    pass.draw(3);
    if (view.wet || race?.rain) {
      pass.setPipeline(sprayPipe);
      pass.setBindGroup(0, sprayGroup);
      const count = cars.length * 4 * 64;
      if (view.wet) pass.draw(6, count);
      if (race?.rain) pass.draw(6, Math.round(race.rain * race.rect.w * race.rect.h / 1100), 0, count);
    }
    pass.end();
    device.queue.submit([encoder.finish()]);
  }
  draw.changeTrack = async (next: Models) => {
    const scene = new SceneData(next.lamps, next.layout, capacity);
    await loadEarth(scene);
    const replacement = uploadTrack(next.track);
    track.gpu.destroy();
    track = replacement;
    data = scene;
    previousWet = false;
  };
  draw.dispose = () => {
    targets?.destroy();
    shadowMap.destroy();
    localLight.destroy();
    localZ.destroy();
    earth.destroy();
    asphalt.destroy();
    oak.destroy();
    sky.destroy();
    streets.destroy();
    detail.destroy();
    for (const buffer of [frame, poses, drops]) buffer.destroy();
    track.gpu.destroy();
    for (const team of teams) {
      team.car.destroy();
      for (const number of team.numbers) number.destroy();
    }
    const unique = new Set<DrawMesh>();
    for (const { full, mid, far, decals } of entries.values()) { unique.add(full).add(mid).add(far); decals?.destroy(); }
    for (const car of unique) car.destroy();
    crewParts?.forEach(part => part.draw.destroy());
    lines.full?.destroy();
    lines.corners?.destroy();
  };
  return draw;
}
