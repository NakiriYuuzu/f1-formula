import {
  CORNERS, DT, WHEEL_RADIUS as R,
  type Controls, type SampleSurface, type Vehicle, type Wheel,
} from '../contract';

const MASS = 800;
const WEIGHT = MASS * 9.81;
const SPRING = 200_000;
const DAMPER = 5_200;
const DROOP = WEIGHT / (4 * SPRING);
const CG_HEIGHT = 0.31;
const WHEEL_STEP = DT * R * R / 1.65; // tread speed change per newton, I = 1.65 kg m²
const BODY_STEP = 4 * DT / MASS;
const GRIP = { asphalt: 1.75, kerb: 1.35, grass: 0.48 };
const unit = (n: number) => Math.max(0, Math.min(1, n));
const downforce = (speed: number) => 3.2 * speed * speed;

export interface DynamicsVehicle extends Vehicle {
  heaveRate: number;
  pitchRate: number;
  rollRate: number;
}

export function createVehicle(x: number, z: number, yaw: number, speed = 0): DynamicsVehicle {
  const compression = downforce(speed) / (4 * SPRING);
  const wheel = (): Wheel => ({
    compression, load: (WEIGHT + downforce(speed)) / 4, spin: 0, omega: speed / R,
    slip: 0, height: 0, water: 0, spray: 0,
  });
  return {
    x, y: -compression, z, yaw, pitch: 0, roll: 0, speed, lateral: 0, yawRate: 0, steerAngle: 0,
    heaveRate: 0, pitchRate: 0, rollRate: 0, wheels: [wheel(), wheel(), wheel(), wheel()],
  };
}

export function assist(car: Vehicle, raw: Controls): Controls {
  const [fl, fr, rl, rr] = car.wheels;
  const spin = Math.max(rl.slip, rr.slip);
  const slide = Math.abs(car.lateral - CORNERS[2].z * car.yawRate) / Math.max(6, Math.abs(car.speed));
  const skid = -Math.min(fl.slip, fr.slip, rl.slip, rr.slip);
  return {
    throttle: raw.throttle * unit((0.24 - spin) / 0.15) * unit((0.08 - slide) / 0.045),
    brake: raw.brake * (car.speed < 3 ? 1 : unit((0.24 - skid) / 0.15)),
    steer: raw.steer,
  };
}

export function steeringLock(speed: number): number {
  return 0.04 + 0.44 / (1 + (speed / 16) ** 2);
}

export function stepVehicle(car: DynamicsVehicle, input: Controls, sample: SampleSurface, grade = 0, crossGrade = 0): void {
  const { speed, lateral, yawRate } = car;
  // Suspension velocity is relative to the local road plane, not to sea level.
  const climb = speed * grade + lateral * crossGrade;
  const sin = Math.sin(car.yaw), cos = Math.cos(car.yaw);
  const target = input.steer * steeringLock(speed);
  car.steerAngle += Math.max(-2.4 * DT, Math.min(2.4 * DT, target - car.steerAngle));
  const steerSin = Math.sin(car.steerAngle), steerCos = Math.cos(car.steerAngle);
  // Approximate automatic gearing: tread speed at the limiter, not a slip target.
  const redline = Math.min(105, Math.max(36, 12 * Math.ceil((speed + 10) / 12)));
  let forward = 0, right = 0, normal = 0, yaw = 0, pitch = 0, roll = 0;

  for (let i = 0; i < 4; i++) {
    const { x, z } = CORNERS[i];
    const w = car.wheels[i];
    const road = sample(car.x + x * cos + z * sin, car.z + z * cos - x * sin);
    const rise = Math.max(-1, Math.min(1, (road.height - w.height) / DT - climb));
    const vertical = car.heaveRate + z * car.pitchRate + x * car.rollRate;
    w.height = road.height;
    w.water = road.water;
    const travel = road.height - car.y - z * car.pitch - x * car.roll;
    w.load = travel <= -DROOP ? 0 : Math.max(0,
      WEIGHT / 4 + SPRING * travel + DAMPER * (rise - vertical));
    normal += w.load;
    pitch += z * w.load;
    roll += x * w.load;

    // Wheel-frame velocities: yaw is left-positive, lateral and steering right-positive.
    const front = z > 0;
    const c = front ? steerCos : 1, s = front ? steerSin : 0;
    const f = speed - yawRate * x, r = lateral - yawRate * z;
    const along = f * c + r * s, across = r * c - f * s;
    const tread = w.omega * R;
    const drive = front ? 0 : input.throttle * Math.min(6500, 365_000 / Math.max(1, tread))
      * unit((redline - tread) / 5);
    const brake = input.brake * (front ? 13_000 : 8500);
    const wet = w.water / (w.water + 0.001);
    const v = Math.max(Math.abs(along), 3);
    w.spray = wet * unit((Math.abs(along) - 1) / 25) * unit(w.load / 1800);
    let traction = 0, side = 0;
    if (w.load > 0) {
      const mu = GRIP[road.kind] * (1 - wet * (0.52 + 0.24 * unit(v / 70)));
      const limit = mu * w.load * (WEIGHT / Math.max(WEIGHT / 2, 4 * w.load)) ** 0.1;
      // Implicit slip stiffness at low speed. Brakes can hold zero rpm, never drive past it.
      const compliance = v / (14 * limit) + BODY_STEP;
      const free = (tread - along + WHEEL_STEP * drive) / (compliance + WHEEL_STEP);
      const braking = WHEEL_STEP * brake / (compliance + WHEEL_STEP);
      traction = Math.max(free - braking, Math.min(free + braking, -along / compliance));
      side = -across / (v / ((front ? 12 : 14) * limit) + BODY_STEP);
      // Both directions spend the same friction budget, with a drop beyond peak grip.
      const demand = Math.hypot(traction, side) / limit;
      const scale = (1 - 0.18 * unit((demand - 1) / 3)) / Math.max(1, demand);
      traction *= scale;
      side *= scale;
    }
    const freeTread = tread + WHEEL_STEP * (drive - traction);
    const next = Math.sign(freeTread) * Math.max(0, Math.abs(freeTread) - WHEEL_STEP * brake);
    w.omega = next / R;
    w.spin += DT * (tread + next) / (2 * R);
    w.slip = (next - along) / v;

    const longitudinal = traction * c - side * s;
    const transverse = traction * s + side * c;
    forward += longitudinal;
    right += transverse;
    yaw -= x * longitudinal + z * transverse;
  }

  car.heaveRate += DT * (normal - WEIGHT - downforce(speed)) / MASS;
  car.pitchRate += DT * (pitch + CG_HEIGHT * forward) / 1150;
  car.rollRate += DT * (roll - CG_HEIGHT * right) / 280;
  car.y += DT * car.heaveRate;
  car.pitch += DT * car.pitchRate;
  car.roll += DT * car.rollRate;
  for (let i = 0; i < 4; i++) {
    const { x, z } = CORNERS[i];
    const w = car.wheels[i];
    w.compression = Math.max(-DROOP, w.height - car.y - z * car.pitch - x * car.roll);
  }

  const drag = 0.86 * Math.hypot(speed, lateral);
  const f = speed + DT * (forward - WEIGHT * grade - drag * speed - 0.012 * normal * Math.tanh(speed)) / MASS;
  const r = lateral + DT * (right - WEIGHT * crossGrade - drag * lateral) / MASS;
  car.y += DT * (f * grade + r * crossGrade);
  car.x += DT * (f * sin - r * cos);
  car.z += DT * (f * cos + r * sin);
  car.yawRate += DT * yaw / 1050;
  const turn = DT * car.yawRate;
  car.yaw += turn;
  // Rotate velocity into the new body frame without adding energy during a spin.
  car.speed = f * Math.cos(turn) - r * Math.sin(turn);
  car.lateral = r * Math.cos(turn) + f * Math.sin(turn);
}
