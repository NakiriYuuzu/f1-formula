import type { LayerFactory } from '../layer';
import { atmosphere } from './atmosphere';
import { boats } from './boats';
import { forest } from './forest';
import { grass } from './grass';
import { meshes } from './meshes';
import { spray } from './spray';
import { terrain } from './terrain';
import { town } from './town';
import { water } from './water';

/** What a race view consists of. Within a stage, layers draw in this order. One line per layer. */
export const LAYERS: readonly LayerFactory[] = [
  meshes,
  town,
  boats,
  terrain, // after what hides it
  grass,
  forest,
  water, // before what flies over it
  spray,
  atmosphere,
];
