import type { LayerFactory } from '../layer';
import { LIGHTING } from '../shaders';
import atmosphere from '../wgsl/atmosphere.wgsl?raw';

/** The photographic sky behind everything. The picture itself belongs to the lighting group, because surfaces reflect it. */
export const sky: LayerFactory = async gpu => {
  const module = gpu.module('sky', gpu.lighting.wgsl, LIGHTING, atmosphere);
  const pipeline = await gpu.pipeline('sky', { label: 'sky', module, vertex: 'fullscreen', fragment: 'atmosphere' });
  return {
    draw: { sky(pass) { pass.setPipeline(pipeline); pass.draw(3); } },
    dispose() {},
  };
};
