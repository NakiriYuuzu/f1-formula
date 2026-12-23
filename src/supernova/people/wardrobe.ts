/** What a person wears and how it is coloured, from the outfit, the colours of the team and the seed. */
import { Color } from 'three';
import type { PartName } from './format';
import type { Style } from './crowd';
import type { Kit, Outfit } from './person';

/** Where wgsl/people.wgsl finds each colour. */
export const COLOURS = ['suit', 'second', 'trim', 'shell', 'skin', 'hair'] as const;
export interface Look {
  readonly parts: readonly PartName[];
  /** COLOURS, four numbers each: linear colour; the fourths are build, pattern, seed, visor, sort of outfit, and which cell of letters.ts is sewn on, from 1 (0 is none) */
  readonly colours: Float32Array;
}
/** The outfits as the shader numbers them: which pattern goes over the cloth. */
const SORT: Record<Outfit | 'driver', number> = { crew: 0, driver: 1, marshal: 2, engineer: 3, fan: 4 };

/** Numbers 0..1 that belong to a seed. */
export function dice(seed: number) {
  let state = Math.floor(seed * 4294967291) >>> 0 || 1;
  return () => { state = state + 0x6d2b79f5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
const pick = <T>(list: readonly T[], x: number) => list[Math.min(list.length - 1, Math.floor(x * list.length))];
/** Six tones of skin from light to dark, through "light skin" and "dark skin" of the ColorChecker chart (#c29682, #735244); the others and the hair are estimates (sRGB). */
const SKIN = ['#cfa593', '#c29682', '#b08166', '#94684c', '#735244', '#4a3228'], HAIR = ['#1b1613', '#241a14', '#3a281c', '#553a26', '#7d5a38', '#b08a58', '#8b8782', '#5b2f1c'];
/**
 * Tops of a crowd and their shares (sRGB). Measured in the crowds of three photographs, Monza 2011 and Buenos Aires 2023 (.audit/film/refs/people-crowd-*): colours are the medians
 * of what was found, scaled so that the whitest shirt reflects .72. Counted as shares of pixels without skin. Half of the black at Monza is taken for hair and shadow, which is an estimate.
 */
export const CLOTHES: readonly (readonly [colour: string, share: number])[] = [
  ['#1d1c1e', .33], ['#141f33', .05], ['#303034', .1], ['#4a484b', .08], ['#b2171a', .08], ['#8f2322', .06], ['#593030', .03], ['#c7c6c7', .05], ['#dbdcdc', .04], ['#868484', .05], ['#676e70', .03],
  ['#586785', .025], ['#33404f', .02], ['#593f35', .02], ['#653a51', .015], ['#887842', .01], ['#385b3f', .01],
];
const TROUSERS = ['#23262c', '#2c3a52', '#3f5270', '#6b7f99', '#7b6f5c', '#a39a86', '#1b1c1f', '#4a4d50'], 
  /* most are clear film; estimates */ PONCHOS = ['#d8dee2', '#d8dee2', '#cfd6da', '#c4cdd2', '#cfd6da', '#a83a32', '#2c4f86', '#c9b23c', '#1e2126', '#33383f'];
/** Plain colours of the flags that people wave besides that of their team. */
const FLAGS = ['#d2d2ce', '#1f4fa3', '#1d7a3c', '#d9b41f', '#b2141c', '#d8641a'];
function cloth(x: number) { for (const [colour, share] of CLOTHES) { if ((x -= share) < 0) return colour; } return CLOTHES[0][0]; }

/** Everything about a look but the pose. `wet`: dressed for rain. */
export function dress(outfit: Outfit | 'driver', seed: number, kit?: Kit, wear: { wet?: 'poncho' | 'umbrella'; lady?: boolean; holds?: 'phone' | 'flag'; style?: Style } = {}): Look {
  const roll = dice(seed), colours = new Float32Array(COLOURS.length * 4), parts: PartName[] = [];
  const set = (name: (typeof COLOURS)[number], colour: Color, fourth = 0) => { const o = COLOURS.indexOf(name) * 4; colours[o] = colour.r; colours[o + 1] = colour.g; colours[o + 2] = colour.b; colours[o + 3] = fourth; };
  const tone = roll(), shade = roll(), build = roll(), pattern = roll(), cap = roll(), bag = roll(), top = roll(), under = roll(), extra = roll(), jacket = roll(), hair = roll(), woman = roll();
  // Bodies are slim, average or heavy: most in between.
  const heavy = Math.max(-.2, Math.min(1, -.12 + build * build * (outfit === 'fan' ? 1.15 : .6)));
  // Between two tones, so that no two are the same.
  const at = tone ** 1.35 * (SKIN.length - 1.001), skin = new Color(SKIN[Math.floor(at)]).lerp(new Color(SKIN[Math.floor(at) + 1]), at % 1);
  const hairs = new Color(pick(HAIR.slice(0, tone > .7 ? 3 : HAIR.length), hair)).multiplyScalar(.8 + .5 * shade);
  set('skin', skin, SORT[outfit]); set('hair', hairs);
  const jitter = (hex: string, x: number) => new Color(hex).multiplyScalar(.82 + .3 * x);
  if (outfit === 'crew' || outfit === 'driver') {
    const { suit, second, trim, helmet } = kit ?? { suit: new Color('#30343c'), second: new Color('#15171b'), trim: new Color('#c8ccd2'), helmet: new Color('#d8dade') };
    // Washed more or less often.
    set('suit', suit.clone().multiplyScalar(.93 + .14 * shade), heavy); set('second', second, pattern); set('trim', trim, seed); set('shell', helmet, roll());
    parts.push(...(outfit === 'crew' ? ['overalls', 'gloves', 'helmet'] as const : ['racer', 'gauntlets', 'yoke'] as const));
  } else if (outfit === 'marshal') {
    const orange = kit?.suit ?? new Color(.95, .115, .012);
    set('suit', orange.clone().multiplyScalar(.85 + .2 * shade), heavy); set('second', orange.clone().multiplyScalar(.8), pattern); set('trim', new Color(.42, .43, .44), seed); set('shell', cap < .5 ? orange : new Color('#20242a'), roll());
    parts.push('overalls', 'gloves', 'head', 'cap', 'headset');
  } else if (outfit === 'engineer') {
    const { suit, second, trim } = kit ?? { suit: new Color('#e4e4e2'), second: new Color('#22262e'), trim: new Color('#c8ccd2') }, lady = wear.lady ?? woman < .25;
    set('suit', suit, heavy); set('second', new Color('#1b1d22').lerp(second, .12), .3 + .1 * pattern); set('trim', trim, seed); set('shell', suit, roll());
    parts.push(...(lady ? ['lady', 'ladyHead', extra < .5 ? 'hairTail' : 'hairBob'] as const : ['tee', 'head', extra < .55 ? 'hairShort' : 'hairCrop'] as const), 'headset');
  } else {
    const { colour, share, coats } = wear.style ?? { colour: CLOTHES[0][0], share: 0, coats: .34 }, lady = wear.lady ?? woman < .38, coat = !lady && wear.wet !== 'poncho' && jacket < (wear.wet ? .7 : coats), warm = coats > .5 || !!wear.wet;
    // Supporters wear their colour, most as a shirt, others as a cap or a scarf.
    const chance = roll(), loyal = chance < share, theirs = jitter(colour, .4 + .6 * roll());
    set('suit', wear.wet === 'poncho' ? jitter(pick(PONCHOS, top), shade) : loyal ? theirs : jitter(cloth(top), shade), heavy); set('second', jitter(pick(TROUSERS, under), roll()), pattern);
    set('trim', chance < (wear.holds === 'flag' ? .55 : share * 2) ? theirs : jitter(wear.holds === 'flag' ? pick(FLAGS, extra) : cloth(extra), roll()), seed); set('shell', chance > .3 && chance < .3 + share * 1.5 ? theirs : jitter(cloth(roll()), roll()), roll());
    parts.push(...(lady ? ['lady', 'ladyHead'] as const : [coat ? 'jacket' : 'tee', 'head'] as const));
    const capped = cap < (lady ? .28 : .46);
    if (capped) parts.push('cap');
    parts.push(lady ? (extra < .45 || capped ? 'hairTail' : 'hairBob') : capped || extra < .4 ? 'hairCrop' : 'hairShort');
    if (wear.wet === 'poncho') parts.push('poncho');
    if (wear.wet === 'umbrella') parts.push('umbrella');
    if (!wear.wet && bag < .18) parts.push('bag');
    if (wear.wet !== 'poncho' && roll() < (warm ? .45 : share * .3)) parts.push('scarf');
    if (wear.holds) parts.push(wear.holds);
  }
  return { parts, colours };
}
