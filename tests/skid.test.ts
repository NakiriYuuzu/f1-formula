/**
 * What rubs on the road, for the sparks: the force on the plank's skids and the scraping body of a wreck, in the frame, in a
 * replay and at an online guest, who works them out by himself.
 */
import { expect, test } from 'bun:test';
import { ReplayRecorder, sampleClip } from '../src/app/replay';
import { DEFAULT_RULES, SIM_DT } from '../src/core/defaults';
import type { RenderFrame } from '../src/core/types';
import { FILM_GRID } from '../src/data/filmGrid';
import { getLayout } from '../src/data/tracks/index';
import { NOSE } from '../src/physics/hull';
import { climbed } from '../src/race/wreck';
import { buildRenderFrame, createWorld, stepWorld } from '../src/race/index';
import { skids } from '../tools/bench/net/pose';

function race(layoutId: string, cars: number) {
  const { teams, drivers } = FILM_GRID, track = getLayout(layoutId);
  const grid = drivers.slice(0, cars).map((d) => ({ driverId: d.id, teamId: d.teamId, playerIndex: -1, startCompound: 'medium' as const }));
  const world = createWorld({
    mode: 'grandPrix', kind: 'race', layoutId, laps: 30, timeLimit: null, qualifyingLaps: 0, weather: 'clear', dynamicWeather: false, timeOfDay: 'day',
    aiDifficulty: 100, players: [], teams, drivers, grid, rules: { ...DEFAULT_RULES, safetyCar: 'off' }, seed: 5, ghost: null, objective: null,
  }, track);
  const step = () => { stepWorld(world, track, [], SIM_DT); world.events.length = 0; };
  return { world, track, step, me: world.cars[0]! };
}
const replayed = (frames: RenderFrame[]) => {
  const recorder = new ReplayRecorder(10, 1);
  for (const frame of frames) recorder.maybeRecord(frame.time, () => frame);
  return (time: number) => sampleClip(recorder.toClip(), time)!;
};

test('full of fuel down to Eau Rouge the plank strikes, by a force that the frame and the replay carry', () => {
  const { world, track, step, me } = race('spa', 1);
  const frames: RenderFrame[] = [];
  let struck = 0;
  while (world.time < 40) {
    step();
    if (world.tick % 4) continue;
    const frame = buildRenderFrame(world, track), { skid } = frame.cars[0]!, now = me.phys.internal.suspension?.skid ?? [0, 0];
    expect(skid ? [...skid] : [0, 0]).toEqual([...now]);
    if (skid) struck++;
    frames.push(frame);
  }
  expect(struck).toBeGreaterThan(5);
  // (in the replay in steps of 100 N; it keeps a second)
  const first = frames.findIndex((f) => f.cars[0]!.skid), hit = frames[first]!;
  const at = replayed(frames.slice(first, first + 5));
  const shown = at(hit.time).cars[0]!.skid;
  hit.cars[0]!.skid!.forEach((force, i) => expect(Math.abs((shown?.[i] ?? 0) - force)).toBeLessThanOrEqual(50));
}, 60_000);

test('a car thrown on its roof scrapes only while it slides, by no more than it had in motion, and the replay shows where', () => {
  const { world, track, step, me } = race('spa', 2);
  while (world.time < 34) step();
  climbed(world, me, 0, 3500);
  const energy = 0.5 * (me.spec.mass + me.phys.fuelKg) * (me.phys.speed ** 2 + (me.phys.internal.wreck!.vy + 4) ** 2);
  const frames: RenderFrame[] = [];
  let work = 0;
  for (let i = 0; i < 12 / SIM_DT; i++) {
    step();
    const frame = buildRenderFrame(world, track), car = frame.cars[0]!;
    if (world.tick % 4 === 0) frames.push(frame);
    if (!car.rubs) continue;
    expect(car.lift).toBeDefined();
    expect(car.skid).toBeUndefined();
    for (const { x, z, power, metal } of car.rubs) {
      work += power * SIM_DT;
      // (a corner of the wing, from where the car stood within the step)
      expect(Math.hypot(x, z)).toBeLessThan(Math.hypot(1, NOSE) + 0.05 + me.phys.speed * SIM_DT);
      expect(metal).toBeWithin(0, 1.01);
    }
  }
  expect(work / energy).toBeWithin(0.05, 1);
  expect(me.phys.speed).toBeLessThan(0.01);
  expect(me.phys.internal.wreck?.rubs ?? []).toEqual([]);
  // (those of the frame itself, the one before or the one after)
  const at = frames.findIndex((f) => f.cars[0]!.rubs), near = frames.slice(at, at + 3).map((f) => f.cars[0]!.rubs);
  expect(near).toContainEqual(replayed(frames.slice(at, at + 5))(frames[at + 1]!.time).cars[0]!.rubs);
}, 60_000);

test('online: the planks of the other cars strike at the guest where they do at the host, though nothing of it is sent', () => {
  // measured: 0.257 MJ at the host, 0.266 at the guest; 76 strikes, 75 of them within a second at both
  const r = skids('spa', 9, 45);
  expect(r.strikes).toBeGreaterThan(20);
  expect(r.shared).toBeGreaterThan(0.85);
  expect(r.guest / r.host).toBeWithin(0.7, 1.4);
}, 60_000);
