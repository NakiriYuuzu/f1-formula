import { trackMarkers } from '../../../race/markers';
import { MARKER_PIECES, MarkerField } from '../../../render/track/markerPieces';
import { bindings } from '../bindings';
import type { LayerFactory, Sees, Stage } from '../layer';
import { LIGHTING } from '../shaders';
import source from '../wgsl/markers.wgsl?raw';

const BLOCK_FLOATS = 8;
/** All of a marker lies within this distance (m) of its place, whole and broken. */
const WHOLE_RADIUS = 1;
const BROKEN_RADIUS = 16;

/** The foam markers at the corner exits, whole or in pieces. */
export const markers: LayerFactory = async (gpu, { models }) => {
  const { device } = gpu;
  const places = models.race && models.layout ? trackMarkers(models.layout) : [];
  if (!places.length) return { draw: {}, dispose() {} };
  const blocks = new Float32Array(places.length * MARKER_PIECES * BLOCK_FLOATS);
  const buffer = device.createBuffer({ label: 'markers', size: blocks.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const own = bindings(device, 2, 'markers', { blocks: 'read array<Block>' });
  const module = gpu.module('markers', gpu.lighting.wgsl, own.wgsl, LIGHTING, source);
  const pipeline = (stage: Stage, vertex: string, fragment?: string) => gpu.pipeline(stage, { label: vertex, module, vertex, fragment, groups: [own.layout] });
  const [solid, mirrored, shadowed] = await Promise.all([
    pipeline('opaque', 'block', 'foamLight'), pipeline('mirror', 'mirrorBlock', 'foamMirrored'), pipeline('shadow', 'blockShadow'),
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
        ready = true;
      }
      pass.draw(36, MARKER_PIECES, 0, i * MARKER_PIECES);
    }
  }
  return {
    before(_encoder, { first, seek, view }) {
      if (first && 'target' in view && field.update(view.broken ?? [], view.time, seek)) device.queue.writeBuffer(buffer, 0, blocks);
    },
    draw: {
      shadow(pass, _view, sees) { draw(pass, shadowed, sees); },
      mirror(pass, _view, sees) { draw(pass, mirrored, sees); },
      opaque(pass, _view, sees) { draw(pass, solid, sees); },
    },
    dispose() { buffer.destroy(); },
  };
};
