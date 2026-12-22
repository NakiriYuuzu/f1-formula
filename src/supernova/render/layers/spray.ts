import { bindings } from '../bindings';
import type { LayerFactory } from '../layer';
import source from '../wgsl/spray.wgsl?raw';

const DROPS_PER_WHEEL = 64;
const DROP_BYTES = 32;

/** Tyre spray and rain. The drops belong to the race, so split-screen views share them. */
export const spray: LayerFactory = async (gpu, { data }) => {
  const { device } = gpu;
  const drops = device.createBuffer({ label: 'spray', size: data.capacity * 4 * DROPS_PER_WHEEL * DROP_BYTES,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const state = bindings(device, 2, 'spray state', { particles: 'read_write array<Drop>' });
  const seen = bindings(device, 2, 'spray', { sprites: 'read array<Drop>' });
  const module = gpu.module('spray', state.wgsl, seen.wgsl, source);
  const draw = (vertex: string) => gpu.pipeline('transparent', { label: vertex, module, vertex, fragment: 'mist', groups: [seen.layout] });
  const [advect, billboard, streak] = await Promise.all([
    gpu.compute({ label: 'spray', module, entry: 'advect', groups: [state.layout] }), draw('billboard'), draw('streak'),
  ]);
  const stateGroup = state.bind({ particles: { buffer: drops } }), seenGroup = seen.bind({ sprites: { buffer: drops } });
  let wasWet = false;
  return {
    before(encoder, { first, seek, cars, view }) {
      if (!first) return;
      if (view.wet && (!wasWet || seek || view.time === 0)) encoder.clearBuffer(drops);
      wasWet = !!view.wet;
      if (!view.wet || view.dt <= 0) return;
      const pass = gpu.computePass(encoder, 'spray');
      pass.setPipeline(advect);
      pass.setBindGroup(2, stateGroup);
      pass.dispatchWorkgroups(cars.length * 4);
      pass.end();
    },
    draw: {
      transparent(pass, { cars, view, width, height }) {
        const rain = 'target' in view ? view.rain : 0;
        if (!view.wet && !rain) return;
        pass.setBindGroup(2, seenGroup);
        if (view.wet) {
          pass.setPipeline(billboard);
          pass.draw(6, cars.length * 4 * DROPS_PER_WHEEL);
        }
        if (rain) {
          pass.setPipeline(streak);
          pass.draw(6, Math.round(rain * width * height / 1100), 0, cars.length * 4 * DROPS_PER_WHEEL);
        }
      },
    },
    dispose() { drops.destroy(); },
  };
};
