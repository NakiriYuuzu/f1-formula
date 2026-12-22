import type { LayerFactory } from '../layer';
import { atmosphere } from './atmosphere';
import { meshes } from './meshes';
import { spray } from './spray';
import { terrain } from './terrain';

/** What a race view consists of. Within a stage, layers draw in this order. One line per layer. */
export const LAYERS: readonly LayerFactory[] = [
  meshes,
  terrain, // after what hides it
  spray,
  atmosphere,
];
