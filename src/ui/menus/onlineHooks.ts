/**
 * The App's online-room controller as the menus see it (registered by the App; null in tests / without one).
 * Screens call it to host / join / leave and read the current room.
 */
import type { OnlineEntrySource } from '../../meta/onlineEntry';
import type { LapsChoice } from '../../meta/options';
import type { LobbySettings } from '../../net/protocol';
import type { OnlineRoom, SignalMode } from '../../net/room';

export interface OnlinePrefs {
  name: string;
  mode: SignalMode;
  serverUrl: string;
  /** every packet through the matchmaking server's TURN relay (mode 'server'); false: direct first */
  relay: boolean;
  /** what the player races as in a room (falls back to the roster when that save is gone) */
  entry: OnlineEntrySource;
  /** the roster driver whose seat the player chose last ('' = none yet): asked for again in the next room */
  seat: string;
  /** the settings of the last room hosted: the next one starts with them */
  room: LobbySettings;
  /** its race length as chosen (a share of the full distance follows the circuit) */
  laps: LapsChoice;
}

export interface OnlineHooks {
  room(): OnlineRoom | null;
  prefs(): OnlinePrefs;
  /** changes these fields only: another tab may have changed others */
  savePrefs(change: Partial<OnlinePrefs>): void;
  /** create and host a room (rejects with a zh-TW message) */
  host(): Promise<OnlineRoom>;
  /** join a room by code (rejects with a zh-TW message) */
  join(code: string): Promise<OnlineRoom>;
  /** leave the room (the host closes it) */
  leave(): void;
}

let hooks: OnlineHooks | null = null;

export function setOnlineHooks(h: OnlineHooks | null): void {
  hooks = h;
}

export function onlineHooks(): OnlineHooks | null {
  return hooks;
}
