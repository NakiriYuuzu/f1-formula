/**
 * Graphics settings: the two item tables (WebGPU and WebGL), the player's overrides over a preset, what older saves
 * become, and automatic quality leaving both alone.
 */
import { describe, expect, test } from 'bun:test';
import { DEFAULT_SETTINGS } from '../src/core/defaults';
import {
  GRAPHICS_ITEMS, PRESETS, isOverridden, itemsOf, levelLabel, levelOf, overridesOf, percentLevel, presetLevel, restored, webglLevel, withLevel,
  type GraphicsTable,
} from '../src/core/graphics';
import type { Settings } from '../src/core/types';
import { cloneSettings, defaultSettings, sanitizeSettings } from '../src/meta/save';
import { guessQuality, lowerQuality, parseAutoRecord, QUALITY_ORDER } from '../src/render/core/autoQuality';
import { qualityProfile, shadowSizeFor, WEBGL_GRAPHICS, webglKnobs } from '../src/render/core/quality';
import { LIVE, renderTier, WEBGPU_GRAPHICS } from '../src/supernova/render/quality';

const TABLES: [string, GraphicsTable][] = [['WebGPU', WEBGPU_GRAPHICS], ['WebGL', WEBGL_GRAPHICS]];
/** More of these is not dearer: the floor of dynamic resolution, and the boxes of the shadow maps. */
const FREE = ['minScale', 'shadowReach'];

describe.each(TABLES)('the %s table', (_, table) => {
  const items = itemsOf(table).map((id) => ({ id, item: table[id]! }));

  test('is in the order of the panel, group by group', () => {
    expect(itemsOf(table)).toEqual(GRAPHICS_ITEMS.filter((id) => table[id]));
    const groups = items.map(({ item }) => item.group);
    expect(groups.filter((group, i) => group !== groups[i - 1])).toEqual([...new Set(groups)]);
  });

  test('every item has a level for each of the five presets, and a name and a line of text for the panel', () => {
    expect(PRESETS).toHaveLength(5);
    for (const { id, item } of items) {
      expect([id, item.presets.length]).toEqual([id, 5]);
      for (const level of item.presets) expect([id, Object.keys(item.levels)]).toEqual([id, expect.arrayContaining([level])]);
      expect(Object.keys(item.levels).length).toBeGreaterThan(1);
      expect(item.label).not.toBe('');
      expect(item.note.length).toBeLessThan(40);
      for (const level of Object.keys(item.levels)) expect(levelLabel(level)).toMatch(/[\u4e00-\u9fff]|\d/);
    }
  });

  test('levels go from the cheapest up, and a dearer preset never takes a cheaper level', () => {
    for (const { id, item } of items) {
      const levels = Object.keys(item.levels), knobs = Object.values(item.levels) as Record<string, unknown>[];
      const places = item.presets.map((level) => levels.indexOf(level));
      expect([id, places]).toEqual([id, places.toSorted((a, b) => a - b)]);
      for (const knob of Object.keys(knobs[0]!)) {
        const values = knobs.map((k) => k[knob]);
        expect([id, knob, values.includes(undefined)]).toEqual([id, knob, false]);
        if (FREE.includes(knob)) continue;
        // a knob may be a list of numbers: none of them may fall
        const parts = values.map((value) => [value].flat().map(Number));
        for (const i of parts[0]!.keys()) {
          const numbers = parts.map((part) => part[i]!);
          expect([id, knob, numbers.some(Number.isNaN)]).toEqual([id, knob, false]);
          expect([id, knob, numbers]).toEqual([id, knob, numbers.toSorted((a, b) => a - b)]);
        }
      }
    }
  });

  test('no two items set the same knob', () => {
    const knobs = items.flatMap(({ item }) => Object.keys(Object.values(item.levels)[0] as object));
    expect(knobs).toEqual([...new Set(knobs)]);
  });
});

test('the WebGPU table has a measured cost for every item; WebGL has none to show', () => {
  for (const id of itemsOf(WEBGPU_GRAPHICS)) expect([id, WEBGPU_GRAPHICS[id as keyof typeof WEBGPU_GRAPHICS].cost]).toEqual([id, expect.stringMatching(/^(light|medium|heavy)$/)]);
  for (const id of itemsOf(WEBGL_GRAPHICS)) expect((WEBGL_GRAPHICS as GraphicsTable)[id]!.cost).toBeUndefined();
});

test('knobs that are read in every frame exist', () => {
  const tier = renderTier(DEFAULT_SETTINGS);
  for (const knob of LIVE) expect(tier).toHaveProperty(knob);
});

describe('overrides', () => {
  const settings = (quality: Settings['quality'], graphics: Settings['graphics'] = {}): Settings => ({ ...defaultSettings(), quality, graphics });

  test('an item follows the preset until the player sets it, and again after its own level is chosen', () => {
    const s = settings('high');
    expect(levelOf(WEBGPU_GRAPHICS, 'occlusion', s)).toBe(presetLevel(WEBGPU_GRAPHICS, 'occlusion', 'high'));
    s.graphics = withLevel(WEBGPU_GRAPHICS, s, 'occlusion', 'off');
    expect(s.graphics).toEqual({ occlusion: 'off' });
    expect(renderTier(s)).toEqual({ ...renderTier(settings('high')), occlusionSlices: 0 });
    // the preset moves, the choice stays
    expect(renderTier({ ...s, quality: 'low' }).occlusionSlices).toBe(0);
    expect(renderTier({ ...s, quality: 'ultra' })).toEqual({ ...renderTier(settings('ultra')), occlusionSlices: 0 });
    s.graphics = withLevel(WEBGPU_GRAPHICS, s, 'occlusion', presetLevel(WEBGPU_GRAPHICS, 'occlusion', 'high'));
    expect(s.graphics).toEqual({});
  });

  test('one item or all of a table go back; what only the other renderer shows is kept', () => {
    const s = settings('medium', { scale: '75%', rain: 'off?', motionBlur: '20%', sunShadows: 'off', blur: 'high' });
    expect(overridesOf(WEBGPU_GRAPHICS, s)).toEqual(['scale', 'motionBlur', 'blur', 'sunShadows']);
    expect(overridesOf(WEBGL_GRAPHICS, s)).toEqual(['scale', 'motionBlur', 'sunShadows']);
    expect(restored(WEBGPU_GRAPHICS, s.graphics, ['scale'])).toEqual({ rain: 'off?', motionBlur: '20%', sunShadows: 'off', blur: 'high' });
    expect(restored(WEBGL_GRAPHICS, s.graphics)).toEqual({ rain: 'off?', blur: 'high' });
    expect(restored(WEBGPU_GRAPHICS, s.graphics)).toEqual({});
  });

  test('a level this renderer does not know falls back to the preset', () => {
    const s = settings('high', { frameRate: '120 FPS', sunShadows: 'extreme' });
    expect(isOverridden(WEBGL_GRAPHICS, 'frameRate', s)).toBe(false);
    expect(webglKnobs(s)).toEqual(webglKnobs(settings('high')));
    expect(renderTier(s).frameRate).toBe(120);
    expect(isOverridden(WEBGPU_GRAPHICS, 'scale', settings('high', { scale: 'toString' }))).toBe(false);
  });

  test('steps of a share', () => {
    expect([0.5, 0.62, 0.999, 1].map(percentLevel)).toEqual(['50%', '60%', '100%', '100%']);
    expect(renderTier(settings('high', { scale: '55%' })).scale).toBe(0.55);
  });

  test('a copy of the settings shares no choices', () => {
    const s = settings('high', { rain: 'low' });
    cloneSettings(s).graphics.rain = 'ultra';
    expect(s.graphics.rain).toBe('low');
  });
});

describe('saved settings', () => {
  test('choices and the fifth preset survive a save', () => {
    const s: Settings = { ...defaultSettings(), quality: 'extreme', qualityAuto: false, graphics: { scale: '80%', lens: 'heat', motionBlur: '0%' } };
    expect(sanitizeSettings(JSON.parse(JSON.stringify(s)))).toEqual(s);
  });

  test('before there were items: every switch the player had moved becomes an override, the others follow the preset', () => {
    const old = { quality: 'ultra', qualityAuto: false, resolutionScale: 1, shadows: true, antialias: true, speedBlur: 0.5 };
    expect(sanitizeSettings(old)).toMatchObject({ quality: 'ultra', qualityAuto: false, graphics: {} });
    const { graphics } = sanitizeSettings({ ...old, resolutionScale: 0.75, shadows: false, antialias: false, speedBlur: 0 });
    expect(graphics).toEqual({ scale: '75%', sunShadows: 'off', lampShadows: 'off', antialias: 'off', motionBlur: '0%' });
    // each of them means the same in both renderers
    const s: Settings = { ...defaultSettings(), graphics };
    expect(renderTier(s)).toMatchObject({ scale: 0.75, shadowSize: 0, lampShadows: 0, samples: 1 });
    expect(webglKnobs(s)).toMatchObject({ resolutionScale: 0.75, shadows: false, antialias: false, speedBlur: 0 });
    expect(shadowSizeFor(s)).toBe(0);
  });

  test('garbage is dropped', () => {
    expect(sanitizeSettings({ graphics: { scale: 3, rain: 'low', nonsense: 'low', marks: 'x'.repeat(99) } }).graphics).toEqual({ rain: 'low' });
    expect(sanitizeSettings({ graphics: 'high', resolutionScale: Number.NaN, shadows: 'no' }).graphics).toEqual({});
    expect(sanitizeSettings({ quality: 'insane' }).quality).toBe(DEFAULT_SETTINGS.quality);
  });
});

describe('automatic quality', () => {
  test('picks low to ultra, never extreme', () => {
    expect(QUALITY_ORDER).toEqual(['low', 'medium', 'high', 'ultra']);
    for (const gpu of ['Apple M2 Pro', 'NVIDIA GeForce RTX 5090', 'Intel(R) Arc(TM) A750', 'Adreno 740', '']) expect(QUALITY_ORDER).toContain(guessQuality(gpu));
    expect(parseAutoRecord({ gpu: 'x', level: 'extreme' })).toBeNull();
    expect(lowerQuality('low')).toBeNull();
  });

  test('its step moves only what follows the preset', () => {
    const s: Settings = { ...defaultSettings(), quality: 'high', graphics: { rain: 'ultra' } };
    const lower: Settings = { ...s, quality: lowerQuality('high')! };
    expect(renderTier(lower)).toEqual({ ...renderTier({ quality: 'medium', graphics: {} }), rainDrops: renderTier(s).rainDrops, splashes: renderTier(s).splashes });
  });

  test('WebGL draws extreme as ultra', () => {
    expect(PRESETS.map(webglLevel)).toEqual(['low', 'medium', 'high', 'ultra', 'ultra']);
    expect(qualityProfile('extreme')).toEqual(qualityProfile('ultra'));
  });
});