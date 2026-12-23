/** One table per bind group gives its layout, its WGSL declarations and a checked way to fill it. */
const VERTEX = 1, FRAGMENT = 2, COMPUTE = 4;

const dimension = (type: string): GPUTextureViewDimension => /cube/.test(type) ? 'cube' : /3d/.test(type) ? '3d' : /array/.test(type) ? '2d-array' : '2d';

/** Everything is visible to all stages that may use it, so that a layout does not depend on one pipeline. */
function entry(type: string): Omit<GPUBindGroupLayoutEntry, 'binding'> {
  const visibility = VERTEX | FRAGMENT | COMPUTE;
  if (type.startsWith('uniform ')) return { visibility, buffer: { type: 'uniform' } };
  if (type.startsWith('read ')) return { visibility, buffer: { type: 'read-only-storage' } };
  if (type.startsWith('read_write ')) return { visibility: FRAGMENT | COMPUTE, buffer: { type: 'storage' } };
  if (type === 'sampler') return { visibility, sampler: {} };
  if (type === 'nearest sampler') return { visibility, sampler: { type: 'non-filtering' } };
  if (type === 'sampler_comparison') return { visibility, sampler: { type: 'comparison' } };
  const storage = /^texture_storage_\w+<(\w+), write>$/.exec(type);
  if (storage) return { visibility: FRAGMENT | COMPUTE, storageTexture: { format: storage[1] as GPUTextureFormat, viewDimension: dimension(type) } };
  if (/^texture_depth_/.test(type)) {
    return { visibility, texture: { sampleType: 'depth', viewDimension: dimension(type), multisampled: type.includes('multisampled') } };
  }
  const sampled = /^(unfilterable )?texture_(2d|2d_array|3d|cube)<f32>$/.exec(type);
  if (sampled) return { visibility, texture: { viewDimension: dimension(type), ...(sampled[1] && { sampleType: 'unfilterable-float' }) } };
  if (/^texture_(2d|2d_array)<u32>$/.test(type)) return { visibility, texture: { sampleType: 'uint', viewDimension: dimension(type) } };
  throw Error(`Unknown binding type ${type}`);
}

function declaration(type: string) {
  const [access, ...rest] = type.split(' ');
  if (access === 'uniform') return ['var<uniform>', rest.join(' ')];
  if (access === 'read' || access === 'read_write') return [`var<storage, ${access}>`, rest.join(' ')];
  return ['var', access === 'nearest' || access === 'unfilterable' ? rest.join(' ') : type];
}

export interface Bindings<Name extends string> {
  readonly layout: GPUBindGroupLayout;
  /** the `@group @binding var` lines */
  readonly wgsl: string;
  bind(resources: Record<Name, GPUBindingResource>): GPUBindGroup;
}

/**
 * Types are WGSL's: `texture_2d<f32>` (filterable), `texture_2d<u32>` (textureLoad only), `texture_depth_2d`, `texture_storage_2d<rgba16float, write>`, `sampler`.
 * An `unfilterable texture_2d<f32>` takes 32-bit floats too. Those and depth can only be gathered with a `nearest sampler`.
 * A buffer names its access first: `uniform Frame`, `read array<Pose>`, `read_write array<Drop>`.
 */
export function bindings<Name extends string>(device: GPUDevice, group: number, label: string, table: Record<Name, string>): Bindings<Name> {
  const names = Object.keys(table) as Name[];
  const layout = device.createBindGroupLayout({ label, entries: names.map((name, binding) => ({ binding, ...entry(table[name]) })) });
  return {
    layout,
    wgsl: names.map((name, binding) => {
      const [variable, type] = declaration(table[name]);
      return `@group(${group}) @binding(${binding}) ${variable} ${name}: ${type};`;
    }).join('\n'),
    bind: resources => device.createBindGroup({ label, layout, entries: names.map((name, binding) => ({ binding, resource: resources[name] })) }),
  };
}
