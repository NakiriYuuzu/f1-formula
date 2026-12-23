import { TILES } from '../circuit/landMaps';
import { finishes } from '../mesh';
import { FLOODLIGHTS_WGSL } from '../lamps';
import { FRAME_WGSL, LIGHTS } from './frame';
import { CASTER_WGSL } from './shadows';
import { SKYLIGHT_WGSL } from './skylight';
import commonSource from './wgsl/common.wgsl?raw';
import air from './wgsl/air.wgsl?raw';
import cast from './wgsl/cast.wgsl?raw';
import lamps from './wgsl/lamps.wgsl?raw';
import light from './wgsl/light.wgsl?raw';
import pits from './wgsl/pits.wgsl?raw';
import reflect from './wgsl/reflect.wgsl?raw';
import shelter from './wgsl/shelter.wgsl?raw';
import shadows from './wgsl/shadows.wgsl?raw';
import skySource from './wgsl/sky.wgsl?raw';
import tiles from './wgsl/tiles.wgsl?raw';

const upper = (name: string) => name.replace(/[A-Z]/g, c => `_${c}`).toUpperCase();

/** What group 0 holds. */
export const DECLARATIONS = `${FRAME_WGSL}
${SKYLIGHT_WGSL}
${CASTER_WGSL}
${FLOODLIGHTS_WGSL}
struct Pose { model: mat4x4f, data: vec4f }
const LIGHTS = ${LIGHTS}u;
const LUMA = vec3f(.2126, .7152, .0722);`;
/** projectWorld(), viewRay(), noise(), ambient()... */
export const COMMON = `${commonSource}\n${skySource}`;
/** sky(), visibility(), roofAt(), lit(): for modules of the main pass and the air stage, after `gpu.lighting.wgsl` or `gpu.air.wgsl`. */
export const LIGHTING = `${reflect}\n${shadows}\n${shelter}\n${lamps}\n${pits}\n${light}`;
/** castShadow(): for modules of the shadow stage, after `gpu.casting.wgsl`. */
export const CASTING = cast;
/** distanceAt(): for modules of the air stage. */
export const AIR = air;
/** tileAt() and the layers of gpu.tiles by name, TILE_TURF, TILE_ROCK...: for modules that bind gpu.tiles and gpu.tileRelief as `tiles` and `tileRelief`. */
export const GROUND_TILES = `${Object.entries(TILES).map(([name, layer]) => `const TILE_${upper(name)} = ${layer}u;`).join('\n')}\n${tiles}`;
/** The finishes of mesh.ts by name: PAINT, RAIN_LIGHT... */
export const FINISHES = Object.entries(finishes).map(([name, id]) => `const ${upper(name)} = ${id}u;`).join('\n');
