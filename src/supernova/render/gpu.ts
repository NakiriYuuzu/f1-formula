import { nextTask } from '../../app/tasks';
import { bindings } from './bindings';
import { groundTiles } from './images';
import type { PipelineOptions, SceneGpu, ScreenOptions, Stage } from './layer';
import { OPENNESS } from './occlusion';
import type { RenderTier } from './quality';
import { COMMON, DECLARATIONS } from './shaders';
import { SHADOW_DEPTH, shadowConstants } from './shadows';
import { SKYLIGHT_BYTES, SURROUNDINGS_MIPS } from './skylight';

// The DOM lib includes WebGPU interfaces but not these WebIDL namespaces.
declare global {
  var GPUBufferUsage: Record<'VERTEX' | 'INDEX' | 'COPY_DST' | 'COPY_SRC' | 'STORAGE' | 'UNIFORM' | 'INDIRECT' | 'QUERY_RESOLVE' | 'MAP_READ', number>;
  var GPUTextureUsage: Record<'RENDER_ATTACHMENT' | 'TEXTURE_BINDING' | 'STORAGE_BINDING' | 'COPY_DST' | 'COPY_SRC', number>
    & { TRANSIENT_ATTACHMENT?: number };
  var GPUMapMode: Record<'READ', number>;
}

/** Reversed: near 1, far 0. */
export const DEPTH = 'depth32float';
/** Edge of the map of what the hills hide of the sun. */
const HORIZON = 512;
/** Width of the picture in a mirror of the car at mirrorScale 1: twice as wide as the glass is on the screen. */
const MIRROR_WIDTH = 853;
/** Linear light, before exposure and tone mapping. */
export const HDR = 'rgba16float';
/** The water on the road, see waterOf() in wgsl/wet.wgsl. */
export const WATER: GPUTextureFormat = 'rgba16float';

const visible: GPUDepthStencilState = { format: DEPTH, depthWriteEnabled: true, depthCompare: 'greater' };
const over: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' };
/** Hides what is behind it, and with that its share of light from all around, which alpha holds. */
const cover: GPUBlendState = { color: over, alpha: { srcFactor: 'zero', dstFactor: 'one-minus-src-alpha' } };
const uncovered: GPUBlendState = { color: { srcFactor: 'one', dstFactor: 'zero' }, alpha: { srcFactor: 'zero', dstFactor: 'zero' } };
/** What lies on the road takes away so much of the water under it. */
const covered: GPUBlendComponent = { srcFactor: 'zero', dstFactor: 'one-minus-src-alpha' };
const darker: GPUBlendComponent = { operation: 'min', srcFactor: 'one', dstFactor: 'one' };
/** Six textures. A stage may read 16, on a phone as on a desktop, so each one more here is one less for every layer: see layer.ts. */
const LIT = { shadowMap: 'texture_depth_2d_array', lampShadow: 'texture_depth_2d_array', shadowBlocks: 'texture_depth_2d_array', floodlights: 'read Floodlights',
  horizon: 'texture_2d_array<f32>', reflection: 'texture_2d<f32>', surroundings: 'texture_2d_array<f32>' };

/** `uniforms` and `poses` are written by the frame graph before a view is submitted. */
export function createSceneGpu(device: GPUDevice, tier: RenderTier, uniforms: GPUBuffer, poses: GPUBuffer) {
  const { samples } = tier, depthType = samples > 1 ? 'texture_depth_multisampled_2d' : 'texture_depth_2d';
  const shared = bindings(device, 0, 'frame', {
    f: 'uniform Frame', skylight: 'uniform Skylight', poses: 'read array<Pose>', linearSampler: 'sampler', tileSampler: 'sampler', shadowSampler: 'sampler_comparison',
  });
  const lighting = bindings(device, 1, 'lighting', LIT);
  const air = bindings(device, 1, 'air', { ...LIT, sceneDepth: depthType });
  const casting = bindings(device, 1, 'casting', { caster: 'uniform Caster' });
  const occlusion = bindings(device, 1, 'half depth', { halfDepth: 'unfilterable texture_2d<f32>' });
  const empty = bindings(device, 1, 'empty', {});

  /** Next to the picture lies that of the water. Only the road writes it, and what hides the road takes it away. */
  const dry: GPUColorTargetState = { format: WATER, writeMask: 0 };
  const main = { inputs: lighting.layout, targets: [{ format: HDR }, dry] as GPUColorTargetState[], multisample: { count: samples } };
  const blended: GPUColorTargetState[] = [{ format: HDR, blend: cover }];
  const stages: Record<Stage, { inputs: GPUBindGroupLayout; targets: GPUColorTargetState[] } & Pick<GPURenderPipelineDescriptor, 'multisample' | 'depthStencil'>> = {
    probe: { inputs: empty.layout, targets: [{ format: HDR }], depthStencil: visible },
    shadow: { inputs: casting.layout, targets: [],
      depthStencil: { format: SHADOW_DEPTH, depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 1.2 } },
    mirror: { inputs: empty.layout, targets: [{ format: HDR }], depthStencil: visible },
    opaque: { ...main, depthStencil: visible },
    // Its alpha is spent on coverage: it takes no ambient occlusion.
    cutout: { ...main, targets: [{ format: HDR, blend: uncovered }, dry], depthStencil: visible, multisample: { count: samples, alphaToCoverageEnabled: samples > 1 } },
    road: { ...main, depthStencil: visible },
    sky: { ...main, depthStencil: { ...visible, depthCompare: 'greater-equal', depthWriteEnabled: false } },
    transparent: { ...main, targets: [...blended, dry], depthStencil: { ...visible, depthWriteEnabled: false } },
    occlusion: { inputs: occlusion.layout, targets: [{ format: OPENNESS, blend: { color: darker, alpha: darker } }] },
    air: { inputs: air.layout, targets: blended },
    near: { inputs: air.layout, targets: blended },
  };
  const layout = (label: string, ...groups: GPUBindGroupLayout[]) =>
    device.createPipelineLayout({ label, bindGroupLayouts: [shared.layout, ...groups] });

  const skylight = device.createBuffer({ label: 'skylight', size: SKYLIGHT_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const surroundings = device.createTexture({ label: 'surroundings', size: [tier.probeSize, tier.probeSize, 2], mipLevelCount: SURROUNDINGS_MIPS, format: HDR,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
  const bindFrame = (buffer: GPUBufferBinding) => shared.bind({
    f: buffer, skylight: { buffer: skylight }, poses: { buffer: poses },
    linearSampler: device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' }),
    tileSampler: device.createSampler({ addressModeU: 'repeat', addressModeV: 'repeat', addressModeW: 'repeat', minFilter: 'linear',
      magFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy: tier.anisotropy }),
    shadowSampler: device.createSampler({ compare: 'less-equal', magFilter: 'linear', minFilter: 'linear' }),
  });
  const frame = bindFrame({ buffer: uniforms }), none = empty.bind({});
  let last = Promise.resolve();
  const behind = device.createTexture({ label: 'behind', size: [Math.max(1, Math.round(MIRROR_WIDTH * tier.mirrorScale)), Math.max(1, Math.round(MIRROR_WIDTH * tier.mirrorScale / 4)), 8], format: HDR,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
  const horizon = device.createTexture({ label: 'hills', size: [HORIZON, HORIZON, 2], format: HDR, usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
  const tiles = groundTiles(device, 'rgba8unorm-srgb'), tileRelief = groundTiles(device, 'rgba8unorm');
  const gpu: SceneGpu = {
    device, tier, depthType, lighting, air, casting, occlusion, poses, skylight, surroundings, behind, horizon, tiles, tileRelief, lens: {}, mist: {},
    turn: () => last = last.then(nextTask),
    module: (label, ...sources) => device.createShaderModule({ label,
      code: [DECLARATIONS, `const SAMPLES = ${samples};\n${shadowConstants(tier)}\nconst OCCLUSION = ${tier.occlusionSlices > 0};\nconst FINE = ${tier.fineSurfaces};\nconst MIRROR_SCALE = ${tier.mirrorScale};\nconst BLUR_TAPS = ${tier.blurTaps}u;`, shared.wgsl, COMMON, ...sources].join('\n') }),
    pipeline(stage: Stage, { label, module, vertex, fragment, buffers, groups = [], constants, primitive, solid, water, blend }: PipelineOptions) {
      const { inputs, multisample, depthStencil: depth } = stages[stage], depthStencil = solid && depth ? { ...depth, depthWriteEnabled: true } : depth;
      const targets = stages[stage].targets.map(target => target !== dry ? blend ? { ...target, blend } : target
        : water ? { format: WATER, ...(stage === 'transparent' && { blend: { color: covered, alpha: covered } }) } : target);
      return device.createRenderPipelineAsync({ label, primitive, multisample, depthStencil, layout: layout(label, inputs, ...groups),
        vertex: { module, entryPoint: vertex, buffers }, fragment: fragment ? { module, entryPoint: fragment, targets, constants } : undefined });
    },
    litPipelines: (stage, options) => Promise.all([
      gpu.pipeline(stage, { ...options, constants: { ...options.constants, FLOODLIT: 0 } }), gpu.pipeline(stage, { ...options, constants: { ...options.constants, FLOODLIT: 1 } }),
    ]),
    compute: ({ label, module, entry, groups = [] }) =>
      device.createComputePipelineAsync({ label, layout: layout(label, empty.layout, ...groups), compute: { module, entryPoint: entry } }),
    layout,
    computePass(encoder, label) {
      const pass = encoder.beginComputePass({ label });
      pass.setBindGroup(0, frame);
      pass.setBindGroup(1, none);
      return pass;
    },
    screen: ({ label, module, vertex, fragment, input, groups = [], primitive, depthStencil }: ScreenOptions, target) => device.createRenderPipelineAsync({ label, primitive, depthStencil,
      layout: layout(label, input, ...groups), vertex: { module, entryPoint: vertex }, fragment: { module, entryPoint: fragment, targets: target ? [target] : [] } }),
    screenPass(encoder, descriptor) {
      const pass = encoder.beginRenderPass(descriptor);
      pass.setBindGroup(0, frame);
      return pass;
    },
  };
  return { gpu, none, bindFrame, dispose() { for (const resource of [skylight, surroundings, behind, horizon, tiles, tileRelief]) resource.destroy(); } };
}