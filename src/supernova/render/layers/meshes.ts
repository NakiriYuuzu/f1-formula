import { POSE_FLOATS } from '../../pose';
import { MESH_VERTEX, uploadMesh } from '../buffers';
import { bindings } from '../bindings';
import { imageTexture, uploadImage } from '../images';
import type { FrameView, LayerFactory, PipelineOptions, Sees, Stage } from '../layer';
import { CASTING, FINISHES, LIGHTING } from '../shaders';
import contact from '../wgsl/contact.wgsl?raw';
import cutout from '../wgsl/cutout.wgsl?raw';
import mesh from '../wgsl/mesh.wgsl?raw';
import mirror from '../wgsl/mirror.wgsl?raw';
import probe from '../wgsl/probe.wgsl?raw';
import shadow from '../wgsl/shadow.wgsl?raw';
import surface from '../wgsl/surface.wgsl?raw';
import { createCars } from './cars';
import { createCircuit } from './circuit';

/** Scenery farther than this from the followed car is not in its reflections (m). */
const PROBE_REACH = 100;

/** Everything in the shared vertex format: the circuit, the racing line, the pit crew and the cars. */
export const meshes: LayerFactory = async (gpu, { models, data, crew }) => {
  const { device } = gpu;
  const satellite = imageTexture(device, 512, 1), tarmac = imageTexture(device, 1024, 11), oak = imageTexture(device, 512, 10);
  const surfaceDetail = imageTexture(device, 1024, 11, 1024, 'rgba8unorm'), streets = imageTexture(device, 2048, 1, 2048, 'rgba8unorm');
  const textures = { satellite, tarmac, oak, surfaceDetail, streets };
  const materials = bindings(device, 2, 'materials', {
    satellite: 'texture_2d<f32>', tarmac: 'texture_2d<f32>', oak: 'texture_2d<f32>', surfaceDetail: 'texture_2d<f32>', streets: 'texture_2d<f32>',
  });
  const module = gpu.module('meshes', gpu.lighting.wgsl, gpu.casting.wgsl, gpu.occlusion.wgsl, materials.wgsl, FINISHES, LIGHTING, CASTING, mesh, shadow, mirror, probe, surface, cutout, contact);
  const pipeline = (stage: Stage, vertex: string, fragment?: string, options?: Partial<PipelineOptions>) =>
    gpu.pipeline(stage, { label: fragment ?? vertex, module, vertex, fragment, buffers: [MESH_VERTEX], groups: [materials.layout], ...options });
  const litPipelines = (stage: Stage, fragment: string) =>
    gpu.litPipelines(stage, { label: fragment, module, vertex: 'scene', fragment, buffers: [MESH_VERTEX], groups: [materials.layout] });
  /** The stage that darkens the road under the cars. Without shadows of the sun its light has to go too. */
  const under = gpu.tier.occlusionSlices && gpu.tier.shadowSize ? 'occlusion' : 'transparent';
  const [probed, shaded, shadedLeaves, mirrored, solid, holed, ghost, contactShade] = await Promise.all([
    pipeline('probe', 'probeScene', 'probeLight'),
    pipeline('shadow', 'shadow'),
    pipeline('shadow', 'shadow', 'shadowLeaves'),
    pipeline('mirror', 'mirrorScene', 'reflected'),
    litPipelines('opaque', 'opaque'),
    litPipelines('cutout', 'cutout'),
    litPipelines('cutout', 'ghost'),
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

  return {
    before(encoder, { first }) {
      if (!first || !crew) return;
      crewCount = crew.update();
      if (crewCount) device.queue.writeBuffer(gpu.poses, data.poses.byteLength, crew.poses, 0, crewCount * POSE_FLOATS);
    },
    draw: {
      probe(pass, { focus }) {
        begin(pass, probed);
        circuit.draw(pass, ({ x, z }, radius) => (x - focus.x) ** 2 + (z - focus.z) ** 2 <= (radius + PROBE_REACH) ** 2, 'solid', 'ground', 'leaves', 'crowd');
      },
      shadow(pass, view, sees) {
        begin(pass, shaded);
        circuit.draw(pass, sees, 'solid');
        drawCrew(pass, sees);
        cars.draw(pass, view, sees, false);
        begin(pass, shadedLeaves);
        circuit.draw(pass, sees, 'leaves');
      },
      mirror(pass, view, sees) {
        begin(pass, mirrored);
        circuit.draw(pass, sees, 'solid', 'ground', 'leaves', 'crowd');
        drawCrew(pass, sees);
        cars.draw(pass, view, sees);
      },
      opaque(pass, view, sees) {
        begin(pass, solid[+view.floodlit]);
        circuit.draw(pass, sees, 'solid', 'ground');
        if ('target' in view.view && view.view.line !== 'off') lines[view.view.line]?.(pass, 1);
        drawCrew(pass, sees);
        cars.draw(pass, view, sees);
      },
      cutout(pass, view, sees) {
        begin(pass, holed[+view.floodlit]);
        circuit.draw(pass, sees, 'leaves', 'fence', 'crowd');
        cars.drawGhost(pass, view, sees, () => begin(pass, ghost[+view.floodlit]));
      },
      [under](pass: GPURenderPassEncoder, view: FrameView, sees: Sees) {
        begin(pass, contactShade);
        cars.drawContact(pass, view, sees);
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
