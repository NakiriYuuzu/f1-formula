import { uniformStruct } from './uniform';

/**
 * The uniform every pass of a view reads as `f`. This table is the only place that knows its layout: it gives the WGSL
 * struct and the offsets TypeScript writes to, so a new field is one line here and a setFrame() call in pose.ts.
 */
export const LIGHTS = 8;
export const NO_MIRROR = -1e6;

const FIELDS = {
  clip: 'mat4x4f', // world to clip space, for culling. Rasterise with projectWorld()
  lightClip: 'mat4x4f', // world to the sun's shadow map
  unproject: 'mat4x4f', // clip space to the direction from the eye, see viewRay()
  eye: 'vec3f', time: 'f32', // metres, race seconds
  sun: 'vec3f', night: 'f32', // towards the sun, at night the moon; share of the floodlights in the light, 0..1
  size: 'vec2f', wet: 'f32', dt: 'f32', // pixels of this view; standing water 0..1; seconds, 0 while paused
  cars: 'f32', near: 'f32', // depth = near / w: 1 at the near plane, 0 infinitely far
  shadowBias: 'f32', // in the depth of the shadow map
  lamps: `array<vec4f, ${LIGHTS}>`, // nearest floodlights at night: position, strength
  roadPlane: 'vec4f', // plane of the wet-road mirror, under the followed car
  slot: 'f32', cut: 'f32', // which view of a split screen 0..3; 1 when the camera or the clock jumped
  startLights: 'f32', rain: 'f32', // lit start lights 0..5; 0..1
  rect: 'vec4f', // the view's place on the canvas: first pixel, size
  glow: 'f32', sharpen: 'f32', saturation: 'f32', contrast: 'f32', // see composite.wgsl
  key: 'f32', // mean brightness of a well exposed picture, see exposure.wgsl
  probe: 'vec3f', // where the car reflection probe stands
  mirrorLevel: 'f32', // height of the water that the mirror shows while the road is dry, below NO_MIRROR if none does
  land: 'vec4f', // centre of the surveyed land XZ, 1 / width of its near ring and of the horizon. 0: no land
} as const;
export type FrameField = keyof typeof FIELDS;

const frame = uniformStruct<FrameField>('Frame', FIELDS);
/** Where each field starts, in floats. */
export const FRAME = frame.offsets;
export const FRAME_FLOATS = frame.floats;
export const FRAME_WGSL = frame.wgsl;
export const setFrame = frame.set;
