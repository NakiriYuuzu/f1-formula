/**
 * Persistence (owner: menus agent). localStorage, every key prefixed with STORAGE_PREFIX, JSON, versioned,
 * corrupt/missing data falls back to defaults (never throws). In-memory fallback when localStorage is unavailable.
 */
import type { CameraMode, CarSetup, GhostData, KeyAction, PlayerIndex, SessionConfig, Settings, TireCompound } from '../core/types';
import { COMPOUNDS, DEFAULT_KEY_BINDINGS, DEFAULT_SETTINGS, DEFAULT_SETUP, SETUP_RANGES } from '../core/defaults';
import { PRESETS, readGraphics } from '../core/graphics';
import { sanitizeAchievements, type AchievementSave } from './achievements';
import { sanitizeCareer, type CareerSave } from './career';
import { asRecord, bool, isRecord, num, oneOf, sanitizeGhost, sanitizeSetup, stringArray } from './guards';
import { sanitizeMyTeam, type MyTeamSave } from './myTeam';
import { listLayouts, resolveWeather } from './options';
import { defaultProfile, sanitizeProfile, suitsGrid, tyreSlot, type CarOwner, type ProfileSave, type StartTyre, type TyreSlot } from './prefs';
import { rosterSaveSuffix } from './rosterPack';
import type { SessionRequest } from './sessionBuilder';
import { readRecord, removeRecord, writeRecord } from './storage';
import { emptyStoryProgress, sanitizeStoryProgress, type StoryProgress } from './story';
import { compactGhost, sanitizeTimeTrialRecords, type TimeTrialRecords } from './timeTrial';

/** Every rebindable action, in display order. */
export const KEY_ACTIONS: readonly KeyAction[] = Object.keys(DEFAULT_KEY_BINDINGS) as KeyAction[];

const CAMERAS: readonly CameraMode[] = ['chase', 'chaseFar', 'tcam', 'cockpit', 'nose', 'tv'];
const MAX_KEYS_PER_ACTION = 4;
/** a pasted YouTube link (watch / playlist URLs stay far below this) */
const MAX_LINK = 300;
/** YouTube links played in turn (`musicYoutube` + `musicYoutubeExtra`) */
export const MAX_YOUTUBE_LINKS = 50;

/** Deep copy of the default settings (never hand out the shared default objects). */
export function defaultSettings(): Settings {
  return { ...cloneSettings(DEFAULT_SETTINGS), reduceMotion: asksForCalm() };
}

/** The system setting for less motion holds until the player decides. */
function asksForCalm(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function cloneSettings(s: Settings): Settings {
  const keyBindings = {} as Record<KeyAction, string[]>;
  for (const action of KEY_ACTIONS) keyBindings[action] = [...(s.keyBindings[action] ?? [])];
  const keyBindingsP2: Partial<Record<KeyAction, string[]>> = {};
  for (const action of KEY_ACTIONS) {
    const keys = s.keyBindingsP2[action];
    if (keys) keyBindingsP2[action] = [...keys];
  }
  return { ...s, graphics: { ...s.graphics }, musicYoutubeExtra: [...s.musicYoutubeExtra], keyBindings, keyBindingsP2, hud: { ...s.hud } };
}

/** Validate every Settings field; unknown / invalid values fall back to defaults. */
export function sanitizeSettings(v: unknown): Settings {
  const d = DEFAULT_SETTINGS;
  const r = asRecord(v);
  const rawP1 = asRecord(r.keyBindings);
  const keyBindings = {} as Record<KeyAction, string[]>;
  for (const action of KEY_ACTIONS) {
    keyBindings[action] = stringArray(rawP1[action], MAX_KEYS_PER_ACTION, d.keyBindings[action]);
  }
  // the pause key is the keyboard's only way out of a session: never leave it unbound
  if (keyBindings.pause.length === 0) keyBindings.pause = [...d.keyBindings.pause];
  let keyBindingsP2: Partial<Record<KeyAction, string[]>> = {};
  if (isRecord(r.keyBindingsP2)) {
    for (const action of KEY_ACTIONS) {
      const raw = r.keyBindingsP2[action];
      if (Array.isArray(raw)) keyBindingsP2[action] = stringArray(raw, MAX_KEYS_PER_ACTION, []);
    }
    // actions added after the save was written: default codes, unless another P2 action or P1 already uses them
    const taken = new Set<string>();
    for (const action of KEY_ACTIONS) for (const code of [...(keyBindingsP2[action] ?? []), ...keyBindings[action]]) taken.add(code);
    for (const action of KEY_ACTIONS) {
      if (keyBindingsP2[action] !== undefined) continue;
      const codes = (d.keyBindingsP2[action] ?? []).filter((c) => !taken.has(c));
      if (codes.length === 0) continue;
      keyBindingsP2[action] = codes;
      for (const c of codes) taken.add(c);
    }
  } else {
    keyBindingsP2 = cloneSettings(d).keyBindingsP2;
  }
  const hud = asRecord(r.hud);
  return {
    quality: oneOf(r.quality, PRESETS, d.quality),
    // settings saved before the option existed keep the tier the player saved
    qualityAuto: bool(r.qualityAuto, false),
    graphics: readGraphics(r),
    showFps: bool(r.showFps, d.showFps),
    fov: num(r.fov, 50, 90, d.fov),
    masterVolume: num(r.masterVolume, 0, 1, d.masterVolume),
    engineVolume: num(r.engineVolume, 0, 1, d.engineVolume),
    sfxVolume: num(r.sfxVolume, 0, 1, d.sfxVolume),
    uiVolume: num(r.uiVolume, 0, 1, d.uiVolume),
    musicVolume: num(r.musicVolume, 0, 1, d.musicVolume),
    musicSource: oneOf(r.musicSource, ['original', 'bundled', 'custom', 'youtube', 'off'] as const, d.musicSource),
    musicYoutube: typeof r.musicYoutube === 'string' ? r.musicYoutube.trim().slice(0, MAX_LINK) : d.musicYoutube,
    musicYoutubeExtra: Array.isArray(r.musicYoutubeExtra)
      ? r.musicYoutubeExtra
          .filter((l): l is string => typeof l === 'string')
          .map((l) => l.trim().slice(0, MAX_LINK))
          .filter((l) => l !== '')
          .slice(0, MAX_YOUTUBE_LINKS - 1)
      : [...d.musicYoutubeExtra],
    musicInRace: bool(r.musicInRace, d.musicInRace),
    units: oneOf(r.units, ['kmh', 'mph'] as const, d.units),
    defaultCamera: oneOf(r.defaultCamera, CAMERAS, d.defaultCamera),
    cameraShake: bool(r.cameraShake, d.cameraShake),
    reduceMotion: bool(r.reduceMotion, asksForCalm()),
    steeringSensitivity: num(r.steeringSensitivity, 0.5, 1.5, d.steeringSensitivity),
    deadzone: num(r.deadzone, 0, 0.3, d.deadzone),
    vibration: bool(r.vibration, d.vibration),
    touchSteering: oneOf(r.touchSteering, ['drag', 'tilt', 'buttons'] as const, d.touchSteering),
    keyBindings,
    keyBindingsP2,
    hud: {
      minimap: bool(hud.minimap, d.hud.minimap),
      tower: bool(hud.tower, d.hud.tower),
      telemetry: bool(hud.telemetry, d.hud.telemetry),
      radio: bool(hud.radio, d.hud.radio),
    },
  };
}

export function loadSettings(): Settings {
  const raw = readRecord('settings');
  return raw === undefined ? defaultSettings() : sanitizeSettings(raw);
}

export function saveSettings(settings: Settings): void {
  writeRecord('settings', sanitizeSettings(settings));
}

// ───────────────────────────── profile ─────────────────────────────

export function loadProfile(): ProfileSave {
  const raw = readRecord('profile');
  return raw === undefined ? defaultProfile() : sanitizeProfile(raw);
}

export function saveProfile(profile: ProfileSave): void {
  writeRecord('profile', sanitizeProfile(profile));
}

// ───────────────────────────── what is on the car: setups & start tyres ─────────────────────────────

/**
 * By circuit, player 2's under `<layoutId>--p2`, and beside them what each car had last. Online rooms have records of their
 * own: nothing chosen there touches the single-player ones.
 *
 * The version before has the same two setup records. Whenever it saves one it keeps the keys in lower case, makes a setup of
 * whatever is under them and drops the rest. So the mark of a setup the player chose is a key that gets through: a default
 * without it is only what that version's setup screen showed, nobody's choice. And `lastUsed` is a key that does not get
 * through: once that version has saved, nobody knows any more which setup was used last.
 */
const P2 = '--p2';
const CHOSEN = '--chosen';
const LAST = 'lastUsed';

/** Where a car's setup (and start tyre) on a circuit come from: the first of these that exists. */
const SEARCH: Record<CarOwner, readonly (readonly [CarOwner, 'here' | 'last'])[]> = {
  p1: [['p1', 'here'], ['p1', 'last']],
  p2: [['p2', 'here'], ['p2', 'last'], ['p1', 'here'], ['p1', 'last']],
  online: [['online', 'here'], ['p1', 'here'], ['online', 'last'], ['p1', 'last']],
};

const setupRecord = (owner: CarOwner): string => (owner === 'online' ? 'onlineSetups' : 'setups');
const tyreRecord = (owner: CarOwner): string => (owner === 'online' ? 'onlineStartTyres' : 'startTyres');

export function carOwner(playerIndex: PlayerIndex, online: boolean): CarOwner {
  return online ? 'online' : playerIndex === 1 ? 'p2' : 'p1';
}

/** `name`: a layout or `lastUsed`. */
function carKey(name: string, owner: CarOwner): string {
  return owner === 'p2' ? name + P2 : name;
}

/** Onto the record as it is by now: another tab may have added to it. */
function addTo(record: string, entries: Record<string, unknown>): void {
  writeRecord(record, { ...asRecord(readRecord(record)), ...entries });
}

/** A setup, whose it is and of which circuit; `last`: known to be the last used one. */
interface FoundSetup {
  setup: CarSetup;
  layoutId: string;
  owner: CarOwner;
  last: boolean;
}

function findSetup(layoutId: string, owner: CarOwner): FoundSetup | null {
  for (const [whose, where] of SEARCH[owner]) {
    const book = asRecord(readRecord(setupRecord(whose)));
    const last = asRecord(book[carKey(LAST, whose)]);
    if (where === 'last' && typeof last.layoutId === 'string') return { setup: sanitizeSetup(last), layoutId: last.layoutId, owner: whose, last: true };
    const chosen = (key: string): boolean => {
      const setup = sanitizeSetup(book[key]);
      return key + CHOSEN in book || SETUP_RANGES.some((r) => setup[r.key] !== DEFAULT_SETUP[r.key]);
    };
    // no last used one on record: the newest in the book, which may be another
    const key = where === 'here' ? carKey(layoutId, whose) : Object.keys(book).findLast((k) => k.endsWith(P2) === (whose === 'p2') && !k.endsWith(CHOSEN) && chosen(k));
    if (key !== undefined && chosen(key)) return { setup: sanitizeSetup(book[key]), layoutId: key.replace(P2, ''), owner: whose, last: false };
  }
  return null;
}

function setupFor(layoutId: string, owner: CarOwner): CarSetup {
  return findSetup(layoutId, owner)?.setup ?? { ...DEFAULT_SETUP };
}

function storeSetup(layoutId: string, owner: CarOwner, setup: CarSetup): void {
  const key = carKey(layoutId, owner);
  const own = sanitizeSetup(setup);
  addTo(setupRecord(owner), { [key]: own, [key + CHOSEN]: true, [carKey(LAST, owner)]: { ...own, layoutId } });
}

/** Car setup for a layout: its own, else the last used one (player 2 goes on with player 1's); the default setup if none. */
export function loadSetup(layoutId: string, playerIndex: PlayerIndex = 0): CarSetup {
  return setupFor(layoutId, carOwner(playerIndex, false));
}

export function saveSetup(layoutId: string, setup: CarSetup, playerIndex: PlayerIndex = 0): void {
  storeSetup(layoutId, carOwner(playerIndex, false), setup);
}

/** Car setup for online rooms: a layout not set up online yet starts from its single-player one, else from the last used one. */
export function loadOnlineSetup(layoutId: string): CarSetup {
  return setupFor(layoutId, 'online');
}

/** Online setups never touch the single-player book. */
export function saveOnlineSetup(layoutId: string, setup: CarSetup): void {
  storeSetup(layoutId, 'online', setup);
}

/** Whose setup of which layout a car goes on with where it has none of its own; null = its own, or the default one. */
export function setupCarriedFrom(layoutId: string, owner: CarOwner): FoundSetup | null {
  const found = findSetup(layoutId, owner);
  return found && (found.layoutId !== layoutId || found.owner !== owner) ? found : null;
}

function tyreBook(slot: TyreSlot, owner: CarOwner): Record<string, unknown> {
  return asRecord(asRecord(readRecord(tyreRecord(owner)))[slot]);
}

/** As chosen for such a session, here or on the last circuit; null = nothing was. Player 2 never gets player 1's: it chose none. */
function findStartTyre(layoutId: string, slot: TyreSlot, owner: CarOwner): StartTyre | null {
  for (const [whose, where] of SEARCH[owner]) {
    if (owner === 'p2' && whose === 'p1') break;
    const tyre = tyreBook(slot, whose)[carKey(where === 'here' ? layoutId : LAST, whose)];
    const known = (['auto', ...COMPOUNDS] as const).find((t) => t === tyre);
    if (known && suitsGrid(slot, known)) return known;
  }
  return null;
}

/** The start tyre for such a session; null = automatic. */
export function loadStartTyre(layoutId: string, slot: TyreSlot, owner: CarOwner): TireCompound | null {
  const tyre = findStartTyre(layoutId, slot, owner);
  return tyre === 'auto' ? null : tyre;
}

export function saveStartTyre(layoutId: string, slot: TyreSlot, owner: CarOwner, tyre: TireCompound | null): void {
  const chosen: StartTyre = tyre ?? 'auto';
  addTo(tyreRecord(owner), { [slot]: { ...tyreBook(slot, owner), [carKey(layoutId, owner)]: chosen, [carKey(LAST, owner)]: chosen } });
}

/** The sessions this one's start tyres are remembered for. */
export function requestTyreSlot(request: SessionRequest): TyreSlot {
  return tyreSlot(request.kind, request.sprint, resolveWeather(request.weather).weather);
}

/** The remembered start tyres onto the cars of this computer's players (in an online room the host's only). */
export function recallStartTyres(request: SessionRequest, online: boolean): void {
  for (const p of request.players) {
    if (!online || p.playerIndex === 0) p.startCompound = loadStartTyre(request.layoutId, requestTyreSlot(request), carOwner(p.playerIndex, online));
  }
}

/**
 * A session starts here: what this computer's cars have from the save, wherever that is from, is their last used one from now
 * on; the start tyre only when it was the player's to choose.
 */
export function carsStart(config: SessionConfig, online: boolean, tyreChosen: boolean): void {
  const slot = tyreSlot(config.kind, config.sprint, config.weather);
  for (const owner of online ? (['online'] as const) : config.players.map((p) => carOwner(p.playerIndex, false))) {
    const last = carKey(LAST, owner);
    const found = findSetup(config.layoutId, owner);
    // (player 2 follows player 1 until it has a setup of its own)
    if (found && (owner !== 'p2' || found.owner === 'p2')) addTo(setupRecord(owner), { [last]: { ...found.setup, layoutId: found.layoutId } });
    const tyre = tyreChosen ? findStartTyre(config.layoutId, slot, owner) : null;
    if (tyre) addTo(tyreRecord(owner), { [slot]: { ...tyreBook(slot, owner), [last]: tyre } });
  }
}

// ───────────────────────────── time trial ─────────────────────────────

export function loadTimeTrialRecords(): TimeTrialRecords {
  return sanitizeTimeTrialRecords(readRecord('timeTrial'));
}

export function saveTimeTrialRecords(records: TimeTrialRecords): void {
  writeRecord('timeTrial', sanitizeTimeTrialRecords(records));
}

export function loadGhost(layoutId: string): GhostData | null {
  const ghost = sanitizeGhost(readRecord(`ghost:${layoutId}`));
  return ghost && ghost.layoutId === layoutId ? ghost : null;
}

/** Store the PB ghost (compacted). Returns false if it could only be kept for this page session. */
export function saveGhost(ghost: GhostData): boolean {
  const clean = sanitizeGhost(ghost);
  if (!clean) return false;
  return writeRecord(`ghost:${clean.layoutId}`, compactGhost(clean));
}

// ───────────────────────────── career / My Team / story / achievements ─────────────────────────────

/** Career / My Team records of an imported roster pack live beside the built-in ones (switching keeps both). */
function seasonRecord(name: string): string {
  return name + rosterSaveSuffix();
}

export function loadCareer(): CareerSave | null {
  const raw = readRecord(seasonRecord('career'));
  return raw === undefined ? null : sanitizeCareer(raw, listLayouts());
}

export function saveCareer(career: CareerSave | null): void {
  if (career === null) removeRecord(seasonRecord('career'));
  else writeRecord(seasonRecord('career'), career);
}

export function loadMyTeam(): MyTeamSave | null {
  const raw = readRecord(seasonRecord('myTeam'));
  return raw === undefined ? null : sanitizeMyTeam(raw, listLayouts());
}

export function saveMyTeam(team: MyTeamSave | null): void {
  if (team === null) removeRecord(seasonRecord('myTeam'));
  else writeRecord(seasonRecord('myTeam'), team);
}

export function loadStory(): StoryProgress {
  const raw = readRecord('story');
  return raw === undefined ? emptyStoryProgress() : sanitizeStoryProgress(raw);
}

export function saveStory(progress: StoryProgress): void {
  writeRecord('story', sanitizeStoryProgress(progress));
}

export function loadAchievements(): AchievementSave {
  return sanitizeAchievements(readRecord('achievements'));
}

export function saveAchievements(save: AchievementSave): void {
  writeRecord('achievements', sanitizeAchievements(save));
}
