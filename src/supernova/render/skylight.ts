import { uniformStruct } from './uniform';

/** What the sky gives to surfaces: the uniform `skylight` of group 0. Radiance and irradiance / pi in scene units. */
const SKYLIGHT = uniformStruct('Skylight', {
  sun: 'vec4f', // light of the sun or the moon on a surface that faces it; loss of light in the air per metre
  horizon: 'vec4f', // the colour distant things fade to
  cloudSun: 'vec4f', above: 'vec4f', below: 'vec4f', // on the clouds: sun or moon, open sky, ground
  sh: 'array<vec4f, 9>', // for ambient() in wgsl/sky.wgsl
});
export const SKYLIGHT_WGSL = SKYLIGHT.wgsl;
export const SKYLIGHT_BYTES = SKYLIGHT.floats * 4;
/** Mip levels of what surfaces mirror, from sharp to matt. DOME_LEVELS in wgsl/sky.wgsl is one less. */
export const SURROUNDINGS_MIPS = 6;
/** The two maps in the layers of `surroundings`: the sky, and what stands around the followed car. As in wgsl/reflect.wgsl. */
export const SKY = 0, AROUND_CAR = 1;
