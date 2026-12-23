/**
 * Which plants grow around a circuit, how each is built and what colour it has on race day. No DOM, no three.
 * shapes.ts builds the meshes, planting.ts decides where they stand, render/layers/forest.ts draws them.
 */
import { clamp, smoothstep } from '../../core/math';
import type { Biome } from '../../core/types';
import { siteOf } from '../daylight';

/** Pictures of public/supernova/foliage.webp from top to bottom, as tools/supernova/foliage.py stacks them. */
export const SPRAYS = { beech: 0, oak: 1, maple: 2, glossy: 3, sickle: 4, pinnate: 5, spruce: 6, pine: 7, cypress: 8, feather: 9, fan: 10, box: 11, fern: 12,
  roughBark: 13, platedBark: 14, smoothBark: 15, ringedBark: 16,
  beechClump: 17, oakClump: 18, mapleClump: 19, glossyClump: 20, sickleClump: 21, pinnateClump: 22, pineClump: 23, cypressClump: 24, boxClump: 25, leaves: 26 } as const;
export const SPRAY_COUNT = Object.keys(SPRAYS).length;
type Spray = keyof typeof SPRAYS;
export type Colour = readonly [number, number, number];

/** Branches that grow towards the light until they fill a crown. Lengths are shares of the height. */
export interface CrownForm {
  kind: 'crown';
  /** where the crown begins, its largest radius, and how far up the crown that is */
  base: number; radius: number; widest: number;
  /** how round the crown closes below and above its widest place: 1 pointed, .5 round, .2 flat */
  below: number; above: number;
  /** how far up the crown one trunk goes on before it divides */
  leader: number;
  /** groups that the leaves gather in, 0: spread evenly */
  clumps: number;
  /** the share of its leaves that hang between those groups: little in pines, more where one hardly sees through */
  filled: number;
  /** thickness of the trunk, and how much the branches hang or rise */
  trunk: number; rise: number;
  /** cards of leaves and the height of one (m), and how much they hang */
  cards: number; size: number; hang: number;
  /** how far a trunk leans or bends */
  lean?: number;
}
/** Whorls of boughs around a straight trunk. */
export interface FirForm { kind: 'fir'; base: number; radius: number; whorls: number; boughs: number; droop: number; trunk: number }
/** A bare stem with a head of fronds. */
export interface PalmForm { kind: 'palm'; fronds: number; length: number; arch: number; width: number; stem: number; bend: number; skirt: number }
/** Leaves from the ground up. */
export interface BushForm { kind: 'bush'; radius: number; cards: number; size: number; upright: number }

export interface Species {
  /** height the meshes are built at (m), and the tallest it gets here */
  height: number; tallest: number;
  form: CrownForm | FirForm | PalmForm | BushForm;
  leaf: Spray; bark: Spray;
  /** reflectance of leaves and bark, linear */
  green: Colour; wood: Colour;
  /** of light on a leaf, the share that comes through it */
  thin: number;
  /** loses its leaves: colours before they fall, and how far it has turned when the others have */
  autumn?: { colours: readonly [Colour, Colour]; share: number };
}

const crown = (form: Partial<CrownForm>): CrownForm => ({ kind: 'crown', base: .22, radius: .27, widest: .42, below: .5, above: .5, leader: .55, clumps: 0, filled: .45, trunk: .026, rise: .25, cards: 1070, size: 1.2, hang: 0, ...form });
const grey: Colour = [.11, .098, .082], brown: Colour = [.105, .078, .056], pale: Colour = [.24, .22, .185], russet: Colour = [.155, .09, .056];
const gold: Colour = [.21, .13, .018], copper: Colour = [.16, .066, .017], scarlet: Colour = [.2, .035, .012], lemon: Colour = [.24, .185, .03];

export const SPECIES = {
  beech: { height: 20, tallest: 34, form: crown({ base: .2, radius: .26, widest: .4, leader: .6, rise: .45, cards: 1170 }), leaf: 'beech', bark: 'smoothBark',
    green: [.042, .076, .021], wood: [.12, .13, .115], thin: .5, autumn: { colours: [gold, copper], share: .85 } },
  oak: { height: 18, tallest: 30, form: crown({ base: .2, radius: .33, widest: .45, below: .4, leader: .35, clumps: 26, trunk: .034, rise: .15, cards: 1170, size: 1.28 }), leaf: 'oak', bark: 'roughBark',
    green: [.044, .07, .021], wood: grey, thin: .4, autumn: { colours: [copper, [.13, .1, .025]], share: .6 } },
  maple: { height: 17, tallest: 28, form: crown({ base: .2, radius: .31, widest: .42, below: .45, leader: .45, clumps: 18, rise: .4, cards: 1020, size: 1.36 }), leaf: 'maple', bark: 'roughBark',
    green: [.046, .08, .022], wood: grey, thin: .55, autumn: { colours: [scarlet, gold], share: 1 } },
  plane: { height: 18, tallest: 30, form: crown({ base: .24, radius: .32, widest: .5, leader: .45, clumps: 20, trunk: .032, rise: .3, cards: 1020, size: 1.44 }), leaf: 'maple', bark: 'smoothBark',
    green: [.052, .086, .03], wood: pale, thin: .5, autumn: { colours: [gold, [.16, .12, .03]], share: .7 } },
  ash: { height: 17, tallest: 28, form: crown({ base: .22, radius: .29, widest: .5, below: .55, leader: .5, clumps: 16, rise: .5, cards: 910, size: 1.36 }), leaf: 'pinnate', bark: 'roughBark',
    green: [.05, .08, .024], wood: grey, thin: .5, autumn: { colours: [lemon, gold], share: .9 } },
  poplar: { height: 22, tallest: 34, form: crown({ base: .07, radius: .1, widest: .35, below: .4, above: .7, leader: .95, trunk: .022, rise: 1.6, cards: 1070, size: 1.12 }), leaf: 'beech', bark: 'roughBark',
    green: [.05, .084, .026], wood: grey, thin: .5, autumn: { colours: [lemon, gold], share: 1 } },
  spruce: { height: 24, tallest: 44, form: { kind: 'fir', base: .05, radius: .155, whorls: 38, boughs: 6, droop: .34, trunk: .02 }, leaf: 'spruce', bark: 'platedBark',
    green: [.021, .037, .018], wood: brown, thin: .12 },
  cedar: { height: 20, tallest: 32, form: { kind: 'fir', base: .16, radius: .165, whorls: 30, boughs: 6, droop: .12, trunk: .024 }, leaf: 'cypress', bark: 'platedBark',
    green: [.024, .046, .014], wood: russet, thin: .12 },
  pine: { height: 17, tallest: 28, form: crown({ base: .46, radius: .24, widest: .45, below: .5, above: .45, leader: .7, clumps: 17, filled: .12, trunk: .022, rise: .2, cards: 730, size: 1.16, lean: .5 }), leaf: 'pine', bark: 'platedBark',
    green: [.03, .054, .021], wood: russet, thin: .15 },
  stonePine: { height: 16, tallest: 24, form: crown({ base: .6, radius: .4, widest: .35, below: .3, above: .5, leader: 0, clumps: 24, filled: .12, trunk: .026, rise: .3, cards: 1020, size: 1.2, lean: .3 }), leaf: 'pine', bark: 'platedBark',
    green: [.032, .062, .019], wood: russet, thin: .15 },
  cypress: { height: 16, tallest: 26, form: crown({ base: .04, radius: .085, widest: .3, below: .3, above: .75, leader: 1, trunk: .018, rise: 3, cards: 810, size: 1.04 }), leaf: 'cypress', bark: 'roughBark',
    green: [.02, .04, .015], wood: grey, thin: .08 },
  gum: { height: 21, tallest: 40, form: crown({ base: .34, radius: .3, widest: .6, below: .8, above: .45, leader: .3, clumps: 13, filled: .12, trunk: .024, rise: .6, cards: 800, size: 1.28, hang: .8, lean: .6 }), leaf: 'sickle', bark: 'smoothBark',
    green: [.037, .068, .037], wood: pale, thin: .35 },
  rainTree: { height: 17, tallest: 26, form: crown({ base: .34, radius: .62, widest: .4, below: .35, above: .5, leader: 0, clumps: 34, trunk: .042, rise: .1, cards: 1520, size: 1.36 }), leaf: 'pinnate', bark: 'roughBark',
    green: [.044, .078, .024], wood: grey, thin: .45 },
  tropical: { height: 18, tallest: 34, form: crown({ base: .24, radius: .32, widest: .5, below: .5, above: .45, leader: .4, clumps: 20, trunk: .028, rise: .3, cards: 1070, size: 1.36 }), leaf: 'glossy', bark: 'smoothBark',
    green: [.035, .065, .021], wood: grey, thin: .3 },
  acacia: { height: 8, tallest: 13, form: crown({ base: .26, radius: .52, widest: .5, below: .4, above: .4, leader: 0, clumps: 17, filled: .12, trunk: .032, rise: .2, cards: 520, size: 0.92 }), leaf: 'pinnate', bark: 'roughBark',
    green: [.062, .08, .034], wood: brown, thin: .35 },
  datePalm: { height: 11, tallest: 19, form: { kind: 'palm', fronds: 46, length: 4, arch: 1, width: .3, stem: .024, bend: .02, skirt: .25 }, leaf: 'feather', bark: 'ringedBark',
    green: [.05, .073, .034], wood: brown, thin: .25 },
  oilPalm: { height: 11, tallest: 16, form: { kind: 'palm', fronds: 40, length: 5.2, arch: 1.15, width: .34, stem: .028, bend: .02, skirt: .1 }, leaf: 'feather', bark: 'ringedBark',
    green: [.036, .075, .018], wood: brown, thin: .3 },
  royalPalm: { height: 15, tallest: 26, form: { kind: 'palm', fronds: 22, length: 3.9, arch: 1, width: .36, stem: .014, bend: .07, skirt: 0 }, leaf: 'feather', bark: 'ringedBark',
    green: [.043, .083, .022], wood: [.17, .155, .13], thin: .35 },
  fanPalm: { height: 16, tallest: 27, form: { kind: 'palm', fronds: 34, length: 1.9, arch: .45, width: 1, stem: .013, bend: .04, skirt: .5 }, leaf: 'fan', bark: 'ringedBark',
    green: [.046, .075, .025], wood: brown, thin: .3 },
  bush: { height: 2.4, tallest: 4.5, form: { kind: 'bush', radius: .56, cards: 105, size: .95, upright: .35 }, leaf: 'beech', bark: 'roughBark',
    green: [.043, .076, .022], wood: brown, thin: .4, autumn: { colours: [copper, gold], share: .6 } },
  hedge: { height: 2.2, tallest: 4, form: { kind: 'bush', radius: .6, cards: 115, size: .85, upright: .5 }, leaf: 'box', bark: 'roughBark',
    green: [.033, .06, .017], wood: brown, thin: .3 },
  scrub: { height: 1.7, tallest: 4, form: { kind: 'bush', radius: .62, cards: 85, size: .7, upright: .45 }, leaf: 'pinnate', bark: 'roughBark',
    green: [.07, .083, .044], wood: brown, thin: .3 },
  fern: { height: 1, tallest: 1.6, form: { kind: 'bush', radius: .75, cards: 26, size: .8, upright: .5 }, leaf: 'fern', bark: 'roughBark',
    green: [.05, .09, .022], wood: brown, thin: .5, autumn: { colours: [copper, gold], share: .8 } },
} as const satisfies Record<string, Species>;
export type SpeciesName = keyof typeof SPECIES;
export const speciesOf = (name: SpeciesName): Species => SPECIES[name];

export interface Flora {
  /** What the woods consist of, and the trees that stand alone, in streets and in gardens. */
  wood: readonly (readonly [SpeciesName, share: number])[];
  town: readonly (readonly [SpeciesName, share: number])[];
  /** Below three metres, and on the ground of the woods. */
  low: SpeciesName; floor?: SpeciesName;
  /** Metres that a stand of one species is across: plantations are large, a mixed wood changes from tree to tree. */
  stands: number;
  /** The share of open ground that thickets of `low` cover, in dunes and on moors: the canopy map does not see what is so low. */
  heath?: number;
}
const same = (trees: Flora['wood'], low: SpeciesName, floor?: SpeciesName, stands = 60): Flora => ({ wood: trees, town: trees, low, floor, stands });
const gulf: Flora = same([['datePalm', .75], ['acacia', .25]], 'scrub', undefined, 25);
const ardennes: Flora = { wood: [['spruce', .54], ['beech', .3], ['oak', .16]], town: [['beech', .4], ['oak', .4], ['spruce', .2]], low: 'bush', floor: 'fern', stands: 260 };

const FLORA: Record<string, Flora> = {
  spa: ardennes, nurburgring: ardennes,
  spielberg: { wood: [['spruce', .88], ['beech', .12]], town: [['maple', .45], ['spruce', .35], ['beech', .2]], low: 'bush', floor: 'fern', stands: 220 },
  hockenheim: { wood: [['pine', .62], ['beech', .22], ['oak', .16]], town: [['maple', .5], ['oak', .5]], low: 'bush', floor: 'fern', stands: 200 },
  silverstone: { wood: [['oak', .5], ['ash', .27], ['beech', .23]], town: [['oak', .6], ['ash', .4]], low: 'hedge', floor: 'fern', stands: 45 },
  monza: { wood: [['oak', .48], ['beech', .3], ['ash', .14], ['stonePine', .08]], town: [['plane', .4], ['poplar', .25], ['stonePine', .2], ['cypress', .15]], low: 'bush', floor: 'fern', stands: 40 },
  imola: { wood: [['oak', .5], ['stonePine', .25], ['poplar', .15], ['cypress', .1]], town: [['stonePine', .4], ['cypress', .25], ['plane', .2], ['poplar', .15]], low: 'hedge', floor: 'fern', stands: 40 },
  mugello: { wood: [['oak', .7], ['stonePine', .2], ['cypress', .1]], town: [['cypress', .45], ['stonePine', .35], ['oak', .2]], low: 'bush', floor: 'fern', stands: 60 },
  suzuka: { wood: [['pine', .42], ['tropical', .33], ['cedar', .25]], town: [['pine', .5], ['tropical', .3], ['maple', .2]], low: 'hedge', floor: 'fern', stands: 80 },
  zandvoort: { wood: [['pine', .68], ['oak', .32]], town: [['pine', .35], ['maple', .35], ['oak', .3]], low: 'scrub', floor: 'bush', stands: 130, heath: .62 },
  montreal: { wood: [['maple', .56], ['ash', .24], ['oak', .2]], town: [['maple', .6], ['ash', .4]], low: 'bush', floor: 'fern', stands: 30 },
  melbourne: { wood: [['gum', .7], ['plane', .3]], town: [['plane', .45], ['gum', .4], ['datePalm', .15]], low: 'hedge', stands: 35 },
  singapore: { wood: [['rainTree', .5], ['tropical', .36], ['royalPalm', .14]], town: [['rainTree', .52], ['tropical', .26], ['royalPalm', .22]], low: 'hedge', floor: 'fern', stands: 25 },
  sepang: { wood: [['oilPalm', .7], ['tropical', .3]], town: [['royalPalm', .4], ['rainTree', .6]], low: 'hedge', floor: 'fern', stands: 400 },
  bahrain: gulf, jeddah: gulf, lusail: gulf, 'yas-marina': gulf,
  'las-vegas': same([['fanPalm', .4], ['acacia', .4], ['pine', .2]], 'scrub', undefined, 20),
  miami: same([['royalPalm', .4], ['tropical', .38], ['fanPalm', .22]], 'hedge', 'fern', 20),
  'mexico-city': same([['ash', .58], ['gum', .2], ['cypress', .1], ['acacia', .12]], 'hedge', undefined, 25),
  interlagos: { wood: [['tropical', .62], ['gum', .38]], town: [['tropical', .45], ['rainTree', .3], ['royalPalm', .25]], low: 'hedge', floor: 'fern', stands: 120 },
  jacarepagua: same([['tropical', .72], ['royalPalm', .28]], 'hedge', 'fern', 40),
  cota: same([['oak', .62], ['cypress', .08], ['ash', .3]], 'scrub', 'bush', 35),
  barcelona: { wood: [['pine', .66], ['oak', .34]], town: [['plane', .5], ['stonePine', .3], ['cypress', .2]], low: 'scrub', floor: 'bush', stands: 90 },
  'paul-ricard': { wood: [['pine', .8], ['oak', .2]], town: [['stonePine', .5], ['cypress', .3], ['plane', .2]], low: 'scrub', floor: 'bush', stands: 120 },
  monaco: { wood: [['pine', .5], ['oak', .3], ['cypress', .2]], town: [['stonePine', .4], ['datePalm', .25], ['cypress', .15], ['tropical', .2]], low: 'hedge', floor: 'bush', stands: 40 },
  madrid: { wood: [['stonePine', .7], ['oak', .3]], town: [['plane', .5], ['stonePine', .35], ['cypress', .15]], low: 'scrub', stands: 60 },
  hungaroring: { wood: [['oak', .55], ['ash', .3], ['beech', .15]], town: [['maple', .4], ['ash', .35], ['poplar', .25]], low: 'bush', floor: 'fern', stands: 60 },
  baku: same([['pine', .4], ['plane', .35], ['cypress', .25]], 'scrub', undefined, 25),
  istanbul: { wood: [['oak', .6], ['pine', .4]], town: [['plane', .5], ['pine', .3], ['cypress', .2]], low: 'bush', floor: 'fern', stands: 110 },
  portimao: { wood: [['pine', .45], ['gum', .35], ['oak', .2]], town: [['stonePine', .6], ['fanPalm', .4]], low: 'scrub', floor: 'bush', stands: 100 },
  estoril: { wood: [['pine', .5], ['gum', .35], ['oak', .15]], town: [['stonePine', .6], ['plane', .4]], low: 'scrub', floor: 'bush', stands: 90 },
  sochi: { wood: [['beech', .6], ['oak', .4]], town: [['cypress', .35], ['plane', .4], ['datePalm', .25]], low: 'hedge', floor: 'fern', stands: 60 },
  shanghai: same([['tropical', .45], ['poplar', .3], ['plane', .25]], 'hedge', undefined, 35),
  'magny-cours': same([['oak', .65], ['ash', .25], ['poplar', .1]], 'hedge', 'fern', 50),
  indianapolis: same([['maple', .5], ['oak', .3], ['ash', .2]], 'bush', 'fern', 30),
  'buenos-aires': same([['plane', .4], ['gum', .35], ['poplar', .25]], 'hedge', undefined, 40),
  kyalami: same([['gum', .4], ['acacia', .4], ['pine', .2]], 'scrub', undefined, 50),
  'watkins-glen': { wood: [['maple', .55], ['oak', .25], ['spruce', .2]], town: [['maple', .7], ['spruce', .3]], low: 'bush', floor: 'fern', stands: 45 },
};
const ELSEWHERE: Record<Biome, Flora> = {
  temperate: { wood: [['oak', .4], ['beech', .35], ['spruce', .25]], town: [['maple', .6], ['oak', .4]], low: 'bush', floor: 'fern', stands: 90 },
  autumn: { wood: [['maple', .6], ['cedar', .25], ['oak', .15]], town: [['maple', .8], ['pine', .2]], low: 'bush', floor: 'fern', stands: 60 },
  tropical: FLORA.interlagos, coastal: FLORA.portimao, desert: gulf, city: FLORA.imola,
};
export const floraOf = (circuit: string, biome: Biome): Flora => FLORA[circuit] ?? ELSEWHERE[biome];

/** Every plant of a circuit, the trees first. Two builds of each tree stand next to one another in the woods. */
export function plantsOf({ wood, town, low, floor }: Flora): SpeciesName[] {
  return [...new Set([...[...wood, ...town].map(([name]) => name), low, ...(floor ? [floor] : [])])];
}

export interface Season {
  /** share of the leaves that have turned, 0..1, for a tree that turns with the average */
  turned: number;
  /** how young the leaves are: 1 in the weeks after they have opened */
  fresh: number;
}
/** What the leaves look like on the day of the race: months count from the solstice of the hemisphere. */
export function seasonOf(circuit: string, biome: Biome): Season {
  const [latitude, , , , , , month, date] = siteOf(circuit), north = Math.abs(latitude);
  if (biome === 'autumn' && !FLORA[circuit]) return { turned: .75, fresh: 0 };
  const day = ((Date.UTC(2023, month - 1, date) - Date.UTC(2023, 0, 1)) / 864e5 + (latitude < 0 ? 182 : 0)) % 365;
  // Leaves turn earlier the farther from the equator, and hardly at all near it. The trees are bare long after the last race.
  const turned = smoothstep(0, 1, (day - 252 - (48 - north) * 1.5) / 46) * smoothstep(26, 34, north);
  return { turned: day < 320 ? clamp(turned, 0, 1) : 0, fresh: smoothstep(75, 100, day) * (1 - smoothstep(125, 185, day)) * smoothstep(25, 35, north) };
}
