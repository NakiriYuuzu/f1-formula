import { POSE_FLOATS } from '../../pose';
import { MESH_VERTEX, uploadMesh } from '../buffers';
import { bindings } from '../bindings';
import { imageTexture, uploadImage } from '../images';
import type { FrameView, LayerFactory, PipelineOptions, Sees, Stage } from '../layer';
import { CASTING, FINISHES, LIGHTING } from '../shaders';
import barriers from '../wgsl/barriers.wgsl?raw';
import car from '../wgsl/car.wgsl?raw';
import contact from '../wgsl/contact.wgsl?raw';
import cutout from '../wgsl/cutout.wgsl?raw';
import mesh from '../wgsl/mesh.wgsl?raw';
import mirror from '../wgsl/mirror.wgsl?raw';
import probe from '../wgsl/probe.wgsl?raw';
import road from '../wgsl/road.wgsl?raw';
import roadMap from '../wgsl/roadMap.wgsl?raw';
import shadow from '../wgsl/shadow.wgsl?raw';
import stones from '../wgsl/stones.wgsl?raw';
import surface from '../wgsl/surface.wgsl?raw';
import wet from '../wgsl/wet.wgsl?raw';
import { createCars } from './cars';
import { createCircuit } from './circuit';

/** Scenery farther than this from the followed car is not in its reflections (m). */
const PROBE_REACH = 100;

/** Everything in the shared vertex format: the circuit, the racing line, the pit crew and the cars. */
export const meshes: LayerFactory = async (gpu, { models, data, crew, lap }) => {
  const { device } = gpu;
  const satellite = imageTexture(device, 512, 1), tarmac = imageTexture(device, 1024, 11), oak = imageTexture(device, 512, 10);
  const surfaceDetail = imageTexture(device, 1024, 11, 1024, 'rgba8unorm'), streets = imageTexture(device, 2048, 1, 2048, 'rgba8unorm');
  const textures = { satellite, tarmac, oak, surfaceDetail, streets };
  const materials = bindings(device, 2, 'materials', {
    satellite: 'texture_2d<f32>', tarmac: 'texture_2d<f32>', oak: 'texture_2d<f32>', surfaceDetail: 'texture_2d<f32>', streets: 'texture_2d<f32>',
  });
  const groups = [materials.layout, lap.layout];
  // The declarations of the air stage are those of the main pass and the depth of the picture, which the wire fence reads.
  const module = gpu.module('meshes', gpu.air.wgsl, gpu.casting.wgsl, gpu.occlusion.wgsl, materials.wgsl, lap.wgsl, FINISHES, LIGHTING, CASTING,
    mesh, shadow, roadMap, mirror, probe, surface, barriers, stones, road, wet, car, cutout, contact);
  const pipeline = (stage: Stage, vertex: string, fragment?: string, options?: Partial<PipelineOptions>) =>
    gpu.pipeline(stage, { label: fragment ?? vertex, module, vertex, fragment, buffers: [MESH_VERTEX], groups, ...options });
  const litPipelines = (stage: Stage, fragment: string, water = false) =>
    gpu.litPipelines(stage, { label: fragment, module, vertex: 'scene', fragment, buffers: [MESH_VERTEX], groups, water, constants: { ON_ROAD: +water } });
  /** The stage that darkens the road under the cars. Without shadows of the sun its light has to go too. */
  const under = gpu.tier.occlusionSlices && gpu.tier.shadowSize ? 'occlusion' : 'transparent';
  const [probed, probedCars, shaded, shadedLeaves, mirrored, solid, tarred, grounded, bodies, holed, fenced, ghost, contactShade] = await Promise.all([
    pipeline('probe', 'probeScene', 'probeLight'),
    pipeline('probe', 'probeCar', 'probeLight'),
    pipeline('shadow', 'shadow'),
    pipeline('shadow', 'shadow', 'shadowLeaves'),
    pipeline('mirror', 'mirrorScene', 'reflected'),
    litPipelines('opaque', 'opaque'),
    litPipelines('road', 'tarred', true),
    litPipelines('road', 'grounded', true),
    litPipelines('opaque', 'car'),
    litPipelines('cutout', 'cutout', true),
    litPipelines('air', 'fence'),
    litPipelines('cutout', 'ghost', true),
    pipeline(under, 'chassisShadow', under === 'occlusion' ? 'contactOcclusion' : 'contactShade', { buffers: [] }),
    data.satelliteId && uploadImage(device, satellite, `earth/${data.satelliteId}.jpg`),
    data.satelliteId && uploadImage(device, streets, `city/${data.satelliteId}.png`),
    uploadImage(device, tarmac, 'asphalt.jpg'), uploadImage(device, oak, 'oak.webp'), uploadImage(device, surfaceDetail, 'surface.webp'),
  ]);
  const group = materials.bind({ satellite: satellite.createView(), tarmac: tarmac.createView(), oak: oak.createView(),
    surfaceDetail: surfaceDetail.createView(), streets: streets.createView() });
  function begin(pass: GPURenderPassEncoder, pipe: GPURenderPipeline) {
    pass.setPipeline(pipe);
    pass.setBindGroup(2, group);
    pass.setBindGroup(3, lap.group);
  }

  const circuit = createCircuit(device, models.track);
  const cars = createCars(device, models);
  const lines = {
    full: models.race && uploadMesh(device, models.race.full),
    corners: models.race?.corners && uploadMesh(device, models.race.corners),
  };
  const crewBase = data.poses.length / POSE_FLOATS;
  const crewParts = crew?.batches.map(batch => ({ batch, draw: uploadMesh(device, batch.mesh) })) ?? [];
  let crewCount = 0;
  function drawCrew(pass: GPURenderPassEncoder, sees: Sees) {
    if (crewCount) for (const { batch, draw } of crewParts) {
      const { count, boundingSphere: sphere } = batch.source;
      if (count && (!sphere || sees(sphere.center, sphere.radius))) draw(pass, count, crewBase + batch.first);
    }
  }

  function drawContact(pass: GPURenderPassEncoder, view: FrameView, sees: Sees) {
    begin(pass, contactShade);
    cars.drawContact(pass, view, sees);
  }

  return {
    before(encoder, { first }) {
      if (!first || !crew) return;
      crewCount = crew.update();
      if (crewCount) device.queue.writeBuffer(gpu.poses, data.poses.byteLength, crew.poses, 0, crewCount * POSE_FLOATS);
    },
    draw: {
      probe(pass, view) {
        const { focus } = view;
        begin(pass, probed);
        circuit.draw(pass, ({ x, z }, radius) => (x - focus.x) ** 2 + (z - focus.z) ** 2 <= (radius + PROBE_REACH) ** 2, 'solid', 'ground', 'leaves', 'crowd');
        begin(pass, probedCars);
        cars.drawNear(pass, view);
      },
      shadow(pass, view, sees, { texel }) {
        begin(pass, shaded);
        circuit.draw(pass, sees, 'solid');
        drawCrew(pass, sees);
        cars.draw(pass, view, sees, { texel });
        begin(pass, shadedLeaves);
        circuit.draw(pass, sees, 'leaves');
      },
      mirror(pass, view, sees) {
        begin(pass, mirrored);
        circuit.draw(pass, sees, 'solid', 'ground', 'leaves', 'crowd');
        drawCrew(pass, sees);
        cars.draw(pass, view, sees, { scale: gpu.tier.mirrorScale });
      },
      opaque(pass, view, sees) {
        // The cars first: they hide a good part of the road.
        begin(pass, bodies[+view.floodlit]);
        cars.draw(pass, view, sees);
        begin(pass, solid[+view.floodlit]);
        circuit.draw(pass, sees, 'solid');
        if ('target' in view.view && view.view.line !== 'off') lines[view.view.line]?.(pass, 1);
        drawCrew(pass, sees);
      },
      cutout(pass, view, sees) {
        begin(pass, holed[+view.floodlit]);
        circuit.draw(pass, sees, 'leaves', 'crowd');
        cars.drawGhost(pass, view, sees, () => begin(pass, ghost[+view.floodlit]));
      },
      road(pass, view, sees) {
        begin(pass, tarred[+view.floodlit]);
        circuit.draw(pass, sees, 'road');
        begin(pass, grounded[+view.floodlit]);
        circuit.draw(pass, sees, 'ground');
      },
      [under]: drawContact,
      air(pass, view, sees) {
        begin(pass, fenced[+view.floodlit]);
        circuit.draw(pass, sees, 'fence');
      },
    },
    dispose() {
      for (const texture of Object.values(textures)) texture.destroy();
      circuit.dispose();
      cars.dispose();
      for (const { draw } of crewParts) draw.destroy();
      lines.full?.destroy();
      lines.corners?.destroy();
    },
  };
};
