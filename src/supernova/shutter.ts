/** What a camera does to its picture while the shutter is open, for the blur in render/blur.ts. */
import { Matrix4, Quaternion, Vector3, type PerspectiveCamera } from 'three';
import type { Sky } from './daylight';

/** Seconds the shutter is open: of a camera with an operator in full sun and at night, and of the small ones on the cars, which have no iris. */
const OPEN = { operated: [1 / 250, 1 / 100], mounted: [1 / 800, 1 / 125] } as const;
export function openFor(mounted: boolean, { night, overcast }: Sky) {
  const [day, dark] = OPEN[mounted ? 'mounted' : 'operated'];
  return day * (dark / day) ** Math.max(night, .5 * overcast);
}
/** A camera that moves (m/s) or turns (rad/s) faster than this has been cut to another place. */
const CUT = { speed: 160, turn: 9 };
/** Aperture of a long lens on the 36 mm x 24 mm of a photograph, and the widest front lens (m): 54 to 70 mm at 280 to 560 mm in the pictures from 2023 on. */
const F_NUMBER = 6.3, WIDEST = .07;

export interface Exposure { exposed: number; travel: number[]; turn: number[]; focus: number; aperture: number; halfView: number[]; subject: number[] }
export const SHARP: Exposure = { exposed: 0, travel: [0, 0, 0], turn: [0, 0, 0], focus: 0, aperture: 0, halfView: [1, 1], subject: [0, 0, 1e6] };

const change = new Matrix4(), step = new Vector3(), turned = new Quaternion(), size = new Vector3();

export class Shutter {
  private last?: { time: number; world: Matrix4 };
  /** Along and about the axes of the camera, per second. */
  private readonly speed = new Vector3();
  private readonly spin = new Vector3();

  /** Follows `camera`. Asked twice at the same race time, as while the game is paused, it keeps what it knew. */
  follow({ matrixWorld }: PerspectiveCamera, time: number, cut: boolean) {
    const { last, speed, spin } = this, dt = last ? time - last.time : 0;
    if (last && !cut && dt === 0) return;
    if (!last || cut || !(dt > 0 && dt < .2)) { speed.set(0, 0, 0); spin.set(0, 0, 0); }
    else {
      change.copy(last.world).invert().multiply(matrixWorld).decompose(step, turned, size);
      if (turned.w < 0) turned.set(-turned.x, -turned.y, -turned.z, -turned.w);
      speed.copy(step).divideScalar(dt);
      spin.set(turned.x, turned.y, turned.z).multiplyScalar(2 / dt);
      if (speed.length() > CUT.speed || spin.length() > CUT.turn) { speed.set(0, 0, 0); spin.set(0, 0, 0); }
    }
    this.last = { time, world: matrixWorld.clone() };
  }

  /** `mounted`: on the car. `long`: the lens may be out of focus behind and before `car`. `strength`: 0 none, 1 as in life. */
  expose(camera: PerspectiveCamera, sky: Sky, car: { x: number; y: number; z: number }, { mounted, long, strength }: { mounted: boolean; long: boolean; strength: number }): Exposure {
    const open = strength * openFor(mounted, sky);
    const at = step.set(car.x, car.y + .5, car.z).applyMatrix4(camera.matrixWorldInverse).toArray(), tan = Math.tan(camera.fov * Math.PI / 360);
    return {
      exposed: open, travel: this.speed.clone().multiplyScalar(open).toArray(), turn: this.spin.clone().multiplyScalar(open).toArray(),
      focus: long ? -at[2] : 0, aperture: long ? Math.min(WIDEST, .012 / tan / F_NUMBER) : 0,
      halfView: [tan * camera.aspect, tan], subject: at,
    };
  }
}
