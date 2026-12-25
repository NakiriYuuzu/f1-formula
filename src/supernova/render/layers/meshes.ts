import { MIRROR } from '../../car/cockpit';
import type { Models } from '../../mesh';
import { POSE_FLOATS } from '../../pose';
import { MESH_VERTEX, uploadMesh } from '../buffers';
import { bindings } from '../bindings';
import { imageTexture, signTexture, uploadImage } from '../images';
import type { FrameView, LayerFactory, PipelineOptions, Sees, Stage } from '../layer';
import { CASTING, FINISHES, GROUND_TILES, LIGHTING } from '../shaders';
import { shared } from '../shared';
import { phrase, printTexture, SIGNS_WGSL } from '../signs';
import barriers from '../wgsl/barriers.wgsl?raw';
import car from '../wgsl/car.wgsl?raw';
import contact from '../wgsl/contact.wgsl?raw';
import cutout from '../wgsl/cutout.wgsl?raw';
import mesh from '../wgsl/mesh.wgsl?raw';
import mirror from '../wgsl/mirror.wgsl?raw';
import probe from '../wgsl/probe.wgsl?raw';
import ripples from '../wgsl/ripples.wgsl?raw';
import road from '../wgsl/road.wgsl?raw';
import roadMap from '../wgsl/roadMap.wgsl?raw';
import shadow from '../wgsl/shadow.wgsl?raw';
import stones from '../wgsl/stones.wgsl?raw';
import surface from '../wgsl/surface.wgsl?raw';
import wet from '../wgsl/wet.wgsl?raw';
import { CAR_PARTS, createCars } from './cars';
import { createCircuit } from './circuit';

/** Quads for the shadows of a car under floodlights, see lampCast() in wgsl/contact.wgsl. */
const CASTS = 5;
/** Scenery farther than this from the followed car is not in its reflections (m). */
const PROBE_REACH = 100;

/** Middle and size of the glass of a mirror, for car.wgsl. */
const GLASS = `const MIRROR = vec4f(${[...MIRROR.at.slice(0, 2), ...MIRROR.size]});`;
/** What is written on a car, for car.wgsl. The size of its tyres, front and rear: width and height in millimetres, inches of the rim. Then the display. */
const PHRASES = Object.entries({ FRONT_SIZE: '305/720-18', REAR_SIZE: '405/720-18', KMH: 'KM/H', DELTA: 'DELTA', LAP: 'LAP', DRS: 'DRS' }).map(([name, text]) => `const ${name} = ${phrase(text)};`).join('\n');

/** What is written on the hoardings, with its smaller sizes. */
const createSigns = shared((device: GPUDevice, { signs }: Models) => {
  const texture = signTexture(device, signs ?? { width: 1, height: 1, data: new Uint8Array(2) });
  return { texture, dispose: () => texture.destroy() };
});

/** Everything in the shared vertex format: the circuit, the racing line, the pit crew and the cars. */
export const meshes: LayerFactory = async (gpu, { models, data, crew, lap }) => {
  const { device } = gpu;
  const surfaceDetail = imageTexture(device, 1024, 11, 1024, 'rgba8unorm'), lettering = printTexture(device);
  const signs = createSigns(device, models);
  const materials = bindings(device, 2, 'materials', {
    surfaceDetail: 'texture_2d<f32>', tiles: 'texture_2d_array<f32>', tileRelief: 'texture_2d_array<f32>', signs: 'texture_2d<f32>', lettering: 'texture_2d<f32>', behind: 'texture_2d_array<f32>',
  });
  const groups = [materials.layout, lap.layout];
  // The declarations of the air stage are those of the main pass and the depth of the picture, which the wire fence reads.
  const module = gpu.module('meshes', gpu.air.wgsl, gpu.casting.wgsl, gpu.occlusion.wgsl, materials.wgsl, lap.wgsl, FINISHES, LIGHTING, CASTING, GROUND_TILES,
    mesh, shadow, roadMap, mirror, probe, surface, barriers, stones, ripples, road, wet, SIGNS_WGSL, PHRASES, GLASS, car, cutout, contact);
  const pipeline = (stage: Stage, vertex: string, fragment?: string, options?: Partial<PipelineOptions>) =>
    gpu.pipeline(stage, { label: fragment ?? vertex, module, vertex, fragment, buffers: [MESH_VERTEX], groups, ...options });
  const litPipelines = (stage: Stage, fragment: string, water = false) =>
    gpu.litPipelines(stage, { label: fragment, module, vertex: 'scene', fragment, buffers: [MESH_VERTEX], groups, water, constants: { ON_ROAD: +water } });
  /** The stage that darkens the road under the cars. Without shadows of the sun its light has to go too. */
  const under = gpu.tier.occlusionSlices && gpu.tier.shadowSize ? 'occlusion' : 'transparent';
  const [probed, probedCars, shaded, mirrored, mirroredCar, mirroredRoad, solid, tarred, grounded, bodies, fenced, ghost, pillar, contactShade, lampShade] = await Promise.all([
    pipeline('probe', 'probeScene', 'probeLight'),
    pipeline('probe', 'probeCar', 'probeLight'),
    pipeline('shadow', 'shadow'),
    pipeline('mirror', 'mirrorScene', 'reflected'),
    pipeline('mirror', 'mirrorScene', 'reflectedCar'),
    pipeline('mirror', 'mirrorScene', 'reflectedRoad'),
    litPipelines('opaque', 'opaque'),
    litPipelines('road', 'tarred', true),
    litPipelines('road', 'grounded', true),
    Promise.all(CAR_PARTS.map(async part => ({ part, pipes: await litPipelines('opaque', part) }))),
    litPipelines('air', 'fence'),
    litPipelines('cutout', 'ghost', true),
    gpu.litPipelines('near', { label: 'pillar', module, vertex: 'scene', fragment: 'pillar', buffers: [MESH_VERTEX], groups, primitive: { cullMode: 'back' } }),
    pipeline(under, 'chassisShadow', under === 'occlusion' ? 'contactOcclusion' : 'contactShade', { buffers: [] }),
    pipeline('transparent', 'lampCast', 'lampShade', { buffers: [] }),
    uploadImage(device, surfaceDetail, 'surface.webp'),
  ]);
  const bound = (behind: GPUTexture) => materials.bind({ surfaceDetail: surfaceDetail.createView(), tiles: gpu.tiles.createView(), tileRelief: gpu.tileRelief.createView(), signs: signs.texture.createView(), lettering: lettering.createView(), behind: behind.createView() });
  // A pass cannot read the picture it draws: any other stands in for it there.
  const group = bound(gpu.behind), unseen = bound(gpu.surroundings);
  function begin(pass: GPURenderPassEncoder, pipe: GPURenderPipeline, materials = group) {
    pass.setPipeline(pipe);
    pass.setBindGroup(2, materials);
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
    cars.drawContact(pass, view, sees, data.shades);
  }
  function drawCasts(pass: GPURenderPassEncoder, view: FrameView, sees: Sees) {
    if (!view.floodlit) return;
    begin(pass, lampShade);
    cars.drawContact(pass, view, sees, data.shades, CASTS);
  }

  return {
    before(encoder, { first }) {
      if (!first || !crew) return;
      crewCount = crew.update();
      if (crewCount) device.queue.writeBuffer(gpu.poses, data.poses.byteLength, crew.poses, 0, crewCount * POSE_FLOATS);
    },
    behind(pass, view, sees) {
      begin(pass, mirroredCar, unseen);
      // Metres of a texel, as for a shadow map: the driver's own car is not worth its finest mesh here.
      cars.draw(pass, view, sees, { texel: .03 });
      begin(pass, mirrored, unseen);
      circuit.draw(pass, sees, 'solid', 'ground');
      drawCrew(pass, sees);
      begin(pass, mirroredRoad, unseen);
      circuit.draw(pass, sees, 'road');
    },
    draw: {
      probe(pass, view) {
        const { focus } = view;
        begin(pass, probed);
        circuit.draw(pass, ({ x, z }, radius) => (x - focus.x) ** 2 + (z - focus.z) ** 2 <= (radius + PROBE_REACH) ** 2, 'solid', 'ground');
        begin(pass, probedCars);
        cars.drawNear(pass, view);
      },
      shadow(pass, view, sees, { light, texel }) {
        begin(pass, shaded);
        if (light === 'rain') { circuit.draw(pass, sees, 'solid', 'road', 'ground'); return; }
        circuit.draw(pass, sees, 'solid');
        drawCrew(pass, sees);
        cars.draw(pass, view, sees, { texel });
      },
      mirror(pass, view, sees) {
        begin(pass, mirrored);
        circuit.draw(pass, sees, 'solid', 'ground');
        drawCrew(pass, sees);
        cars.draw(pass, view, sees, { scale: gpu.tier.mirrorScale });
      },
      opaque(pass, view, sees) {
        // The cars first: they hide a good part of the road.
        for (const { part, pipes } of bodies) {
          begin(pass, pipes[+view.floodlit]);
          cars.draw(pass, view, sees, { part });
        }
        begin(pass, solid[+view.floodlit]);
        circuit.draw(pass, sees, 'solid');
        if ('target' in view.view && view.view.line !== 'off') lines[view.view.line]?.(pass, 1);
        drawCrew(pass, sees);
      },
      cutout(pass, view, sees) {
        cars.drawGhost(pass, view, sees, () => begin(pass, ghost[+view.floodlit]));
      },
      road(pass, view, sees) {
        begin(pass, tarred[+view.floodlit]);
        circuit.draw(pass, sees, 'road');
        begin(pass, grounded[+view.floodlit]);
        circuit.draw(pass, sees, 'ground');
      },
      transparent(pass, view, sees) {
        if (under === 'transparent') drawContact(pass, view, sees);
        drawCasts(pass, view, sees);
      },
      ...under === 'occlusion' && { occlusion: drawContact },
      air(pass, view, sees) {
        begin(pass, fenced[+view.floodlit]);
        circuit.draw(pass, sees, 'fence');
      },
      near(pass, view) {
        begin(pass, pillar[+view.floodlit]);
        cars.drawPillar(pass, view);
      },
    },
    dispose() {
      surfaceDetail.destroy();
      signs.dispose();
      lettering.destroy();
      circuit.dispose();
      cars.dispose();
      for (const { draw } of crewParts) draw.destroy();
      lines.full?.destroy();
      lines.corners?.destroy();
    },
  };
};