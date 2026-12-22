import type { LayerFactory } from '../layer';
import { haze } from './haze';
import { meshes } from './meshes';
import { sky } from './sky';
import { spray } from './spray';

/** What a race view consists of. Within a stage, layers draw in this order. One line per layer. */
export const LAYERS: readonly LayerFactory[] = [
  meshes,
  sky,
  spray,
  haze,
];
