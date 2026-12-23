import { angleDiff } from '../../core/math';

/**
 * What a camera looks through when it rains: drops land, sit, merge, run down, are blown outwards by the air, leave beads behind and
 * are wiped off. Lengths are millimetres on the glass, from the middle of the picture, up and to the right.
 *
 * A camera focused far away sees each point of the glass as a disc as wide as its opening, which is the angle opening / distance. All
 * lenses follow from these two numbers, see render/wgsl/lens.wgsl: the wider that angle against a drop, the fainter the drop.
 */
export type Glass = 'lens' | 'tcam' | 'nose' | 'visor';
interface Pane {
  /** from the opening of the lens to the glass, and how wide it is open (mm) */
  distance: number; opening: number;
  /** drops that land in a second in heavy rain at rest, and how many more at 60 m/s; their mean size */
  lands: number; driven: number; size: number;
  /** how hard the air of driving pushes them, and where it parts: so many times half the height of the glass below its middle */
  blown: number; parts: number;
  /** seconds from one tear-off or wipe to the next. 0: none */
  wiped: number;
  /** after a cut it has been out in this weather for so long (s) */
  out: number;
  /** the haze of fine water over all of it in heavy rain */
  veil: number;
}
/** An onboard camera: a lens of 4 mm at f/4 (estimated), 13 mm behind its cover (estimated). It blurs drops by 4.4 degrees. */
const COVER: Pane = { distance: 13, opening: 1, lands: 4, driven: 26, size: .6, blown: 1.9, parts: 0, wiped: 0, out: 4, veil: .07 };
export const PANES: Record<Glass, Pane> = {
  /** Before the camera of a broadcast: its opening follows from the zoom, see openingOf(). At the 68 degrees of the chase camera it blurs drops by 10 degrees, a long lens by so much that none shows. */
  lens: { distance: 35, opening: 0, lands: .5, driven: 0, size: .9, blown: 0, parts: 0, wiped: 41, out: 14, veil: .05 },
  tcam: COVER,
  nose: { ...COVER, driven: 30, veil: .09 },
  /**
   * The cockpit view is the helmet camera of the broadcast, not the eye: it is the only one there are pictures of, and the exposure, the
   * curve and the shutter are those of a camera too. It is 8 mm across and sits at eye level in the padding of the helmet, so its lens is
   * open 1.5 mm at most (estimated) and the visor is 5 cm away: 1.7 degrees. An eye, open 4 mm, would blur them by 4.6.
   */
  visor: { distance: 50, opening: 1.5, lands: 8, driven: 60, size: .36, blown: 2.2, parts: 1.4, wiped: 29, out: 4, veil: .07 },
};
/** A broadcast camera works at f/2.8 in the rain, its front lens is 70 mm wide at most. `zoom`: 1 / tangent of half its angle of view, over the 24 mm of a photograph. */
export const openingOf = (glass: Glass, zoom: number) => PANES[glass].opening || Math.min(70, 12 * zoom / 2.8);
/** Half the height of the glass on which drops live, by its distance: 70 degrees. */
export const VIEW = .7;

export const DROPS = 128, DROP_FLOATS = 8;
const STEP = 1 / 60;
/** A wipe takes so long (s). A drop is flat after so long. */
const WIPE = .28, LANDING = .1;
/** The smallest a drop gets, for an opening of 1 mm: it hides 3 % of the light. The largest that lands (mm). */
const SMALLEST = .09, LARGEST = 1.8;
/** Lateral grip in g that a turn of the car never exceeds, and how long it takes to reach the drops (s). */
const TURNING = 6, FOLLOWS = .1;

/** 0..1, the same for the same numbers. */
function random(a: number, b: number, c: number) {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x5bd1, 0xc2b2ae35) ^ Math.imul(c + 1, 0x27d4eb2f);
  h = Math.imul(h ^ h >>> 15, 0x2c1b3c6d);
  h = Math.imul(h ^ h >>> 12, 0x297a2d39);
  return ((h ^ h >>> 15) >>> 0) / 2 ** 32;
}

interface Drop { x: number; y: number; r: number; vx: number; vy: number; age: number; run: number; id: number; bead: boolean }
export interface Weather {
  /** race time (s) */
  time: number;
  /** drops that reach the glass, 0..1 */
  rain: number;
  /** of the car (m/s), and its heading */
  speed: number; yaw: number;
  /** width of the picture by its height */
  aspect: number;
}

/** The glass of one view. The same race gives the same drops, another seed other ones. */
export class WetGlass {
  drops: Drop[] = [];
  private tick = NaN;
  private last?: Weather;
  /** what a corner throws the drops to the right with (g) */
  private aside = 0;
  constructor(readonly glass: Glass, readonly seed: number) {}

  update(now: Weather, cut: boolean) {
    const tick = Math.floor(now.time / STEP), { last } = this;
    const before = PANES[this.glass].out / STEP, passed = last ? now.time - last.time : 0;
    if (cut || !(tick >= this.tick) || tick - this.tick > before) {
      this.drops = [];
      this.tick = tick - before;
      this.aside = 0;
    } else if (passed > 0) {
      const turn = now.speed * angleDiff(last!.yaw, now.yaw) / passed / 9.81;
      this.aside += (Math.min(TURNING, Math.max(-TURNING, turn)) - this.aside) * Math.min(1, passed / FOLLOWS);
    }
    this.last = now;
    while (this.tick < tick) this.step(++this.tick, now);
  }

  private step(tick: number, { rain, speed, aspect }: Weather) {
    const { distance, opening, lands, driven, size, blown, parts, wiped } = PANES[this.glass], { seed, aside } = this, half = VIEW * distance, wide = half * aspect;
    const smallest = SMALLEST * (opening || 1), fast = blown && Math.min(1.4, Math.abs(speed) / 60), push = blown * fast * fast;
    const seconds = tick * STEP + 11 * seed, wipe = wiped && seconds % wiped < WIPE ? (seconds % wiped / WIPE * 2.4 - 1.2) * wide : -Infinity;
    const beads: Drop[] = [], many = this.drops.length - .85 * DROPS;
    for (const [i, drop] of this.drops.entries()) {
      drop.age += STEP;
      const { x, y, r, id } = drop;
      // Behind the edge of a wipe they are gone within a few pictures, and so are the oldest when there is no room for more.
      if (x < wipe || i < many) drop.r *= .7;
      // Fast air dries what is too small for it to push along.
      drop.r -= (drop.bead ? .22 * (.4 + fast) : .12 * fast * fast) * STEP;
      if (drop.bead) continue;
      // The air runs outwards over the glass, the weight pulls down and out of a corner, and the edge of the drop holds on.
      const up = y + parts * half, away = Math.hypot(x, up) + 1e-6, air = push * r * (.3 + away / half), weight = .35 * r * r;
      const fx = air * x / away + (blown ? weight * aside : 0), fy = air * (up / away + .15) - weight;
      const force = Math.hypot(fx, fy), hold = .8 + .6 * random(id, 1, seed);
      const pace = force > hold ? Math.min(half * 3, half * 1.8 * (force - hold)) * (.25 + 1.5 * random(id, tick >> 3, seed)) / force : 0;
      drop.vx = fx * pace;
      drop.vy = fy * pace;
      drop.x += drop.vx * STEP;
      drop.y += drop.vy * STEP;
      drop.run += Math.hypot(drop.vx, drop.vy) * STEP;
      if (drop.run > 3 * r) {
        drop.run = 0;
        const left = r * (.16 + .16 * random(id, tick, 3));
        if (left > smallest) beads.push({ x: x + .4 * r * (random(id, tick, 4) - .5), y, r: left, vx: 0, vy: 0, age: LANDING, run: 0, id: tick, bead: true });
        drop.r = Math.cbrt(r ** 3 - 2 * left ** 3);
      }
    }
    this.drops.push(...beads);
    const chance = rain * (lands + driven * fast) * STEP;
    for (let k = 0; k < 2; k++) {
      if (random(tick, seed, 10 * k) >= chance / 2) continue;
      const r = Math.min(LARGEST, size * (.55 - Math.log(1 - .999 * random(tick, seed, 10 * k + 1))));
      this.drops.push({ x: (2 * random(tick, seed, 10 * k + 2) - 1) * wide, y: (2 * random(tick, seed, 10 * k + 3) - 1) * half, r, vx: 0, vy: 0, age: 0, run: 0, id: 2 * tick + k, bead: false });
    }
    this.merge();
    this.drops = this.drops.filter(({ x, y, r }) => r > smallest && Math.abs(x) < wide + 2 * r && Math.abs(y) < half + 2 * r);
    if (this.drops.length > DROPS) this.drops.splice(0, this.drops.length - DROPS);
  }

  /** Drops that touch become one: within a few pictures the larger draws the smaller in. */
  private merge() {
    const { drops } = this;
    for (let i = 0; i < drops.length; i++) for (let j = i + 1; j < drops.length; j++) {
      const a = drops[i], b = drops[j], reach = .85 * (a.r + b.r);
      if (Math.abs(a.x - b.x) > reach || (a.x - b.x) ** 2 + (a.y - b.y) ** 2 > reach * reach) continue;
      const [large, small] = a.r >= b.r ? [a, b] : [b, a], flows = .35 * small.r ** 3, share = flows / (large.r ** 3 + flows);
      const dx = small.x - large.x, dy = small.y - large.y;
      large.x += dx * share;
      large.y += dy * share;
      small.x -= dx * .25;
      small.y -= dy * .25;
      large.r = Math.min(LARGEST * 1.25, Math.cbrt(large.r ** 3 + flows));
      small.r = Math.cbrt(small.r ** 3 - flows);
    }
  }

  /** Fills `list` for wgsl/lens.wgsl: middle, radius, how much of it has landed, the way it runs in its own lengths. Returns how many. */
  write(list: Float32Array, time: number) {
    const since = time - this.tick * STEP;
    this.drops.forEach(({ x, y, r, vx, vy, age }, i) => {
      const pace = Math.hypot(vx, vy), long = pace && Math.min(.9, pace / (40 * r)) / pace;
      list.set([x + vx * since, y + vy * since, r, Math.min(1, (age + STEP) / LANDING), vx * long, vy * long], i * DROP_FLOATS);
    });
    return this.drops.length;
  }
}
