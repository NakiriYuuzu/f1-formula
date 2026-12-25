/**
 * The App's online-room controller (menus see it through ui/menus/onlineHooks): saved player name / matchmaking
 * choice / what the player races as / the last room's settings, hosting / joining a room and leaving it. Room events
 * (a guest's next session, the room closing) go to the App through `events`.
 */
import type { SessionConfig } from '../core/types';
import { asRecord, oneOf, str } from '../meta/guards';
import { ONLINE_ENTRY_SOURCES } from '../meta/onlineEntry';
import { LAPS_CHOICES } from '../meta/options';
import { carsStart, loadOnlineSetup, loadProfile } from '../meta/save';
import { standardRoster } from '../meta/roster';
import { readRecord, writeRecord } from '../meta/storage';
import { OnlineRoom } from '../net/room';
import { defaultSignalUrl } from '../net/signal/cloudflare';
import type { OnlineHooks, OnlinePrefs } from '../ui/menus/onlineHooks';
import { defaultLobbySettings, lobbySettings } from '../ui/menus/screens/online';

export interface OnlineAppEvents {
  /** guest: the host started a session */
  start(session: number, config: SessionConfig, final: boolean): void;
  /** the room is gone (zh-TW reason) */
  closed(reason: string): void;
}

const PREFS_KEY = 'onlinePrefs';
/** Apart from these: the version before writes `onlinePrefs` back with the five fields it knows, and no other. */
const ROOM_KEY = 'onlineRoom';
const ROOM_FIELDS = ['seat', 'room', 'laps'];

export class OnlineController implements OnlineHooks {
  private current: OnlineRoom | null = null;

  constructor(private readonly events: OnlineAppEvents) {}

  room(): OnlineRoom | null {
    return this.current && !this.current.closed ? this.current : null;
  }

  prefs(): OnlinePrefs {
    const raw = readRecord(PREFS_KEY);
    const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
    const env = defaultSignalUrl();
    const last = asRecord(readRecord(ROOM_KEY));
    const laps = oneOf(last.laps, LAPS_CHOICES, 'l5');
    return {
      name: typeof r.name === 'string' && r.name.trim() ? r.name.trim().slice(0, 16) : '玩家',
      mode: r.mode === 'server' ? 'server' : env && r.mode !== 'local' ? 'server' : 'local',
      serverUrl: typeof r.serverUrl === 'string' && r.serverUrl ? r.serverUrl : env,
      relay: r.relay === true,
      entry: ONLINE_ENTRY_SOURCES.find((s) => s === r.entry) ?? 'roster',
      seat: str(last.seat, '', 32),
      room: lobbySettings(last.room, laps),
      laps,
    };
  }

  savePrefs(change: Partial<OnlinePrefs>): void {
    for (const [field, value] of Object.entries(change)) {
      const record = ROOM_FIELDS.includes(field) ? ROOM_KEY : PREFS_KEY;
      writeRecord(record, { ...asRecord(readRecord(record)), [field]: value });
    }
  }

  async host(): Promise<OnlineRoom> {
    this.leave();
    const p = this.prefs();
    const room = await OnlineRoom.host({ mode: p.mode, serverUrl: p.serverUrl, name: p.name, relay: p.relay }, standardRoster(), p.room);
    this.adopt(room);
    return room;
  }

  async join(code: string): Promise<OnlineRoom> {
    this.leave();
    const p = this.prefs();
    const settings = defaultLobbySettings();
    const room = await OnlineRoom.join({ mode: p.mode, serverUrl: p.serverUrl, name: p.name, relay: p.relay }, code, loadOnlineSetup(settings.layoutId), { ...loadProfile().assists });
    // the host always has my online setup for its track and my assists, whatever screen is showing
    const lobby = room.guestLobby;
    if (lobby) {
      lobby.carFor = (layoutId) => ({ setup: loadOnlineSetup(layoutId), assists: { ...loadProfile().assists } });
      lobby.syncCar();
    }
    this.adopt(room);
    return room;
  }

  leave(): void {
    const r = this.current;
    this.current = null;
    r?.leave();
  }

  private adopt(room: OnlineRoom): void {
    this.current = room;
    const prevChanged = room.events.changed;
    room.events = {
      changed: prevChanged,
      start: (session, config, final) => {
        carsStart(config, true, false);
        this.events.start(session, config, final);
      },
      closed: (reason) => {
        if (this.current === room) this.current = null;
        this.events.closed(reason);
      },
    };
  }
}
