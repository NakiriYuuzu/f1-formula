/** What people do who are not at work: spectators on their seats, engineers at their screens, the driver at the wheel. Pure functions of time. */
import { Vector3 } from 'three';
import { STEERING } from '../contract';
import { ALONG_RIM, grasp, grip } from './hands';
import { span } from './motion/math';
import { plant, reach, turn } from './rig';
import { JOINT_FLOATS, JOINTS, type Figure } from './skeleton';

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
const SIDES = ['L', 'R'] as const;
type Triple = [number, number, number];
/** Height of a bench over the feet (m). */
export const BENCH = .42;
/** How far a seated pelvis is over what it sits on (m): the joint lies 0.11 m above the skin that touches. */
const SEAT = .115;

/** Trunk and head: pelvis at a height, leaning forward, turned to the left, the head turned and nodding. */
function trunk(f: Figure, y: number, z: number, { tilt = 0, lean = 0, twist = 0, side = 0, look = 0, nod = 0 }) {
  f[0] = 0; f[1] = y; f[2] = z;
  turn(f, 'pelvis', tilt, 0, 0);
  turn(f, 'spine', lean * .4, twist * .3, side * .5); turn(f, 'chest', lean * .6, twist * .7, side * .5);
  turn(f, 'neck', -(lean + tilt) * .3 + nod * .4, look * .4, -side * .6); turn(f, 'head', -(lean + tilt) * .45 + nod * .6, look * .6, -side * .4);
  for (const s of SIDES) turn(f, `clavicle${s}`);
}
const legs = (f: Figure, feet: readonly (readonly [number, number, number])[], out = .25) => SIDES.forEach((s, i) => {
  const side = i ? -1 : 1, [x, y, z] = feet[i];
  reach(f, 'leg', s, v(side * x, y, z), v(side * out, .3, 1));
  plant(f, s, side * .16, y > .1 ? .35 : 0);
});
const arm = (f: Figure, s: 'L' | 'R', x: number, y: number, z: number, pole: readonly [number, number, number] = [.6, -1, -.4], closed = .25, wrist = 0) => {
  const side = s === 'L' ? 1 : -1;
  reach(f, 'arm', s, v(side * x, y, z), v(side * pole[0], pole[1], pole[2]));
  if (wrist) turn(f, `hand${s}`, 0, 0, -side * wrist);
  grip(f, s, closed);
};

/** Whoever gets up stands in front of the bench. */
export const RISEN = .3;
const risen = (f: Figure) => { for (let o = 2; o < f.length; o += JOINT_FLOATS) f[o] += RISEN; };
const TAU = 2 * Math.PI;
/** The poses of a crowd. `t`: seconds. `k`: 0, 1 or 2, how somebody does it; the pictures show 0. */
export const CROWD = {
  sit(f: Figure, t: number, k = 0) {
    trunk(f, BENCH + SEAT, 0, { tilt: -.12, lean: .16, look: .25 * Math.sin(t * .31), nod: .04 }); legs(f, k === 2 ? [[.09, .085, .3], [.13, .085, .47]] : [[.13, .085, .4], [.15, .085, .36]]);
    // One with a hand on the bench, one with the hands in the lap.
    if (k === 1) arm(f, 'L', .27, .52, -.03, [.8, -.3, -1]); else arm(f, 'L', .12 - .03 * k, .66 + .02 * k, .3 - .06 * k); arm(f, 'R', .1 - .04 * k, .65 + .015 * k, .32 - .05 * k);
  },
  lean(f: Figure, t: number, k = 0) {
    trunk(f, BENCH + SEAT, 0, { tilt: .12, lean: .5 - .05 * k, look: .3 * Math.sin(t * .27 + 1), nod: -.16 }); legs(f, [[.17, .085, .38], [.17, .085, .42]], .4); arm(f, 'L', .05, .66, .47, [1, -.5, .2], .5);
    // The third has his chin on a hand.
    if (k === 2) arm(f, 'R', -.03, 1.0, .38, [.8, -1, .3], .7); else arm(f, 'R', .03, .64, .48, [1, -.5, .2], .5);
  },
  phone(f: Figure, t: number) { trunk(f, BENCH + SEAT, 0, { tilt: -.1, lean: .1, look: .5 * Math.sin(t * .4), nod: .02 }); legs(f, [[.12, .085, .42], [.12, .085, .4]]); arm(f, 'L', .1, 1.13, .36, [.8, -1, 0], .55); arm(f, 'R', .02, 1.12, .37, [.8, -1, 0], .55); },
  folded(f: Figure, t: number) { trunk(f, BENCH + SEAT, 0, { tilt: -.2, lean: .1, look: -.4 + .2 * Math.sin(t * .23), nod: .06 }); legs(f, [[.1, .085, .46], [.12, .085, .34]]); arm(f, 'L', -.06, .87, .23, [1, -.8, .1], .3); arm(f, 'R', -.05, .91, .25, [1, -.8, .1], .3); },
  wave(f: Figure, t: number) {
    const a = Math.sin(t * 5.4);
    trunk(f, BENCH + SEAT, 0, { tilt: -.06, lean: .06, side: .05 * a, look: .2, nod: -.08 }); legs(f, [[.13, .085, .38], [.13, .085, .4]]);
    arm(f, 'R', .3 + .16 * a, 1.55 + .03 * Math.cos(2 * t * 5.4), .16, [1, -.6, -.2], .05); arm(f, 'L', .13, .66, .3);
  },
  cheer(f: Figure, t: number, k = 0) {
    const a = Math.abs(Math.sin(t * 4.1));
    trunk(f, .925 - .03 * a, 0, { lean: -.05, look: .2 * Math.sin(t), nod: -.12 }); legs(f, [[.13, .085, .02], [.13, .085, -.03]], .15);
    // Both arms up, one fist, or one arm pointing ahead.
    if (k === 1) arm(f, 'L', .2, 1.05 + .05 * a, .25, [1, -.6, -.3], .8); else if (k === 2) arm(f, 'L', .24, 1.5 + .06 * a, .42, [1, -.6, 0], .5); else arm(f, 'L', .3, 1.84 + .1 * a, .1, [1, -.2, -.1], .85);
    arm(f, 'R', .32 - .08 * k, 1.86 + .09 * a - .05 * k, .08 + .07 * k, [1, -.2, -.1], .85); risen(f);
  },
  stand(f: Figure, t: number, k = 0) {
    trunk(f, .925, 0, { lean: .04, look: .5 * Math.sin(t * .3 + 2), side: .03 - .06 * (k & 1) }); legs(f, [[.11, .085, .03], [.13, .085, -.05]], .12);
    // Arms down, a hand on the hip, or a hand over the eyes against the sun.
    if (k === 1) arm(f, 'L', .19, 1.02, .02, [1, 0, -.6], .5); else arm(f, 'L', .27, .82, .08, [.4, -.2, -1]);
    if (k === 2) arm(f, 'R', .06, 1.66, .17, [1, -.3, .2], .1); else arm(f, 'R', .26, .83, .1, [.4, -.2, -1]); risen(f);
  },
  clap(f: Figure, t: number) {
    const gap = .05 + .09 * (.5 + .5 * Math.sin(t * TAU * 2.3));
    trunk(f, .925, 0, { lean: .06, look: .15, nod: -.03 }); legs(f, [[.12, .085, .02], [.12, .085, -.04]], .12); arm(f, 'L', gap, 1.24, .32, [1, -.8, 0], .08); arm(f, 'R', gap, 1.22, .32, [1, -.8, 0], .08); risen(f);
  },
  /** Up from the bench with a phone held high: they film what goes by. */
  film(f: Figure, t: number) { trunk(f, .925, 0, { lean: -.03, look: .3 * Math.sin(t * .7), nod: -.1 }); legs(f, [[.12, .085, .03], [.13, .085, -.04]], .12); arm(f, 'R', .03, 1.6, .33, [1, -.7, .1], .6); arm(f, 'L', .06, 1.56, .32, [1, -.7, .1], .5); risen(f); },
  shelter(f: Figure, t: number) { trunk(f, BENCH + SEAT, 0, { tilt: -.05, lean: .28, look: .3 * Math.sin(t * .29), nod: .05 }); legs(f, [[.09, .085, .34], [.09, .085, .33]]); arm(f, 'L', .07, .7, .24, [.8, -1, 0], .6); arm(f, 'R', .05, .72, .25, [.8, -1, 0], .6); },
  /** An umbrella in the right hand: its stick stands up. */
  umbrella(f: Figure, t: number) {
    trunk(f, BENCH + SEAT, 0, { tilt: -.05, lean: .14, look: .3 * Math.sin(t * .29) }); legs(f, [[.12, .085, .36], [.12, .085, .34]]); arm(f, 'L', .1, .67, .28);
    grasp(f, 'R', [-.15, 1, .3], [0, 1, 0], [.35, 0, .94], [-.8, -1, -.2]);
  },
} satisfies Record<string, (f: Figure, t: number, k?: number) => void>;
export type CrowdPose = keyof typeof CROWD;

/**
 * The driver, in the frame of the car (m, +Z ahead). The helmet belongs to the car (car/cockpit.ts): its middle and the wheel are given, and the body
 * goes where they want it. The trunk leans back; the hands stay on the rim at a quarter to three and go round with it, unless he holds them up.
 */
export const DRIVER = { head: [0, .737, .205], back: -.62, hands: { across: .128, up: -.008 }, raised: [.15, .785, .485], lean: .16 } as const;
/** How far the head leans into a corner, left positive (rad). `pull`: sideways acceleration (m/s2). */
export const headLean = (pull: number) => DRIVER.lean * Math.max(-1, Math.min(1, pull / 45));
/** `up`: 0 with the hands on the rim, 1 with both held up. The rest: see motion/driver.ts. */
export function drive(f: Figure, wheel: number, lean: number, { yaw = 0, nod = 0, bob = 0, up = 0 } = {}) {
  f[0] = 0; f[1] = .2; f[2] = -.1;
  turn(f, 'pelvis', DRIVER.back); turn(f, 'spine', 0); turn(f, 'chest', 0.05, 0, lean * .15);
  turn(f, 'neck', 0.45 + .4 * nod, .4 * yaw, -lean * .3); turn(f, 'head', -DRIVER.back - 0.5 + .6 * nod, .6 * yaw, -lean * .55);
  // Move all of it so that the head joint is under the helmet.
  const h = JOINTS.indexOf('head') * JOINT_FLOATS, at = [DRIVER.head[0] + lean * .04, DRIVER.head[1] - .098 + bob, DRIVER.head[2] - .012];
  const by = at.map((x, k) => x - f[h + k]);
  for (let j = 0; j < 5; j++) for (let k = 0; k < 3; k++) f[j * JOINT_FLOATS + k] += by[k];
  for (const s of SIDES) turn(f, `clavicle${s}`, 0, s === 'L' ? 0.2 : -0.2, s === 'L' ? .04 : -.04);
  // the rim's own axes, turned about the column as mesh.wgsl turns the rim
  const ct = Math.cos(STEERING.tilt), st = Math.sin(STEERING.tilt);
  const on = (x: number, y: number, z = 0, c = Math.cos(wheel), n = Math.sin(wheel)): Triple => { const a = x * c - y * n, b = x * n + y * c; return [a, b * ct - z * st, b * st + z * ct]; };
  const [x, y, z] = DRIVER.raised, mix = (a: Triple, b: Triple): Triple => [a[0] + (b[0] - a[0]) * up, a[1] + (b[1] - a[1]) * up, a[2] + (b[2] - a[2]) * up];
  SIDES.forEach((s, i) => {
    // How far this hand has gone over the top. It gives a little in the grip before it turns with it, and holds it slanting but at the bottom; the elbow rises as it crosses over.
    const side = i ? -1 : 1, turned = side * wheel, own = wheel - .75 * Math.tanh(wheel / .75), slant = .5 * span(turned, -1.5, -.5), pole = -0.85 + 0.53 * span(turned, -0.15, 1.2);
    const at = on(side * DRIVER.hands.across, DRIVER.hands.up, -.007), cos = Math.cos(slant), sin = Math.sin(slant), along = (x: number, y: number, z: number) => on(x, y, z, Math.cos(own), Math.sin(own));
    // The fingers go around the rim from outside, the thumb lies on top of the grip. Held up, the palms face each other and a little forward.
    grasp(f, s, mix([at[0], at[1] + STEERING.y, at[2] + STEERING.z], [side * x, y, z]), mix(along(0, cos, -sin), [-side * .4, .1, -.9]), mix(along(-side * .28, sin, .96 * cos), [0, 1, .1]), mix([side * Math.cos(pole), Math.sin(pole), -.15], [side * .35, -1, .1]), .95 - .83 * up, ALONG_RIM);
  });
}