import { axleGeometry } from '../../../physics/spec';
import { layoutFeatures, tunnelRanges } from '../../../render/track/features';
import { inRangeS } from '../../../track/loop';
import { projectToTrack } from '../../../track/project';
import { sites } from '../../circuit/sites';
import { WIND } from '../../effects/gather';
import { EffectsRecorder, SOIL } from '../../effects/recorder';
import { FRAME } from '../frame';
import type { FrameView, LayerFactory } from '../layer';
import { uniformStruct } from '../uniform';
import { createBits } from './bits';
import { createMarks } from './marks';
import { createPuffs, smallSize } from './puffs';
import { createWeather, fallen, lensSize } from './weather';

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
  worn: 'f32', // the oldest of them fade out up to this time of their birth (s)
  fallen: 'vec3f', // see weather.ts
  soaked: 'f32', // how wet the lens is, 0..1
  lens: 'vec2f', // pixels of the picture of the lens
  blown: 'f32', // the wind of driving on the drops on it, 0..1
});
/** An eye this near the followed car goes along with it (m). */
const RIDING = [9, 14], ONBOARD = 2.6;

/** When there is no room for more marks, those go that were born first: within this time (s). */
const WEAR = 45;
/** After a jump of the clock the last seconds are looked up, as far as anything flies (s). */
const LOOK_BACK = 4.5;

export interface EffectsUniform { wgsl: string; resource: GPUBindingResource }

/** What the cars throw up and leave behind: smoke, dust, spray, sparks, stones and tyre marks, and the rain. One recorder for all views, see effects/recorder.ts. */
export const effects: LayerFactory = async (gpu, { models, data }) => {
  const { device, tier } = gpu;
  const recorder = new EffectsRecorder(models.layout, models.race && axleGeometry(), tier.marks);
  const uniform = device.createBuffer({ label: 'effects', size: FX.floats * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const values = new Float32Array(FX.floats);
  const fx: EffectsUniform = { wgsl: FX.wgsl, resource: { buffer: uniform } };
  const [puffs, bits, marks, weather] = await Promise.all([
    createPuffs(gpu, recorder, data, fx), createBits(gpu, recorder, fx), createMarks(gpu, recorder, fx), createWeather(gpu, fx),
  ]);

  const track = models.layout, tunnels = track ? tunnelRanges(layoutFeatures(track, sites[track.def.id])) : [];
  /** Under the roof of a tunnel it does not rain. */
  function roofed([x, y, z]: ArrayLike<number> & Iterable<number>) {
    if (!track || !tunnels.length) return false;
    const { s, lateral, halfWidth, height } = projectToTrack(track, x, z, undefined, y);
    return Math.abs(lateral) < halfWidth + 3 && y < height + 6 && tunnels.some(({ s0, s1 }) => inRangeS(track, s, s0, s1));
  }

  let soaked = 0, falling = 0;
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
    // A visor or an onboard camera sits in the weather, a camera that floats behind the car is let off lightly.
    const id = 'carId' in focus ? focus.carId : 0, { spray } = puffs.gather(view, riding ? id : undefined);
    const exposed = away < ONBOARD ? 1 : .35, rain = 'rain' in view.view ? view.view.rain : 0;
    soaked = exposed * Math.min(1, .75 * rain + spray);
    falling = rain && !roofed(at) ? rain : 0;
    FX.set(values, { motion, riding, wind: WIND, small: smallSize(view, tier.puffScale), follow: id, thinning: tier.puffReach,
      soil: SOIL[models.layout?.def.biome ?? 'coastal'], marks: tier.markReach, worn: Math.max(-1e9, recorder.marks.oldest) + WEAR,
      fallen: fallen(time, at, WIND), soaked, lens: lensSize(view), blown: riding * Math.min(1, Math.abs(focus.speed) / 45) });
    device.queue.writeBuffer(uniform, 0, values);
  }

  return {
    before(_, view) {
      if (view.first) {
        const { time, wet } = view.view, history = 'history' in view.view ? view.view.history : undefined;
        if (view.seek && history) {
          for (let t = time - LOOK_BACK; t < time; t += 1 / 30) {
            const then = history(t);
            if (then) recorder.record(then.time, then.cars, then.wet);
          }
        }
        recorder.record(time, view.cars, +wet);
        puffs.upload();
        bits.upload(view);
        marks.upload();
      }
      describe(view);
    },
    after(encoder, view, _, inputs) {
      puffs.draw(encoder, view, inputs);
      weather.draw(encoder, view, inputs, data.frame.subarray(FRAME.eye), soaked);
    },
    draw: {
      opaque(pass) { bits.opaque(pass); },
      transparent(pass, view) { marks.transparent(pass, view); bits.transparent(pass); weather.transparent(pass, falling); },
      air(pass, view) { puffs.compose(pass, view); },
    },
    dispose() {
      for (const part of [puffs, bits, marks, weather]) part.dispose();
      uniform.destroy();
    },
  };
};
