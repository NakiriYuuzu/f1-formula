/**
 * Where the guest draws the other cars against where the host has them at the frame's time, in the moments the
 * smoothness gates (net.jitter.test.ts) do not score: a spin, grades, a wall hit, a link outage. The scenarios are the
 * pose probe's (tools/bench/net/pose.ts): host and one guest on the target link, frames at 60 fps.
 */
import { describe, expect, test } from 'bun:test';
import { flight, height, outage, spin, wall } from '../tools/bench/net/pose';

describe('the other cars as the guest draws them', () => {
  test(
    "a spinning car's nose turns with the host's, and a slow car barely turning is drawn barely turning",
    () => {
      // five random-crash spins on one link and one on another. 9c3e7ea, which drew no yaw rate: 0.29–0.41 rad off
      // while spinning (0.35 over the six), up to 0.17 slow; e48caa8, whose yaw turned with the path: 0.74–1.06 rad off
      // while spinning, 1.46 rad slow. With the tow at 0.22 the races run differently: 9c3e7ea then draws 0.29–0.41 (0.35
      // over the six, 0.41 on the spin at 37 s, this model 0.40 there and 0.21 over the six), so one spin is gated at
      // 9c3e7ea's worst and the six at well under its mean. The first six are the moments it was measured at, the others
      // came with the cars and wrecks of the film season: [link seed, s, how far off a slow car may be drawn]
      const spinning: number[] = [];
      // and the last four with the bumps of the road, for on those the cars at null slide on over 3 m/s for all of the 6 s
      const moments: [number, number, number | null][] = [
        [9, 20, 0.2], [9, 26, 0.2], [9, 31, null], [9, 37, null], [9, 44, 0.2], [11, 26, null],
        [9, 14, 0.25], [9, 15, 0.2], [9, 35, null], [9, 47, 0.2], [11, 33, 0.2], [11, 42, 0.2],
        [9, 22, 0.2], [9, 43, 0.2], [11, 21, 0.2], [11, 44, 0.2],
      ];
      // one of them says so where it differs. 9 at 14 s: the barrier turns the car the other way and stops it from 8 m/s
      // within 0.3 s; the guest hears of that a link delay late and is still drawing it in when the car gets slow
      // (0.23 rad, 0.1 within 0.3 s, 0.02 after a second)
      for (const [seed, at, slow] of moments) {
        const r = spin(seed, at);
        spinning.push(r.spinYawMean);
        expect(r.spinYawMean).toBeLessThan(0.41);
        if (slow === null) expect(r.slowFrames).toBe(0);
        else expect(r.slowYawMax).toBeLessThan(slow);
      }
      expect(spinning.reduce((a, b) => a + b, 0) / spinning.length).toBeLessThan(0.25);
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
      }
    },
    60_000,
  );

  test(
    'a car turned into the wall: never drawn past the barrier, no frame jumps, no further off the road than 9c3e7ea',
    () => {
      // 9c3e7ea: 4 frames more than 1 m further off the road than the host, one 3.84 m jump and 8 frames over 0.5 m;
      // e48caa8: 30 frames, no jump. At 20 s, as theirs, and at 18 s, where the car turned has their speed (74 m/s, 71)
      for (const at of [20, 18]) {
        const r = wall(9, at, 1.2);
        expect(r.pastBarrier).toBe(0);
        expect(r.jumpsOver50cm).toBe(0);
        expect(r.offRoad).toBeLessThanOrEqual(4);
      }
      // a spun car pushed along a narrowing barrier (9c3e7ea 2.57 m off, e48caa8 4.08 m). The largest error comes under
      // 0.1 s after the spin, before the guest can have heard of it: the car's speed times the link's delay. The 2.6 m
      // are for the 62.8 m/s of the car those two spun; the cars spun here are the film grid's
      // (their 20 s, where the barrier takes this car twice as hard as at 19 s, is 0.050 s of its speed off. Over the 72 spins of
      // link seeds 9 and 11, 12 to 47 s: half of them under 0.040 s, the worst 0.056; before the bumps of the road, on
      // seed 9, 0.041 and 0.089)
      const hit = spin(9, 19);
      expect(hit.placeMax / hit.speed).toBeLessThan(2.6 / 62.8);
      // once it has: the slide into the barrier and along it, which takes a car that stays on its wheels. At 19 s the
      // hit is a wreck now (from 83 m/s), stopped in a step no guest can foresee: that error goes with the speed too
      expect(hit.wrecked).toBe(true);
      expect(hit.toldMax / hit.speed).toBeLessThan(2.6 / 62.8);
      const spun = spin(9, 26);
      expect(spun.wrecked).toBe(false);
      expect(spun.placeMax / spun.speed).toBeLessThan(2.6 / 62.8);
      expect(spun.toldMax).toBeLessThan(2.6);
    },
    60_000,
  );

  test(
    "a car thrown off its wheels: the guest draws it turning over and flying with the host's, and never jumping",
    () => {
      // a hop off another tyre that lands on its wheels, then a harder one that goes on into the barrier and over it goes, up to
      // 2.2 m (measured: turn 0.027 and 0.095 rad, height 0.012 and 0.066 m; the largest errors are the 0.15 s after a blow)
      const hop = flight(9, 14, 1500);
      expect(hop.highest).toBeGreaterThan(0.3);
      expect(hop.turnMean).toBeLessThan(0.05);
      expect(hop.liftMean).toBeLessThan(0.03);
      const over = flight(9, 37, 2500);
      expect(over.highest).toBeGreaterThan(1.5);
      expect(over.turnMean).toBeLessThan(0.2);
      expect(over.turnP95).toBeLessThan(0.6);
      expect(over.liftMean).toBeLessThan(0.2);
      // the guest's own car: not predicted, but shown the host's like the others (at 16 s: at 20 s it is hit once more half a second
      // after it has landed, and what the guest cannot foresee of its own car is put right in one frame, there 0.8 rad)
      const own = flight(9, 16, 1500, true);
      expect(own.highest).toBeGreaterThan(0.3);
      expect(own.turnMean).toBeLessThan(0.05);
      expect(own.liftMean).toBeLessThan(0.03);
      expect(own.placeMean).toBeLessThan(0.15);
      // (11 rad/s is the fastest a wreck turns; a frame may catch up at 20 rad/s, and its heading turn back as well)
      for (const r of [hop, over, own]) expect(r.frameTurnMax).toBeLessThan(0.5);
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
