import { axleGeometry } from '../../../physics/spec';
import { EffectsRecorder, SOIL } from '../../effects/recorder';
import { FRAME } from '../frame';
import type { FrameView, LayerFactory } from '../layer';
import { uniformStruct } from '../uniform';
import { createBits } from './bits';
import { createMarks } from './marks';
import { createPuffs, smallSize } from './puffs';

/** What the effects of one view share. */
const FX = uniformStruct('Fx', {
  motion: 'vec3f', // velocity of the eye (m/s)
  riding: 'f32', // 1 when the eye goes along with the followed car
  wind: 'vec2f', // near the ground, east and south (m/s)
  small: 'vec2f', // pixels of the picture the puffs are drawn in
  follow: 'f32', // id of the followed car
  thinning: 'f32', // see gather.ts
  soil: 'vec3f', // bare ground under the grass
  marks: 'f32', // tyre marks are drawn up to this distance (m)
});
/** As the clouds drift (layers/clouds.ts), slowed by the ground. */
const WIND = [1.9, 1.2];
/** An eye this near the followed car goes along with it (m). */
const RIDING = [9, 14];

export interface EffectsUniform { wgsl: string; resource: GPUBindingResource }

/** What the cars throw up and leave behind: smoke, dust, spray, sparks, stones and tyre marks. One recorder for all views, see effects/recorder.ts. */
export const effects: LayerFactory = async (gpu, { models, data }) => {
  const { device, tier } = gpu;
  const recorder = new EffectsRecorder(models.layout, models.race && axleGeometry(), tier.marks);
  const uniform = device.createBuffer({ label: 'effects', size: FX.floats * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const values = new Float32Array(FX.floats);
  const fx: EffectsUniform = { wgsl: FX.wgsl, resource: { buffer: uniform } };
  const [puffs, bits, marks] = await Promise.all([createPuffs(gpu, recorder, data, fx), createBits(gpu, recorder, fx), createMarks(gpu, recorder, fx)]);

  const eyes: { at: Float32Array; time: number; motion: number[] }[] = [];
  function describe(view: FrameView) {
    const { slot, cut, focus, view: { time } } = view;
    const at = data.frame.slice(FRAME.eye, FRAME.eye + 3), away = Math.hypot(at[0] - focus.x, at[1] - focus.y, at[2] - focus.z);
    const riding = 1 - Math.min(1, Math.max(0, (away - RIDING[0]) / (RIDING[1] - RIDING[0])));
    const last = eyes[slot], passed = last ? time - last.time : 0;
    let motion = last?.motion;
    // After a cut the eye's own motion is not known yet: it has the car's, or none.
    if (!motion || cut) motion = [Math.sin(focus.yaw), 0, Math.cos(focus.yaw)].map(v => v * focus.speed * Math.round(riding));
    else if (passed > 0) motion = motion.map((_, i) => (at[i] - last.at[i]) / passed);
    eyes[slot] = { at, time, motion };
    FX.set(values, { motion, riding, wind: WIND, small: smallSize(view, tier.puffScale), follow: 'carId' in focus ? focus.carId : 0, thinning: tier.puffReach,
      soil: SOIL[models.layout?.def.biome ?? 'coastal'], marks: tier.markReach });
    device.queue.writeBuffer(uniform, 0, values);
  }

  return {
    before(_, view) {
      if (view.first) {
        recorder.record(view.view.time, view.cars, +view.view.wet);
        puffs.upload();
        bits.upload(view);
        marks.upload();
      }
      describe(view);
    },
    after(encoder, view, _, inputs) { puffs.draw(encoder, view, inputs); },
    draw: {
      opaque(pass) { bits.opaque(pass); },
      transparent(pass, view) { marks.transparent(pass, view); bits.transparent(pass); },
      air(pass, view) { puffs.compose(pass, view); },
    },
    dispose() {
      for (const part of [puffs, bits, marks]) part.dispose();
      uniform.destroy();
    },
  };
};
