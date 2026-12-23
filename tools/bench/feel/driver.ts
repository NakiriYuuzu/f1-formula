/**
 * A person at the wheel: he sees the car as it was a moment ago (his reaction time), works out where it must be now from
 * what he has steered since and what the car usually makes of that, looks down the road, and asks his hands for what he
 * wants. He knows his car (skill.ts) but not its state: a slide is news to him a reaction time after it began.
 */
import type { Cockpit, Wish } from './cockpit';
import type { dice } from './signal';
import type { Skill } from './skill';
import type { Preset, Reading, Tree } from './tree';

/** Where the road goes. Right-positive. */
export interface Course {
  /** distance along it of the place abeam of a point (near the last one) */
  place(x: number, z: number): number;
  /** the point he wants to drive over at a distance, and the speed (m/s) he wants there */
  aim(s: number): { x: number; z: number };
  pace(s: number): number;
}

/** Body slip (rad) at which the car has turned round for any driver. */
export const SPIN = 0.5;
/** Rear slip over the tyre's peak at which he feels the rear go. */
const FELT = 1.1;

type Seen = Omit<Reading, 'ay' | 't'> & { t: number; accel: number; usual: number; turned: number };

export class Driver {
  private readonly past: Seen[] = [];
  private drift = 0;
  private bias = 0;
  /** yaw rate he expects of the steering so far, and all of it summed up (rad) */
  private usual = 0;
  private turned = 0;
  readonly wish: Wish = { steer: 0, throttle: 0, brake: 0 };
  /** seconds he spent catching the rear */
  catching = 0;

  constructor(
    private readonly tree: Tree,
    private readonly spec: any,
    private readonly skill: Skill,
    private readonly preset: Preset,
    private readonly cockpit: Cockpit,
    private readonly rng: ReturnType<typeof dice>,
    private readonly reaction: number,
    /** how far (m) he strays from the line he wants, and by what share he misjudges a speed */
    private readonly stray = 0.25,
    private readonly misjudge = 0.01,
  ) {}

  /** Forget what was before (the car was put somewhere else). */
  blink(): void {
    this.past.length = 0;
    this.usual = 0;
  }

  /** What the car shows him now; what he then wants (`wish`). */
  think(now: Omit<Reading, 'ay' | 't'>, dt: number, course: Course): Wish {
    const { past, wish, reaction, spec, skill } = this;
    const { t } = this.cockpit, last = past.at(-1);
    this.usual += (now.speed * skill.bendFor(now.speed, this.cockpit.given.steer) - this.usual) * (1 - Math.exp(-dt / Math.max(0.02, skill.lag(now.speed))));
    this.turned += this.usual * dt;
    past.push({ ...now, t, accel: last && t > last.t ? (now.speed - last.speed) / (t - last.t) : 0, usual: this.usual, turned: this.turned });
    while (past.length > 1 && past[1].t <= t - reaction) past.shift();
    const seen = past[0], late = t - seen.t;
    // where he must be by now: turned as his steering turns the car, plus whatever he saw it do beyond that
    const odd = seen.r - seen.usual, turn = this.turned - seen.turned + odd * late, r = this.usual + odd;
    const yaw = seen.yaw - turn, path = seen.yaw - seen.beta - turn / 2;
    const speed = Math.max(1, seen.speed + seen.accel * late), far = (seen.speed + speed) / 2 * late;
    const x = seen.x + Math.sin(path) * far, z = seen.z + Math.cos(path) * far;
    const s = course.place(x, z);

    const slow = 1 - Math.exp(-dt / 1.5);
    this.drift += (this.rng.normal(this.stray) - this.drift) * slow * 1.4;
    this.bias += (this.rng.normal(this.misjudge) - this.bias) * slow * 1.4;
    const aim = course.aim(s + 8 + 0.42 * speed);
    // (he looks along the way the car goes, not along its nose)
    const way = yaw - seen.beta, sin = Math.sin(way), cos = Math.cos(way);
    const ahead = (aim.x - x) * sin + (aim.z - z) * cos, right = (aim.z - z) * sin - (aim.x - x) * cos + this.drift;
    const bend = (2 * right) / (ahead * ahead + right * right);
    // the steering the bend takes, and half of what would put his turning right again
    wish.steer = skill.steerFor(speed, bend) + (0.5 * (bend * speed - r)) / skill.gain(speed);

    const lookahead = [0, 0.06, 0.12, 0.18].map((a) => course.pace(s + speed * a));
    const want = Math.min(...lookahead) * (1 + this.bias);
    const over = speed - want;
    wish.brake = over > 0.7 ? (this.cockpit.device === 'pad' ? Math.min(1, 0.35 + over * 0.25) : 1) : 0;
    wish.throttle = over < -0.3 ? (this.cockpit.device === 'pad' ? Math.min(1, 0.3 - over * 0.4) : 1) : 0;
    // what the assists do not do he does himself: no more of a pedal than the tyres can take beside the bend
    const { abs, traction } = this.tree.defaults.ASSIST_PRESETS[this.preset];
    const spare = Math.sqrt(1 - 0.9 * Math.min(1, (speed * speed * Math.abs(bend)) / skill.most(speed)) ** 2);
    if (traction === 'off') wish.throttle = Math.min(wish.throttle, 0.9 * spare * skill.foot(speed, 'throttle'));
    if (!abs) wish.brake = Math.min(wish.brake, 0.9 * spare * skill.foot(speed, 'brake'));

    // the rear has gone: off the pedals, wheels to where the car is going, against the turning
    const slide = Math.abs(seen.rear) / this.tree.peak(spec);
    if (slide > FELT && seen.speed > 8) {
      this.catching += dt;
      Object.assign(wish, save(skill, speed, seen.beta + (seen.beta - (past[1] ?? seen).beta), seen.r));
    }
    wish.steer = Math.max(-1, Math.min(1, wish.steer));
    return wish;
  }
}

/** A normal correction: pedals up, the front wheels point where the car goes, a little more against its turning. */
export function save(skill: Skill, speed: number, beta: number, r: number): Wish {
  return { steer: skill.steerTo(speed, beta - 0.1 * r), throttle: 0, brake: 0 };
}
