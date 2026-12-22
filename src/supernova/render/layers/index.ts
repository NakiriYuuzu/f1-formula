import type { LayerFactory } from '../layer';
import { atmosphere } from './atmosphere';
import { markers } from './markers';
import { meshes } from './meshes';
import { spray } from './spray';

/** What a race view consists of. Within a stage, layers draw in this order. One line per layer. */
export const LAYERS: readonly LayerFactory[] = [
  meshes,
  markers,
  spray,
  atmosphere,
];
