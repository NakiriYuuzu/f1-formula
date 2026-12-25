import type { BuiltTrack, RenderFrame } from '../../core/types';
import { projectToTrack } from '../../track/project';
import type { Post } from '../circuit/furniture';
import type { DrawCar } from '../pose';

/** What a post shows, on its light panel and with its flag. The numbers are those of wgsl/props.wgsl. */
export const SIGNAL = { none: 0, yellow: 1, doubleYellow: 2, vsc: 3, sc: 4, red: 5, green: 6, blue: 7, chequered: 8 } as const;
type Control = NonNullable<RenderFrame['raceControl']>;

/** Green for so long after a caution (s), and after a VSC (56.7). */
const GREEN_FOR = 6, GREEN_AFTER_VSC = 30;
/** A car about to be lapped is shown the blue flag by the posts so far ahead of it (m). */
const BLUE_REACH = 230;
/** The finish is flagged for so long after the winner (s), and shown by posts so close to the line (m). */
const FINISH_FOR = 240, FINISH_REACH = 320;

function caution({ mode, sectorFlags }: Control, sector: number): number {
  switch (mode) {
    case 'red': return SIGNAL.red;
    case 'sc': case 'scEnding': return SIGNAL.sc;
    case 'vsc': case 'vscEnding': return SIGNAL.vsc;
    default: return [SIGNAL.none, SIGNAL.yellow, SIGNAL.doubleYellow][sectorFlags[sector]] ?? SIGNAL.none;
  }
}

/** Follows race control. After a jump of the clock only the green that follows a caution is missing. */
export class Signals {
  private readonly shown: number[] = [];
  private readonly greenUntil: number[] = [];
  private time = NaN;
  private blue: number[] = [];
  private control?: Control;

  constructor(private readonly track: BuiltTrack) {}

  update(time: number, cars: readonly DrawCar[], control?: Control) {
    const jumped = !(time >= this.time && time - this.time < 2);
    this.time = time;
    this.control = control;
    for (let sector = 0; sector < this.track.sectorStarts.length; sector++) {
      const now = control ? caution(control, sector) : SIGNAL.none;
      if (jumped) this.greenUntil[sector] = -Infinity;
      else if (this.shown[sector] && !now) this.greenUntil[sector] = time + (this.shown[sector] === SIGNAL.vsc ? GREEN_AFTER_VSC : GREEN_FOR);
      this.shown[sector] = now;
    }
    this.blue = (control?.blue ?? []).flatMap(id => {
      const car = cars.find(c => 'carId' in c && c.carId === id);
      return car ? [projectToTrack(this.track, car.x, car.z, undefined, car.y).s] : [];
    });
  }

  get finished() { const { chequered } = this.control ?? {}; return chequered !== undefined && this.time >= chequered && this.time - chequered < FINISH_FOR; }

  at({ s, sector }: Pick<Post, 's' | 'sector'>): number {
    const { length } = this.track, ahead = (from: number, to: number) => ((to - from) % length + length) % length;
    if (this.shown[sector]) return this.shown[sector];
    if (this.finished && ahead(s, 0) < FINISH_REACH) return SIGNAL.chequered;
    if (this.blue.some(from => ahead(from, s) < BLUE_REACH)) return SIGNAL.blue;
    return this.time < this.greenUntil[sector] ? SIGNAL.green : SIGNAL.none;
  }
}
