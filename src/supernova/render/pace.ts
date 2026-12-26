import { AdaptiveResolution } from '../../render/core/post';
import type { RenderTier } from './quality';

/** Share of the time between two pictures that the GPU may take, with room for the browser: 7.3 ms at 120 pictures a second. */
const BUDGET = .88;
/** Share of it from which on the pictures wait in line for the GPU. */
const FULL = .95;
/** After a step up a picture must still be this far inside the budget, or the next sample would undo it; so it is one step at a time. */
const HEADROOM = .85;
/**
 * What the GPU does whatever the size (vertices, shadow maps, the sky), as a multiple of what the pixels of the full size take:
 * 0.75 to 3.7 on an Apple M2 Pro. With the least of them the next size is never too large.
 */
const FIXED = .75;
const STEP = .05;
/** For so long (ms) there must have been room for a larger size, or a load that comes and goes would take the size with it. */
const CALM = 6000;
/** Pictures looked at before each decision, and passed over after a change. */
const WINDOW = 45, SETTLE = 6;
/** Refreshes of the screen that tell how often it has one, and those left without a picture to see it when the GPU is behind. */
const WATCHED = 60, LOOKS = 6;
/**
 * The pace does not hold when more than this share of the pictures comes late, or the GPU is full, in so many windows on end. When
 * the GPU has time to spare it is the rest of the game that is late, or the machine is busy with something else. That passes, so it
 * has to last.
 */
const LATE = .15, UNEVEN = 3, LASTING = 12;
/** Fewest pictures a second to which the pace goes down to be even: a machine that cannot do that needs a lower quality instead. */
const LEAST_RATE = 55;
/** After so long (ms) a pace that went down is tried again, and after twice as long, up to the second, when it did not hold for that long. */
const AGAIN = 15_000, AGAIN_MOST = 480_000;

type Limits = Pick<RenderTier, 'minScale' | 'frameRate'>;

/**
 * Which refreshes of the screen get a picture, and the share of the full width and height it is drawn at, so that every picture
 * is done when the next one starts. A GPU that gets more than it can do lets pictures wait in line. What the player does then
 * shows later by the length of that line, which comes and goes, and some refreshes have nothing new to show.
 *
 * GPU time is a fixed part and one in proportion to the pixels, so the next size can be predicted instead of tried. When the
 * smallest size is still too much for every refresh, every second one gets a picture: fewer at even distances look smoother than
 * more at uneven ones. A player who has chosen how many he wants gets them in their full size first, and smaller ones only when
 * that is not enough.
 */
export class Pace {
  scale = 1;
  /** the smallest size, and the pictures a second that the player wants (Infinity: one for every refresh) */
  private min = 1;
  private rate = Infinity;
  /** time (ms) between two refreshes, the last one, and the times between the last ones */
  private refresh = 1000 / 60;
  private refreshedAt = NaN;
  private readonly gaps: number[] = [];
  /** refreshes still to be left without a picture, and whether that has been done (it is seen: once is enough) */
  private looking = 0;
  private looked = false;
  /** one refresh in so many gets a picture, and the most that still are as many as the player wants */
  private every = 1;
  private enough = 1;
  private shownAt = NaN;
  /** time (ms) of the last picture on the GPU, and that of the game from a refresh until its picture is handed over (running mean) */
  private took = 0;
  private busy = 0;
  /** the window: pictures, those that came late, and their GPU time */
  private pictures = -SETTLE;
  private late = 0;
  private gpu = 0;
  private timings = 0;
  private uneven = 0;
  /** when there was last no room for a larger size */
  private tight = -Infinity;
  private again = 0;
  private hold = AGAIN;
  /** Without a GPU timer frame intervals drive the controller of the WebGL edition, which holds 60 a second at most. */
  private readonly intervals = new AdaptiveResolution();

  constructor(limits: Limits) { this.follow(limits); }

  /** Changed settings. Without a rate the pictures keep their full size. */
  follow({ minScale, frameRate }: Limits) {
    this.min = frameRate > 0 ? minScale : 1;
    this.rate = frameRate || Infinity;
    this.scale = Math.max(this.min, this.scale);
    this.intervals.minScale = this.min;
    this.intervals.frameRate = Math.min(60, this.rate);
    this.begin();
  }

  /** Asked once a refresh: does the one at `at` (ms) get a picture? */
  due(at: number): boolean {
    this.watch(at);
    if (this.looking) {
      if (!--this.looking) this.look();
      return false;
    }
    const { every, refresh } = this, since = at - this.shownAt;
    if (every > 1 && since < (every - .5) * refresh) return false;
    this.shownAt = at;
    if (++this.pictures > 0 && since > (every + .5) * refresh) this.late++;
    if (this.pictures >= WINDOW) this.judge(at);
    return true;
  }

  /** The game has handed the picture of the last refresh over to the GPU, at `now` (ms). */
  handed(now: number) { this.busy += .1 * (now - this.shownAt - this.busy) || 0; }

  /** GPU time of one picture (ms). */
  timed(ms: number) {
    this.took = ms;
    if (this.pictures <= 0) return;
    this.gpu += ms;
    this.timings++;
  }

  /** Time since the last picture (s), for devices that cannot time the GPU. */
  untimed(seconds: number) {
    if (this.intervals.sample(seconds)) this.scale = Math.max(this.min, this.intervals.scale);
  }

  private begin() {
    this.every = 1;
    // (59.9 is as good as 60)
    this.enough = Math.max(1, Math.floor(1000 / this.refresh / this.rate + .1));
    this.again = 0;
    this.hold = AGAIN;
    this.looked = false;
    this.settle();
  }

  private settle() {
    this.pictures = -SETTLE;
    this.late = this.gpu = this.timings = 0;
  }

  /** How often the screen has a refresh. */
  private watch(at: number) {
    const gap = at - this.refreshedAt;
    this.refreshedAt = at;
    if (!(gap > 1)) return;
    if (this.gaps.push(gap) < WATCHED) return;
    const refresh = this.gaps.sort((a, b) => a - b)[WATCHED >> 2], times = refresh / this.refresh;
    this.gaps.length = 0;
    if (Math.abs(times - 1) < .08) return;
    // a browser passes refreshes over while the game or the GPU has not done with the last pictures: that says nothing of the screen
    if (times > 1.4 && Math.max(this.took, this.busy) > .9 * this.refresh) return;
    this.refresh = refresh;
    this.begin();
  }

  /**
   * With pictures waiting in line for the GPU the browser passes refreshes over, all of them alike when a picture takes nearly two:
   * a screen of 120 Hz looks like one of 60. Once the line is empty the refreshes come as the screen has them.
   */
  private look() {
    const refresh = this.gaps.sort((a, b) => a - b)[1];
    this.gaps.length = 0;
    if (!(refresh < .92 * this.refresh)) return;
    this.refresh = refresh;
    this.begin();
  }

  /** GPU time (ms) that a picture may take when one refresh in `every` gets one. */
  private budget(every: number) { return BUDGET * this.refresh * every; }

  /** The size at which a picture that takes `whole` ms in its full size fits into `budget`. */
  private fitting(whole: number, budget: number) { return Math.sqrt(Math.max(0, HEADROOM * budget / whole * (FIXED + 1) - FIXED)); }

  private judge(at: number) {
    const { every, enough, scale, refresh } = this, ms = this.timings ? this.gpu / this.timings : NaN;
    const whole = ms * (FIXED + 1) / (FIXED + scale ** 2), fits = this.fitting(whole, this.budget(Math.max(every, enough)));
    const slow = ms > this.budget(every), full = ms > FULL * refresh * every, late = this.late > LATE * this.pictures;
    this.pictures = this.late = this.gpu = this.timings = 0;
    this.uneven = full || late ? this.uneven + 1 : 0;
    if (full && every < enough) { this.change(every + 1, NaN, at); return; }
    if (!(fits >= scale + STEP)) this.tight = at;
    const next = slow && every >= enough ? Math.min(scale - STEP, fits) : at - this.tight >= CALM ? scale + STEP : scale;
    const fewer = every < enough || 1000 / (refresh * (every + 1)) >= LEAST_RATE;
    // (in the end no smaller size is looked at when the smallest is too much as well)
    const lost = fewer && this.uneven >= UNEVEN && whole * (FIXED + this.min ** 2) / (FIXED + 1) > FULL * refresh * every;
    if (!lost && next !== scale && this.resize(next)) { this.settle(); return; }
    if (slow && !fewer && every === 1 && !this.looked) {
      this.looked = true;
      this.looking = LOOKS;
      this.gaps.length = 0;
      return;
    }
    if (this.uneven) {
      if (fewer && this.uneven >= (full ? UNEVEN : LASTING)) this.change(every + 1, whole, at);
    } else if (at < this.again) return;
    else if (every === 1) this.hold = AGAIN;
    else if (this.busy < FULL * refresh * (every - 1) && (every > enough || !(this.fitting(whole, this.budget(every - 1)) < 1))) {
      // Only a try tells whether the GPU can do more: with time to spare it turns slower, and a picture takes longer than it would.
      this.hold = Math.min(AGAIN_MOST, 2 * this.hold);
      this.change(every - 1, NaN, at);
      this.uneven = UNEVEN - 1;
    }
  }

  /** From now on one refresh in `every` gets a picture, at the size that fits one of `whole` ms. */
  private change(every: number, whole: number, at: number) {
    this.every = every;
    this.again = at + this.hold;
    if (whole) this.resize(this.fitting(whole, this.budget(Math.max(every, this.enough))));
    this.settle();
  }

  /** To the step below `scale`. Returns whether that is another size than now. */
  private resize(scale: number) {
    const next = Math.min(1, Math.max(this.min, Math.floor(scale / STEP + 1e-6) * STEP));
    if (Math.abs(next - this.scale) < STEP / 2) return false;
    this.scale = next;
    return true;
  }
}
