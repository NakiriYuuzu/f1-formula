import { finishes } from '../mesh';
import { FRAME_WGSL, LIGHTS } from './frame';
import commonSource from './wgsl/common.wgsl?raw';
import light from './wgsl/light.wgsl?raw';
import sky from './wgsl/sky.wgsl?raw';

const upper = (name: string) => name.replace(/[A-Z]/g, c => `_${c}`).toUpperCase();

/** What group 0 holds. */
export const DECLARATIONS = `${FRAME_WGSL}
struct Pose { model: mat4x4f, data: vec4f }
const LIGHTS = ${LIGHTS}u;`;
export const COMMON = commonSource;
/** sky(), horizon(), visibility(), shade(): for modules whose pipelines get group 1 of the main pass. */
export const LIGHTING = `${sky}\n${light}`;
/** The finishes of mesh.ts by name: PAINT, RAIN_LIGHT... */
export const FINISHES = Object.entries(finishes).map(([name, id]) => `const ${upper(name)} = ${id}u;`).join('\n');
