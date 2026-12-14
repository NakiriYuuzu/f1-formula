import type { TeamDef } from '../../core/types';
import { dark, ivory, type Finish } from './geometry';

export type Paints = ReturnType<typeof livery>;

export function livery(team: TeamDef) {
  const { primary, secondary, accent, parts, finish = 'gloss', pattern } = team.livery;
  const standardBull = team.id === 'red-bull' && (primary === '#151d36' || primary === '#1e3a8a');
  const roughness = standardBull ? .46 : { gloss: 0.23, satin: 0.39, matte: 0.64 }[finish];
  const enamel = (hex = primary): Finish => ({
    color: Number.parseInt(hex.slice(1), 16), roughness, metalness: 0.3, finish: 'paint',
  });
  return {
    primary: enamel(primary), secondary: enamel(secondary), accent: enamel(accent), pattern,
    sun: standardBull ? { yellow: enamel('#ffbe16'), red: enamel('#ee2431') } : undefined,
    nose: enamel(standardBull && parts?.nose === '#ffcf00' ? primary : parts?.nose), engineCover: enamel(parts?.engineCover), sidepods: enamel(parts?.sidepods),
    lower: enamel(parts?.lower ?? secondary), halo: enamel(parts?.halo), frontWing: enamel(parts?.frontWing),
    rearWing: enamel(parts?.rearWing), rearFlap: enamel(parts?.rearFlap ?? secondary),
  };
}

export function ink({ color }: Finish): Finish {
  const luma = 0.299 * (color >> 16) + 0.587 * ((color >> 8) & 255) + 0.114 * (color & 255);
  return luma > 148 ? dark : ivory;
}
