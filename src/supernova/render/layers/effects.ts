import { axleGeometry } from '../../../physics/spec';
import { layoutFeatures } from '../../../render/track/features';
import { inRangeS } from '../../../track/loop';
import { projectToTrack } from '../../../track/project';
import { sites } from '../../circuit/sites';
import { WIND } from '../../effects/gather';
import { EffectsRecorder, SOIL } from '../../effects/recorder';
import { Signals } from '../../effects/signals';
import { STAY, Wreckage } from '../../effects/wreckage';
import { FRAME } from '../frame';
import type { RaceView } from '../../pose';
import type { FrameView, LayerFactory } from '../layer';
import { uniformStruct } from '../uniform';
import { createBits } from './bits';
import { createFinale } from './finale';
import { createMarks } from './marks';
import { createProps, loosePieces } from './props';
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
/** Before that only for what has broken off and lies about, at this interval (s). */
const COARSE = .1, STEP = 1 / 30;

export interface EffectsUniform { wgsl: string; resource: GPUBindingResource }

/** What the cars throw up and leave behind: smoke, dust, spray, sparks, stones and tyre marks, and the rain. One recorder for all views, see effects/recorder.ts. */
export const effects: LayerFactory = async (gpu, { models, data }) => {
  const { device, tier } = gpu, track = models.layout;
  const tunnels = track ? layoutFeatures(track, sites[track.def.id]).filter(feature => feature.kind === 'tunnel') : [];
  const racing = track && models.race, { furniture } = models, signals = racing && new Signals(track);
  const loose = loosePieces(models), wreck = racing && new Wreckage(track, furniture, loose);
  const recorder = new EffectsRecorder(track, models.race && axleGeometry(), tier.marks, wreck);
  const uniform = device.createBuffer({ label: 'effects', size: FX.floats * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const values = new Float32Array(FX.floats);
  const fx: EffectsUniform = { wgsl: FX.wgsl, resource: { buffer: uniform } };
  const [puffs, bits, marks, weather, props, finale] = await Promise.all([
    createPuffs(gpu, recorder, data, fx), createBits(gpu, recorder, fx), createMarks(gpu, recorder, fx), createWeather(gpu, fx),
    wreck && createProps(gpu, { furniture, wreck, signals, loose }), racing && createFinale(gpu, track, data.frame, fx),
  ]);

  /** Under the roof of a tunnel it does not rain. */
  function roofed([x, y, z]: ArrayLike<number> & Iterable<number>) {
    if (!track || !tunnels.length) return false;
    const { s, lateral, halfWidth, height } = projectToTrack(track, x, z, undefined, y);
    return Math.abs(lateral) < halfWidth + 3 && y < height + 6 && tunnels.some(({ s0, s1 }) => inRangeS(track, s, s0, s1));
  }

  /** From this race time on, up to the last frame, everything that broke is known. */
  let knownFrom = -Infinity, knownTo = NaN;
  function lookBack(time: number, history: NonNullable<RaceView['history']>) {
    const recall = (then: ReturnType<typeof history>, coarse?: boolean) => { if (then) recorder.record(then.time, then.cars, then.wet, then.control, coarse); };
    let t = Math.min(time, knownTo), hurt = Infinity;
    if (!(knownFrom <= time - STAY && time - t < STAY)) {
      recorder.forget(-Infinity);
      knownFrom = t = time - STAY;
    }
    for (; t < time - LOOK_BACK; t += COARSE) {
      const then = history(t);
      const now = then?.cars.reduce((sum, car) => 'damage' in car ? sum + car.damage.frontWing + car.damage.rearWing + (car.damage.floor ?? 0) + (car.damage.suspension ?? 0) : sum, 0) ?? 0;
      // Something broke since the last look: when and where, to the thirtieth of a second.
      if (now > hurt + .01) for (let fine = t - COARSE + STEP; fine < t - .01; fine += STEP) recall(history(fine), true);
      hurt = now;
      recall(then, true);
    }
    for (t = time - LOOK_BACK; t < time; t += STEP) recall(history(t));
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
        if (view.seek && history) lookBack(time, history);
        const control = 'control' in view.view ? view.view.control : undefined;
        recorder.record(time, view.cars, +wet, control);
        knownTo = time;
        signals?.update(time, view.cars, control);
        puffs.upload();
        bits.upload(view);
        marks.upload();
        finale?.update(view);
      }
      describe(view);
      props?.update(view, data.frame.subarray(FRAME.eye));
    },
    after(encoder, view, _, inputs) {
      puffs.draw(encoder, view, inputs);
      weather.draw(encoder, view, inputs, data.frame.subarray(FRAME.eye), soaked);
    },
    draw: {
      shadow(pass, view, sees) { props?.draw.shadow(pass, view, sees); },
      mirror(pass, view, sees) { props?.draw.mirror(pass, view, sees); },
      opaque(pass, view, sees) { props?.draw.opaque(pass, view, sees); bits.opaque(pass); },
      transparent(pass, view) { marks.transparent(pass, view); bits.transparent(pass); finale?.transparent(pass); weather.transparent(pass, falling); },
      air(pass, view) { puffs.compose(pass, view); },
    },
    dispose() {
      for (const part of [puffs, bits, marks, weather, props, finale]) part?.dispose();
      uniform.destroy();
    },
  };
};
