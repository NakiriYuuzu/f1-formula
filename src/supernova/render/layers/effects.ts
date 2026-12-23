import { axleGeometry } from '../../../physics/spec';
import { layoutFeatures } from '../../../render/track/features';
import { inRangeS } from '../../../track/loop';
import { projectToTrack } from '../../../track/project';
import { sites } from '../../circuit/sites';
import { WIND } from '../../effects/gather';
import { openingOf, PANES } from '../../effects/glass';
import { Past } from '../../effects/recall';
import { EffectsRecorder, SOIL } from '../../effects/recorder';
import { Signals } from '../../effects/signals';
import { Wreckage } from '../../effects/wreckage';
import type { Models } from '../../mesh';
import { openFor } from '../../shutter';
import { FRAME } from '../frame';
import type { FrameView, LayerFactory } from '../layer';
import { uniformStruct } from '../uniform';
import { createBits } from './bits';
import { createFinale } from './finale';
import { createMarks } from './marks';
import { createProps, loosePieces } from './props';
import { createPuffs, smallSize } from './puffs';
import { createWeather, fallen, lensSize, nearestCars, rainfall, type Shower } from './weather';

/** What the effects of one view share. */
const FX = uniformStruct('Fx', {
  motion: 'vec3f', // velocity of the eye (m/s)
  open: 'f32', // seconds that the shutter is open
  spin: 'vec3f', // how the camera turns about the axes of the world (rad/s)
  candela: 'f32', // scene units for each 1000 cd/m2
  wind: 'vec2f', // near the ground, east and south (m/s)
  small: 'vec2f', // pixels of the picture the puffs are drawn in
  thinning: 'f32', // see gather.ts
  clear: 'vec2f', // up to this distance along the view (m) only this share of the puffs is there
  follow: 'vec3f', // from the eye towards the car one follows, a unit vector
  soil: 'vec3f', // bare ground under the grass
  marks: 'f32', // tyre marks are drawn up to this distance (m)
  worn: 'f32', // the oldest of them fade out up to this time of their birth (s)
  falls: 'vec4f', drift: 'vec2f', // how far the drops in the air have moved, see fallen() in weather.ts
  fineness: 'f32', // see rainfall()
  middle: 'f32', // of the box of drops in front of the eye (m)
  focus: 'vec2f', // the camera is focused so far away, and its lens is open so wide (m)
  lens: 'vec2f', // pixels of the picture of the lens
  glass: 'vec2f', // half the height of the glass that the picture shows, and the opening of the lens, see effects/glass.ts (mm)
  nearby: 'vec4f', // numbers of the nearest cars, or -1
});
/** An eye this near the followed car goes along with it (m), and from on board the road is seen up to AHEAD. */
const RIDING = [13.5, 16], ONBOARD = 2.6, AHEAD = 5;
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
export const effects: LayerFactory = async (gpu, { models, data, people, lap }) => {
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
    createPuffs(gpu, recorder, data, fx), createBits(gpu, recorder, fx), createMarks(gpu, recorder, fx, lap), createWeather(gpu, fx, models, lap),
    wreck && createProps(gpu, { furniture, wreck, signals, loose, beside: people?.beside }), racing && createFinale(gpu, track, data.frame, fx),
  ]);

  /** Under the roof of a tunnel it does not rain. */
  function roofed([x, y, z]: ArrayLike<number> & Iterable<number>) {
    if (!track || !tunnels.length) return false;
    const { s, lateral, halfWidth, height } = projectToTrack(track, x, z, undefined, y);
    return Math.abs(lateral) < halfWidth + 3 && y < height + 6 && tunnels.some(({ s0, s1 }) => inRangeS(track, s, s0, s1));
  }

  let shower: Shower = { rain: 0, soaked: 0, glass: 'lens', speed: 0, passing: 0 };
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
    const { clip } = FRAME, reach = data.frame[clip + 3] * subject[0] + data.frame[clip + 7] * subject[1] + data.frame[clip + 11] * subject[2] + (onboard ? 0 : NOSE);
    const { rain, glass = 'lens' } = 'rain' in view.view ? view.view : { rain: 0 }, falling = rain && !roofed(at) ? rain : 0;
    // The glass of a camera that rides on the car takes the spray too.
    shower = { rain: falling, soaked: Math.min(1, .85 * falling + (glass === 'lens' ? 0 : spray)), glass, speed: focus.speed, passing: Math.hypot(...motion) };
    const slope = data.frame[clip + 1] ** 2 + data.frame[clip + 5] ** 2 + data.frame[clip + 9] ** 2, zoom = Math.sqrt(slope), opening = openingOf(glass, zoom);
    FX.set(values, { motion, open: openFor(onboard, sky), spin, candela: sky.candela, wind: WIND, small: smallSize(view, tier.puffScale), thinning: tier.puffReach, clear: [reach, 1 - riding + riding * clear],
      follow: subject.map(v => v / Math.hypot(...subject)),
      soil: SOIL[models.layout?.def.biome ?? 'coastal'], marks: tier.markReach, worn: Math.max(-1e9, recorder.marks.oldest) + WEAR,
      ...fallen(time, at, WIND), fineness: rainfall(rain).fineness, middle: Math.max(6, 3.2 * zoom), focus: [Math.max(4, reach), opening / 1000],
      lens: lensSize(view), glass: [PANES[glass].distance / zoom, opening], nearby: nearestCars(view.cars, at) });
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
      weather.draw(encoder, view, inputs, data.frame.subarray(FRAME.eye), shower);
    },
    draw: {
      shadow(pass, view, sees, map) { props?.draw.shadow(pass, view, sees, map); },
      opaque(pass, view, sees) { props?.draw.opaque(pass, view, sees); bits.opaque(pass, view); },
      transparent(pass, view) { marks.transparent(pass, view); bits.transparent(pass); finale?.transparent(pass, view); weather.transparent(pass, view, shower); },
      air(pass, view) { puffs.compose(pass, view); },
    },
    dispose() {
      for (const part of [puffs, bits, marks, weather, props, finale]) part?.dispose();
      uniform.destroy();
    },
  };
};
