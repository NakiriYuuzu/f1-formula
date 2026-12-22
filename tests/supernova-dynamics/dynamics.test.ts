import { expect, test } from 'bun:test';
import { DT, WHEEL_RADIUS, type Controls, type SampleSurface } from '../../src/supernova/contract';
import { assist, createVehicle, steeringLock, stepVehicle, type DynamicsVehicle } from '../../src/supernova/dynamics';

const dry: SampleSurface = () => ({ height: 0, water: 0, kind: 'asphalt' });
const wet: SampleSurface = () => ({ height: 0, water: 0.003, kind: 'asphalt' });
const coast = { throttle: 0, brake: 0, steer: 0 };
const gas = { ...coast, throttle: 1 };
const stop = { ...coast, brake: 1 };

function run(car: DynamicsVehicle, seconds: number, input: Controls, ground = dry, aids = false) {
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    stepVehicle(car, aids ? assist(car, input) : input, ground);
  }
}

test('no creep, wheel spin or spray at rest, even holding throttle against the brakes', () => {
  const car = createVehicle(1, 2, 0.6);
  run(car, 1, coast, wet);
  run(car, 1, { ...gas, brake: 1, steer: 1 }, wet);
  expect([car.x, car.z, car.yaw, car.speed]).toEqual([1, 2, 0.6, 0]);
  for (const w of car.wheels) {
    expect(w.load).toBeCloseTo(800 * 9.81 / 4);
    expect([w.omega, w.spin, w.spray]).toEqual([0, 0, 0]);
  }
});

test('rear drive launches, transfers load, then full braking locks wheels and stops without reversing', () => {
  const car = createVehicle(0, 0, 0);
  run(car, 3, gas);
  const [fl, , rl] = car.wheels;
  expect(car.speed).toBeGreaterThan(20);
  expect(rl.load).toBeGreaterThan(fl.load);
  expect(rl.spin).toBeGreaterThan(fl.spin);
  expect(fl.spin * WHEEL_RADIUS).toBeCloseTo(car.z, 0);
  expect(car.pitch).toBeGreaterThan(0);
  run(car, 0.25, stop);
  expect(car.speed).toBeGreaterThan(10);
  expect(fl.omega).toBe(0);
  expect(fl.slip).toBeCloseTo(-1);
  expect(fl.load).toBeGreaterThan(rl.load);
  expect(car.pitch).toBeLessThan(0);
  run(car, 4, stop);
  expect(car.speed).toBeCloseTo(0, 6);
  expect(car.x).toBeCloseTo(0, 6);
  expect(car.wheels.every(w => w.spray === 0 && w.omega === 0)).toBe(true);
});

test('launch revs are gear limited and drag bounds the full-throttle top speed', () => {
  const car = createVehicle(0, 0, 0);
  run(car, 1, gas);
  expect(car.wheels[2].omega * WHEEL_RADIUS).toBeLessThan(40);
  run(car, 19, gas);
  expect(car.speed).toBeGreaterThan(80);
  expect(car.speed).toBeLessThan(100);
  expect(car.wheels[0].load).toBeGreaterThan(6000);
});

test('positive steering turns towards -X and loads the outside left wheels', () => {
  const car = createVehicle(0, 0, 0, 25);
  run(car, 0.6, { ...coast, steer: 0.35 });
  expect(car.steerAngle).toBeGreaterThan(0);
  expect(car.yaw).toBeLessThan(-0.1);
  expect(car.x).toBeLessThan(-0.5);
  expect(car.roll).toBeLessThan(0);
  expect(car.wheels[0].load).toBeGreaterThan(car.wheels[1].load);
  const fast = createVehicle(0, 0, 0, 70);
  run(fast, 0.6, { ...coast, steer: 0.35 });
  expect(fast.steerAngle).toBeLessThan(car.steerAngle);
  expect(fast.yaw).toBeLessThan(0);
  expect(fast.speed).toBeLessThan(68);
  const full = { ...coast, steer: 1 };
  run(fast, 0.06, full);
  const lock = steeringLock(fast.speed);
  stepVehicle(fast, full, dry);
  expect(fast.steerAngle).toBeCloseTo(lock, 10);
});

test('only FR touches the raised wet kerb at rotated world coordinates; suspension settles after exit', () => {
  const car = createVehicle(10, -5, Math.PI / 2, 30);
  stepVehicle(car, coast, (x, z) => Math.hypot(x - 11.8, z + 4.1525) < 0.05
    ? { height: 0.035, water: 0.002, kind: 'kerb' } : dry(x, z));
  const [fl, fr, rl, rr] = car.wheels;
  expect(fr.height).toBe(0.035);
  expect(fr.water).toBe(0.002);
  expect(fr.compression - fl.compression).toBeGreaterThan(0.02);
  expect(fr.load).toBeGreaterThan(fl.load);
  expect(fr.spray).toBeGreaterThan(0);
  expect([fl.spray, rl.spray, rr.spray]).toEqual([0, 0, 0]);
  expect(car.roll).toBeLessThan(0);
  run(car, 1, coast);
  expect(car.roll).toBeCloseTo(0, 4);
  expect(fr.compression).toBeCloseTo(fl.compression, 4);
  expect(fr.spray).toBe(0);
});

test('a wheel above standing water has neither contact load nor spray', () => {
  const car = createVehicle(0, 0, 0, 35);
  stepVehicle(car, coast, (x, z) => ({ ...wet(x, z), height: x < 0 && z > 0 ? -0.15 : 0 }));
  expect(car.wheels.map(w => w.load > 0)).toEqual([true, false, true, true]);
  expect(car.wheels.map(w => w.spray > 0)).toEqual([true, false, true, true]);
  expect(car.wheels[1].compression).toBeGreaterThan(-0.15);
  car.y = 0.3;
  stepVehicle(car, gas, wet);
  expect(car.wheels.every(w => w.load === 0 && w.spray === 0)).toBe(true);
  expect(car.y).toBeLessThan(0.3);
});

test('split grip under braking slows the wet wheels first and turns toward the dry side', () => {
  const car = createVehicle(0, 0, 0, 40);
  run(car, 0.2, { ...coast, brake: 0.4 }, (x, z) => x < 0 ? wet(x, z) : dry(x, z));
  const [fl, fr, rl, rr] = car.wheels;
  expect(fr.omega).toBeLessThan(fl.omega / 2);
  expect(rr.slip).toBeLessThan(rl.slip);
  expect(car.yawRate).toBeGreaterThan(0);
});

test('water reduces braking grip; locked wheels lose cornering authority', () => {
  const a = createVehicle(0, 0, 0, 40);
  const b = structuredClone(a);
  const c = structuredClone(a);
  const d = structuredClone(a);
  run(a, 0.7, stop);
  run(b, 0.7, stop, wet);
  expect(b.speed - a.speed).toBeGreaterThan(4);
  run(c, 0.5, { ...stop, steer: 0.5 });
  run(d, 0.5, { ...coast, steer: 0.5 });
  expect(Math.abs(c.yaw)).toBeLessThan(Math.abs(d.yaw));
});

test('traction and brake assists are pure and opt-in', () => {
  const raw = createVehicle(0, 0, 0, 20);
  const aided = structuredClone(raw);
  run(raw, 0.5, gas, wet);
  run(aided, 0.5, gas, wet, true);
  const snapshot = structuredClone(raw);
  expect(assist(raw, gas).throttle).toBeLessThan(1);
  expect(raw).toEqual(snapshot);
  expect(raw.wheels[2].omega).toBeGreaterThan(aided.wheels[2].omega);
  run(raw, 0.5, stop, wet);
  run(aided, 0.5, stop, wet, true);
  expect(assist(raw, stop).brake).toBeLessThan(1);
  expect(raw.wheels[0].omega).toBe(0);
  expect(aided.wheels[0].omega).toBeGreaterThan(0);
});

test('assisted throttle preserves rear cornering grip in the wet', () => {
  const car = createVehicle(0, 0, 0, 50);
  run(car, 2, { ...gas, steer: 0.25 }, wet, true);
  expect(car.speed).toBeGreaterThan(45);
  expect(Math.abs(car.lateral)).toBeLessThan(5);
  expect(car.yaw).toBeLessThan(-0.2);
});

test('structured clone replays from mid-bump and long mixed-surface runs stay bounded', () => {
  const car = createVehicle(0, 0, 0.2, 50);
  const road: SampleSurface = (x, z) => Math.sin(x + z * 0.15) > 0.7
    ? { kind: 'kerb', height: 0.025, water: 0.001 } : dry(x, z);
  stepVehicle(car, { ...gas, steer: 0.2 }, road);
  const replay = structuredClone(car);
  for (const v of [car, replay]) {
    for (let i = 0; i < 12000; i++) {
      const input = { steer: 0.4 * Math.sin(i * DT), throttle: 0.75, brake: i % 1500 < 100 ? 0.4 : 0 };
      stepVehicle(v, assist(v, input), road);
      if (i % 120 === 0) {
        expect(Math.hypot(v.speed, v.lateral)).toBeLessThan(105);
        expect(Math.abs(v.yawRate)).toBeLessThan(5);
        expect(Math.abs(v.y) + Math.abs(v.pitch) + Math.abs(v.roll)).toBeLessThan(0.25);
        expect(v.wheels.every(w => w.load >= 0 && Math.abs(w.omega) < 350 && w.spray >= 0 && w.spray <= 1)).toBe(true);
      }
    }
  }
  expect(car).toEqual(replay);
});
