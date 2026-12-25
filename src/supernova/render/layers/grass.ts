import { TrackFrame } from '../../../render/track/trackFrame';
import { climateOf, TILES } from '../../circuit/landMaps';
import { besideTrack, cutEdges } from '../../circuit/verge';
import type { Models } from '../../mesh';
import { bindings } from '../bindings';
import { FRAME } from '../frame';
import type { FrameView, LayerFactory, Sees } from '../layer';
import { GROUND_TILES, LIGHTING } from '../shaders';
import { shared } from '../shared';
import grassSource from '../wgsl/grass.wgsl?raw';

/** The farthest blade (m). */
const REACH = 46;
/** Metres of verge one view may show. */
const MOST = 6000;
/** Cells are drawn in groups with fewer and fewer blades: up to this far, this many times tier.grassBlades. The shader thins them out in between. */
const GROUPS = [[4.5, 2.6], [7, 1.75], [11, 1.1], [18, .55], [28, .28], [REACH + 4, .16]] as const;
/** A long lens looks down on more grass than there is time for: at most so many blades a view, in the same measure. They get broader instead. */
const MOST_BLADES = 220;
/** 1 over the tangent of half the angle of a view (50 degrees) that these distances hold for. */
const NEARER = 2.14;

/** Where grass can stand on a circuit: a piece of verge on each side of every sample that has one. */
const createVerges = shared((device: GPUDevice, { layout, race }: Models) => {
  const track = layout!, frame = new TrackFrame(track), cut = cutEdges(track), values: number[] = [], centres: { x: number; y: number; z: number; radius: number; width: number }[] = [];
  for (let i = 0; i < track.count; i++) for (const side of [-1, 1]) if (besideTrack(track, frame, i, side, !!race) === 'verge') {
    const j = (i + 1) % track.count, ends = [i, j].map(k => {
      const inner = track.halfWidth[k] + (side > 0 ? track.kerbRight : track.kerbLeft)[k], barrier = (side > 0 ? frame.barrierR : frame.barrierL)[k];
      return { x: track.px[k] + side * inner * track.rx[k], y: track.py[k], z: track.pz[k] + side * inner * track.rz[k], width: barrier - inner - .12, out: [side * track.rx[k], side * track.rz[k]] };
    });
    const [a, b] = ends, width = Math.max(a.width, b.width);
    if (width < .2) continue;
    values.push(a.x, a.y, a.z, a.width, b.x, b.y, b.z, b.width, ...a.out, ...b.out, track.s[i], track.spacing, ...[i, j].map(k => (side > 0 ? cut.right : cut.left)[k]));
    centres.push({ x: a.x + a.out[0] * width / 2, y: a.y, z: a.z + a.out[1] * width / 2, radius: Math.hypot(width / 2, track.spacing), width });
  }
  if (!centres.length) return { dispose() {} };
  const buffer = device.createBuffer({ label: 'verges', size: values.length * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(buffer, 0, new Float32Array(values));
  return { values, centres, buffer, dispose: () => buffer.destroy() };
});

/** Real grass beside the track, on the verges the followed car passes. */
export const grass: LayerFactory = async (gpu, { models, data }) => {
  const { device, tier } = gpu, { layout: track } = models, climate = track && climateOf(track.def);
  if (!track || !models.land || !tier.grassBlades || climate?.tiles[0] !== TILES.turf) return { draw: {}, dispose() {} };
  const verges = createVerges(device, models), { values, centres } = verges;
  if (!centres) return { draw: {}, dispose: verges.dispose };

  const field = device.createBuffer({ label: 'verges', size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(field, 0, new Float32Array([...climate.verge, 1]));
  const cells = device.createBuffer({ label: 'verges', size: MOST * 8, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  const own = bindings(device, 2, 'verges', { verges: 'read array<Verge>', field: 'uniform Field', tiles: 'texture_2d_array<f32>', tileRelief: 'texture_2d_array<f32>' });
  const module = gpu.module('grass', gpu.lighting.wgsl, 'struct Field { colour: vec4f }', own.wgsl,
    `const BLADES = ${tier.grassBlades};\nconst REACH = ${REACH}.;\nconst DENSEST = ${GROUPS[0][1]};\nconst NEARER = ${NEARER};`, LIGHTING, GROUND_TILES, grassSource);
  const pipelines = await gpu.litPipelines('opaque', { label: 'blade', module, vertex: 'grass', fragment: 'blade', groups: [own.layout],
    buffers: [{ arrayStride: 8, stepMode: 'instance', attributes: [{ shaderLocation: 0, offset: 0, format: 'uint32x2' }] }] });
  const group = own.bind({ verges: { buffer: verges.buffer }, field: { buffer: field }, tiles: gpu.tiles.createView(), tileRelief: gpu.tileRelief.createView() });
  const list = new Uint32Array(MOST * 2);

  return {
    draw: {
      opaque(pass: GPURenderPassEncoder, { eye, floodlit }: FrameView, sees: Sees) {
        const near: number[][] = GROUPS.map(() => []), m1 = FRAME.clip, wide = NEARER / Math.hypot(data.frame[m1 + 1], data.frame[m1 + 5], data.frame[m1 + 9]);
        for (let i = 0; i < centres.length; i++) {
          const c = centres[i];
          if ((Math.hypot(c.x - eye.x, c.y - eye.y, c.z - eye.z) - c.radius) * wide > REACH || !sees(c, c.radius)) continue;
          const [x, y, z, , , , , , outX, outZ] = values.slice(16 * i, 16 * i + 10);
          for (let m = 0; m < c.width; m++) {
            const away = (Math.hypot(x + outX * (m + .5) - eye.x, y - eye.y, z + outZ * (m + .5) - eye.z) - track.spacing) * wide;
            const g = GROUPS.findIndex(([reach]) => away < reach);
            if (g >= 0) near[g].push(i, m);
          }
        }
        const all = near.reduce((sum, found, g) => sum + found.length / 2 * GROUPS[g][1], 0), share = Math.min(1, MOST_BLADES / Math.max(1, all));
        let first = 0;
        pass.setPipeline(pipelines[+floodlit]);
        pass.setBindGroup(2, group);
        pass.setVertexBuffer(0, cells);
        for (const [g, found] of near.entries()) {
          const count = Math.min(found.length / 2, MOST - first);
          list.set(count * 2 < found.length ? found.slice(0, count * 2) : found, first * 2);
          if (count) pass.draw(3 * Math.ceil(tier.grassBlades * GROUPS[g][1] * share), count, 0, first);
          first += count;
        }
        if (!first) return;
        device.queue.writeBuffer(cells, 0, list, 0, first * 2);
        device.queue.writeBuffer(field, 12, new Float32Array([share]));
      },
    },
    dispose() { verges.dispose(); for (const buffer of [field, cells]) buffer.destroy(); },
  };
};
