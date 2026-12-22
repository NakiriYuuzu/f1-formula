/**
 * Settings → 名單 tab: shows the active roster (imported pack, the player's local public/rosters/default.json, the
 * film season's grid or the fictional roster), imports a pack, switches to one of the others (meta/rosterPack.ts). Hidden
 * while a session is paused (the running session keeps the roster it was built with).
 */
import { FILM_GRID } from '../../../data/filmGrid';
import {
  activeRosterPack,
  localRosterPack,
  parseRosterPackText,
  rosterSource,
  setRosterPack,
  useDefaultRosterPack,
  useLocalRosterPack,
  type RosterSource,
} from '../../../meta/rosterPack';
import { rosterDrivers, rosterTeams } from '../../../meta/roster';
import { h } from '../dom';
import type { Host } from '../screen';
import { button, infoLine, panel } from '../widgets';

/** A roster pack is a few KB; anything this large is not one. */
const MAX_PACK_BYTES = 1024 * 1024;

const FICTIONAL = '原創名單（虛構車隊）';
const SOURCE_LABEL: Record<RosterSource, string> = {
  imported: '匯入的名單',
  local: '本機名單（public/rosters/default.json）',
  default: '內建名單（2023 年車隊與 APXGP）',
  builtin: FICTIONAL,
};

export function rosterTab(host: Host, rerender: () => void): HTMLElement {
  const pack = activeRosterPack();
  const source = rosterSource();
  const local = localRosterPack();
  const teams = rosterTeams();
  const drivers = rosterDrivers();
  const reserves = drivers.filter((d) => d.teamId === '').length;
  const errEl = h('div', { class: 'nvm-banner is-bad' });
  errEl.hidden = true;
  const showErrors = (lines: string[]): void => {
    errEl.hidden = lines.length === 0;
    errEl.replaceChildren(...lines.map((line) => h('div', { text: line })));
  };

  const input = h('input', { attrs: { type: 'file', accept: '.json,application/json', hidden: true, tabindex: -1, 'aria-hidden': 'true' } });
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > MAX_PACK_BYTES) {
      host.sound('error');
      showErrors(['檔案太大，不像是名單檔（上限 1 MB）']);
      return;
    }
    file.text().then(
      (text) => {
        const result = parseRosterPackText(text);
        if (!result.ok) {
          host.sound('error');
          showErrors(['無法套用這個名單檔：', ...result.errors]);
          return;
        }
        const saved = setRosterPack(result.pack);
        host.toast(saved ? `已套用名單：${result.pack.name}` : `已套用名單：${result.pack.name}（無法存到瀏覽器，重新整理後會還原）`, saved ? 'good' : 'bad');
        rerender();
      },
      () => {
        host.sound('error');
        showErrors(['無法讀取檔案']);
      },
    );
  });

  return h(
    'div',
    { class: 'nvm-stack nvm-narrow' },
    panel(
      '目前名單',
      infoLine('名單', pack ? pack.name : FICTIONAL),
      infoLine('來源', SOURCE_LABEL[source]),
      infoLine('車隊', `${teams.length} 支`),
      infoLine('車手', `${drivers.length - reserves} 位正選・${reserves} 位候補`),
      h('p', { class: 'nvm-note', text: teams.map((t) => t.shortName).join('・') }),
    ),
    panel(
      '名單檔',
      h('p', {
        class: 'nvm-note',
        text: `預設使用「${FILM_GRID.name}」：2023 年的十支真實車隊與電影車隊 APXGP。也可以匯入你自備的名單檔（.json），取代大獎賽、計時賽、生涯、我的車隊與雙人分割畫面的車隊和車手；匯入的名單只存在這台電腦的瀏覽器。「新星之路」固定使用原創名單。`,
      }),
      h('p', { class: 'nvm-note', text: '生涯與我的車隊會依名單分開存檔，切換名單不會刪除另一邊的進度。' }),
      errEl,
      input,
      h(
        'div',
        { class: 'nvm-actions' },
        button({ label: '匯入名單檔…', onClick: () => input.click() }),
        source !== 'default'
          ? button({
              label: `改用「${FILM_GRID.name}」`,
              onClick: () => {
                useDefaultRosterPack();
                host.toast(`已改用預設名單：${FILM_GRID.name}`, 'good');
                rerender();
              },
            })
          : null,
        local && source !== 'local'
          ? button({
              label: `改用本機名單「${local.name}」`,
              onClick: () => {
                useLocalRosterPack();
                host.toast(`已改用本機名單：${local.name}`, 'good');
                rerender();
              },
            })
          : null,
        pack
          ? button({
              label: '改用原創名單',
              ...(source === 'imported' ? { variant: 'danger' as const } : {}),
              onClick: () =>
                host.confirm('改用原創名單？', `會停用「${pack.name}」並改用遊戲原創的虛構車隊與車手。用這份名單的生涯與我的車隊存檔會保留，之後切回即可繼續。`, () => {
                  setRosterPack(null);
                  host.toast('已改用原創名單');
                  rerender();
                }, '改用'),
            })
          : null,
      ),
    ),
  );
}
