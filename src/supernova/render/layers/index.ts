import type { LayerFactory } from '../layer';
import { atmosphere } from './atmosphere';
import { effects } from './effects';
import { meshes } from './meshes';
import { people } from './people';

/** What a race view consists of. Within a stage, layers draw in this order. One line per layer. */
export const LAYERS: readonly LayerFactory[] = [
  atmosphere, // its haze lies over the picture before the air stage draws what has haze of its own
  meshes,
  effects,
  people,
];
