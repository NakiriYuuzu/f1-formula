/**
 * From the player's or the AI's demand to the angle of the front wheels (rad, + right), once a step: the only place that
 * turns them. PLACEHOLDER until film/controls brings the real one: the demand's share of the lock at this speed, at the
 * rate of the steering rack.
 */
import type { CarPhysicsState, CarSpec, PhysicsEnv } from '../core/types';
import { moveToward } from '../core/math';
import { STEER_RATE, steerAngleForInput } from './spec';

export function steeringAngle(car: CarPhysicsState, spec: CarSpec, demand: number, env: PhysicsEnv, dt: number): number {
  return moveToward(car.steerAngle, steerAngleForInput(spec, car.speed, demand, env.assists.steering), STEER_RATE * dt);
}
