import { blendAttitude } from '../core/attitude';
import { angleDiff, lerp } from '../core/math';
import type { CarRenderState, RenderFrame } from '../core/types';
import type { Vehicle } from './contract';

type Car = Vehicle | CarRenderState;
const gapOf = (wheel: NonNullable<Car['wheels']>[number]) => 'gap' in wheel ? wheel.gap ?? 0 : 0;

type Place = { x: number; y: number; z: number };
// A reset to the track is not a trajectory. Even at 400 km/h a tick covers less than a metre.
const reset = (a: Place, b: Place) => Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) > 2;

// Only write into a presentation buffer, never into a car owned by the solver.
export function sampleMotion(out: Car, a: Car, b: Car, t: number) {
  if (reset(a, b)) t = 1;
  out.x = lerp(a.x, b.x, t);
  out.y = lerp(a.y, b.y, t);
  out.z = lerp(a.z, b.z, t);
  const { yaw, pitch, roll } = blendAttitude(a, b, t);
  out.yaw = yaw;
  out.pitch = pitch;
  out.roll = roll;
  out.speed = lerp(a.speed, b.speed, t);
  out.steerAngle = lerp(a.steerAngle, b.steerAngle, t);
  if ('heave' in out && 'heave' in a && 'heave' in b) out.heave = lerp(a.heave ?? 0, b.heave ?? 0, t);
  if ('groundPitch' in a && 'groundPitch' in b) (out as CarRenderState).groundPitch = lerp(a.groundPitch ?? 0, b.groundPitch ?? 0, t);
  if ('groundRoll' in a && 'groundRoll' in b) (out as CarRenderState).groundRoll = lerp(a.groundRoll ?? 0, b.groundRoll ?? 0, t);
  if ('lift' in out && 'lift' in a && 'lift' in b && out.lift !== undefined && a.lift !== undefined && b.lift !== undefined) out.lift = lerp(a.lift, b.lift, t);
  if ('wheelSpin' in out && 'wheelSpin' in a && 'wheelSpin' in b) {
    out.wheelSpin = a.wheelSpin + angleDiff(a.wheelSpin, b.wheelSpin) * t;
  }
  if (!out.wheels || !a.wheels || !b.wheels) return;
  for (let i = 0; i < out.wheels.length; i++) {
    const wheel = out.wheels[i], from = a.wheels[i], to = b.wheels[i];
    wheel.spin = lerp(from.spin, to.spin, t);
    wheel.compression = lerp(from.compression, to.compression, t);
    wheel.load = to.load;
    wheel.spray = to.spray;
    wheel.slip = to.slip;
    wheel.water = to.water;
    if ('gap' in wheel) wheel.gap = lerp(gapOf(from), gapOf(to), t);
  }
}

export function smoothFrame(previous: RenderFrame, frame: RenderFrame, alpha: number) {
  frame.time = lerp(previous.time, frame.time, alpha);
  for (let i = 0; i < frame.cars.length; i++) {
    const from = previous.cars[i], car = frame.cars[i];
    if (from?.carId === car.carId && from.visible && car.visible) sampleMotion(car, from, car, alpha);
  }
  const from = previous.safetyCar, sc = frame.safetyCar;
  if (!from || !sc || reset(from, sc)) return;
  for (const key of ['x', 'y', 'z', 'speed'] as const) sc[key] = lerp(from[key], sc[key], alpha);
  sc.pitch = lerp(from.pitch ?? 0, sc.pitch ?? 0, alpha);
  for (const key of ['yaw', 'wheelSpin'] as const) sc[key] = from[key] + angleDiff(from[key], sc[key]) * alpha;
}
