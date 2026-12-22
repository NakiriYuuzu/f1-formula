/**
 * Paint of the film's season: the ten teams of 2023 and APXGP. Colour blocks only: no logos, sponsor marks or signatures.
 * Where the blocks sit on the WebGPU car is keyed by team id in supernova/car/livery.ts; the WebGL car uses `pattern`
 * and `parts`. `ident` is the team's colour on the HUD.
 */
import type { Livery } from '../core/types';

export const LIVERIES_2023 = {
  // black with a gold nose, a thin gold line along the sidepods and a gold spine
  apxgp: { primary: '#0b0b0d', secondary: '#0b0b0d', accent: '#c9a24b', pattern: 'solid', parts: { nose: '#c9a24b' }, finish: 'satin', ident: '#d4af37' },
  'red-bull': { primary: '#16213f', secondary: '#0f1526', accent: '#d3122e', pattern: 'duo', parts: { rearFlap: '#16213f' }, finish: 'matte', ident: '#3671c6' },
  mercedes: { primary: '#101113', secondary: '#c4c9ce', accent: '#00a19c', pattern: 'solid', parts: { rearFlap: '#101113' }, finish: 'satin', ident: '#6cd3bf' },
  ferrari: { primary: '#cc0a12', secondary: '#121214', accent: '#f4f2ec', pattern: 'solid', parts: { rearFlap: '#cc0a12' }, finish: 'satin', ident: '#f91536' },
  mclaren: { primary: '#ff7a00', secondary: '#1b1d21', accent: '#37b6e9', pattern: 'tail', parts: { nose: '#ff7a00', rearFlap: '#ff7a00' }, ident: '#f58020' },
  'aston-martin': { primary: '#00594f', secondary: '#0c2723', accent: '#cedc00', pattern: 'solid', parts: { rearFlap: '#00594f' }, ident: '#358c75' },
  alpine: { primary: '#0a55c8', secondary: '#10131c', accent: '#f45fb4', pattern: 'duo', parts: { rearFlap: '#0a55c8' }, ident: '#2293d1' },
  williams: { primary: '#0a2a66', secondary: '#0b1530', accent: '#2aa4e6', pattern: 'sweep', parts: { rearFlap: '#0a2a66' }, finish: 'satin', ident: '#37bedd' },
  alphatauri: { primary: '#1c3148', secondary: '#f1f3f4', accent: '#d0202e', pattern: 'duo', parts: { nose: '#f1f3f4', rearFlap: '#f1f3f4' }, finish: 'satin', ident: '#5e8faa' },
  'alfa-romeo': { primary: '#a4061c', secondary: '#101012', accent: '#f2f2f0', pattern: 'tail', parts: { engineCover: '#101012', rearFlap: '#101012', halo: '#101012' }, ident: '#c92d4b' },
  haas: { primary: '#141518', secondary: '#f2f2f0', accent: '#e10b23', pattern: 'shard', parts: { sidepods: '#f2f2f0', rearFlap: '#141518' }, ident: '#b6babd' },
} as const satisfies Record<string, Livery>;

export type Team2023 = keyof typeof LIVERIES_2023;

/** Helmets of the film's drivers: 'stripe' is a centre stripe with rows of dots beside it. */
export const APXGP_HELMETS = {
  // Hayes: pale mint, black stripe and dots
  hayes: { primary: '#cfe6dc', secondary: '#111214', accent: '#111214', pattern: 'stripe' },
  // Pearce: black, gold stripe and dots
  pearce: { primary: '#0f0f11', secondary: '#c9a24b', accent: '#c9a24b', pattern: 'stripe' },
} as const satisfies Record<string, Livery>;
