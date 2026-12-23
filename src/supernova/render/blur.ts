import { bindings } from './bindings';
import { HDR } from './gpu';
import type { SceneGpu } from './layer';
import pathsSource from './wgsl/paths.wgsl?raw';
import reachSource from './wgsl/reach.wgsl?raw';
import shutterSource from './wgsl/shutter.wgsl?raw';
import smearSource from './wgsl/smear.wgsl?raw';

/** Squares side by side in which the longest path is looked for: each is as wide as the half of a path that smear.wgsl allows. */
const SQUARES = 40;

/** What moves in the picture while the shutter is open, and what lies out of focus, at half its size. composite.wgsl lays it over the sharp one. */
export async function createBlur(gpu: SceneGpu) {
  const { device } = gpu;
  const scene = bindings(device, 1, 'paths', { scene: 'texture_2d<f32>', sceneDepth: gpu.depthType, halfDepth: 'unfilterable texture_2d<f32>', openness: 'unfilterable texture_2d<f32>' });
  const search = bindings(device, 2, 'reach', { paths: 'texture_2d<f32>', written: 'texture_storage_2d<rgba16float, write>' });
  const looks = bindings(device, 2, 'shutter', { light: 'texture_2d<f32>', paths: 'texture_2d<f32>', reach: 'texture_2d<f32>', written: 'texture_storage_2d<rgba16float, write>' });
  const squares = `const SQUARES = ${SQUARES}u;`;
  const paths = gpu.module('paths', scene.wgsl, smearSource, pathsSource), reaching = gpu.module('reach', squares, search.wgsl, reachSource), shutter = gpu.module('shutter', squares, looks.wgsl, shutterSource);
  const into = (label: string, vertex: string, fragment: string, primitive: GPUPrimitiveState, writeMask: number) => device.createRenderPipelineAsync({ label, primitive, layout: gpu.layout(label, scene.layout),
    vertex: { module: paths, entryPoint: vertex }, fragment: { module: paths, entryPoint: fragment, targets: [{ format: HDR, writeMask }, { format: HDR }] } });
  const compute = (entry: string, module: GPUShaderModule, layout: GPUBindGroupLayout) => gpu.compute({ label: 'shutter', module, entry, groups: [layout] });
  const [ready, driven, longest, around, moving, spread] = await Promise.all([
    into('paths', 'fullscreen', 'ready', {}, 15), into('paths of cars', 'box', 'driven', { topology: 'triangle-strip' }, 0), 
    compute('longest', reaching, search.layout), compute('around', reaching, search.layout), compute('moving', shutter, looks.layout), compute('spread', shutter, looks.layout)]);

  /** What depends on the size of a view. */
  function targets(inputs: Record<'scene' | 'sceneDepth' | 'halfDepth' | 'openness', GPUTextureView>, width: number, height: number) {
    const size = [Math.ceil(width / 2), Math.ceil(height / 2)], squares = [SQUARES, Math.ceil(size[1] / Math.ceil(size[0] / SQUARES))];
    const picture = (size: number[], usage: number) => device.createTexture({ label: 'shutter', format: HDR, size, usage: usage | GPUTextureUsage.TEXTURE_BINDING });
    const drawn = [0, 1].map(() => picture(size, GPUTextureUsage.RENDER_ATTACHMENT)), made = [size, size, squares, squares].map(size => picture(size, GPUTextureUsage.STORAGE_BINDING));
    const [light, paths, moved, blurred, coarse, reach] = [...drawn, ...made].map(texture => texture.createView());
    const step = (pipeline: GPUComputePipeline, group: GPUBindGroup, [x, y]: number[]) => ({ pipeline, group, x: Math.ceil(x / 8), y: Math.ceil(y / 8) });
    return {
      light, paths, blurred, scene: scene.bind({ scene: inputs.scene, sceneDepth: inputs.sceneDepth, halfDepth: inputs.halfDepth, openness: inputs.openness }),
      steps: [step(longest, search.bind({ paths, written: coarse }), squares), step(around, search.bind({ paths: coarse, written: reach }), squares),
        step(moving, looks.bind({ light, paths, reach, written: moved }), size), step(spread, looks.bind({ light: moved, paths, reach, written: blurred }), size)],
      dispose() { for (const texture of [...drawn, ...made]) texture.destroy(); },
    };
  }

  function encode(encoder: GPUCommandEncoder, view: ReturnType<typeof targets>, cars: number) {
    const first = gpu.screenPass(encoder, { label: 'shutter', colorAttachments: [view.light, view.paths].map(view => ({ view, loadOp: 'clear', storeOp: 'store' })) });
    first.setBindGroup(1, view.scene);
    first.setPipeline(ready);
    first.draw(3);
    first.setPipeline(driven);
    first.draw(14, cars);
    first.end();
    const pass = gpu.computePass(encoder, 'shutter');
    for (const { pipeline, group, x, y } of view.steps) {
      pass.setPipeline(pipeline);
      pass.setBindGroup(2, group);
      pass.dispatchWorkgroups(x, y);
    }
    pass.end();
  }
  return { targets, encode };
}
