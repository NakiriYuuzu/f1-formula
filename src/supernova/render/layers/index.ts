import type { LayerFactory } from '../layer';
import { atmosphere } from './atmosphere';
import { boats } from './boats';
import { effects } from './effects';
import { forest } from './forest';
import { grass } from './grass';
import { markers } from './markers';
import { meshes } from './meshes';
import { people } from './people';
import { terrain } from './terrain';
import { town } from './town';
import { water } from './water';

/** What a race view consists of. Within a stage, layers draw in this order. One line per layer. */
export const LAYERS: readonly LayerFactory[] = [
  atmosphere, // its haze lies over the picture before the air stage draws what has haze of its own
  meshes,
  markers,
  town,
  boats,
  terrain, // after what hides it
  grass,
  forest,
  water, // before what flies over it
  effects,
  people,
];
