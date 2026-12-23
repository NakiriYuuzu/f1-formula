/**
 * Is the car good to drive? The few numbers of tools/bench/feel that tell a car the player liked from one he did not:
 * the original game (b0c1758) keeps every limit here; ef4fa75 ("it slides too easily, turning left and right stutters")
 * breaks those on slides and stutter; 8f25506 ("numb; after full lock it sways left and right") those on answer and sway.
 * All of it on the keys through the game's own input code at 60 pictures a second, unless a line says otherwise.
 *
 * FEEL_ROOT=<checkout or archive> judges another tree. The whole bench: bun tools/bench/feel/run.ts <root>.
 */
import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { drive, tally } from '../../tools/bench/feel/laps';
import { pull, release, sine, step, straighten, upsets, weave, type Upset } from '../../tools/bench/feel/moves';
import { learn } from '../../tools/bench/feel/skill';
import { loadTree } from '../../tools/bench/feel/tree';

const tree = await loadTree(resolve(process.env.FEEL_ROOT ?? `${import.meta.dir}/../..`));
const skill = learn(tree, 'intermediate', 'dry', 'medium');
const FAST = [90, 150, 220, 290], ALL = [60, ...FAST];
const HOLDS = [0.5, 1, 2], PEDALS = ['hold', 'full'] as const;
/** Not kept yet: it fails here once it is, then make it a plain test. */
const open = process.env.FEEL_ROOT ? test : test.failing;
const mean = (xs: readonly number[]) => xs.reduce((a, x) => a + x, 0) / xs.length;

describe('no stutter', () => {
  const weaves = FAST.map((v) => weave(tree, 'intermediate', v, 'keys', 60));

  test('left, right, left on the keys: the nose turns without a blow', () => {
    // b0c1758 10 to 14 rad/s2 and 177 to 451 rad/s3; ef4fa75 up to 21 and 621
    for (const w of weaves) {
      expect(w.spin).toBeNull();
      expect(w.yawAcc).toBeLessThan(16);
      expect(w.yawJerk).toBeLessThan(490);
    }
  });

  test('a key held down: the turning goes little past where it settles', () => {
    // b0c1758 4 to 18 %, ef4fa75 7 to 41 %
    for (const v of FAST) expect(step(tree, 'intermediate', skill, v, 'keys').yaw.over).toBeLessThan(0.25);
  });
});

describe('through the gears', () => {
  test('foot down out of a bend: a gear change is no blow to the nose', () => {
    // b0c1758 .7 to 2.5 rad/s2 in one step, 8f25506 3.6 to 8
    for (const v of [90, 120, 150]) expect(pull(tree, 'intermediate', skill, v).yaw).toBeLessThan(4);
  });
});

describe('it answers', () => {
  test('half a stick: the car turns within a sixth of a second', () => {
    // b0c1758 .08 to .12 s, 8f25506 .23 to .77 s
    for (const v of FAST) expect(step(tree, 'intermediate', skill, v, 'half').yaw.t90).toBeLessThan(0.16);
  });

  test('a stick moved to and fro once a second: the car is with the hand', () => {
    // b0c1758 29 to 35 ms, 8f25506 67 to 115 ms
    for (const v of FAST) expect(sine(tree, 'intermediate', skill, v, 1).yaw.ms).toBeLessThan(50);
  });
});

describe('out of full lock', () => {
  open('the key let go: straight within half a second, and no swing to the other side', () => {
    // b0c1758 .21 to .34 s, 8f25506 .53 to 1.39 s. Now .24 to .27 s; flat out from 90 and 150 km/h a gear change falls into it
    // and swings the nose back by 8 to 9 % for a twentieth of a second.
    for (const v of ALL) {
      const all = HOLDS.flatMap((hold) => PEDALS.map((p) => release(tree, 'intermediate', v, hold, p)));
      expect(mean(all.map((x) => x.settled))).toBeLessThan(0.45);
      for (const x of all) {
        expect(x.swings).toBeLessThanOrEqual(1);
        expect(x.back).toBeLessThan(0.05);
      }
    }
  });

  test('tapped straight by a player: he is there within a second, without swaying', () => {
    // b0c1758 .51 to .79 s with .5 to .8 swings, 8f25506 1.6 to 2.9 s with 1.7 to 2.3, ef4fa75 up to 1.4 s with 4
    for (const v of ALL) {
      const all = HOLDS.flatMap((hold) => PEDALS.flatMap((p) => [-0.08, -0.04, 0.04, 0.08].map((miss) => straighten(tree, 'intermediate', skill, v, hold, p, miss))));
      expect(all.filter((x) => x.spin)).toHaveLength(0);
      expect(mean(all.map((x) => x.straight))).toBeLessThan(1.1);
      expect(mean(all.map((x) => x.swings))).toBeLessThan(1.5);
    }
  });
});

describe('it stays on the road', () => {
  test('pedals, kerbs and puddles in a bend do not turn it round, assists on', async () => {
    const run = await upsets(tree);
    for (const preset of ['beginner', 'intermediate'] as const) {
      const own = learn(tree, preset, 'dry', 'medium');
      for (const upset of ['lift', 'brake', 'trail', 'power', 'kerb', 'patch'] as Upset[]) expect({ preset, upset, spin: run(preset, own, upset).spin }).toEqual({ preset, upset, spin: null });
    }
  }, 20_000);

  test('laps at 95 % of the pace: no spins, and the nose does not shake', () => {
    // spins per 100 km: b0c1758 0, ef4fa75 90. The nose swings back 2 times a bend on the pad in b0c1758, 24 in 128abd9
    const laps = (device: 'keys' | 'pad') => tally(['silverstone', 'monaco', 'hungaroring'].map((id) => drive(tree, { id, device, share: 0.95, condition: 'dry', preset: 'intermediate', fps: 60 })));
    expect(laps('keys').spins).toBe(0);
    const pad = laps('pad');
    expect(pad.spins).toBe(0);
    expect(pad.wobbles).toBeLessThan(10);
  }, 20_000);
});
