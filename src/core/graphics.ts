/**
 * Graphics settings: one of five presets, and what the player sets apart from it, item by item. Each renderer brings one
 * table (WEBGPU_GRAPHICS in supernova/render/quality.ts, WEBGL_GRAPHICS in render/core/quality.ts): the levels of each item,
 * what a level buys, and the level that each preset takes. A new feature is one more item, or one more knob of an item.
 * The settings panel shows what the table says. No DOM and no renderer here.
 */
import type { GraphicsItemId, QualityLevel, QualityPreset, Settings } from './types';

/** From the cheapest up. */
export const PRESETS: readonly QualityPreset[] = ['low', 'medium', 'high', 'ultra', 'extreme'];

/** The WebGL edition has no dearer tier than ultra. */
export const webglLevel = (preset: QualityPreset): QualityLevel => (preset === 'extreme' ? 'ultra' : preset);

export type GraphicsGroup = 'image' | 'light' | 'scene' | 'effects';
/** GPU time between the cheapest and the dearest level in the view where that is most, see docs/FEATURES.md: below .3 ms, below 2 ms, more. */
export type CostClass = 'light' | 'medium' | 'heavy';

export interface GraphicsItem<Knobs = object> {
  readonly group: GraphicsGroup;
  readonly label: string;
  /** one short line on what it changes */
  readonly note: string;
  /** measured; absent where nobody has */
  readonly cost?: CostClass;
  /** the level of each preset, in the order of PRESETS */
  readonly presets: readonly [string, string, string, string, string];
  /** from the cheapest up. Levels that end in % are shown as a slider */
  readonly levels: Readonly<Record<string, Knobs>>;
}
export type GraphicsTable<Tier = object> = { readonly [I in GraphicsItemId]?: GraphicsItem<Partial<Tier>> };

const LEVEL_LABEL: Readonly<Record<string, string>> = {
  off: '關閉', on: '開啟', low: '低', medium: '中', high: '高', ultra: '極高', extreme: '極致', heat: '只有熱浪', full: '完整', screen: '跟隨螢幕',
};
/** Name of a level on the panel: 1080p, 75% and the like speak for themselves. */
export const levelLabel = (level: string): string => LEVEL_LABEL[level] ?? level;

/** The nearest of the levels that percentLevels() makes in steps of 5. */
export const percentLevel = (share: number): string => `${Math.round(share * 20) * 5}%`;

/** The levels 50%, 55% ... of an item whose knob is a share of 1. */
export function percentLevels<Knobs>(from: number, step: number, knobs: (share: number) => Knobs): Record<string, Knobs> {
  const levels: Record<string, Knobs> = {};
  for (let percent = from; percent <= 100; percent += step) levels[`${percent}%`] = knobs(percent / 100);
  return levels;
}

type Choice = Pick<Settings, 'quality' | 'graphics'>;

export const itemsOf = (table: GraphicsTable): GraphicsItemId[] => Object.keys(table) as GraphicsItemId[];
function itemOf(table: GraphicsTable, id: GraphicsItemId): GraphicsItem {
  const item = table[id];
  if (!item) throw Error(`No graphics item ${id}`);
  return item;
}
export const presetLevel = (table: GraphicsTable, id: GraphicsItemId, preset: QualityPreset): string =>
  itemOf(table, id).presets[PRESETS.indexOf(preset)] ?? itemOf(table, id).presets[2];

/** Did the player set this item himself? A level that this renderer does not have does not count. */
export function isOverridden(table: GraphicsTable, id: GraphicsItemId, { graphics }: Pick<Settings, 'graphics'>): boolean {
  const own = graphics[id];
  return own !== undefined && Object.hasOwn(itemOf(table, id).levels, own);
}
export const overridesOf = (table: GraphicsTable, settings: Pick<Settings, 'graphics'>): GraphicsItemId[] =>
  itemsOf(table).filter((id) => isOverridden(table, id, settings));

/** The level in use: the player's own, else the preset's. */
export const levelOf = (table: GraphicsTable, id: GraphicsItemId, settings: Choice): string =>
  isOverridden(table, id, settings) ? (settings.graphics[id] as string) : presetLevel(table, id, settings.quality);

/** `graphics` with one item set. The preset's own level is no override: the item follows the preset again. */
export function withLevel(table: GraphicsTable, { quality, graphics }: Choice, id: GraphicsItemId, level: string): Settings['graphics'] {
  const next = { ...graphics };
  if (level === presetLevel(table, id, quality)) delete next[id];
  else next[id] = level;
  return next;
}

/** `graphics` with these items, or all of the table, back at the preset. What only another renderer shows stays. */
export function restored(table: GraphicsTable, graphics: Settings['graphics'], ids: readonly GraphicsItemId[] = itemsOf(table)): Settings['graphics'] {
  const next = { ...graphics };
  for (const id of ids) delete next[id];
  return next;
}

/** The knobs that every level of some item of a table sets. */
type KnobKeys<T> = { [I in keyof T]: T[I] extends { levels: infer L } ? keyof L[keyof L] : never }[keyof T];
/** What a table makes of `Tier`: with a knob that no item sets, or that one level forgets, it is not a whole Tier, and the caller does not compile. */
export type Made<Tier, T> = Pick<Tier, Extract<keyof Tier, KnobKeys<T>>>;

/** What the settings buy: the knobs of every item at its level. */
export function knobsOf<Tier>(table: GraphicsTable<Tier>, settings: Choice): Tier {
  return Object.assign({}, ...itemsOf(table).map((id) => itemOf(table, id).levels[levelOf(table, id, settings)])) as Tier;
}

/**
 * The overrides in a saved record. Before there were items, settings had a few switches of their own: what the player had
 * moved away from its default becomes an override.
 */
export function readGraphics(record: Record<string, unknown>): Settings['graphics'] {
  const graphics: Settings['graphics'] = {};
  const saved = record.graphics;
  if (typeof saved === 'object' && saved !== null) {
    for (const id of GRAPHICS_ITEMS) {
      const level = (saved as Record<string, unknown>)[id];
      if (typeof level === 'string' && level.length <= 16) graphics[id] = level;
    }
    return graphics;
  }
  const { shadows, antialias, resolutionScale, speedBlur } = record;
  const within = (share: number, least: number): string => percentLevel(Math.min(1, Math.max(least, share)));
  if (shadows === false) graphics.sunShadows = graphics.lampShadows = 'off';
  if (antialias === false) graphics.antialias = 'off';
  if (typeof resolutionScale === 'number' && resolutionScale < 1) graphics.scale = within(resolutionScale, 0.5);
  // `false`: the on / off switch before the strength
  const blur = speedBlur === false ? 0 : speedBlur;
  if (typeof blur === 'number' && Number.isFinite(blur) && blur !== 0.5) graphics.motionBlur = within(blur, 0);
  return graphics;
}

/** Every item that a renderer may have, in the order of the panel. */
export const GRAPHICS_ITEMS: readonly GraphicsItemId[] = [
  'resolution', 'scale', 'frameRate', 'antialias', 'bloom', 'sharpen', 'motionBlur', 'blur', 'lens',
  'sunShadows', 'lampShadows', 'occlusion', 'reflections', 'sky',
  'materials', 'land', 'trees', 'grass', 'people',
  'smoke', 'rain', 'marks', 'debris',
];