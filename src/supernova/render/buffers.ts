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
