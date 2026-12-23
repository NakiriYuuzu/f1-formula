import { trackMarkers } from '../../../race/markers';
import { MARKER_PIECES, MarkerField } from '../../../render/track/markerPieces';
import { bindings } from '../bindings';
import type { LayerFactory, Sees } from '../layer';
import { CASTING, LIGHTING } from '../shaders';
import source from '../wgsl/markers.wgsl?raw';
import roadMap from '../wgsl/roadMap.wgsl?raw';

const BLOCK_FLOATS = 8;
/** All of a marker lies within this distance (m) of its place, whole and broken. */
const WHOLE_RADIUS = 1;
const BROKEN_RADIUS = 16;

/** The foam markers at the corner exits, whole or in pieces. */
export const markers: LayerFactory = async (gpu, { models, lap }) => {
  const { device } = gpu;
  const places = models.race && models.layout ? trackMarkers(models.layout) : [];
  if (!places.length) return { draw: {}, dispose() {} };
  const blocks = new Float32Array(places.length * MARKER_PIECES * BLOCK_FLOATS);
  const buffer = device.createBuffer({ label: 'markers', size: blocks.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const own = bindings(device, 2, 'markers', { blocks: 'read array<Block>' });
  const module = gpu.module('markers', gpu.lighting.wgsl, gpu.casting.wgsl, own.wgsl, lap.wgsl, LIGHTING, CASTING, roadMap, source);
  const shared = { module, groups: [own.layout, lap.layout] };
  const [solid, mirrored, shadowed] = await Promise.all([
    gpu.litPipelines('opaque', { ...shared, label: 'markers', vertex: 'block', fragment: 'foamLight' }),
    gpu.pipeline('mirror', { ...shared, label: 'markers mirrored', vertex: 'mirrorBlock', fragment: 'foamMirrored' }),
    gpu.pipeline('shadow', { ...shared, label: 'marker shadows', vertex: 'blockShadow' }),
  ]);
  const group = own.bind({ blocks: { buffer } });
  const field = new MarkerField(places, (block, b) => blocks.set([b.x, b.y, b.z, b.yaw, b.width, b.height, b.depth, Number(b.red)], block * BLOCK_FLOATS));
  device.queue.writeBuffer(buffer, 0, blocks);

  function draw(pass: GPURenderPassEncoder, pipe: GPURenderPipeline, sees: Sees) {
    let ready = false;
    for (let i = 0; i < places.length; i++) {
      if (!sees(places[i], field.isBroken(i) ? BROKEN_RADIUS : WHOLE_RADIUS)) continue;
      if (!ready) {
        pass.setPipeline(pipe);
        pass.setBindGroup(2, group);
        pass.setBindGroup(3, lap.group);
        ready = true;
      }
      pass.draw(36, MARKER_PIECES, 0, i * MARKER_PIECES);
    }
  }
  return {
    before(_encoder, { first, seek, view }) {
      if (first && 'target' in view && field.update(view.control?.brokenMarkers ?? [], view.time, seek)) device.queue.writeBuffer(buffer, 0, blocks);
    },
    draw: {
      shadow(pass, _view, sees) { draw(pass, shadowed, sees); },
      mirror(pass, _view, sees) { draw(pass, mirrored, sees); },
      opaque(pass, view, sees) { draw(pass, solid[+view.floodlit], sees); },
    },
    dispose() { buffer.destroy(); },
  };
};
