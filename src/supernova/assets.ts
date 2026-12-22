import { REAL_GRID } from '../data/realGrid';
import { buildCar, buildNumbers } from './car';
import { buildLayout, circuits } from './circuit/catalog';
import type { City } from './circuit/city';
import { buildWorld } from './circuit/world';
import { buildCircuit } from './circuit/scenery';
import { pack, type Models } from './mesh';

export function buildModels(id = 'coast', includeCars = true, city?: City): Models {
  const lights: number[] = [];
  const layout = id === 'coast' ? undefined : buildLayout(id);
  const track = pack(layout ? buildWorld(layout, 'practice', lights, city) : buildCircuit(lights), true);
  const teams: Models['teams'] = !includeCars ? [] : REAL_GRID.teams.map(entry => {
    const team = entry.id !== 'red-bull' ? entry : { ...entry, livery: {
      ...entry.livery, primary: '#151d36', parts: { halo: '#161820', frontWing: '#131723', rearFlap: '#10131a' },
    } };
    return { car: pack(buildCar(team, false)), numbers: [pack(buildNumbers(team, 0)), pack(buildNumbers(team, 1))] };
  });
  return { teams, track, layout, circuits, lamps: new Float32Array(lights) };
}
