/**
 * Background-music playback: renders an original score of the current scene (musicThemes.ts: menus / race / results)
 * with short-lived WebAudio voices scheduled ~180 ms ahead, or plays a decoded file (the user-selected one, looped,
 * or the optional local playlist, track by track). Owns no gain policy: the AudioEngine sets the music bus level and
 * tells the player whether it should sound (`setActive`) and which scene it is in (`setScene`). The YouTube source
 * plays outside WebAudio (youtube.ts): here it is silent like 'off'.
 *
 * original:         score → sequencer → instruments (musicInstruments.ts) → out (music bus). The pieces of a scene take
 *                   turns, each time the scene is entered and at the end of a pass: the old one fades, the new one begins.
 * custom / bundled: AudioBufferSource → own fade gain → out
 */
import type { Settings, WorldState } from '../core/types';
import { releaseNodes, type SharedAudio } from './context';
import { chooseBundled, loadBundledMusic, type BundledChoice } from './bundledMusic';
import { Rig } from './musicInstruments';
import { raceMood } from './musicRace';
import { MusicSequencer, type MusicScene, type RaceMood, type Score } from './musicScore';
import { SCENE_SCORES } from './musicThemes';
import { loadMusicFile, reportMusicError, subscribeMusic, type StoredMusic } from './musicStore';

export type MusicSource = Settings['musicSource'];
type FileSource = 'custom' | 'bundled';

const isFileSource = (s: MusicSource): s is FileSource => s === 'custom' || s === 'bundled';

const LOOKAHEAD = 0.18;
const TICK_MS = 50;
const START_DELAY = 0.06;
/** voices keep ringing this long after the player is deactivated (the bus fade has hidden them by then) */
const STOP_DELAY = 1;
const CUSTOM_FADE = 0.3;
/** a scene change while the original track plays: dip, then the new piece from its first bar */
const SWITCH_FADE = 0.25;
/** a piece that has played this long makes way for the scene's next one at the end of its pass ... */
const TURN_SECONDS = 90;
/** ... and what still rings of it fades under the first bar of that */
const TURN_FADE = 2;

interface CustomPlayback {
  src: AudioBufferSourceNode;
  gain: GainNode;
  startedAt: number;
  offset: number;
}

/** The local playlist (bundledMusic.ts; tests inject a fake). */
export interface BundledSource {
  choose(scene: MusicScene, current: string | null, advance: boolean): Promise<BundledChoice | null>;
  load(choice: BundledChoice): Promise<StoredMusic>;
}

export interface MusicPlayerOptions {
  /** stored-file loader (tests inject a fake) */
  load?: () => Promise<StoredMusic | null>;
  bundled?: BundledSource;
  /** the original pieces */
  scores?: Readonly<Record<MusicScene, readonly Score[]>>;
}

/** Scene policy: where music plays and how loud relative to the music level. */
export function musicSceneFactor(scene: string, inRace: boolean): number {
  if (scene === 'session' || scene === 'replay') return inRace ? 0.35 : 0;
  return 1;
}

/** App state (boot | menu | loading | session | results | replay) → the music scene. */
export function musicSceneOf(state: string): MusicScene {
  if (state === 'session' || state === 'replay') return 'race';
  return state === 'results' ? 'results' : 'menu';
}

export class MusicPlayer {
  private readonly ctx: AudioContext;
  private readonly scores: Readonly<Record<MusicScene, readonly Score[]>>;
  /** the piece each scene had last (index) */
  private readonly turns: Record<MusicScene, number>;
  private sequencer: MusicSequencer;
  private rig: Rig;
  /** pieces that fade out, and when they are silent */
  private leaving: { rig: Rig; until: number }[] = [];
  private mood: RaceMood | undefined;
  private readonly load: () => Promise<StoredMusic | null>;
  private readonly bundled: BundledSource;
  private readonly unsubscribe: () => void;
  private timer: ReturnType<typeof setInterval> | null = null;
  private source: MusicSource = 'original';
  private scene: MusicScene = 'menu';
  private active = false;
  private disposed = false;
  /** which file customBuffer / customState / customOffset belong to */
  private fileSource: FileSource = 'custom';
  /** the playlist track in customBuffer (bundled source) */
  private fileKey: string | null = null;
  /** loop the file (the user file, a scene's only playlist track) or move on to the next track when it ends */
  private fileLoop = true;
  private customBuffer: AudioBuffer | null = null;
  private customState: 'idle' | 'loading' | 'ready' | 'unavailable' = 'idle';
  private custom: CustomPlayback | null = null;
  private customOffset = 0;
  private loadToken = 0;

  constructor(
    private readonly shared: SharedAudio,
    private readonly out: AudioNode,
    options: MusicPlayerOptions = {},
  ) {
    const ctx = shared.ctx;
    this.ctx = ctx;
    this.load = options.load ?? loadMusicFile;
    this.bundled = options.bundled ?? { choose: chooseBundled, load: loadBundledMusic };
    this.scores = options.scores ?? SCENE_SCORES;
    const first = (scene: MusicScene): number => Math.floor(Math.random() * this.scores[scene].length);
    this.turns = { menu: first('menu'), race: first('race'), results: first('results') };
    this.sequencer = new MusicSequencer(this.scores.menu[this.turns.menu]);
    this.rig = new Rig(shared, out, this.sequencer.score);
    this.unsubscribe = subscribeMusic((kind) => {
      if (kind === 'file') this.onFileChanged();
    });
  }

  setSource(source: MusicSource): void {
    if (this.source === source) return;
    this.source = source;
    this.sync();
  }

  /** Menus / race / results: picks the original piece and the playlist tracks. */
  setScene(scene: MusicScene): void {
    if (this.scene === scene || this.disposed) return;
    this.scene = scene;
    this.mood = undefined;
    const now = this.ctx.currentTime;
    this.sweep(now);
    this.nextPiece(now, SWITCH_FADE, now + SWITCH_FADE + 0.03);
    if (this.source !== 'bundled' || this.fileSource !== 'bundled') return;
    if (this.customState === 'ready') void this.rechooseTrack();
    else if (this.customState === 'loading') this.resetFile('bundled');
    this.sync();
  }

  /** Whether music should currently sound (false: tab hidden, silent scene, volume 0). */
  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    this.sync();
  }

  /** How the race stands for this car now, for a piece that follows it. */
  followRace(world: WorldState, carId: number): void {
    this.mood = raceMood(world, carId, this.mood);
  }

  voiceCount(): number {
    return this.leaving.reduce((n, { rig }) => n + rig.voiceCount, this.rig.voiceCount);
  }

  /** The original piece whose turn it is. */
  score(): Score {
    return this.sequencer.score;
  }

  /** Which engine is effectively producing sound for the current source / load state. */
  mode(): 'original' | FileSource | 'none' {
    if (this.source === 'off') return 'none';
    if (isFileSource(this.source)) {
      if (this.fileSource !== this.source) return 'none';
      if (this.customState === 'ready') return this.source;
      if (this.customState === 'idle' || this.customState === 'loading') return 'none';
    }
    return 'original';
  }

  /** Schedule the notes due inside the look-ahead window (called by the timer; public for tests). */
  tick(): void {
    if (this.timer === null || this.disposed) return;
    const ctx = this.ctx;
    if (ctx.state === 'closed') return;
    const now = ctx.currentTime;
    this.sweep(now);
    const over = this.advance(now, this.scores[this.scene].length > 1 ? TURN_SECONDS : Infinity);
    if (over === null) return;
    this.nextPiece(over, TURN_FADE, over);
    this.advance(now);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.loadToken += 1;
    this.unsubscribe();
    this.stopTimer();
    for (const { rig } of this.leaving) rig.dispose();
    this.leaving = [];
    this.rig.dispose();
    if (this.custom) releaseNodes([this.custom.src, this.custom.gain]);
    this.custom = null;
  }

  // ───────────────────────────── source management ─────────────────────────────

  private sync(): void {
    if (this.disposed) return;
    if (isFileSource(this.source)) {
      if (this.fileSource !== this.source) this.resetFile(this.source);
      if (this.customState === 'idle') void this.loadCustom();
    }
    const mode = this.mode();
    if (this.active && mode === 'original') this.startTimer();
    else this.stopTimer();
    if (this.active && (mode === 'custom' || mode === 'bundled')) this.startCustom();
    else this.stopCustom();
  }

  private advance(now: number, turn?: number): number | null {
    const rig = this.rig;
    return this.sequencer.advance(now, LOOKAHEAD, (e, t) => void rig.play(e, t), this.mood, turn);
  }

  /** The scene's next original piece: its first bar at `start`. While music plays the old one fades out from `from`. */
  private nextPiece(from: number, fade: number, start: number): void {
    const list = this.scores[this.scene];
    const turn = (this.turns[this.scene] + 1) % list.length;
    this.turns[this.scene] = turn;
    if (this.timer === null) this.rig.dispose();
    else {
      this.rig.fade(from, fade);
      this.leaving.push({ rig: this.rig, until: from + fade });
    }
    this.sequencer = new MusicSequencer(list[turn]);
    this.sequencer.start(start);
    this.rig = new Rig(this.shared, this.out, this.sequencer.score);
  }

  private sweep(now: number): void {
    this.rig.sweep(now);
    for (const { rig, until } of this.leaving) if (until < now) rig.dispose();
    this.leaving = this.leaving.filter(({ until }) => until >= now);
  }

  private startTimer(): void {
    if (this.timer !== null) return;
    this.sequencer.start(this.ctx.currentTime + START_DELAY);
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.tick();
  }

  private stopTimer(): void {
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
    const stopAt = this.ctx.currentTime + STOP_DELAY;
    this.rig.stop(stopAt);
    for (const { rig } of this.leaving) rig.stop(stopAt);
  }

  /** Forget the decoded file (another file source, the stored file changed, another playlist track). */
  private resetFile(source: FileSource): void {
    this.loadToken += 1;
    this.stopCustom();
    this.customBuffer = null;
    this.customOffset = 0;
    this.customState = 'idle';
    this.fileSource = source;
  }

  /** Scene change: keep the playing track when it belongs to the new scene too, else load the scene's track. */
  private async rechooseTrack(): Promise<void> {
    const token = this.loadToken;
    const current = this.fileKey;
    let choice: BundledChoice | null = null;
    try {
      choice = await this.bundled.choose(this.scene, current, false);
    } catch {
      // treated like a different track: the reload reports the problem
    }
    if (token !== this.loadToken || this.disposed) return;
    if (choice && choice.url === current) {
      this.fileLoop = choice.loop;
      if (this.custom) this.custom.src.loop = choice.loop;
      return;
    }
    this.resetFile('bundled');
    this.sync();
  }

  /** A playlist track played to its end: the scene's next one. */
  private nextTrack(): void {
    if (this.disposed || this.fileSource !== 'bundled') return;
    this.loadToken += 1;
    this.customBuffer = null;
    this.customOffset = 0;
    void this.loadCustom(true);
  }

  private onFileChanged(): void {
    if (this.fileSource !== 'custom') return;
    this.resetFile('custom');
    this.sync();
  }

  private async loadCustom(advance = false): Promise<void> {
    const token = ++this.loadToken;
    const bundled = this.fileSource === 'bundled';
    this.customState = 'loading';
    let name = '';
    try {
      let stored: StoredMusic | null;
      if (bundled) {
        const choice = await this.bundled.choose(this.scene, this.fileKey, advance);
        if (token !== this.loadToken) return;
        name = choice?.title ?? '';
        stored = choice ? await this.bundled.load(choice) : null;
        this.fileKey = choice?.url ?? null;
        this.fileLoop = choice?.loop ?? true;
      } else {
        stored = await this.load();
        this.fileLoop = true;
      }
      if (token !== this.loadToken) return;
      if (!stored) {
        // no user file / no playlist installed (the default source): play the original track quietly
        this.customState = 'unavailable';
        this.sync();
        return;
      }
      name = stored.name;
      if (typeof this.ctx.decodeAudioData !== 'function') throw new Error('decode');
      // decodeAudioData detaches the buffer it is given: decode a copy
      const buffer = await this.ctx.decodeAudioData(stored.data.slice(0));
      if (token !== this.loadToken) return;
      this.customBuffer = buffer;
      this.customState = 'ready';
      reportMusicError(null);
    } catch (err) {
      if (token !== this.loadToken) return;
      this.customState = 'unavailable';
      reportMusicError(
        name
          ? `無法解碼「${name}」（可能是不支援的格式或檔案損毀），已改播原創音樂`
          : `${err instanceof Error ? err.message : '無法讀取音樂檔'}，已改播原創音樂`,
      );
    }
    this.sync();
  }

  private startCustom(): void {
    const buffer = this.customBuffer;
    if (this.custom || !buffer || !(buffer.duration > 0)) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = this.fileLoop;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(1, now + CUSTOM_FADE);
    src.connect(gain).connect(this.out);
    const offset = this.customOffset % buffer.duration;
    src.start(now, offset);
    const playback: CustomPlayback = { src, gain, startedAt: now, offset };
    this.custom = playback;
    // only a track that plays to its end gets here: stopCustom() replaces the handler first
    src.onended = () => {
      if (this.custom !== playback) return;
      this.custom = null;
      releaseNodes([src, gain]);
      this.nextTrack();
    };
  }

  private stopCustom(): void {
    const c = this.custom;
    if (!c) return;
    this.custom = null;
    const now = this.ctx.currentTime;
    const duration = c.src.buffer?.duration ?? 0;
    this.customOffset = duration > 0 ? (c.offset + Math.max(0, now - c.startedAt)) % duration : 0;
    c.gain.gain.cancelScheduledValues(now);
    c.gain.gain.setValueAtTime(1, now);
    c.gain.gain.linearRampToValueAtTime(0, now + CUSTOM_FADE);
    c.src.onended = () => releaseNodes([c.src, c.gain]);
    c.src.stop(now + CUSTOM_FADE + 0.05);
  }
}
