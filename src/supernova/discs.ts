import type { CarRenderState } from '../core/types';

type Braking = Pick<CarRenderState, 'speed' | 'brake'> & { wheels?: readonly { discTemp?: number }[] };
/** Degrees Celsius: of a disc that has not braked for long, and the most that carbon stands. */
const RESTING = 340, HOTTEST = 1080;
/** The rear discs do less of the work. */
const REAR = .82;

/**
 * Temperature of the four brake discs of each car, for their glow. The physics is asked first: wheels[i].discTemp, FL, FR, RL, RR.
 * Where it does not say, in replays, for cars of other players and for ghosts, a disc is heated by brake and speed and cooled by
 * the air. After a jump of the clock the discs start as warm as the pedal suggests.
 */
export class DiscHeat {
  private readonly front = new Map<number, number>();

  /** Call once per frame and car, `dt` in seconds. Returns degrees Celsius. */
  step(id: number, car: Braking, dt: number, jumped: boolean): [number, number, number, number] {
    const known = car.wheels?.map(wheel => wheel.discTemp);
    if (known?.length === 4 && known.every(temp => temp !== undefined)) return known as [number, number, number, number];
    const speed = Math.abs(car.speed), last = jumped ? undefined : this.front.get(id);
    let front = last ?? RESTING + 520 * car.brake * Math.min(1, speed / 60);
    front += dt * (5.4 * car.brake * speed - (front - RESTING * .6) * (.02 + .0011 * speed));
    front = Math.min(HOTTEST, Math.max(RESTING * .6, front));
    this.front.set(id, front);
    const rear = RESTING * .6 + (front - RESTING * .6) * REAR;
    return [front, front, rear, rear];
  }
}
