/**
 * Is the car good to drive? The few numbers of tools/bench/feel that tell a car the player liked from one he did not:
 * the original game (b0c1758) keeps every limit here; ef4fa75 ("it slides too easily, turning left and right stutters")
 * breaks those on slides and stutter; 8f25506 ("numb; after full lock it sways left and right") those on answer and sway;
 * 42651c0 ("left, right, left, right makes the whole car sway and harder to control") those on left and right in turn;
 * 5a22dda ("left and right were best in the first game") the one on what a tap of a key does. Those in the rain no player has
 * judged: they hold what the original game's steering lost on today's tyres before the front wheels gave way with the rear ones.
 * All of it on the keys through the game's own input code at 60 pictures a second, unless a line says otherwise.
 *
 * FEEL_ROOT=<checkout or archive> judges another tree. Its numbers beside the judged ones: bun tools/bench/feel/score.ts <root>.
 * The whole bench: bun tools/bench/feel/run.ts <root>.
 */
import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { drive, tally } from '../../tools/bench/feel/laps';
import { pull, release, sine, step, straighten, upsets, weave, type Upset } from '../../tools/bench/feel/moves';
import { measures, over, type Id } from '../../tools/bench/feel/score';
import { learn } from '../../tools/bench/feel/skill';
import { loadTree } from '../../tools/bench/feel/tree';

const tree = await loadTree(resolve(process.env.FEEL_ROOT ?? `${import.meta.dir}/../..`));
const skill = learn(tree, 'intermediate', 'dry', 'medium');
const now = await measures(tree);
/** Speeds at which a line of score.ts is over its limit: what the original game scores and the spread of that. */
const tooMuch = (id: Id) => over(id, now[id]());
const FAST = [90, 150, 220, 290], ALL = [60, ...FAST];
const HOLDS = [0.5, 1, 2], PEDALS = ['hold', 'full'] as const;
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

  test('braking in a bend, after a tap: the front wheels do not go on shaking', () => {
    // b0c1758 .00 to .01 deg rms, 42651c0 .03 to .04; .20 to .34, 24 times a second, in the first build whose wheels reckoned with
    // the turning to come: they took a tyre on the ABS for one that gives half of what it does
    expect(tooMuch('shake')).toEqual([]);
  });
});

describe('left, right, left, right on the keys', () => {
  test('the other key after a held one: the car goes with it', () => {
    // straight after: b0c1758 .15 to .08 s, 8f25506 .18 to .34, 42651c0 .24 to .23 (which the player cannot control)
    expect(tooMuch('straight')).toEqual([]);
    // half of the turning the other way after: b0c1758 .13 to .21 s, 8f25506 .24 to .43, 42651c0 .30 to .31
    expect(tooMuch('other')).toEqual([]);
  });

  test('a key held a little too long is forgotten with the next one: the car does not stray', () => {
    // 3 changes a second: b0c1758 1.1 to 1.5 deg, 8f25506 2.1 to 3.2, 42651c0 5 to 7
    expect(tooMuch('wander3')).toEqual([]);
    // 4 a second: b0c1758 .7 to 1.6 deg, 8f25506 1.7 to 4.2, 42651c0 12 to 17
    expect(tooMuch('wander4')).toEqual([]);
  });

  test('a bend held by tapping, by 24 people: the car sways little more than in the original game', () => {
    // b0c1758 3.3 to 4.5 deg/s, its steering on today's car 3.4 to 5.1, ef4fa75 8.1 to 8.5, 42651c0 4.9 to 5.3
    expect(tooMuch('held')).toEqual([]);
  }, 20_000);

  test('a lane change, by 24 people: little more to and fro and no further from the line than in the original game', () => {
    // at 80, 150 and 220 km/h: b0c1758 6.4, 4.7 and 2.8 deg/s, its steering on today's car 6.6, 4.9 and 3.0, ef4fa75 10.2, 10.7 and 6.8
    expect(tooMuch('laneFast')).toEqual([]);
    // b0c1758 .22 to .33 m, its steering on today's car .25 to .34, ef4fa75 .37 to .40, 8f25506 .31 to .40
    expect(tooMuch('laneOff')).toEqual([]);
  }, 20_000);

  test('the chase picture: the horizon tips, the world turns and his car sways no more than in the original game', () => {
    // left-right 2 to 4 times a second: b0c1758 2.3 to 5 deg/s, ef4fa75 up to 6.9, 42651c0 4 to 7.9
    expect(tooMuch('weaveTip')).toEqual([]);
    // the bend held by tapping: b0c1758 .15 to .27 deg/s, ef4fa75 .26 to .47, 42651c0 .44 to .63
    expect(tooMuch('heldTip')).toEqual([]);
    // b0c1758 17 to 32 deg/s and 84 to 164 px of 1440, ef4fa75 31 to 38 and 147 to 186, 42651c0 15 to 23 and 78 to 122
    expect(tooMuch('weavePan')).toEqual([]);
    expect(tooMuch('weaveCar')).toEqual([]);
  }, 20_000);

  test('a slide shows in the chase picture as soon as in the original game', () => {
    // 2 degrees of it after: b0c1758 .10 to .13 s, 42651c0 .10 to .13
    expect(tooMuch('slide')).toEqual([]);
  });

  test('the key let go after full lock: the horizon of the chase camera is level again as soon as in the original game', () => {
    // b0c1758 .97 to 1.02 s, 8f25506 1.1 to 2.1, 42651c0 .58 to .60
    expect(tooMuch('level')).toEqual([]);
  });
});

describe('through the gears', () => {
  test('foot down out of a bend: a gear change is no blow to the nose', () => {
    // b0c1758 .7 to 2.5 rad/s2 in one step, 8f25506 3.6 to 8
    for (const v of [90, 120, 150]) expect(pull(tree, 'intermediate', skill, v).yaw).toBeLessThan(4);
  });
});

describe('it answers', () => {
  test('a key tapped for a tenth of a second turns the car as far as in the original game', () => {
    // 4.3, 3.5, 2.3 and 1.4 degrees there; 5a22dda 3.0, 2.3, 2.1 and 2.1, 42651c0 5.0, 3.6, 3.3 and 3.2
    expect(tooMuch('tap')).toEqual([]);
  });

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
  test('the key let go: straight within half a second, and no swing to the other side', () => {
    // b0c1758 .21 to .34 s, 8f25506 .53 to 1.39 s, 42651c0 .23 to .27 s with a swing back of 9 % flat out from 150 km/h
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

describe('in the rain with the foot flat', () => {
  test('a key let go: the car straightens by itself, after a tap as after full lock', () => {
    // b0c1758 .15 to 1.3 s, 5a22dda .13 to .43, 8f25506 .7 s to never
    expect(tooMuch('rainTap')).toEqual([]);
    expect(tooMuch('rainGo')).toEqual([]);
  });

  test('a key held: the rear tyres stay short of their peak', () => {
    // b0c1758 55 to 57 %, 5a22dda 85, ef4fa75 up to 113
    expect(tooMuch('rainRear')).toEqual([]);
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

  test('laps at 95 % of the pace, dry and in the rain: no spins, hardly a wheel off the road, and the nose does not shake', () => {
    // b0c1758 and 5a22dda never spin nor leave the road; ef4fa75 spins 74 times in 100 km, 8f25506 is off the road for 15 s a lap in the rain
    expect(tooMuch('laps')).toEqual([]);
    expect(tooMuch('rainLaps')).toEqual([]);
    // the nose swings back 2 times a bend on the pad in b0c1758, 24 in 128abd9
    const pad = tally(['silverstone', 'monaco', 'hungaroring'].map((id) => drive(tree, { id, device: 'pad', share: 0.95, condition: 'dry', preset: 'intermediate', fps: 60 })));
    expect(pad.spins).toBe(0);
    expect(pad.wobbles).toBeLessThan(10);
  }, 20_000);
});
