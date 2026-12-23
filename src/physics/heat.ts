/**
 * Heat per wheel (FL, FR, RL, RR). A tyre is two bodies: the tread, which the sliding heats within a corner and the
 * road, the air and the water cool, and the carcass behind it, which follows over a lap or so and whose temperature is
 * the one the compound's window is about. A carbon disc is one body: braking heats it, the air through it cools it, and
 * it bites best between about 500 and 950 °C. The inflation pressure follows from the carcass temperature.
 */
import type { CarPhysicsState, CarSpec } from '../core/types';
import { AIR_DENSITY, G, clamp } from '../core/math';
import type { Four } from '../supernova/contract';
import { downforceAt } from './spec';
import { COMPOUND_PARAMS } from './tyres';

/** Capacities (J/K), conductances (W/K; `…V` per m/s of air) and the share of the friction heat the tread keeps. */
const FRONT = { keeps: 0.6, tread: 1100, road: 47, air: 5, airV: 0.28, core: 75, carcass: 5500, rim: 4, rimV: 0.17, disc: 2000, duct: 14, ductV: 0.62, glow: 6e-9 };
const REAR = { keeps: 0.4, tread: 1500, road: 62, air: 7, airV: 0.38, core: 100, carcass: 7500, rim: 5, rimV: 0.22, disc: 1400, duct: 8, ductV: 0.36, glow: 5e-9 };
/** Heat (W per N of load and m/s) the rolling carcass makes by flexing. */
const FLEX = 0.0042;
/** The road takes up to this much more heat through a film of water, half of it at WATER_HALF (m). */
const WATER_COOLING = 1;
const WATER_HALF = 5e-4;

/** What the wheels did in a step: friction heat (J) at each tread and in each disc, load (N) and water depth (m). */
export interface WheelWork {
  rubbed: Readonly<Four<number>>;
  braked: Readonly<Four<number>>;
  wheels: Readonly<Four<{ load: number; water: number }>>;
}

const IDLE: WheelWork = {
  rubbed: [0, 0, 0, 0],
  braked: [0, 0, 0, 0],
  wheels: [{ load: 2000, water: 0 }, { load: 2000, water: 0 }, { load: 2400, water: 0 }, { load: 2400, water: 0 }],
};

/** Air and road (°C) around the car, and the speed (m/s) of the air it runs in (less in the wake of a car ahead). */
export interface Surroundings {
  trackTemp: number;
  airTemp: number;
  speed: number;
  airflow: number;
}

/** (in single precision, as an online guest gets it: suspension.ts GRAIN) */
const temp = (v: number, lo: number, hi: number, fallback: number): number => Math.fround(Number.isFinite(v) ? clamp(v, lo, hi) : fallback);

/** Advance tread, carcass and disc temperatures by `h`; without `work` the car only rolls or stands (pit lane, parking). */
export function stepHeat(car: CarPhysicsState, spec: CarSpec, around: Surroundings, h: number, work: WheelWork = IDLE): void {
  const { tire, discs } = car;
  const p = COMPOUND_PARAMS[tire.compound];
  const { speed, airflow } = around;
  const road = temp(around.trackTemp, -10, 70, 30);
  const air = temp(around.airTemp, -10, 60, road - 10);
  for (let i = 0; i < 4; i++) {
    const a = i < 2 ? FRONT : REAR;
    const { load, water } = work.wheels[i];
    const tread = tire.tread[i], carcass = tire.carcass[i], disc = discs[i];
    const through = a.core * (tread - carcass);
    const contact = (a.road * speed) / (speed + 5) * (1 + (WATER_COOLING * water) / (water + WATER_HALF));
    const rubbed = (a.keeps * p.heat * spec.tyreHeatScale * work.rubbed[i]) / h;
    tire.tread[i] = temp(tread + (h * (rubbed - contact * (tread - road) - (a.air + a.airV * airflow) * (tread - air) - through)) / a.tread, -10, 250, p.blanketTemp);
    tire.carcass[i] = temp(carcass + (h * (through + FLEX * load * speed - (a.rim + a.rimV * airflow) * (carcass - air))) / a.carcass, -10, 200, p.blanketTemp);
    const k = disc + 273, k0 = air + 273;
    const glow = a.glow * (k * k * k * k - k0 * k0 * k0 * k0);
    discs[i] = temp(disc + (work.braked[i] - h * ((a.duct + a.ductV * airflow) * (disc - air) + glow)) / a.disc, -10, 1500, air);
  }
}

/**
 * The work of a car of which only the motion is known (an online guest draws the others from snapshots): change of speed
 * (m/s²) and of course (rad/s, + left), water on the road (m), for `h` seconds. The friction follows from the force the
 * motion asks of each tyre and the slip that takes, the disc heat from what the air does not do of the braking.
 */
export function seenWork(car: CarPhysicsState, spec: CarSpec, accel: number, turn: number, water: number, h: number): WheelWork {
  const v = car.speed;
  const mass = spec.mass + car.fuelKg;
  const limit = 14 + 0.005 * v * v;
  const side = clamp((v * turn) / limit, -1, 1);
  const push = clamp((accel + (0.5 * AIR_DENSITY * spec.dragArea * v * v) / mass) / limit, -1, 1);
  const braking = car.brake > 0.02 ? Math.max(0, -push) : 0;
  const down = (mass * G + downforceAt(spec, v)) / 2;
  const wheel = (i: number) => {
    const front = i < 2;
    // the outside wheels do most of the cornering, the rear ones all of the driving
    const across = Math.abs(side) * (0.25 + 0.2 * side * (i % 2 === 0 ? -1 : 1));
    const brake = (braking * (front ? spec.brakeBias : 1 - spec.brakeBias)) / 2;
    const force = Math.hypot(across, brake + (front ? 0 : Math.max(0, push) / 2));
    const power = mass * limit * v * h;
    const harvest = front ? 0 : Math.min(spec.ersHarvestBrake * h, power * brake) / 2;
    return { rubbed: 0.14 * power * force * Math.min(0.5, force), braked: power * brake - harvest, load: down * (front ? 0.45 : 0.55), water };
  };
  const wheels: Four<ReturnType<typeof wheel>> = [wheel(0), wheel(1), wheel(2), wheel(3)];
  return { rubbed: wheels.map((w) => w.rubbed) as Four<number>, braked: wheels.map((w) => w.braked) as Four<number>, wheels };
}

/** Discs of a car that has been driven / that waits on the grid after its lap there (°C). */
export const DISCS_WARM = 450;
export const DISCS_GRID = 250;

/** Share of the brake force a disc gives at a temperature: weak when cold, faded when overheated. */
export function discBite(disc: number): number {
  if (disc < 600) {
    const cold = Math.min(1, (600 - disc) / 550);
    return 1 - 0.6 * cold * cold;
  }
  return disc > 950 ? Math.max(0.6, 1 - (disc - 950) / 1000) : 1;
}

/** What braking adds to a disc by the middle of a stop (°C): the first touch of cold brakes is worse than the stop. */
export const MID_STOP = 130;

/** Share of the full brake force the four discs give together, once they are `rise` °C hotter than now. */
export function brakeBite(discs: Readonly<Four<number>>, brakeBias: number, rise = 0): number {
  const front = discBite(discs[0] + rise) + discBite(discs[1] + rise);
  const rear = discBite(discs[2] + rise) + discBite(discs[3] + rise);
  return (brakeBias * front + (1 - brakeBias) * rear) / 2;
}

/** Atmosphere (psi), and the temperature (°C) the pressures of the setup are set at: the tyre blankets'. */
const ATMOSPHERE = 14.7;
const SET_AT = 70;

/** Inflation pressure (psi) of a wheel: what the setup put in, grown with the temperature of the gas. */
export function tyrePressure(spec: CarSpec, wheel: number, carcass: number): number {
  return ((spec.tyrePressure[wheel < 2 ? 0 : 1] + ATMOSPHERE) * (carcass + 273)) / (SET_AT + 273) - ATMOSPHERE;
}
