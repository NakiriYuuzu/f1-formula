import type { Livery, TeamDef } from '../../core/types';
import { designForTeam } from '../../render/car/designs';
import { area, carbon, track, type Block, type Field, type Finish } from './geometry';

export type Surface = 'nose' | 'chassis' | 'cover' | 'fin' | 'pod' | 'mainplane' | 'flap' | 'endplate' | 'rearFlap';
type Layout = Partial<Record<Surface, Block[]>>;
export type Paints = ReturnType<typeof livery>;

/** Paint as measured on cars: `roughness` of the lacquer over it, and in place of a metalness the share of metal flakes under it. */
export const enamel = (hex: string, roughness: number): Finish =>
  ({ color: Number.parseInt(hex.slice(1), 16), roughness, metalness: 0.06, finish: 'paint' });
/** Gold leaf rather than yellow paint, under the same lacquer as the rest. */
const metallic = (finish: Finish): Finish => ({ ...finish, metalness: 0.62 });

/** Dark or light marking on a colour. */
export function ink({ color }: Finish): Finish {
  const luma = 0.299 * (color >> 16) + 0.587 * ((color >> 8) & 255) + 0.114 * (color & 255);
  return enamel(luma > 148 ? '#101114' : '#f4f4f0', 0.22);
}

// ── field helpers: side-view curves are given nose to tail or tail to nose as [z, y] ──
type Curve = [z: number, y: number][];
const curve = (points: Curve) => {
  const sorted = points.slice().sort((a, b) => a[0] - b[0]), at = track(sorted.map(p => p[0]), sorted.map(p => [p[1]]));
  return (z: number) => at(z)[0];
};
const above = (points: Curve, shift = 0): Field => { const at = curve(points); return (_x, y, z) => y - at(z) - shift; };
const below = (points: Curve, shift = 0): Field => { const at = curve(points); return (_x, y, z) => at(z) + shift - y; };
const line = (points: Curve, width: number): Field[] => [above(points), below(points, width)];
const ahead = (z0: number, lean = 0, x0 = 0): Field => (x, y, z) => z - z0 - lean * (y - 0.4) - x0 * Math.abs(x);
const behind = (z0: number, lean = 0, x0 = 0): Field => (x, y, z) => z0 + lean * (y - 0.4) + x0 * Math.abs(x) - z;
const within = (half: number, taper = 0): Field => (x, _y, z) => half + taper * z - Math.abs(x);
const beyond = (x0: number): Field => x => Math.abs(x) - x0;
const block = (finish: Finish, ...fields: Field[]): Block => ({ within: fields, finish });

interface Palette { primary: Finish; secondary: Finish; accent: Finish; extra: (hex: string) => Finish }

// Shoulder line of the pods, the split most liveries follow.
const SHOULDER: Curve = [[0.7, 0.5], [0.2, 0.49], [-0.4, 0.42], [-1.0, 0.28], [-1.66, 0.13]];
const HIP: Curve = [[-0.2, 0.7], [-0.8, 0.64], [-1.4, 0.52], [-2.2, 0.43]];

/** Colour blocks per team: shapes only, no marks. The colours come from the livery, so a repainted team keeps its layout. */
const LAYOUTS: Record<string, (c: Palette) => Layout> = {
  apxgp: ({ primary, accent }) => ({
    // gold cone; the black of the body runs into it as an arrow
    nose: [block(primary, behind(2.005, 0, -2.6)), block(primary, ahead(2.033, 0, -2.6), behind(2.05, 0, -2.6))],
    chassis: [block(accent, ...line([[1.42, 0.43], [0.9, 0.465], [0.4, 0.5]], 0.011), ahead(0.55))],
    pod: [block(accent, ...line([[0.75, 0.52], [0.3, 0.505], [-0.3, 0.45], [-0.9, 0.32], [-1.66, 0.14]], 0.013), beyond(0.36))],
    cover: [block(accent, within(0.017), (_x, y) => y - 0.55, behind(-0.33))],
    fin: [block(accent, above([[-0.62, 0.945], [-0.9, 0.934], [-1.3, 0.918], [-1.6, 0.902], [-1.8, 0.884], [-1.9, 0.84]]))],
    endplate: [block(accent, (_x, y) => 0.012 - Math.abs(y - 0.46), beyond(0.42))],
    flap: [block(accent, x => 0.0075 - Math.abs(Math.abs(x) - 0.79))], mainplane: [block(accent, x => 0.0075 - Math.abs(Math.abs(x) - 0.79), (_x, y) => y - 0.18)],
  }),
  'red-bull': ({ accent, extra }) => ({
    nose: [block(extra('#ffc400'), ahead(2.62)), block(accent, ahead(2.555), behind(2.62))],
    cover: [block(accent, above(HIP), below(HIP, 0.1), behind(-0.75, 0.5), ahead(-1.75, 0.6)), block(extra('#ffc400'), above(HIP, -0.01), below(HIP, 0.12), behind(-0.55, 0.5), ahead(-0.72, 0.5))],
    pod: [block(accent, ...line(SHOULDER, 0.02), ahead(-0.6))],
    endplate: [block(accent, (_x, y) => 0.5 - y)],
  }),
  mercedes: ({ secondary, accent }) => ({
    nose: [block(accent, ...line([[3.08, 0.265], [2.3, 0.34], [1.42, 0.42]], 0.02)), block(secondary, within(0.03), ahead(1.87), behind(2.165))],
    pod: [block(accent, ...line(SHOULDER, 0.026)), block(secondary, above(SHOULDER, 0.045), below(SHOULDER, 0.054))],
    cover: [block(accent, above(HIP, -0.05), below(HIP, 0.0), behind(-0.9, 1.2)), block(accent, behind(-1.86, 0.5))],
    flap: [block(accent, beyond(0.62))],
    endplate: [block(accent, (_x, y) => y - 0.66)],
  }),
  ferrari: ({ secondary, accent }) => ({
    nose: [block(secondary, below([[3.08, 0.262], [2.4, 0.28], [1.42, 0.3]]))],
    pod: [block(secondary, below([[0.7, 0.47], [0.2, 0.36], [-0.6, 0.27], [-1.2, 0.2], [-1.66, 0.12]]))],
    cover: [block(accent, above(HIP, 0.02), below(HIP, 0.034), behind(-0.55)), block(secondary, below(HIP, -0.05), behind(-1.2, 0.8))],
    endplate: [block(secondary, (_x, y) => 0.56 - y)],
  }),
  mclaren: ({ secondary, accent }) => ({
    nose: [block(secondary, below([[3.08, 0.27], [2.4, 0.315], [1.42, 0.37]])), block(accent, ...line([[3.08, 0.27], [2.4, 0.315], [1.42, 0.37]], 0.012))],
    pod: [block(secondary, behind(-0.15, -1.6)), block(accent, ahead(-0.15, -1.6), behind(-0.115, -1.6)), block(secondary, below([[0.7, 0.45], [0.2, 0.32], [-0.4, 0.24]]))],
    cover: [block(secondary, below(HIP, 0.0)), block(accent, ...line(HIP, 0.014))],
    fin: [block(secondary, behind(-1.62, 0.5))],
    endplate: [block(secondary, (_x, y) => 0.6 - y)],
  }),
  'aston-martin': ({ accent, secondary }) => ({
    nose: [block(accent, ...line([[3.08, 0.255], [2.3, 0.3], [1.42, 0.36]], 0.012))],
    pod: [block(accent, ...line(SHOULDER, 0.014), ahead(-0.5)), block(secondary, below([[0.7, 0.45], [0.2, 0.33], [-0.5, 0.24], [-1.66, 0.12]]))],
    cover: [block(secondary, behind(-1.72, 0.7))],
    flap: [block(accent, beyond(0.86))],
    endplate: [block(accent, (_x, y) => 0.44 - y)],
  }),
  alpine: ({ secondary, accent }) => ({
    nose: [block(accent, ahead(2.53, 0, -1.4)), block(secondary, below([[2.51, 0.285], [1.42, 0.36]]))],
    pod: [block(secondary, below(SHOULDER, -0.03)), block(accent, ...area('side', [[-1.7, 0.1], [-1.7, 0.7], [-0.75, 0.7], [-0.35, 0.1]]))],
    cover: [block(accent, behind(-1.35, 0.9))],
    fin: [block(accent, behind(-1.35, 0.9))],
  }),
  williams: ({ secondary, accent }) => ({
    nose: [block(secondary, ahead(2.165, 0, -2.2)), block(accent, ahead(2.13, 0, -2.2), behind(2.165, 0, -2.2))],
    pod: [block(secondary, below(SHOULDER)), block(accent, ...line(SHOULDER, 0.012))],
    cover: [block(secondary, behind(-1.3, 1.1)), block(accent, behind(-1.27, 1.1), ahead(-1.3, 1.1))],
    fin: [block(secondary, behind(-1.3, 1.1))],
  }),
  alphatauri: ({ secondary, accent }) => ({
    nose: [block(secondary, above([[3.08, 0.285], [2.3, 0.37], [1.42, 0.46]]))],
    pod: [block(secondary, above(SHOULDER, -0.02))],
    cover: [block(secondary, below(HIP, 0.02), behind(-0.4))],
    flap: [block(accent, beyond(0.8))],
    endplate: [block(accent, (_x, y) => 0.45 - y)],
  }),
  'alfa-romeo': ({ secondary }) => ({
    nose: [block(secondary, behind(1.936, 0, 2.4))],
    chassis: [block(secondary, (_x, y) => y - 0.5)],
    pod: [block(secondary, below([[0.7, 0.44], [0.2, 0.36], [-0.5, 0.3], [-1.66, 0.12]])), block(secondary, behind(-0.75, 1.1))],
    cover: [],
  }),
  haas: ({ secondary, accent }) => ({
    nose: [block(secondary, ahead(1.42), behind(1.993, 0, -2)), block(accent, ahead(1.993, 0, -2), behind(2.027, 0, -2))],
    pod: [block(secondary, above([[0.7, 0.42], [0.2, 0.34], [-0.5, 0.28], [-1.66, 0.2]]), ahead(-0.75, 1.1)), block(accent, behind(-0.75, 1.1), ahead(-0.82, 1.1))],
    cover: [block(accent, behind(-1.55, 0.8))],
    fin: [block(accent, behind(-1.55, 0.8))],
    endplate: [block(accent, (_x, y) => 0.6 - y)],
  }),
};

/** Layouts for every other team, by the livery's pattern. */
function patternLayout({ pattern }: Livery, { secondary, accent }: Palette): Layout {
  const split = (z0: number, lean: number): Layout => ({
    pod: [block(secondary, behind(z0, lean)), block(accent, ahead(z0, lean), behind(z0 + 0.03, lean))],
    cover: [block(secondary, behind(z0 - 0.4, lean)), block(accent, ahead(z0 - 0.4, lean), behind(z0 - 0.37, lean))],
    fin: [block(secondary, behind(z0 - 0.4, lean))],
  });
  switch (pattern) {
    case 'tail': return split(-0.45, -1);
    case 'blend': case 'fade': return split(-0.95, 1.1);
    case 'split': case 'chevron': return split(-0.1, 0.8);
    case 'stripe': return {
      nose: [block(secondary, within(0.05)), block(accent, beyond(0.05), within(0.058))],
      cover: [block(secondary, within(0.05), (_x, y) => y - 0.6)],
    };
    case 'sweep': return {
      pod: [block(secondary, above([[0.7, 0.66], [0, 0.5], [-0.8, 0.28], [-1.66, 0.1]])), block(accent, ...line([[0.7, 0.644], [0, 0.484], [-0.8, 0.264], [-1.66, 0.084]], 0.016))],
      cover: [block(secondary, below(HIP, 0.02), behind(-0.4))],
    };
    case 'duo': case 'flank': case 'arrow': case 'shard': case 'classic': case undefined: return {
      nose: [block(accent, ahead(2.76))],
      pod: [block(secondary, below(SHOULDER)), block(accent, ...line(SHOULDER, 0.016))],
      cover: [block(secondary, below(HIP, -0.03), behind(-0.4))],
    };
    default: return { pod: [block(accent, ...line(SHOULDER, 0.014))] };
  }
}

/** Teams that paint a ring on their wheel covers. */
const WHEEL_RINGS: Record<string, string> = { apxgp: '#c9a24b', ferrari: '#d8e02a', mclaren: '#ff8000', 'red-bull': '#d81f2e', mercedes: '#00a19b', alpine: '#ff87bc' };

export function livery(team: TeamDef) {
  const { primary, secondary, accent, parts, finish = 'gloss' } = team.livery;
  const roughness = { gloss: 0.06, satin: 0.22, matte: 0.33 }[finish];
  const tint = (hex = primary) => enamel(hex, roughness);
  const film = team.id === 'apxgp';
  const metal = (finish: Finish) => film && finish.color === tint(accent).color ? metallic(finish) : finish;
  const palette: Palette = { primary: tint(), secondary: tint(secondary), accent: metal(tint(accent)), extra: tint };
  const art = Object.hasOwn(LAYOUTS, team.id) ? LAYOUTS[team.id] : undefined;
  const layout = art ? art(palette) : patternLayout(team.livery, palette);
  return {
    design: designForTeam(team.id),
    primary: palette.primary, secondary: palette.secondary, accent: palette.accent,
    nose: metal(tint(parts?.nose)), engineCover: tint(parts?.engineCover), sidepods: tint(parts?.sidepods),
    lower: parts?.lower ? tint(parts.lower) : undefined,
    halo: parts?.halo ? tint(parts.halo) : film || team.id === 'mercedes' ? enamel(primary, 0.5) : tint(), frontWing: tint(parts?.frontWing), wingLower: carbon,
    rearWing: tint(parts?.rearWing), rearMain: carbon, rearFlap: tint(parts?.rearFlap ?? secondary), beam: carbon,
    airbox: team.id === 'red-bull' ? tint('#ffc400') : tint(parts?.engineCover), mirrors: tint(), wheels: { ...carbon, color: 0x101114, roughness: 0.46 } as Finish,
    // the shoulder of the wheel covers and the free edge of the sheets over the front tyres: colours of the team, where it has them there
    wheelRing: WHEEL_RINGS[team.id] ? enamel(WHEEL_RINGS[team.id], 0.25) : undefined, wheelLine: palette.accent,
    // race suits: APXGP's are silvery white
    suit: { color: Number.parseInt((film ? '#d5d8da' : primary).slice(1), 16), roughness: 0.85 } as Finish,
    number: film ? enamel('#f1ead8', 0.22) : undefined, straight: film,
    blocks: (surface: Surface): Block[] => layout[surface] ?? [],
  };
}
