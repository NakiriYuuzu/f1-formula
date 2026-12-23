import { axleGeometry } from '../../../physics/spec';
import { layoutFeatures } from '../../../render/track/features';
import { inRangeS } from '../../../track/loop';
import { projectToTrack } from '../../../track/project';
import { sites } from '../../circuit/sites';
import { WIND } from '../../effects/gather';
import { Past } from '../../effects/recall';
import { EffectsRecorder, SOIL } from '../../effects/recorder';
import { Signals } from '../../effects/signals';
import { Wreckage } from '../../effects/wreckage';
import type { Models } from '../../mesh';
import { FRAME } from '../frame';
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
  open: 'f32', // seconds that the shutter is open
  spin: 'vec3f', // how the camera turns about the axes of the world (rad/s)
  candela: 'f32', // scene units for each 1000 cd/m2
  wind: 'vec2f', // near the ground, east and south (m/s)
  small: 'vec2f', // pixels of the picture the puffs are drawn in
  thinning: 'f32', // see gather.ts
  mirrored: 'f32', // share of the spray in the wet road, see puffsMirrored.wgsl
  clear: 'vec2f', // up to this distance along the view (m) only this share of the puffs is there
  follow: 'vec3f', // from the eye towards the car one follows, a unit vector
  soil: 'vec3f', // bare ground under the grass
  marks: 'f32', // tyre marks are drawn up to this distance (m)
  worn: 'f32', // the oldest of them fade out up to this time of their birth (s)
  fallen: 'vec3f', // see weather.ts
  soaked: 'f32', // how wet the lens is, 0..1
  lens: 'vec2f', // pixels of the picture of the lens
  blown: 'f32', // the wind of driving on the drops on it, 0..1
});
/** An eye this near the followed car goes along with it (m), and from on board the road is seen up to AHEAD. */
const RIDING = [13.5, 16], ONBOARD = 2.6, AHEAD = 5;
/** Seconds the shutter is open: of a camera with an operator in full sun and at night, and of the small ones on the cars, which have no iris. */
const OPEN = { operated: [1 / 250, 1 / 100], mounted: [1 / 800, 1 / 125] } as const;
/** From the middle of a car to its nose, with some room (m). */
const NOSE = 3;
/** The air before it clears within the first of these times when more spray comes, and fills again within the second (s). */
const CLEARS = [.12, .6];

/** When there is no room for more marks, those go that were born first: within this time (s). */
const WEAR = 45;

export interface EffectsUniform { wgsl: string; resource: GPUBindingResource }

function begin(models: Models, marks: number) {
  const { layout: track, furniture } = models, loose = loosePieces(models), wreck = track && models.race && new Wreckage(track, furniture, loose);
  const recorder = new EffectsRecorder(track, models.race && axleGeometry(), marks, wreck);
  return { loose, wreck, recorder, past: new Past(recorder) };
}
/** What has happened belongs to the race and not to its renderer: changed graphics settings bring a new one that draws on from here. */
const happened = new WeakMap<Models, ReturnType<typeof begin>>();

/** What the cars throw up and leave behind: smoke, dust, spray, sparks, stones and tyre marks, and the rain. One recorder for all views, see effects/recorder.ts. */
export const effects: LayerFactory = async (gpu, { models, data, lap }) => {
  const { device, tier } = gpu, track = models.layout;
  const tunnels = track ? layoutFeatures(track, sites[track.def.id]).filter(feature => feature.kind === 'tunnel') : [];
  const racing = track && models.race, { furniture } = models, signals = racing && new Signals(track);
  const race = happened.get(models) ?? begin(models, tier.marks), { loose, wreck, recorder, past } = race;
  happened.set(models, race);
  recorder.keep(tier.marks);
  const uniform = device.createBuffer({ label: 'effects', size: FX.floats * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const values = new Float32Array(FX.floats);
  const fx: EffectsUniform = { wgsl: FX.wgsl, resource: { buffer: uniform } };
  const [puffs, bits, marks, weather, props, finale] = await Promise.all([
    createPuffs(gpu, recorder, data, fx, lap), createBits(gpu, recorder, fx), createMarks(gpu, recorder, fx, lap), createWeather(gpu, fx),
    wreck && createProps(gpu, { furniture, wreck, signals, loose, lap }), racing && createFinale(gpu, track, data.frame, fx),
  ]);

  /** Under the roof of a tunnel it does not rain. */
  function roofed([x, y, z]: ArrayLike<number> & Iterable<number>) {
    if (!track || !tunnels.length) return false;
    const { s, lateral, halfWidth, height } = projectToTrack(track, x, z, undefined, y);
    return Math.abs(lateral) < halfWidth + 3 && y < height + 6 && tunnels.some(({ s0, s1 }) => inRangeS(track, s, s0, s1));
  }

  let soaked = 0, falling = 0;
  const eyes: { at: Float32Array; time: number; motion: number[]; axes: number[][]; spin: number[]; clear: number }[] = [];
  function describe(view: FrameView) {
    const { slot, cut, focus, sky, view: { time } } = view;
    const at = data.frame.slice(FRAME.eye, FRAME.eye + 3), away = Math.hypot(at[0] - focus.x, at[1] - focus.y, at[2] - focus.z);
    const riding = 'rides' in view.view && !view.view.rides ? 0 : 1 - Math.min(1, Math.max(0, (away - RIDING[0]) / (RIDING[1] - RIDING[0])));
    const last = eyes[slot], passed = last ? time - last.time : 0;
    let motion = last?.motion;
    // After a cut the eye's own motion is not known yet: it has the car's, or none.
    if (!motion || cut) motion = [Math.sin(focus.yaw), 0, Math.cos(focus.yaw)].map(v => v * focus.speed * Math.round(riding));
    else if (passed > 0) motion = motion.map((_, i) => (at[i] - last.at[i]) / passed);
    // To its right, up and ahead. A small turn takes each axis over to its new place.
    const axes = [0, 1, 3].map(row => {
      const axis = [0, 4, 8].map(column => data.frame[FRAME.clip + column + row]), long = Math.hypot(...axis);
      return axis.map(v => v / long);
    });
    let spin = last?.spin;
    if (!spin || cut) spin = [0, 0, 0];
    else if (passed > 0) spin = [0, 1, 2].map(i => axes.reduce((sum, now, k) => sum + last.axes[k][(i + 1) % 3] * now[(i + 2) % 3] - last.axes[k][(i + 2) % 3] * now[(i + 1) % 3], 0) / (2 * passed));
    // The spray a car drives through hides neither itself nor the next metres of road from the eye that rides with it.
    const onboard = away < ONBOARD, ahead = onboard ? AHEAD : 0;
    const subject = [focus.x + Math.sin(focus.yaw) * ahead - at[0], focus.y + .5 - at[1], focus.z + Math.cos(focus.yaw) * ahead - at[2]];
    const id = 'carId' in focus ? focus.carId : 0, { spray, clear: now } = puffs.gather(view, riding ? id : undefined, riding ? subject : undefined);
    const clear = last && !cut ? now + (last.clear - now) * Math.exp(-Math.max(0, passed) / (now < last.clear ? CLEARS[0] : CLEARS[1])) : now;
    eyes[slot] = { at, time, motion, axes, spin, clear };
    const [day, night] = OPEN[onboard ? 'mounted' : 'operated'], open = day * (night / day) ** Math.max(sky.night, .5 * sky.overcast);
    const { clip } = FRAME, reach = data.frame[clip + 3] * subject[0] + data.frame[clip + 7] * subject[1] + data.frame[clip + 11] * subject[2] + (onboard ? 0 : NOSE);
    // A visor or an onboard camera sits in the weather, a camera that floats behind the car is let off lightly.
    const exposed = onboard ? 1 : .35, rain = 'rain' in view.view ? view.view.rain : 0;
    soaked = exposed * Math.min(1, .75 * rain + spray);
    falling = rain && !roofed(at) ? rain : 0;
    FX.set(values, { motion, open, spin, candela: sky.candela, wind: WIND, small: smallSize(view, tier.puffScale), thinning: tier.puffReach, mirrored: tier.puffMirror || 1, clear: [reach, 1 - riding + riding * clear],
      follow: subject.map(v => v / Math.hypot(...subject)),
      soil: SOIL[models.layout?.def.biome ?? 'coastal'], marks: tier.markReach, worn: Math.max(-1e9, recorder.marks.oldest) + WEAR,
      fallen: fallen(time, at, WIND), soaked, lens: lensSize(view), blown: riding * Math.min(1, Math.abs(focus.speed) / 45) });
    device.queue.writeBuffer(uniform, 0, values);
  }

  return {
    before(_, view) {
      if (view.first) {
        const { time, wet } = view.view, history = 'history' in view.view ? view.view.history : undefined;
        if ('recall' in view.view && view.view.recall && history) past.look(view.view.recall, time, history);
        const control = 'control' in view.view ? view.view.control : undefined;
        recorder.record(time, view.cars, +wet, control);
        past.reached(time);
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
      shadow(pass, view, sees, map) { props?.draw.shadow(pass, view, sees, map); },
      mirror(pass, view, sees) { props?.draw.mirror(pass, view, sees); },
      mirrorOver(pass) { puffs.mirror(pass); bits.mirror(pass); },
      opaque(pass, view, sees) { props?.draw.opaque(pass, view, sees); bits.opaque(pass, view); },
      transparent(pass, view) { marks.transparent(pass, view); bits.transparent(pass); finale?.transparent(pass, view); weather.transparent(pass, falling); },
      air(pass, view) { puffs.compose(pass, view); },
    },
    dispose() {
      for (const part of [puffs, bits, marks, weather, props, finale]) part?.dispose();
      uniform.destroy();
    },
  };
};
