/**
 * A host whose page stands still for up to 1.4 s, on a good computer or a slow one, in one piece or in two
 * (tools/bench/net/machines.ts: two machines, a frame lost every few seconds, 20 cars): the picture of the guest goes on
 * meanwhile, its time never runs back and nobody jumps when the host is back.
 */
import { describe, expect, test } from 'bun:test';
import { type Run, judge, simulate } from '../tools/bench/net/machines';

type Place = { x: number; z: number; yaw: number };

/** Well inside one another: .4 m deeper than two that touch nose to tail, half a metre deeper than two that touch side by side. */
const inside = (a: Place, b: Place): boolean => {
  const dx = b.x - a.x, dz = b.z - a.z;
  return Math.abs(dx * Math.sin(a.yaw) + dz * Math.cos(a.yaw)) < 5 && Math.abs(dx * Math.cos(a.yaw) - dz * Math.sin(a.yaw)) < 1.5;
};

/** Pairs of cars the guest is shown in one another that are clear of each other at that time in the race, over all pictures. */
const inOneAnother = (run: Run): number => run.shots[1].reduce((n, shot) => {
  const then = run.past(shot.t)?.cars ?? {};
  const cars = [...shot.cars].filter(([id, car]) => car.speed > 5 && then[id]);
  return n + cars.reduce((m, [id, a], i) => m + cars.slice(i + 1).filter(([other, b]) => inside(a, b) && !inside(then[id]!, then[other]!)).length, 0);
}, 0);

describe('a host that stands still', () => {
  // (@2.5/16: 2.5 ms for a step it makes up, 16 for a picture)
  test.each(['host-s500', 'host-s1000', 'host-s1000@2/8', 'host-s1400@2.5/16', 'watching-host-s1200@2/16', 'host-s700+300', 'host-s400+300+300@2.5/16'])("%s: the guest's picture goes on", (name) => {
    const run = simulate(name, 'now', 9);
    const seen = judge(run, 1);
    // before: 11 and 130 frames in which every car stood
    expect(seen.still).toBe(0);
    // the largest step off a car's speed in one frame, and of its own car (before: 6 to 13 m, its own 0.03 and 40 m)
    expect(seen.jump).toBeLessThan(1);
    expect(seen.ownJump).toBeLessThan(0.5);
    expect(seen.correction).toBeLessThan(1);
    // (s of the race a second of its own: with a slow host it went back, -0.7)
    expect(seen.slowest).toBeGreaterThan(0.9);
    // it gives none of the race's time up
    expect(run.lost.host).toBeLessThan(50);
  }, 240_000);

  test('both stand still at the same moment: what waited for the guest meanwhile does not set its picture back', () => {
    const seen = judge(simulate('same-s700', 'now', 9), 1);
    expect(seen.still).toBe(0);
    expect(seen.slowest).toBeGreaterThan(0);
  }, 240_000);

  test('carried on along the road meanwhile, the cars of a pack do not drive into one another', () => {
    // sixteen races, five stops of a second in each: 82 pictures of a pair, 63 of them of three cars that change sides meanwhile
    // in one race (each car carried on for itself: 561)
    const seen = Array.from({ length: 16 }, (_, i) => i + 1).reduce((n, seed) => n + inOneAnother(simulate('host-s1000', 'now', seed)), 0);
    expect(seen).toBeLessThan(120);
  }, 480_000);
});
