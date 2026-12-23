/**
 * Where the guest draws the other cars against where the host has them at the frame's time, in the moments the
 * smoothness gates (net.jitter.test.ts) do not score: a spin, grades, a wall hit, a flight, a link outage. The scenarios
 * are the pose probe's (tools/bench/net/pose.ts): host and one guest on the target link, frames at 60 fps. A scene is
 * looked for by what has to happen in it (OPEN_ROAD, HOP, ...), not by its second in the race: that moves with the physics.
 */
import { describe, expect, test } from 'bun:test';
import { ALONG_BARRIER, HOP, INTO_BARRIER, OPEN_ROAD, OVER, ROUND, WRECKED, climbAct, flights, height, outage, rollAct, spins, walls } from '../tools/bench/net/pose';

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

describe('the other cars as the guest draws them', () => {
  test(
    "a spinning car's nose turns with the host's, and a slow car barely turning is drawn barely turning",
    () => {
      // random-crash spins on open road, that end slow without touching anything: a barrier turns a car the other way in a
      // step no guest can foresee. 9c3e7ea, which drew no yaw rate: 0.29–0.41 rad off while spinning (0.35 over the six
      // it was measured at), up to 0.17 slow; e48caa8, whose yaw turned with the path: 0.74–1.06 rad, 1.46 rad slow.
      // So one spin is gated at 9c3e7ea's worst and the six at well under its mean (this model over three states
      // of the physics: 0.14–0.25, 0.17–0.20 over the six, up to 0.16 slow)
      const list = [...spins({ netSeed: 9, count: 3, ...OPEN_ROAD }), ...spins({ netSeed: 11, count: 3, ...OPEN_ROAD })];
      expect(list).toHaveLength(6);
      for (const r of list) {
        expect(r.spinYawMean).toBeLessThan(0.41);
        expect(r.slowYawMax).toBeLessThan(0.2);
        expect(r.restYawMax).toBeLessThan(0.1);
      }
      expect(mean(list.map((r) => r.spinYawMean))).toBeLessThan(0.25);
    },
    120_000,
  );

  test(
    'the other cars sit on the road on grades: their height no further off than 9c3e7ea drew it, but for the largest single error on wet Spa (a known gap)',
    () => {
      // 9c3e7ea's |Δy| p99 and max on each run (e48caa8, which carried the height along the grade: Spa p99 0.34 m,
      // max 0.45 m, up to 0.43 m above or below the road). Suzuka's p99 is 9c3e7ea's spread over link seeds 9-11
      // (0.018-0.022; this model 0.020-0.021): a car's height is the road's under its drawn place, so what is left is
      // that place's error along the grade. Spa in heavy rain likewise since the tow is 0.22: 9c3e7ea over link seeds
      // 9-12 p99 0.017-0.019, max 0.057-0.063; this model 0.015-0.020, max 0.028-0.120 (seed 10, the one run here, is
      // its worst). That max is a known gap, not a reference: on this seed this model's largest single error is twice
      // 9c3e7ea's, and the gate only keeps it from growing
      const runs: [string, number, number, string, number, number][] = [
        ['spa', 9, 70, 'clear', 0.045, 0.146],
        ['monza', 9, 50, 'clear', 0.013, 0.021],
        ['suzuka', 9, 70, 'clear', 0.022, 0.052],
        ['spa', 10, 70, 'heavyRain', 0.02, 0.125],
      ];
      for (const [layout, seed, secs, weather, p99, most] of runs) {
        const r = height(layout, seed, secs, weather);
        expect(r.floatMax).toBeLessThan(0.01);
        expect(r.dyP99).toBeLessThanOrEqual(p99);
        expect(r.dyMax).toBeLessThanOrEqual(most);
        // a car that climbs a tyre is off the road, on the host too: drawn no higher than it went (a hop's height is out
        // by up to 0.2 m on the way), and back on the road half a second after it is down
        expect(r.airAbove).toBeLessThan(0.3);
        expect(r.air + r.hit).toBeLessThan(r.frames * 0.1);
      }
    },
    60_000,
  );

  test(
    'a car turned into the wall: never drawn past the barrier, no frame jumps, no further off the road than 9c3e7ea',
    () => {
      // 9c3e7ea: 4 frames more than 1 m further off the road than the host, one 3.84 m jump and 8 frames over 0.5 m;
      // e48caa8: 30 frames, no jump
      const hits = walls({ netSeed: 9, count: 3, angle: 1.2, ...INTO_BARRIER });
      expect(hits).toHaveLength(3);
      for (const r of hits) {
        expect(r.pastBarrier).toBe(0);
        expect(r.jumpsOver50cm).toBe(0);
        expect(r.offRoad).toBeLessThanOrEqual(4);
      }
      // a spun car pushed along the barrier, and one that is wrecked there: never further off than a guest would have it
      // that hears of everything as late as a packet sent again and carries it straight on
      // (this model: 0.18–0.93 of that)
      for (const wish of [ALONG_BARRIER, WRECKED]) {
        const list = spins({ netSeed: 9, count: 3, ...wish });
        expect(list).toHaveLength(3);
        for (const r of list) {
          expect(r.placeShare).toBeLessThan(1);
          expect(r.spinYawMean).toBeLessThan(0.41);
          expect(r.restYawMax).toBeLessThan(0.1);
        }
      }
    },
    90_000,
  );

  test(
    "a car thrown off its wheels: the guest draws it turning over and flying with the host's, and never jumping",
    () => {
      // a hop off another tyre that lands on its wheels, one that turns over in the air and slides along on its roof
      // (measured: turn 0.01–0.04 and 0.05–0.10 rad, height 0.012 and 0.044 m; the largest errors are the 0.15 s after a
      // blow), and the guest's own car: not predicted, but shown the host's like the others
      const hop = flights({ netSeed: 9, count: 2, act: climbAct(1500), ...HOP });
      const over = flights({ netSeed: 9, count: 2, act: rollAct(6, 3), ...OVER });
      const own = flights({ netSeed: 9, count: 2, act: climbAct(1500), own: true, ...HOP });
      // … and one that rolls once round and lands on its wheels (0.74–0.98 rad in one frame while it was put upright there)
      const round = flights({ netSeed: 9, count: 2, act: rollAct(6, 7), ...ROUND });
      expect([hop, over, own, round].map((list) => list.length)).toEqual([2, 2, 2, 2]);
      for (const r of [...hop, ...own]) {
        expect(r.turnMean).toBeLessThan(0.05);
        expect(r.liftMean).toBeLessThan(0.03);
        // down again it is drawn on the road
        expect(r.downFrames).toBeGreaterThan(60);
        expect(r.floatMax).toBeLessThan(0.01);
      }
      for (const r of own) expect(r.placeMean).toBeLessThan(0.15);
      for (const r of [...over, ...round]) {
        expect(r.turnMean).toBeLessThan(0.2);
        expect(r.turnP95).toBeLessThan(0.6);
        expect(r.liftMean).toBeLessThan(0.2);
      }
      // (11 rad/s is the fastest a wreck turns; a frame may catch up at 20 rad/s, and its heading turn back as well)
      for (const r of [...hop, ...over, ...own, ...round]) expect(r.frameTurnMax).toBeLessThan(0.5);
    },
    60_000,
  );

  test(
    'after a link outage longer than a fix is carried, every car is put where the host has it once, none slides back',
    () => {
      // e48caa8: every car slides back over a second (up to 2.2 m a frame), at 1.6 s one is put and ten slide.
      // 9c3e7ea: at 1.0 s every car slides (44 frames over 0.5 m), at 1.6 and 1.9 s each is put once (10, 11)
      for (const ms of [1000, 1600, 1900]) {
        const r = outage(ms, 9);
        expect(r.carsSlid).toBe(0);
        expect(r.over50cm).toBeLessThanOrEqual(11);
      }
    },
    60_000,
  );
});
