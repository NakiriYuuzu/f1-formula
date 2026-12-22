/**
 * Optional local roster pack: `public/rosters/default.json`, the player's own file (git-ignored). Read once at boot
 * before the menus start. It is offered under the roster setting (meta/rosterPack.ts) and changes nothing until chosen.
 * Missing or invalid → not offered, the game starts anyway.
 */
import { parseRosterPackText, setLocalRosterPack } from '../meta/rosterPack';

const URL_LOCAL = './rosters/default.json';

export async function loadLocalRoster(timeoutMs = 2000): Promise<void> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const res = await fetch(URL_LOCAL, { cache: 'no-cache', signal: abort.signal });
    if (!res.ok) return;
    const text = await res.text();
    // a dev server answers a missing file with index.html
    if (text.trimStart().startsWith('<')) return;
    const result = parseRosterPackText(text);
    if (result.ok) setLocalRosterPack(result.pack);
    else console.warn('[formula-nova] public/rosters/default.json 無法使用：', result.errors.join('；'));
  } catch {
    // no local pack (offline file, timeout)
  } finally {
    clearTimeout(timer);
  }
}
