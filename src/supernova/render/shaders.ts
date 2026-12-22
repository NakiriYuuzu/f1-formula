import { finishes } from '../mesh';
import { FRAME_WGSL, LIGHTS } from './frame';
import commonSource from './wgsl/common.wgsl?raw';
import air from './wgsl/air.wgsl?raw';
import light from './wgsl/light.wgsl?raw';
import sky from './wgsl/sky.wgsl?raw';

const upper = (name: string) => name.replace(/[A-Z]/g, c => `_${c}`).toUpperCase();

/** What group 0 holds. */
export const DECLARATIONS = `${FRAME_WGSL}
struct Pose { model: mat4x4f, data: vec4f }
const LIGHTS = ${LIGHTS}u;
const LUMA = vec3f(.2126, .7152, .0722);`;
export const COMMON = commonSource;
/** sky(), visibility(), shade(): for modules of the main pass and the air stage, after `gpu.lighting.wgsl` or `gpu.air.wgsl`. */
export const LIGHTING = `${sky}\n${light}`;
/** distanceAt(): for modules of the air stage. */
export const AIR = air;
/** The finishes of mesh.ts by name: PAINT, RAIN_LIGHT... */
export const FINISHES = Object.entries(finishes).map(([name, id]) => `const ${upper(name)} = ${id}u;`).join('\n');
