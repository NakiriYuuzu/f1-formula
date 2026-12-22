/**
 * What a replay looks up after a jump, so that the moment it lands on looks as if it had been played: the smoke of the last
 * seconds, and before them, in larger steps, whatever broke and lies about. That takes some tens of milliseconds. While the
 * replay bar is dragged only the last instant is looked up, and the rest once the bar stands still.
 */
import type { RaceView } from '../pose';
import type { EffectsRecorder } from './recorder';
import { STAY } from './wreckage';

/** How far to look back: as far as anything can be seen to last, or an instant. */
export type Recall = 'all' | 'moment';
/** Jumps closer together than this come from somebody who drags the bar (ms). */
const DRAGGED = 150;

/** Tells jump by jump what to look up. */
export class Jumps {
  private last = -Infinity;
  private owed = false;

  /** `now` is the time on the wall (ms), not that of the race. */
  next(jumped: boolean, now: number): Recall | undefined {
    const rested = now - this.last >= DRAGGED;
    if (jumped) this.last = now;
    else if (!this.owed || !rested) return;
    this.owed = !rested;
    return rested ? 'all' : 'moment';
  }
}

/** Steps per second, and every how many of them is enough for what lies about. The same steps after every jump give the same picture. */
const STEPS = 30, COARSE = 3;
/** As far back as anything flies, and an instant (s). */
const FLIES = 4.5, INSTANT = .4;

export class Past {
  /** Between these race times everything that broke is known. */
  private from = -Infinity;
  private to = NaN;
  private dragged = false;

  constructor(private readonly recorder: EffectsRecorder) {}

  look(how: Recall, time: number, history: NonNullable<RaceView['history']>) {
    const { recorder } = this;
    const recall = (step: number, coarse = false) => {
      const then = history(step / STEPS);
      if (then) recorder.record(then.time, then.cars, then.wet, then.control, coarse);
    };
    this.dragged = how === 'moment';
    if (this.dragged) this.to = Math.min(this.to, time);
    else {
      let start = Math.min(time, this.to), hurt = Infinity;
      if (!(this.from <= time - STAY && time - start < STAY)) {
        recorder.forget(-Infinity);
        this.from = start = time - STAY;
        // Before the recording begins there is nothing to know.
        if ((history(start)?.time ?? start) > start + 1e-3) this.from = -Infinity;
      }
      for (let step = Math.ceil(start * STEPS / COARSE) * COARSE; step / STEPS < time - FLIES; step += COARSE) {
        const now = history(step / STEPS)?.cars.reduce((sum, car) => 'damage' in car ? sum + car.damage.frontWing + car.damage.rearWing + (car.damage.floor ?? 0) + (car.damage.suspension ?? 0) : sum, 0) ?? 0;
        // Something broke since the last look: when and where, to a single step.
        if (now > hurt + .01) for (let fine = step - COARSE + 1; fine < step; fine++) recall(fine, true);
        hurt = now;
        recall(step, true);
      }
    }
    for (let step = Math.ceil((time - (this.dragged ? INSTANT : FLIES)) * STEPS); step / STEPS < time; step++) recall(step);
  }

  /** The race has been followed up to here. */
  reached(time: number) { if (!this.dragged) this.to = time; }
}
