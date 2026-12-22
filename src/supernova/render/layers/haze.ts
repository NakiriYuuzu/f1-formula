import type { LayerFactory } from '../layer';
import { AIR } from '../shaders';
import source from '../wgsl/haze.wgsl?raw';

/** Distance fog in the colour of the horizon. */
export const haze: LayerFactory = async gpu => {
  const module = gpu.module('haze', gpu.air.wgsl, AIR, source);
  const pipeline = await gpu.pipeline('air', { label: 'haze', module, vertex: 'fullscreen', fragment: 'haze' });
  return {
    draw: { air(pass) { pass.setPipeline(pipeline); pass.draw(3); } },
    dispose() {},
  };
};
