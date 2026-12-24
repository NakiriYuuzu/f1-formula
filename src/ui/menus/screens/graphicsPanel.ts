/**
 * 畫質 on the settings screen: the preset, and every item of the renderer's table with its level, what it changes, what it
 * costs and the way back to the preset. The table (core/graphics.ts) says which items there are; nothing is listed here.
 */
import {
  GRAPHICS_ITEMS, PRESETS, isOverridden, levelLabel, levelOf, overridesOf, presetLevel, restored, withLevel,
  type CostClass, type GraphicsGroup, type GraphicsItem, type GraphicsTable,
} from '../../../core/graphics';
import type { GraphicsItemId, QualityPreset, Settings } from '../../../core/types';
import { WEBGL_GRAPHICS } from '../../../render/core/quality';
import { WEBGPU_GRAPHICS } from '../../../supernova/render/quality';
import { h, setText } from '../dom';
import { QUALITY_LABEL } from '../labels';
import { focusElement } from '../nav';
import type { Host } from '../screen';
import { button, cycler, panel, slider, toggle } from '../widgets';

const GROUP_LABEL: Record<GraphicsGroup, string> = { image: '畫面', light: '光影', scene: '場景', effects: '特效' };
const COST_LABEL: Record<CostClass, string> = { light: '負擔輕', medium: '負擔中等', heavy: '負擔重' };
const LIVE_REFRESH_MS = 500;

/** The preset in use, or 自訂 when some items are set apart from it. */
export function presetName(table: GraphicsTable, settings: Settings): string {
  return overridesOf(table, settings).length > 0 ? '自訂' : QUALITY_LABEL[settings.quality];
}

/** One panel for the preset and one for each group of items. `patch` applies a change at once, also to a paused race. */
export function graphicsPanels(host: Host, patch: (p: Partial<Settings>) => void): HTMLElement[] {
  const { webgpu, frame } = host.graphics();
  const table: GraphicsTable = webgpu ? WEBGPU_GRAPHICS : WEBGL_GRAPHICS;
  const items = GRAPHICS_ITEMS.flatMap((id) => {
    const item = table[id];
    return item ? [{ id, item, ...row(id, item) }] : [];
  });

  function row(id: GraphicsItemId, item: GraphicsItem): { el: HTMLElement; paint: () => void } {
    const levels = Object.keys(item.levels);
    const current = levelOf(table, id, host.settings);
    const choose = (level: string): void => {
      patch({ graphics: withLevel(table, host.settings, id, level) });
      paintAll();
    };
    const shares = levels.map(parseFloat);
    const control = levels.every((level) => level.endsWith('%'))
      ? (() => {
          const s = slider({
            label: item.label, description: item.note, min: Math.min(...shares), max: Math.max(...shares), step: (shares[1] ?? 0) - (shares[0] ?? 0),
            value: parseFloat(current), format: (v) => (v > 0 ? `${v}%` : '關閉'), onChange: (v) => choose(`${v}%`),
          });
          return { el: s.el, focus: s.focus, set: (level: string) => s.set(parseFloat(level)) };
        })()
      : cycler({ label: item.label, description: item.note, options: levels.map((level) => ({ value: level, label: levelLabel(level) })), value: current, onChange: choose });
    const state = h('span');
    const restore = button({
      label: '還原此項',
      back: true,
      className: 'nvm-gfx__restore',
      onClick: () => {
        patch({ graphics: restored(table, host.settings.graphics, [id]) });
        paintAll();
        focusElement(control.focus);
      },
    });
    control.el.append(
      h('div', { class: 'nvm-gfx__foot' }, item.cost ? h('span', { class: `nvm-gfx__cost is-${item.cost}`, text: COST_LABEL[item.cost] }) : null, state, restore),
    );
    return {
      el: control.el,
      paint: () => {
        const own = isOverridden(table, id, host.settings);
        control.set(levelOf(table, id, host.settings));
        control.el.classList.toggle('is-own', own);
        restore.hidden = !own;
        const preset = `${QUALITY_LABEL[host.settings.quality]}：${levelLabel(presetLevel(table, id, host.settings.quality))}`;
        setText(state, own ? `自訂（${preset}）` : '跟隨等級');
      },
    };
  }

  /** Back to a preset for every item. Asks first when the player would lose choices of his own. */
  const follow = (title: string, yes: string, quality: QualityPreset, apply: () => void): void => {
    const own = overridesOf(table, host.settings).map((id) => table[id]?.label ?? id);
    const run = (): void => {
      apply();
      paintAll();
    };
    if (own.length === 0) run();
    else host.confirm(title, `你自己調過的 ${own.length} 項（${own.join('、')}）會回到「${QUALITY_LABEL[quality]}」的設定。`, run, yes);
  };
  const presets = PRESETS.map((quality) =>
    button({
      label: QUALITY_LABEL[quality],
      className: 'nvm-gfx__preset',
      onClick: () =>
        follow(`改用「${QUALITY_LABEL[quality]}」？`, '改用', quality, () => patch({ quality, qualityAuto: false, graphics: restored(table, host.settings.graphics) })),
    }),
  );
  const restoreAll = button({
    label: '全部還原',
    back: true,
    onClick: () => follow('全部還原？', '還原', host.settings.quality, () => {
      patch({ graphics: restored(table, host.settings.graphics) });
      // the button leaves with the last override
      focusElement(presets[PRESETS.indexOf(host.settings.quality)] ?? auto.focus);
    }),
  });
  const auto = toggle(
    '自動畫質',
    host.settings.qualityAuto === true,
    (on) => {
      patch({ qualityAuto: on });
      paintAll();
    },
    '依顯示卡與實際幀率在「低」到「極高」之間選擇，比賽太卡時自動調降，隔天再從原本的等級試起；你自己調過的項目不變',
  );
  const name = h('b', { class: 'nvm-gfx__name' });
  const about = h('span');

  function paintAll(): void {
    const { settings } = host;
    const own = overridesOf(table, settings).length;
    setText(name, presetName(table, settings));
    setText(about, own > 0 ? `以「${QUALITY_LABEL[settings.quality]}」為底，自己調了 ${own} 項` : '每一項都跟隨等級');
    presets.forEach((b, i) => {
      const on = PRESETS[i] === settings.quality;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    restoreAll.hidden = own === 0;
    auto.set(settings.qualityAuto === true);
    for (const item of items) item.paint();
  }
  paintAll();

  const head = panel(
    '畫質',
    h('p', { class: 'nvm-gfx__now' }, name, about, restoreAll),
    h('div', { class: 'nvm-gfx__presets', attrs: { role: 'group', 'aria-label': '畫質等級' } }, presets),
    h('p', {
      class: 'nvm-note',
      text: `選一個等級，下面每一項都會回到該等級的設定；之後可以逐項調整。${webgpu ? '「極致」給高階顯示卡，自動畫質不會選它。' : '目前以 WebGL 繪製，「極致」與「極高」相同。'}`,
    }),
    frame ? liveLine(host) : null,
    auto.el,
  );
  head.classList.add('nvm-gfx');
  const groups = (Object.keys(GROUP_LABEL) as GraphicsGroup[]).map((group) => ({ group, rows: items.filter(({ item }) => item.group === group) }));
  return [head, ...groups.filter(({ rows }) => rows.length > 0).map(({ group, rows }) => panel(GROUP_LABEL[group], ...rows.map(({ el }) => el)))];
}

/** How fast the race behind the panel is drawn, so that a change shows its price. */
function liveLine(host: Host): HTMLElement {
  const line = h('p', { class: 'nvm-gfx__live', attrs: { role: 'status' } });
  const paint = (): void => {
    const { frame } = host.graphics();
    if (!frame) return;
    const { fps, gpuMs, width, height, building } = frame;
    const time = fps > 0 ? `${Math.round(fps)} FPS（每格 ${(1000 / fps).toFixed(1)} 毫秒）` : '計算中';
    setText(line, building ? '套用中…' : [`這場比賽：${time}`, gpuMs === undefined ? '' : `顯示卡 ${gpuMs.toFixed(1)} 毫秒`, `${width} × ${height}`].filter(Boolean).join('　'));
  };
  paint();
  const timer = window.setInterval(() => {
    if (line.isConnected) paint();
    else window.clearInterval(timer);
  }, LIVE_REFRESH_MS);
  return line;
}
