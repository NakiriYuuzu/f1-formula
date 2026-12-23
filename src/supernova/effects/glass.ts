/**
 * What a camera looks through when it rains: drops land, sit, merge, run down, are blown outwards by the air, leave beads behind and
 * are wiped off. Lengths are millimetres on the glass, from the middle of the picture, up and to the right. A camera focused far away
 * sees each point of the glass as a disc as wide as its opening, so only onboard cameras and a visor show drops as drops.
 */
export type Glass = 'lens' | 'tcam' | 'nose' | 'visor';
interface Pane {
  /** half the height of the glass that the picture shows at a field of view of 68 degrees, and how wide the lens is open */
  half: number; opening: number;
  /** drops that land in a second in heavy rain at rest, and how many more at 60 m/s; their mean size */
  lands: number; driven: number; size: number;
  /** how hard the air of driving pushes them */
  blown: number;
  /** seconds from one tear-off or wipe to the next. 0: none */
  wiped: number;
  /** after a cut it has been out in this weather for so long (s) */
  out: number;
  /** the haze of fine water over all of it in heavy rain */
  veil: number;
}
const COVER: Pane = { half: 9, opening: 1, lands: 4, driven: 26, size: .6, blown: 1.9, wiped: 0, out: 4, veil: .07 };
export const PANES: Record<Glass, Pane> = {
  lens: { half: 40, opening: 30, lands: .5, driven: 0, size: 3, blown: 0, wiped: 41, out: 14, veil: .05 },
  tcam: COVER,
  nose: { ...COVER, opening: 1.1, driven: 30, veil: .09 },
  visor: { half: 20, opening: 1.3, lands: 9, driven: 60, size: .7, blown: 2.2, wiped: 29, out: 4, veil: .07 },
};

export const DROPS = 128, DROP_FLOATS = 8;
const STEP = 1 / 60;
/** A wipe takes so long (s). A drop is flat after so long. */
const WIPE = .28, LANDING = .05;
/** The smallest a drop gets, the largest that lands (mm). */
const SMALLEST = .09, LARGEST = 1.8;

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
  /** of the car (m/s) */
  speed: number;
  /** width of the picture by its height */
  aspect: number;
}

/** The glass of one view. The same race gives the same drops, another seed other ones. */
export class WetGlass {
  drops: Drop[] = [];
  private tick = NaN;
  constructor(readonly glass: Glass, readonly seed: number) {}

  update(now: Weather, cut: boolean) {
    const tick = Math.floor(now.time / STEP);
    const before = PANES[this.glass].out / STEP;
    if (cut || !(tick >= this.tick) || tick - this.tick > before) {
      this.drops = [];
      this.tick = tick - before;
    }
    while (this.tick < tick) this.step(++this.tick, now);
  }

  private step(tick: number, { rain, speed, aspect }: Weather) {
    const { half, lands, driven, size, blown, wiped } = PANES[this.glass], { seed } = this, wide = half * aspect;
    const fast = Math.min(1.4, Math.abs(speed) / 60), push = blown * fast * fast;
    const seconds = tick * STEP + 11 * seed, wipe = wiped && seconds % wiped < WIPE ? (seconds % wiped / WIPE * 2.4 - 1.2) * wide : -Infinity;
    const beads: Drop[] = [];
    for (const drop of this.drops) {
      drop.age += STEP;
      const { x, y, r, id } = drop, away = Math.hypot(x, y) + 1e-6;
      if (drop.bead) { drop.r -= .22 * (.4 + fast) * STEP; continue; }
      // The air runs outwards over the glass, the weight pulls down, and the edge of the drop holds on.
      const air = push * r * (.3 + away / half), fx = air * x / away, fy = air * (y / away + .15) - (blown ? .35 : .012) * r * r;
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
        beads.push({ x: x + .4 * r * (random(id, tick, 4) - .5), y, r: left, vx: 0, vy: 0, age: LANDING, run: 0, id: tick, bead: true });
        drop.r = Math.cbrt(r ** 3 - 2 * left ** 3);
      }
    }
    this.drops.push(...beads);
    const chance = rain * (lands + driven * fast) * STEP;
    for (let k = 0; k < 2; k++) {
      if (random(tick, seed, 10 * k) >= chance / 2) continue;
      const r = Math.min(LARGEST * Math.max(1, size / .7), size * (.55 - Math.log(1 - .999 * random(tick, seed, 10 * k + 1))));
      this.drops.push({ x: (2 * random(tick, seed, 10 * k + 2) - 1) * wide, y: (2 * random(tick, seed, 10 * k + 3) - 1) * half, r, vx: 0, vy: 0, age: 0, run: 0, id: 2 * tick + k, bead: false });
    }
    this.merge();
    this.drops = this.drops.filter(({ x, y, r }) => r > SMALLEST && x > wipe && Math.abs(x) < wide + 2 * r && Math.abs(y) < half + 2 * r);
    // No room for more: the oldest go.
    if (this.drops.length > DROPS) this.drops.splice(0, this.drops.length - DROPS);
  }

  /** Drops that touch become one. */
  private merge() {
    const { drops } = this;
    for (let i = 0; i < drops.length; i++) for (let j = i + 1; j < drops.length; j++) {
      const a = drops[i], b = drops[j], reach = .85 * (a.r + b.r);
      if (!a.r || !b.r || Math.abs(a.x - b.x) > reach || (a.x - b.x) ** 2 + (a.y - b.y) ** 2 > reach * reach) continue;
      const [large, small] = a.r >= b.r ? [a, b] : [b, a], share = small.r ** 3 / (large.r ** 3 + small.r ** 3);
      large.x += (small.x - large.x) * share;
      large.y += (small.y - large.y) * share;
      large.r = Math.min(LARGEST * 1.25 * Math.max(1, PANES[this.glass].size / .7), Math.cbrt(large.r ** 3 + small.r ** 3));
      small.r = 0;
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
