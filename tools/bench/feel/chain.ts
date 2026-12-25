/**
 * Keys pressed left and right in turn at a steady speed, and what a person notices of the picture meanwhile.
 */
import { Cockpit } from './cockpit';
import { dice, rate, rms, seedOf } from './signal';
import { cruise } from './skill';
import { control, DEG, type Preset, type Tree } from './tree';
import { stateOf, type Picture, type State } from './view';

/** A drive, tick by tick: the key that is down (-1 left, 1 right) and the car. */
export interface Take { key: number[]; states: State[] }

const PRESET: Preset = 'intermediate';

/** One tick more. */
export function keep(take: Take, cockpit: Cockpit, phys: any, dt: number): void {
  take.states.push(stateOf(phys, take.states.length, dt));
  take.key.push(cockpit.key);
}

/** Left and right in turn, `changes` a second, both keys held for as long; the first one half as long. */
export const leftRight = (changes: number) => (t: number): number => (Math.floor(t * changes + 0.5) % 2 ? 1 : -1);
/** The same by a hand, whose beat is off by 4 % and 10 ms (one standard deviation). */
export function byHand(changes: number, seed: number): (t: number) => number {
  const rng = dice(seedOf(`beat ${seed}`)), at: number[] = [];
  for (let t = 0.5 / changes; t < 20; t += 1 / changes + rng.normal(0.04 / changes + 0.01)) at.push(t);
  return (t) => (at.filter((x) => x <= t).length % 2 ? 1 : -1);
}

/** Keys at a steady speed on the flat field, at 60 pictures a second. */
export function play(tree: Tree, kmh: number, seconds: number, wish: (t: number) => number): Take {
  const pad = new tree.Pad(PRESET, kmh, 'dry', null, 'medium'), { DT } = tree, gas = cruise(kmh / 3.6), out: Take = { key: [], states: [] };
  for (let i = 0; i < 0.6 / DT; i++) pad.step(control(gas(pad.phys.speed, DT), 0, 0));
  const cockpit = new Cockpit(tree, 'keys', dice(7));
  while (cockpit.t < seconds) cockpit.frame(1 / 60, pad.phys.speed, { steer: wish(cockpit.t), throttle: 0, brake: 0 }, (input) => {
    pad.step(control(gas(pad.phys.speed, DT), 0, input.steer));
    keep(out, cockpit, pad.phys, DT);
  });
  return out;
}

/** Of a stretch of pictures: how fast the world turns and the horizon tips (deg/s, rms), and how far his rear wing goes to and fro (px of 1440). */
export function seen(shots: readonly Picture[], dt: number, from: number): { pan: number; tip: number; part: number } {
  const xs = shots.filter((s) => s.t >= from), part = xs.map((s) => s.part);
  return { pan: rms(rate(xs.map((s) => s.view * DEG), dt)), tip: rms(rate(xs.map((s) => s.roll * DEG), dt)), part: Math.max(...part) - Math.min(...part) };
}
