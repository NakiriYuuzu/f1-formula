/**
 * A car off its wheels (physics/wreck.ts) and the contact shape of cars (physics/hull.ts, collideCars): free flight,
 * landing, barriers, coming to rest, energy, attitudes, and tyres that climb each other.
 */
import { describe, expect, test } from 'bun:test';
import { collideCars, createCarPhysics, createCarSpec, liftWheel } from '../src/physics/index';
import { PITCH_INERTIA, carInertia, carMass, type CarContact } from '../src/physics/collision';
import { touching, wheelX, wheelZ } from '../src/physics/hull';
import { REST, collideWreck, endWreck, kick, standing, startWreck, stepWreck, takeBlow, type Place } from '../src/physics/wreck';
import { attitudeOf, blendAttitude, matrixOf, turned, uprightness, type Attitude } from '../src/core/attitude';
import { initialSuspension } from '../src/supernova/dynamics/race';
import { DEFAULT_SETUP, SIM_DT } from '../src/core/defaults';
import { G, angleDiff } from '../src/core/math';
import { Rng } from '../src/render/core/canvas';
import { FILM_GRID } from '../src/data/filmGrid';
import type { CarPhysicsState } from '../src/core/types';
import { levelRoad } from './wheelRoadFixture';

const spec = createCarSpec(FILM_GRID.teams[0]!, DEFAULT_SETUP);
const OPEN: Place = { tyre: 1.1, hull: 0.4, ax: 0, az: 0, walls: [] };
/** a wall whose face is the plane x = 5 (cars drive toward it with +x) */
const WALL: Place = { ...OPEN, walls: [{ nx: 1, nz: 0, d: 5 }] };

/** A car at x, going `speed` m/s toward `course` and pointing to `yaw`, on its wheels. */
function carAt(x: number, z: number, yaw: number, speed = 0, course = yaw): CarPhysicsState {
  const car = createCarPhysics({ x, y: 0, z, yaw }, 'medium', 50, spec);
  car.vx = speed * Math.sin(course);
  car.vz = speed * Math.cos(course);
  car.speed = speed;
  car.internal.held = false;
  car.internal.suspension = initialSuspension(car, spec, levelRoad(), speed * Math.cos(angleDiff(yaw, course)));
  return car;
}

/** All of its energy (J): moving, turning, the wheels' spin and its height. */
const energy = (car: CarPhysicsState): number => {
  const w = car.internal.wreck!, m = carMass(car, spec), a = matrixOf(car);
  const about = (k: number): number => (a[k]! * w.wx + a[3 + k]! * w.wy + a[6 + k]! * w.wz) ** 2;
  const turning = PITCH_INERTIA * m * about(0) + carInertia(car, spec, m) * about(1) + 0.2 * m * about(2);
  const wheels = car.internal.suspension!.wheels.reduce((sum, { omega }) => sum + 1.65 * omega ** 2, 0);
  return 0.5 * (m * (car.vx ** 2 + w.vy ** 2 + car.vz ** 2) + turning + wheels) + m * G * (w.lift + a[4] * spec.cgHeight);
};
const finite = (car: CarPhysicsState): boolean =>
  [car.x, car.z, car.yaw, car.pitch, car.roll, car.vx, car.vz, car.speed, ...Object.values(car.internal.wreck ?? {}).flat()].every((v) => typeof v !== 'number' || Number.isFinite(v));

describe('attitudes', () => {
  test('angles to matrix and back, any way up', () => {
    const rng = new Rng(5);
    for (let i = 0; i < 300; i++) {
      const a: Attitude = { yaw: rng.range(-3, 3), pitch: rng.range(-1.5, 1.5), roll: rng.range(-3, 3) };
      const m = matrixOf(a), back = matrixOf(attitudeOf(m));
      m.forEach((v, k) => expect(back[k]).toBeCloseTo(v, 6));
    }
    // straight up: what is left is one angle
    const up = matrixOf({ yaw: 0.4, pitch: Math.PI / 2, roll: 0.3 });
    matrixOf(attitudeOf(up)).forEach((v, k) => expect(v).toBeCloseTo(up[k]!, 5));
  });

  test('a turn about the world: nose up is a turn about the axis to its right', () => {
    const { pitch, roll, yaw } = attitudeOf(turned(matrixOf({ yaw: 0.7, pitch: 0, roll: 0 }), -0.2 * Math.cos(0.7), 0, 0.2 * Math.sin(0.7)));
    expect(pitch).toBeCloseTo(0.2, 9);
    expect(roll).toBeCloseTo(0, 9);
    expect(yaw).toBeCloseTo(0.7, 9);
  });

  test('blending: a rolling car goes the short way over ±180°, an upright one angle by angle', () => {
    const mid = blendAttitude({ yaw: 0, pitch: 0, roll: 3.1 }, { yaw: 0, pitch: 0, roll: -3.1 }, 0.5);
    expect(Math.abs(mid.roll)).toBeGreaterThan(3.1);
    const even = blendAttitude({ yaw: 3.1, pitch: 0.02, roll: 0 }, { yaw: -3.1, pitch: 0, roll: 0.02 }, 0.5);
    expect(Math.abs(angleDiff(even.yaw, Math.PI))).toBeLessThan(1e-6);
    expect(even.pitch).toBeCloseTo(0.01, 9);
    expect(even.roll).toBeCloseTo(0.01, 9);
    for (const t of [0, 1]) {
      const a = { yaw: 1, pitch: 1.2, roll: 2 }, b = { yaw: -0.5, pitch: -0.4, roll: -2.5 };
      matrixOf(blendAttitude(a, b, t)).forEach((v, k) => expect(v).toBeCloseTo(matrixOf(t ? b : a)[k]!, 6));
    }
  });
});

describe('a car off its wheels', () => {
  test('free flight: a parabola, and it turns on at the rate it had', () => {
    const car = carAt(0, 0, 0, 40);
    startWreck(car, spec, 'wheel');
    const w = car.internal.wreck!;
    w.lift = 5;
    w.vy = 3;
    w.wx = -2; // noses up
    for (let i = 0; i < 60; i++) stepWreck(car, spec, OPEN, SIM_DT);
    expect(w.lift + matrixOf(car)[4] * spec.cgHeight - spec.cgHeight).toBeCloseTo(5 + 3 * 0.5 - 0.5 * G * 0.25, 1);
    expect(car.z).toBeCloseTo(20, 0);
    expect(car.pitch).toBeCloseTo(1, 1);
    expect(car.vz).toBeLessThan(40);
    expect(car.vz).toBeGreaterThan(38);
  });

  test('dropped from a hand’s height it lands on its wheels and stands', () => {
    const car = carAt(0, 0, 0.3, 30);
    startWreck(car, spec, 'kerb').lift = 0.3;
    let t = 0;
    for (; t < 3 && !standing(car); t += SIM_DT) stepWreck(car, spec, OPEN, SIM_DT);
    expect(t).toBeGreaterThan(0.2);
    expect(t).toBeLessThan(1.5);
    expect(uprightness(car)).toBeGreaterThan(0.98);
    endWreck(car, spec);
    expect(car.internal.wreck).toBeNull();
    expect(Math.abs(car.internal.suspension!.heave)).toBeLessThan(0.05);
  });

  test('a wall at a steep angle: it stays outside it, loses its speed, is thrown up and takes one blow at the nose', () => {
    const car = carAt(1.5, 0, Math.PI / 2, 50);
    startWreck(car, spec, 'barrier');
    let blows = 0, forward = 0, impulse = 0, deepest = 0, highest = 0;
    for (let i = 0; i < 0.4 / SIM_DT; i++) {
      stepWreck(car, spec, WALL, SIM_DT);
      const blow = takeBlow(car);
      if (blow && blow.impulse > 5000) { blows++; forward = blow.forward; impulse = blow.impulse; }
      deepest = Math.max(deepest, car.x + 3.06 - 5);
      highest = Math.max(highest, car.internal.wreck!.lift);
    }
    const m = carMass(car, spec);
    expect(blows).toBe(1);
    expect(forward).toBeGreaterThan(2);
    expect(impulse).toBeGreaterThan(m * 50);
    expect(impulse).toBeLessThan(m * 50 * 1.35);
    // the barrier and the nose give way, no more
    expect(deepest).toBeGreaterThan(0.1);
    expect(deepest).toBeLessThan(0.6);
    expect(car.vx).toBeLessThan(0);
    expect(car.vx).toBeGreaterThan(-10);
    expect(highest).toBeGreaterThan(0.05);
  });

  test('whatever throws it, it never gains energy from the road, never leaves the numbers, and comes to rest', () => {
    const rng = new Rng(11);
    let over = 0;
    for (let n = 0; n < 24; n++) {
      const car = carAt(-6, 0, rng.range(-3, 3), rng.range(10, 80), rng.range(-1.4, 1.4));
      car.damage.suspension = 1; // nobody drives on
      startWreck(car, spec, 'wheel');
      const w = car.internal.wreck!;
      kick(car, spec, [0.85 * Math.sign(rng.range(-1, 1)), 0.36, rng.range(-2, 2)], rng.range(2, 14));
      // (with the walls of a road 11 m wide on every second)
      const place: Place = n % 2 ? OPEN : { ...OPEN, walls: [{ nx: 1, nz: 0, d: 5 }, { nx: -1, nz: 0, d: 14 }] };
      let least = energy(car), t = 0;
      for (; t < 21 && w.still < REST; t += SIM_DT) {
        stepWreck(car, spec, place, SIM_DT);
        expect(finite(car)).toBe(true);
        // (the springs give back what they took: about 4 kJ pressed in all the way)
        const now = energy(car);
        expect(now - least).toBeLessThan(5000);
        least = Math.min(least, now);
      }
      expect(w.still).toBeGreaterThanOrEqual(REST);
      expect(t).toBeLessThan(20);
      expect(car.speed).toBe(0);
      expect(w.lift).toBeGreaterThan(-0.12);
      expect(w.lift).toBeLessThan(1.6);
      if (w.over) over++;
    }
    expect(over).toBeGreaterThan(2);
    expect(over).toBeLessThan(23);
  }, 60_000);

  test('two cars, one of them tumbling: momentum passes between them, the one on its wheels stays on them', () => {
    const a = carAt(0, 0, 0, 40), b = carAt(0.2, 3.6, 0, 0);
    startWreck(a, spec, 'wheel').lift = 0.15;
    for (const wheel of a.internal.suspension!.wheels) wheel.omega = 0; // (spinning on, they would push it)
    const at = { x: 0, z: 0 };
    let hit = 0;
    const before = a.vz * carMass(a, spec) + b.vz * carMass(b, spec);
    for (let i = 0; i < 12; i++) {
      stepWreck(a, spec, OPEN, SIM_DT);
      b.z += b.vz * SIM_DT;
      hit = Math.max(hit, collideWreck(a, spec, b, spec, at));
    }
    expect(hit).toBeGreaterThan(3000);
    expect(b.vz).toBeGreaterThan(5);
    expect(a.vz * carMass(a, spec) + b.vz * carMass(b, spec)).toBeLessThan(before * 1.01);
    expect(b.internal.wreck).toBeNull();
    expect(b.pitch).toBe(0);
  });
});

describe('the contact shape of a car', () => {
  test('wheels lock: a front wheel between the other car’s wheels touches nothing until it meets one', () => {
    const a = carAt(0, 0, 0, 60);
    // b's left side against a's right: a's front wheel is level with b's sidepod, inside the line of its tyres
    const b = carAt(-1.77, 2, 0, 60);
    expect(touching(a, spec, b, spec)).toBeNull();
    b.z = 1.3; // it falls back until its front left tyre meets a's front right
    b.vz = 55;
    const hit = touching(a, spec, b, spec)!;
    expect(hit.partA.wing).toBe(true); // the wing reaches out as far as the tyres
    a.damage.frontWing = 1;
    b.z = 0.7;
    const next = touching(a, spec, b, spec)!;
    expect(next.partA.wheel).toBe(1);
    expect(next.partB.wheel).toBe(0);
    expect(next.nz).toBeCloseTo(-1, 9);
  });

  test('a hard hit from behind breaks the front wing off, which takes what it holds; then the front tyre climbs the rear one', () => {
    const a = carAt(0, 0, 0, 80), b = carAt(-1.65, spec.cgToFront + spec.cgToRear + 0.6 + 0.8, 0, 60);
    const contact: CarContact = { x: 0, z: 0, wingHolds: 6000 };
    const seen: string[] = [];
    for (let i = 0; i < 60 && seen.length < 2; i++) {
      for (const car of [a, b]) car.z += car.vz * SIM_DT;
      const j = collideCars(a, spec, b, spec, contact);
      if (j <= 0) continue;
      if (contact.lostWing === 0) {
        expect(j).toBe(6000);
        a.damage.frontWing = 1;
        seen.push('wing');
      } else if (contact.climb) {
        expect(contact.climb).toMatchObject({ car: 0, wheel: 1 });
        seen.push('climb');
      }
    }
    expect(seen).toEqual(['wing', 'climb']);
    // a wing that holds is a bumper
    const c = carAt(0, 0, 0, 80), d = carAt(-1.65, 4.6, 0, 60);
    const firm: CarContact = { x: 0, z: 0 };
    expect(collideCars(c, spec, d, spec, firm)).toBeGreaterThan(6000);
    expect(firm.climb).toBeNull();
  });

  test('the harder the treads meet, the higher the climb: at one speed there is hardly any', () => {
    const contact: CarContact = { x: 0, z: 0 };
    const hits = (fast: number, slow: number): number => {
      const a = carAt(0, 0, 0, fast), b = carAt(-1.65, spec.cgToFront + spec.cgToRear + 0.7, 0, slow);
      a.damage.frontWing = 1;
      contact.climb = null;
      expect(collideCars(a, spec, b, spec, contact)).toBeGreaterThan(0);
      return contact.climb ? contact.climb.impulse : 0;
    };
    expect(hits(80, 65)).toBeGreaterThan(1500);
    expect(contact.climb).toMatchObject({ car: 0, wheel: 1 });
    expect(hits(40, 38)).toBeLessThan(1500);
  });

  test('a hop on the springs: the corner rises, the body rolls away from it', () => {
    const car = carAt(0, 0, 0, 50);
    liftWheel(car, spec, 0, 900);
    const { heaveRate, pitchRate, rollRate } = car.internal.suspension!;
    expect(heaveRate).toBeGreaterThan(0.5);
    expect(pitchRate).toBeGreaterThan(0);
    expect(rollRate).toBeGreaterThan(0); // left wheel up: right side down
    expect(wheelX(0)).toBeGreaterThan(0);
    expect(wheelZ(spec, 0)).toBeGreaterThan(0);
  });

  test('side by side overlapping: moved apart, nothing else', () => {
    const c = carAt(0, 0, 0), d = carAt(1.2, 0.5, 0);
    for (let i = 0; i < 8; i++) collideCars(c, spec, d, spec);
    expect(touching(c, spec, d, spec)?.depth ?? 0).toBeLessThan(1e-6);
    expect(Math.abs(c.vx) + Math.abs(d.vx)).toBe(0);
  });
});
