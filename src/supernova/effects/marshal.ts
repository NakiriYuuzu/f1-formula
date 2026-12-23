/** What a marshal holds and how he swings it, as a pure function of time. He himself follows it: people/motion/standing.ts. */
import { Matrix4, Vector3 } from 'three';

export type Task = 'rest' | 'wave' | 'show' | 'watch';
/** In the person's frame: feet on the ground, facing +Z, +X to the left. */
export interface Held {
  /** the pole of the flag: +Y along it */
  pole?: Matrix4;
  /** the cloth on it: +X where it flies, +Y up the pole */
  cloth?: Matrix4;
  /** a board held up, its front to -Z */
  board?: Matrix4;
  /** how hard the flag is waved, 0..1 */
  vigour: number;
}
const POLE = 1.3, HOIST = .74;

/** Where the pole points at a moment: a wide eight in front of the body. */
function swing(t: number, wide: number): Vector3 {
  const a = wide * Math.sin(t);
  return new Vector3(Math.sin(a) * 1.05, Math.cos(a) * .9 + .15, .42 + .22 * Math.sin(2 * t + .6)).normalize();
}

export function held(task: Task, time: number, seed: number): Held {
  const t = time * 5.2 + seed * 40;
  if (task === 'wave') {
    const way = swing(t, 1.15), before = swing(t - .22, 1.15), base = new Vector3(.02 + .1 * way.x, 1.13 + .05 * way.y, .33), side = new Vector3(0, 0, 1);
    side.addScaledVector(way, -way.z).normalize();
    // The cloth trails behind the pole, hangs where that stops, and gives way to the wind.
    const fly = before.sub(way).multiplyScalar(3.4).add(new Vector3(.12, -.32, -.2));
    fly.addScaledVector(way, -fly.dot(way)).normalize();
    return { pole: new Matrix4().makeBasis(new Vector3().crossVectors(way, side), way, side).setPosition(base.clone().addScaledVector(way, -.06)),
      cloth: new Matrix4().makeBasis(fly, way, new Vector3().crossVectors(fly, way)).setPosition(base.addScaledVector(way, POLE - .07 - HOIST)), vigour: Math.min(1, .35 + .65 * Math.abs(Math.cos(t))) };
  }
  // The front of the board is to -Z of it, to +Z of the person.
  if (task === 'show') return { board: new Matrix4().makeRotationY(Math.PI).setPosition(0, 1.62 + .02 * Math.sin(time * .7 + seed * 9), .44), vigour: 0 };
  return { vigour: 0 };
}
