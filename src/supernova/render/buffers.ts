import { VERTEX_FLOATS, type Mesh } from '../mesh';

/** The interleaved vertices of mesh.ts, as wgsl/mesh.wgsl reads them. */
export const MESH_VERTEX: GPUVertexBufferLayout = {
  arrayStride: VERTEX_FLOATS * 4,
  attributes: [
    { shaderLocation: 0, format: 'float32x3', offset: 0 },
    { shaderLocation: 1, format: 'float32x3', offset: 12 },
    { shaderLocation: 2, format: 'float32x3', offset: 24 },
    { shaderLocation: 3, format: 'float32x4', offset: 36 },
    { shaderLocation: 4, format: 'float32', offset: 52 },
  ],
};

export type DrawMesh = ReturnType<typeof uploadMesh>;
export function uploadMesh(device: GPUDevice, mesh: Mesh) {
  const vertices = device.createBuffer({ size: mesh.vertices.byteLength, usage: GPUBufferUsage.VERTEX, mappedAtCreation: true });
  const indices = device.createBuffer({ size: mesh.indices.byteLength, usage: GPUBufferUsage.INDEX, mappedAtCreation: true });
  new Float32Array(vertices.getMappedRange()).set(mesh.vertices);
  new Uint32Array(indices.getMappedRange()).set(mesh.indices);
  vertices.unmap();
  indices.unmap();
  const count = mesh.indices.length;
  /** `from`, `to`: the part of the indices to draw. */
  function draw(pass: GPURenderPassEncoder, instances: number, first = 0, from = 0, to = count) {
    draw.bindBuffers(pass);
    if (to > from) pass.drawIndexed(to - from, instances, from, 0, first);
  }
  draw.bindBuffers = (pass: GPURenderPassEncoder) => {
    pass.setVertexBuffer(0, vertices);
    pass.setIndexBuffer(indices, 'uint32');
  };
  draw.destroy = () => { vertices.destroy(); indices.destroy(); };
  return draw;
}

/** Many meshes in one pair of buffers: after bind() each draw is a single command. Add them all, then finish(). */
export function meshPool(device: GPUDevice) {
  const vertices: Float32Array[] = [], indices: ArrayLike<number>[] = [];
  let floats = 0, count = 0, buffers: { vertex: GPUBuffer; index: GPUBuffer } | undefined;
  /** Triangles of the mesh whose vertices begin at `base`. `from`, `to`: the part of these indices to draw. */
  function triangles(base: number, own: ArrayLike<number>) {
    const start = count, end = own.length;
    indices.push(own);
    count += end;
    return (pass: GPURenderPassEncoder, instances: number, first = 0, from = 0, to = end) => { if (to > from) pass.drawIndexed(to - from, instances, start + from, base, first); };
  }
  return {
    add(mesh: Mesh) {
      const base = floats / VERTEX_FLOATS;
      vertices.push(mesh.vertices);
      floats += mesh.vertices.length;
      /** Some of its triangles, by the first float of their first vertex. `starts`: places in the indices, in order. The result has the same in its own. */
      const part = (keep: (vertex: number) => boolean, starts: readonly number[]) => {
        const some: number[] = [], own: number[] = [];
        for (let i = 0; i <= mesh.indices.length; i += 3) {
          while (starts[own.length] <= i) own.push(some.length);
          if (i < mesh.indices.length && keep(mesh.indices[i] * VERTEX_FLOATS)) some.push(mesh.indices[i], mesh.indices[i + 1], mesh.indices[i + 2]);
        }
        return Object.assign(triangles(base, some), { starts: own });
      };
      return Object.assign(triangles(base, mesh.indices), { part });
    },
    finish() {
      const buffer = (label: string, size: number, usage: number) => device.createBuffer({ label, size: Math.max(4, 4 * size), usage, mappedAtCreation: true });
      const vertex = buffer('meshes', floats, GPUBufferUsage.VERTEX), index = buffer('meshes', count, GPUBufferUsage.INDEX);
      const places = new Float32Array(vertex.getMappedRange()), order = new Uint32Array(index.getMappedRange());
      let at = 0;
      for (const own of vertices) { places.set(own, at); at += own.length; }
      at = 0;
      for (const own of indices) { order.set(own, at); at += own.length; }
      vertex.unmap();
      index.unmap();
      vertices.length = indices.length = 0;
      buffers = { vertex, index };
    },
    bind(pass: GPURenderPassEncoder) {
      pass.setVertexBuffer(0, buffers!.vertex);
      pass.setIndexBuffer(buffers!.index, 'uint32');
    },
    destroy() { buffers?.vertex.destroy(); buffers?.index.destroy(); },
  };
}
export type MeshPool = ReturnType<typeof meshPool>;
