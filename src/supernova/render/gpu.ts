import { bindings } from './bindings';
import type { PipelineOptions, SceneGpu, Stage } from './layer';
import { COMMON, DECLARATIONS } from './shaders';

// The DOM lib includes WebGPU interfaces but not these WebIDL namespaces.
declare global {
  var GPUBufferUsage: Record<'VERTEX' | 'INDEX' | 'COPY_DST' | 'STORAGE' | 'UNIFORM', number>;
  var GPUTextureUsage: Record<'RENDER_ATTACHMENT' | 'TEXTURE_BINDING' | 'COPY_DST', number>;
}

export const SAMPLES = 4;
/** Reversed: near 1, far 0. */
export const DEPTH = 'depth32float';
export const SHADOW_DEPTH = 'depth24plus';
/** Linear light, before exposure and tone mapping. */
export const HDR = 'rgba16float';

const visible: GPUDepthStencilState = { format: DEPTH, depthWriteEnabled: true, depthCompare: 'greater' };
const over: GPUBlendState = {
  color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
};

/** `uniforms` and `poses` are written by the frame graph before a view is submitted. */
export function createSceneGpu(device: GPUDevice, format: GPUTextureFormat, uniforms: GPUBuffer, poses: GPUBuffer) {
  const shared = bindings(device, 0, 'frame', {
    f: 'uniform Frame', poses: 'read array<Pose>', linearSampler: 'sampler', tileSampler: 'sampler', shadowSampler: 'sampler_comparison',
  });
  const lighting = bindings(device, 1, 'lighting', {
    shadowMap: 'texture_depth_2d', reflection: 'texture_2d<f32>', surroundings: 'texture_2d<f32>', panorama: 'texture_2d<f32>',
  });
  const empty = bindings(device, 1, 'empty', {});
  const main: Omit<GPURenderPipelineDescriptor, 'vertex' | 'layout'> = { multisample: { count: SAMPLES } };
  const color: GPUColorTargetState[] = [{ format }];
  const stages: Record<Stage, { targets: GPUColorTargetState[]; state: typeof main; lit?: boolean }> = {
    probe: { targets: [{ format: HDR }], state: { depthStencil: visible } },
    shadow: { targets: [], state: {
      depthStencil: { format: SHADOW_DEPTH, depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 1.2 } } },
    mirror: { targets: [{ format: HDR }], state: { depthStencil: visible } },
    opaque: { targets: color, lit: true, state: { ...main, depthStencil: visible } },
    cutout: { targets: color, lit: true, state: { multisample: { count: SAMPLES, alphaToCoverageEnabled: true }, depthStencil: visible } },
    sky: { targets: color, lit: true, state: { ...main, depthStencil: { ...visible, depthCompare: 'greater-equal', depthWriteEnabled: false } } },
    transparent: { targets: [{ format, blend: over }], lit: true, state: { ...main, depthStencil: { ...visible, depthWriteEnabled: false } } },
  };
  const layout = (label: string, lit = false, groups: GPUBindGroupLayout[] = []) =>
    device.createPipelineLayout({ label, bindGroupLayouts: [shared.layout, lit ? lighting.layout : empty.layout, ...groups] });
  const frame = shared.bind({
    f: { buffer: uniforms }, poses: { buffer: poses },
    linearSampler: device.createSampler({ magFilter: 'linear', minFilter: 'linear' }),
    tileSampler: device.createSampler({ addressModeU: 'repeat', addressModeV: 'repeat', minFilter: 'linear',
      magFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy: 8 }),
    shadowSampler: device.createSampler({ compare: 'less-equal', magFilter: 'linear', minFilter: 'linear' }),
  });
  const none = empty.bind({});
  const gpu: SceneGpu = {
    device, lighting, poses,
    module: (label, ...sources) => device.createShaderModule({ label, code: [DECLARATIONS, shared.wgsl, COMMON, ...sources].join('\n') }),
    pipeline(stage: Stage, { label, module, vertex, fragment, buffers, groups, primitive }: PipelineOptions) {
      const { targets, state, lit } = stages[stage];
      return device.createRenderPipelineAsync({ label, ...state, primitive, layout: layout(label, lit, groups),
        vertex: { module, entryPoint: vertex, buffers }, fragment: fragment ? { module, entryPoint: fragment, targets } : undefined });
    },
    compute: ({ label, module, entry, groups }) =>
      device.createComputePipelineAsync({ label, layout: layout(label, false, groups), compute: { module, entryPoint: entry } }),
    computePass(encoder, label) {
      const pass = encoder.beginComputePass({ label });
      pass.setBindGroup(0, frame);
      pass.setBindGroup(1, none);
      return pass;
    },
  };
  return { gpu, frame, none };
}
