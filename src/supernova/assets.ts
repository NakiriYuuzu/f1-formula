import { FILM_GRID } from '../data/filmGrid';
import { buildCar, buildNumbers } from './car';
import { buildLayout, circuits } from './circuit/catalog';
import { seatsOf } from './city/stands';
import { groundOf } from './circuit/ground';
import type { Land } from './circuit/loadGround';
import { sheetOf, signsOf } from './circuit/signs';
import { buildWorld } from './circuit/world';
import { buildCircuit } from './circuit/scenery';
import { pack, type Models } from './mesh';

/** Without a circuit and its land, the practice loop by the coast. */
export function buildModels(id = 'coast', includeCars = true, land?: Land): Models {
  const lights: number[] = [], seats = land?.town ? seatsOf(land.town) : [];
  const layout = id === 'coast' ? undefined : buildLayout(id);
  if (layout && !land) throw Error(`${id} 沒有地形`);
  const track = pack(layout && land ? buildWorld(layout, 'practice', groundOf(land.data), lights, seats) : buildCircuit(lights, seats), true);
  const teams: Models['teams'] = !includeCars ? [] : FILM_GRID.teams.map(entry => {
    const team = entry.id !== 'red-bull' ? entry : { ...entry, livery: {
      ...entry.livery, primary: '#151d36', parts: { halo: '#161820', frontWing: '#131723', rearFlap: '#10131a' },
    } };
    return { car: pack(buildCar(team, false)), numbers: [pack(buildNumbers(team, 0)), pack(buildNumbers(team, 1))] };
  });
  return { teams, track, layout, signs: layout && sheetOf(signsOf(layout.def.id, layout.spacing)), land, circuits, seats, lamps: new Float32Array(lights) };
}
