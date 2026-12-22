/**
 * The uniform every pass of a view reads as `f`. This table is the only place that knows its layout: it gives the WGSL
 * struct and the offsets TypeScript writes to, so a new field is one line here and a setFrame() call in pose.ts.
 */
export const LIGHTS = 8;

const FIELDS = {
  clip: 'mat4x4f', // world to clip space, for culling. Rasterise with projectWorld()
  lightClip: 'mat4x4f', // world to the sun's shadow map
  unproject: 'mat4x4f', // inverse of clip
  eye: 'vec3f', time: 'f32', // metres, race seconds
  sun: 'vec3f', night: 'f32', // unit vector towards the light; 0 day, 0.55 dusk, 1 night
  size: 'vec2f', wet: 'f32', dt: 'f32', // pixels of this view; standing water 0..1; seconds, 0 while paused
  cars: 'f32', depthOffset: 'f32', depthScale: 'f32', // reversed depth = depthScale + depthOffset / w
  lamps: `array<vec4f, ${LIGHTS}>`, // nearest floodlights at night: position, strength
  roadPlane: 'vec4f', // plane of the wet-road mirror, under the followed car
  slot: 'f32', cut: 'f32', // which view of a split screen 0..3; 1 when the camera or the clock jumped
  startLights: 'f32', rain: 'f32', // lit start lights 0..5; 0..1
  rect: 'vec4f', // the view's place on the canvas: first pixel, size
  glow: 'f32', sharpen: 'f32', saturation: 'f32', contrast: 'f32', // see composite.wgsl
  probe: 'vec3f', // where the car reflection probe stands
  earth: 'vec4f', // survey centre XZ, inverse map span, race-to-survey scale
} as const;
export type FrameField = keyof typeof FIELDS;

// WGSL uniform layout: alignment and size in floats.
function space(type: string): [align: number, size: number] {
  const count = /^array<vec4f, (\d+)>$/.exec(type)?.[1];
  if (count) return [4, 4 * Number(count)];
  const known: Record<string, [number, number]> = { f32: [1, 1], vec2f: [2, 2], vec3f: [4, 3], vec4f: [4, 4], mat4x4f: [4, 16] };
  if (!known[type]) throw Error(`No layout for ${type}`);
  return known[type];
}

const offsets = {} as Record<FrameField, number>;
let end = 0;
for (const [name, type] of Object.entries(FIELDS)) {
  const [align, size] = space(type);
  end = Math.ceil(end / align) * align;
  offsets[name as FrameField] = end;
  end += size;
}
/** Where each field starts, in floats. */
export const FRAME: Readonly<Record<FrameField, number>> = offsets;
export const FRAME_FLOATS = Math.ceil(end / 4) * 4;
export const FRAME_WGSL = `struct Frame {\n${Object.entries(FIELDS).map(([name, type]) => `  ${name}: ${type},\n`).join('')}}`;

export function setFrame(data: Float32Array, fields: Partial<Record<FrameField, number | readonly number[]>>) {
  for (const [name, value] of Object.entries(fields)) {
    if (typeof value === 'number') data[offsets[name as FrameField]] = value;
    else data.set(value, offsets[name as FrameField]);
  }
}
