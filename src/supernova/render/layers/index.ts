import type { LayerFactory } from '../layer';
import { atmosphere } from './atmosphere';
import { grass } from './grass';
import { meshes } from './meshes';
import { spray } from './spray';
import { terrain } from './terrain';
import { town } from './town';

/** What a race view consists of. Within a stage, layers draw in this order. One line per layer. */
export const LAYERS: readonly LayerFactory[] = [
  meshes,
  town,
  terrain, // after what hides it
  grass,
  spray,
  atmosphere,
];
