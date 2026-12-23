import { FLAGS, WALL_WORDS, type Cell } from '../../city';
import { STYLES } from '../../city/regions';
import { ROW_WORDS } from '../../city/stands';
import { MATERIALS, paint, Solid, VERTEX_WORDS } from '../../city/solid';
import { bindings } from '../bindings';
import type { FrameView, LayerFactory, Sees, Stage } from '../layer';
import { CASTING, LIGHTING } from '../shaders';
import crowdSource from '../wgsl/crowd.wgsl?raw';
import facadeSource from '../wgsl/facade.wgsl?raw';
import roadMap from '../wgsl/roadMap.wgsl?raw';
import lampsSource from '../wgsl/street-lamps.wgsl?raw';
import solidsSource from '../wgsl/solids.wgsl?raw';
import seenSource from '../wgsl/town-seen.wgsl?raw';
import townSource from '../wgsl/town.wgsl?raw';
import wallsSource from '../wgsl/walls.wgsl?raw';

/** Reflections in the paint of the cars, in the wet road and in open water reach this far (m). */
const PROBE_REACH = 100, MIRROR_REACH = 700, WATER_REACH = 3500;

const constants = (names: readonly string[], value = (i: number) => i) => names.map((name, i) => `const ${name.toUpperCase()} = ${value(i)}u;`).join('\n');
const flags = Object.entries(FLAGS), styles = Object.values(STYLES);
const TABLES = `${constants(Object.keys(STYLES))}
${constants(MATERIALS)}
${constants(flags.map(([name]) => name), i => flags[i][1])}
const STYLES = array<Style, ${styles.length}>(${styles.map(([bay, storey, width, height, sill, reveal, lit, warm]) => `Style(${bay}, ${storey}, vec2f(${width}, ${height}), ${sill}, ${reveal}, ${lit}, ${warm})`).join(', ')});`;

const WALL: GPUVertexBufferLayout = { arrayStride: WALL_WORDS * 4, stepMode: 'instance', attributes: [
  { shaderLocation: 0, format: 'float32x4', offset: 0 }, { shaderLocation: 1, format: 'float32x2', offset: 16 }, { shaderLocation: 2, format: 'uint32x2', offset: 24 }] };
const SOLID: GPUVertexBufferLayout = { arrayStride: VERTEX_WORDS * 4, attributes: [
  { shaderLocation: 0, format: 'float32x3', offset: 0 }, { shaderLocation: 1, format: 'snorm8x4', offset: 12 }, { shaderLocation: 2, format: 'unorm8x4', offset: 16 }] };
/** Rows of people have the layout of walls. */
const ROW: GPUVertexBufferLayout = { ...WALL, arrayStride: ROW_WORDS * 4 };
const LAMP = (shaderLocation: number): GPUVertexBufferLayout => ({ arrayStride: 16, stepMode: 'instance', attributes: [{ shaderLocation, format: 'float32x4', offset: 0 }] });

/** A lamp post 1 high, its arm towards x. */
function postMesh() {
  const solid = new Solid(), steel = paint('6c7274', 'steel');
  solid.round(0, 0, [[.13, 0], [.1, .2], [.055, 1]], 6, steel);
  solid.beam([0, .995, 0], [1, .998, 0], .07, .01, steel);
  solid.box(.93, .994, 0, .3, .006, .24, 0, steel, false);
  return { vertices: solid.take(), indices: Uint32Array.from(solid.into) };
}

/** Buildings, bridges and street lamps around the lap, from ../../city. */
export const town: LayerFactory = async (gpu, { models, lap }) => {
  const built = models.land?.town;
  if (!built) return { draw: {}, dispose() {} };
  const { device, tier } = gpu, held: GPUBuffer[] = [];
  const upload = (label: string, data: Uint32Array<ArrayBuffer> | Float32Array<ArrayBuffer>, usage: number) => {
    const buffer = device.createBuffer({ label, size: Math.max(16, data.byteLength), usage: usage | GPUBufferUsage.COPY_DST });
    if (data.byteLength) device.queue.writeBuffer(buffer, 0, data);
    held.push(buffer);
    return buffer;
  };
  const { VERTEX, INDEX } = GPUBufferUsage, { cells, lamps } = built, post = postMesh();
  const walls = upload('town walls', built.walls, VERTEX), vertices = upload('town roofs', built.vertices, VERTEX), indices = upload('town roofs', built.indices, INDEX);
  const people = upload('spectators', built.people, VERTEX);
  const near = upload('street lamps', lamps.near, VERTEX), far = upload('street lamps', lamps.far, VERTEX);
  const postVertices = upload('lamp post', post.vertices, VERTEX), postIndices = upload('lamp post', post.indices, INDEX);

  const lit = gpu.module('town', gpu.lighting.wgsl, LIGHTING, TABLES, wallsSource, solidsSource, facadeSource, townSource, lampsSource, crowdSource);
  // The probe, the mirror and the shadow maps have no light in group 1, and need no more than colours.
  const nothing = bindings(device, 2, 'town', {}), none = nothing.bind({});
  const plain = gpu.module('town seen', gpu.casting.wgsl, lap.wgsl, TABLES, CASTING, roadMap, wallsSource, solidsSource, seenSource);
  const pipeline = (stage: Stage, vertex: string, fragment: string | undefined, buffers: GPUVertexBufferLayout[], cullMode: GPUCullMode = 'none') =>
    gpu.pipeline(stage, { label: fragment ?? vertex, module: plain, vertex, fragment, buffers, primitive: { cullMode }, groups: stage === 'mirror' ? [nothing.layout, lap.layout] : [] });
  const pipelines = (stage: Stage, vertex: string, fragment: string, buffers: GPUVertexBufferLayout[], cullMode: GPUCullMode = 'none') =>
    gpu.litPipelines(stage, { label: fragment, module: lit, vertex, fragment, buffers, primitive: { cullMode } });
  const [facades, roofs, posts, glows, rows, wallShade, roofShade, wallMirror, roofMirror, wallProbe, roofProbe] = await Promise.all([
    pipelines('opaque', 'wall', 'facade', [WALL], 'back'), pipelines('opaque', 'solid', 'made', [SOLID]), pipelines('opaque', 'post', 'made', [SOLID, LAMP(3)]),
    gpu.pipeline('transparent', { label: 'glow', module: lit, vertex: 'lampGlow', fragment: 'glow', buffers: [LAMP(0)] }), pipelines('cutout', 'row', 'crowd', [ROW]),
    pipeline('shadow', 'shadowWall', undefined, [WALL]), pipeline('shadow', 'shadowSolid', undefined, [SOLID]),
    pipeline('mirror', 'mirroredWall', 'reflectedWall', [WALL], 'front'), pipeline('mirror', 'mirroredSolid', 'reflectedSolid', [SOLID]),
    pipeline('probe', 'wallAround', 'probedWall', [WALL]), pipeline('probe', 'solidAround', 'probedSolid', [SOLID]),
  ]);

  const away = ({ x, y, z, radius }: Cell, { eye }: FrameView) => Math.hypot(x - eye.x, y - eye.y, z - eye.z) - radius;
  /** Draws neighbouring cells in one go. */
  function runs(chosen: readonly Cell[], range: (cell: Cell) => [number, number], draw: (count: number, first: number) => void) {
    let first = 0, count = 0;
    for (const cell of chosen) {
      const [from, more] = range(cell);
      if (!more) continue;
      if (first + count !== from) { if (count) draw(count, first); first = from; count = 0; }
      count += more;
    }
    if (count) draw(count, first);
  }
  function draw(pass: GPURenderPassEncoder, view: FrameView, sees: Sees, wall: GPURenderPipeline, roof: GPURenderPipeline, reach: number, detail: number) {
    const chosen = cells.filter(cell => sees(cell, cell.radius) && away(cell, view) < reach);
    if (!chosen.length) return;
    pass.setPipeline(wall);
    pass.setVertexBuffer(0, walls);
    runs(chosen, cell => cell.walls, (count, first) => pass.draw(6, count, 0, first));
    pass.setPipeline(roof);
    pass.setVertexBuffer(0, vertices);
    pass.setIndexBuffer(indices, 'uint32');
    const triangles = (count: number, first: number) => pass.drawIndexed(count, 1, first);
    runs(chosen, cell => cell.roofs, triangles);
    runs(chosen.filter(cell => away(cell, view) < detail), cell => cell.details, triangles);
  }
  const detail = tier.landDetail * 90;
  return {
    draw: {
      probe(pass, view) {
        const { x, z } = view.focus;
        draw(pass, view, (cell, radius) => Math.hypot(cell.x - x, cell.z - z) < radius + PROBE_REACH, wallProbe, roofProbe, Infinity, 0);
      },
      shadow: (pass, view, sees) => draw(pass, view, sees, wallShade, roofShade, Infinity, detail / 2),
      mirror(pass, view, sees) {
        pass.setBindGroup(2, none);
        pass.setBindGroup(3, lap.group);
        draw(pass, view, sees, wallMirror, roofMirror, view.view.wet ? MIRROR_REACH : WATER_REACH, 0);
      },
      opaque(pass, view, sees) {
        draw(pass, view, sees, facades[+view.floodlit], roofs[+view.floodlit], Infinity, detail);
        if (!lamps.near.length) return;
        pass.setPipeline(posts[+view.floodlit]);
        pass.setVertexBuffer(0, postVertices);
        pass.setVertexBuffer(1, near);
        pass.setIndexBuffer(postIndices, 'uint32');
        pass.drawIndexed(post.indices.length, lamps.near.length / 4);
      },
      cutout(pass, { floodlit }, sees) {
        const chosen = cells.filter(cell => cell.people[1] && sees(cell, cell.radius));
        if (!chosen.length) return;
        pass.setPipeline(rows[+floodlit]);
        pass.setVertexBuffer(0, people);
        runs(chosen, cell => cell.people, (count, first) => pass.draw(6, count, 0, first));
      },
      transparent(pass, { sky }) {
        if (sky.night < .02) return;
        pass.setPipeline(glows);
        for (const [buffer, { length }] of [[near, lamps.near], [far, lamps.far]] as const) if (length) {
          pass.setVertexBuffer(0, buffer);
          pass.draw(6, length / 4);
        }
      },
    },
    dispose() { for (const buffer of held) buffer.destroy(); },
  };
};
