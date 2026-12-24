import { uniformStruct } from './uniform';

/**
 * The uniform every pass of a view reads as `f`. This table is the only place that knows its layout: it gives the WGSL
 * struct and the offsets TypeScript writes to, so a new field is one line here and a setFrame() call in pose.ts.
 */
export const LIGHTS = 8;
/** Most boxes of the sun's shadow around a view, see cascades.ts. */
export const CASCADES = 3;
/** Most floodlights that cast shadows in a view: `lampShadows` has one number for each. */
export const LAMP_MAPS = 4;
/** `mirrorLevel` while no water mirrors the scene. */
export const NO_MIRROR = -1e6;

const FIELDS = {
  clip: 'mat4x4f', // world to clip space, for culling. Rasterise with projectWorld()
  sunView: 'mat4x4f', // world to the frame of the sun's shadow: metres across the light, and 0..1 along it, away from the sun
  unproject: 'mat4x4f', // clip space to the direction from the eye, see viewRay()
  eye: 'vec3f', time: 'f32', // metres, race seconds
  sun: 'vec3f', night: 'f32', // towards the sun, at night the moon; share of the floodlights in the light, 0..1
  size: 'vec2f', wet: 'f32', dt: 'f32', // pixels of this view; standing water 0..1; seconds, 0 while paused
  cars: 'f32', near: 'f32', // depth = near / w: 1 at the near plane, 0 infinitely far
  sunDepth: 'f32', // metres from 0 to 1 along the light
  bridge: 'f32', // 1: where the lap crosses over itself, this view sees the upper road. See roadMap.ts
  cascades: `array<vec4f, ${CASCADES}>`, // each box in the frame of sunView: middle XY, half its edge (0: not in use), size of a texel
  lamps: `array<vec4f, ${LIGHTS}>`, // nearest floodlights at night: position, strength
  lampShadows: 'vec4f', // which floodlight (index in `floodlights`, or -1) each shadow map belongs to
  lampStrength: 'vec4f', // how strong each of these shadows is, 0..1
  roadPlane: 'vec4f', // plane of the road under the followed car
  slot: 'f32', cut: 'f32', // which view of a split screen 0..3; 1 when the camera or the clock jumped
  startLights: 'f32', rain: 'f32', // lit start lights 0..5; 0..1
  rect: 'vec4f', // the view's place on the canvas: first pixel, size
  balance: 'vec3f', glow: 'f32', sharpen: 'f32', // white balance of the camera; see composite.wgsl
  // While the shutter is open, see shutter.ts: for how long (s), how far the eye moves along the axes of the view (x right, y up, z back) and turns
  // about them; distance of what is in focus and width of the lens (m); tangents of half the angle of view; the followed car in the view.
  exposed: 'f32', travel: 'vec3f', focus: 'f32', turn: 'vec3f', aperture: 'f32', subject: 'vec3f', halfView: 'vec2f',
  key: 'f32', // mean brightness of a well exposed picture, see exposure.wgsl
  candela: 'f32', // light of the scene for each 1000 cd/m2, or 1000 lux on a surface: for lamps of a known strength
  probe: 'vec3f', // where the car reflection probe stands
  moved: 'vec3f', // how far the eye goes in 1/250 s, however the blur is set (m), see specked()
  mirrorLevel: 'f32', // height of the still water that `reflection` shows the scene in, else NO_MIRROR. See mirror.ts
  land: 'vec4f', // centre of the surveyed land XZ, 1 / width of its near ring and of the horizon. 0: no land
  // for the display on the steering wheel of the followed car: charge of the battery 0..1 (-1: not known), seconds behind the best lap (99: there is
  // none), lap, seconds since its start; flap open, overtaking; degrees C of the treads FL, FR, RL, RR
  dash: 'vec4f', dashLit: 'vec2f', treads: 'vec4f',
  behind: 'f32', // 1: `behind` shows what this view's driver sees in his mirrors, see behind.ts
  shelter: 'vec4f', // the map of what keeps the rain off: middle XZ, 1 / edge (0: there is none), height of its top. See shadows.ts
} as const;
export type FrameField = keyof typeof FIELDS;

const frame = uniformStruct<FrameField>('Frame', FIELDS);
/** Where each field starts, in floats. */
export const FRAME = frame.offsets;
export const FRAME_FLOATS = frame.floats;
export const FRAME_WGSL = frame.wgsl;
export const setFrame = frame.set;
