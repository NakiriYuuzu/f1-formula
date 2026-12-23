import type { LayerFactory } from '../layer';
import { atmosphere } from './atmosphere';
import { forest } from './forest';
import { grass } from './grass';
import { meshes } from './meshes';
import { spray } from './spray';
import { terrain } from './terrain';

/** What a race view consists of. Within a stage, layers draw in this order. One line per layer. */
export const LAYERS: readonly LayerFactory[] = [
  meshes,
  terrain, // after what hides it
  grass,
  forest,
  spray,
  atmosphere,
];
