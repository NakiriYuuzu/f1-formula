import { expect, test } from 'bun:test';
import type { CarRenderState, SurfaceKind } from '../src/core/types';
import { getLayout } from '../src/data/tracks';
import { createGather, LAMP, PLACE, WHOLE, WIND } from '../src/supernova/effects/gather';
import { BIT, EffectsRecorder, LOOK, MARK, PUFF_LIFE } from '../src/supernova/effects/recorder';
import { Ring } from '../src/supernova/effects/ring';
import { PLANK_FRICTION } from '../src/physics/suspension';
import { fallen } from '../src/supernova/render/layers/weather';
import { WATER } from '../src/supernova/contract';
import { poseAt, projectToTrack } from '../src/track/project';

const wheel = { spin: 0, compression: 0, load: 4000, water: 0, slip: 0, spray: 0 };
/** Drives north at `speed` from the origin. `slips` are those of the four tyres. */
function car(time: number, { speed = 60, slips = [0, 0, 0, 0], spray = 0, water = 0, surface = 'asphalt' as SurfaceKind, ...rest }: Partial<Omit<CarRenderState, 'wheels'>> & { slips?: number[]; spray?: number; water?: number } = {}) {
  return { carId: 3, x: 5, y: 0, z: speed * time, heave: 0, yaw: 0, pitch: 0, groundPitch: 0, roll: 0, speed, steerAngle: 0, throttle: .5, brake: 0, slip: 0, lockup: 0, impact: 0,
    visible: true, ghost: false, damage: { frontWing: 0, rearWing: 0 }, surface, wheels: slips.map(slip => ({ ...wheel, slip, spray, water })), ...rest } as CarRenderState;
}
function run(recorder: EffectsRecorder, from: number, to: number, rate: number, state: Parameters<typeof car>[1], wet = 0) {
  for (let i = 0; from + i / rate <= to + 1e-9; i++) recorder.record(from + i / rate, [car(from + i / rate, { water: wet * WATER.asphalt, ...state })], wet);
}
const kinds = (ring: Ring, place: number) => new Set(Array.from({ length: ring.head }, (_, i) => ring.data[ring.at(i) + place]));

test('the frame rate changes nothing of what the cars throw up and leave behind', () => {
  const state = { slips: [-.6, -.6, 0, 0], brake: 1, speed: 61.3 };
  const [slow, normal, fast] = [30, 60, 144].map(rate => {
    const recorder = new EffectsRecorder();
    run(recorder, 10, 12, rate, state);
    return recorder;
  });
  for (const ring of ['puffs', 'bits', 'marks'] as const) {
    expect(slow[ring].head).toBe(normal[ring].head);
    expect(fast[ring].head).toBe(normal[ring].head);
    const worst = (a: Ring, b: Ring) => a.data.reduce((most, v, i) => Math.max(most, Math.abs(v - b.data[i])), 0);
    expect(worst(slow[ring], normal[ring])).toBeLessThan(1e-3);
    expect(worst(fast[ring], normal[ring])).toBeLessThan(1e-3);
  }
  expect(normal.puffs.head).toBeGreaterThan(100);
  expect(normal.marks.head).toBeGreaterThan(40);
});

test('rewinding undoes what came later, and the same drive gives the same again', () => {
  const recorder = new EffectsRecorder(), state = { slips: [-.6, -.6, 0, 0] };
  run(recorder, 10, 11, 60, state);
  const puffs = recorder.puffs.head, marks = recorder.marks.head;
  run(recorder, 11, 12, 60, state);
  expect(recorder.puffs.head).toBeGreaterThan(puffs);
  recorder.record(11, [car(11, state)], 0);
  expect(Math.abs(recorder.puffs.head - puffs)).toBeLessThanOrEqual(8);
  expect(Math.abs(recorder.marks.head - marks)).toBeLessThanOrEqual(2);
  // A pause and a jump throw nothing up.
  const { head } = recorder.puffs;
  recorder.record(11, [car(11, state)], 0);
  recorder.record(40, [car(40, state)], 0);
  expect(recorder.puffs.head).toBe(head);
});

test('a replay that jumps into the race and looks back shows the same smoke as one that played it all', () => {
  const state = { slips: [-.6, -.6, 0, 0], speed: 61.3 }, live = new EffectsRecorder(), replay = new EffectsRecorder();
  run(live, 0, 9, 60, state);
  run(replay, 0, 1, 60, state);
  run(replay, 4.5, 9, 30, state);
  const young = ({ puffs }: EffectsRecorder) => Array.from({ length: puffs.head - puffs.since(9, 4) }, (_, i) => Array.from(puffs.data.subarray(puffs.at(puffs.since(9, 4) + i), puffs.at(puffs.since(9, 4) + i) + 12)));
  const a = young(live), b = young(replay);
  expect(a.length).toBeGreaterThan(300);
  expect(b.length).toBe(a.length);
  a.forEach((puff, i) => puff.forEach((v, k) => expect(b[i][k]).toBeCloseTo(v, 2)));
});

test('a gripping tyre leaves no smoke and no rubber; a locked one, a wet road, gravel and grass each leave their own', () => {
  const after = (state: Parameters<typeof car>[1], wet = 0) => {
    const recorder = new EffectsRecorder();
    run(recorder, 0, 1.5, 60, state, wet);
    return recorder;
  };
  const cruising = after({ slips: [-.03, -.03, .03, .03] });
  expect([cruising.puffs.head, cruising.bits.head, cruising.marks.head, cruising.tracks.head]).toEqual([0, 0, 0, 0]);
  const locked = after({ slips: [-.9, -.9, 0, 0] });
  expect(locked.puffs.head).toBeGreaterThan(200);
  expect(kinds(locked.marks, 14)).toEqual(new Set([MARK.rubber]));
  // Without wheels, as rivals online and in old replays, the lockup tells.
  expect(after({ slips: undefined, lockup: .9, wheels: undefined } as never).marks.head).toBeGreaterThan(0);
  const wet = after({ spray: .8 }, 1);
  expect(wet.puffs.head).toBeGreaterThan(400);
  expect(wet.tracks.head).toBeGreaterThan(50);
  expect(wet.marks.head).toBe(0);
  const gravel = after({ surface: 'gravel' }), grass = after({ surface: 'grass' });
  expect(kinds(gravel.bits, 16)).toEqual(new Set([BIT.stone]));
  expect(kinds(gravel.marks, 14)).toEqual(new Set([MARK.gravel]));
  expect(kinds(grass.bits, 16)).toEqual(new Set([BIT.clod]));
  expect(kinds(grass.marks, 14)).toEqual(new Set([MARK.soil]));
  expect(gravel.puffs.head).toBeGreaterThan(grass.puffs.head);
});

test('smoke and rubber follow what the physics says of a tyre: how far it slides, how hot it is, how wet it stands, whether it stands at all', () => {
  const after = (wheels: object, rest: Partial<CarRenderState> = {}) => {
    const recorder = new EffectsRecorder();
    for (let i = 0; i <= 60; i++) {
      const state = car(i / 60, rest);
      recorder.record(i / 60, [{ ...state, wheels: state.wheels!.map(w => ({ ...w, ...wheels })) } as CarRenderState], 0);
    }
    return recorder;
  };
  // The way it points against the way it moves says 17 degrees, the physics that it grips.
  expect(after({ slide: .5 }, { yaw: .3 }).puffs.head).toBe(0);
  expect(after({ slide: 3 }, { yaw: .3 }).puffs.head).toBeGreaterThan(50);
  const locked = { slip: -1, slide: 10, load: 1500 };
  expect(after(locked, { tread: [140, 140, 140, 140] }).puffs.head).toBeGreaterThan(after(locked, { tread: [50, 50, 50, 50] }).puffs.head);
  expect(after({ ...locked, water: WATER.asphalt }).marks.head).toBeLessThan(after(locked).marks.head);
  const flying = after({ ...locked, load: 0 }, { lift: 2, y: 2 });
  expect([flying.puffs.head, flying.marks.head, flying.tracks.head]).toEqual([0, 0, 0]);
  expect(after(locked, { lift: 0 }).marks.head).toBeGreaterThan(0);
});

/** How many bits of each kind a second of it throws up. */
const thrown = (state: Parameters<typeof car>[1], wet = 0) => {
  const recorder = new EffectsRecorder(), counts: Record<number, number> = {};
  run(recorder, 0, 1, 60, state, wet);
  for (let i = 0; i < recorder.bits.head; i++) { const kind = recorder.bits.data[recorder.bits.at(i) + 16]; counts[kind] = (counts[kind] ?? 0) + 1; }
  return { recorder, count: (kind: number) => counts[kind] ?? 0 };
};
test('sparks come from the force of the road on the skids and from nothing else: as many as its work, fewer in the wet, none on grass', () => {
  const none = thrown({ speed: 92, heave: -.05, surface: 'kerb' });
  expect(none.recorder.bits.head).toBe(0);
  const sparks = (force: number, speed: number, wet = 0) => thrown({ speed, skid: [force / 2, force / 2] } as never, wet).count(BIT.metal);
  const light = sparks(300, 60);
  expect(light).toBeGreaterThan(300);
  expect(sparks(600, 60) / light).toBeCloseTo(2, 1);
  expect(sparks(300, 90) / light).toBeCloseTo(1.5, 1);
  expect(sparks(300, 60, 1)).toBeLessThan(.6 * light);
  // Drops for each joule, whatever the skid it is.
  const joules = PLANK_FRICTION * 300 * 60;
  expect(thrown({ speed: 60, skid: [300, 0] } as never).count(BIT.metal) / joules).toBeCloseTo(light / joules, 1);
  expect(thrown({ speed: 60, skid: [300, 300], surface: 'grass' } as never).count(BIT.metal)).toBe(0);
});

test('a wreck scrapes sparks where metal rubs over the road, dust where carbon does, and digs up the gravel', () => {
  const wreck = (metal: number, surface: SurfaceKind = 'asphalt') => thrown({ speed: 30, lift: .1, surface, wheels: undefined, rubs: [{ x: .5, z: 1.2, power: 60_000, metal }] } as never);
  const steel = wreck(1), carbon = wreck(0), stones = wreck(1, 'gravel');
  expect(steel.count(BIT.metal)).toBeGreaterThan(300);
  expect(steel.recorder.puffs.head).toBe(0);
  expect(carbon.count(BIT.metal)).toBe(0);
  expect(carbon.recorder.puffs.head).toBeGreaterThan(10);
  expect(stones.count(BIT.metal)).toBe(0);
  expect(stones.count(BIT.stone)).toBeGreaterThan(20);
  // They start where it rubs.
  const { bits } = steel.recorder, o = bits.at(bits.head - 1);
  expect(bits.data[o]).toBeWithin(5, 6);
});

test('the rain keeps falling evenly hours into a race, and stands still for an eye that falls along', () => {
  const wind = [1.9, 1.2], at = fallen(7200, [900, 40, -1300], wind), later = fallen(7200.01, [900 + .019, 40 - .086, -1300 + .012], wind);
  at.forEach((v, i) => expect(later[i]).toBeCloseTo(v, 6));
  expect(at.every(v => v >= 0 && v < 18)).toBe(true);
});

test('a ring keeps the newest records in order and forgets from the end', () => {
  const ring = new Ring(4, 2, 1);
  expect(ring.oldest).toBe(-Infinity);
  for (let i = 0; i < 7; i++) ring.push([i, i / 10]);
  expect(ring.oldest).toBeCloseTo(.3);
  expect(ring.since(1, 5)).toBe(3);
  expect(ring.since(.7, .25)).toBe(5);
  ring.forget(.5);
  expect([ring.head, ring.data[ring.at(ring.head - 1)]]).toEqual([5, 4]);
});

test('another size of ring keeps the last records under their numbers, and another buffer gets everything', () => {
  const ring = new Ring(4, 2, 1), sent: [unknown, number, number][] = [];
  const queue = { writeBuffer: (buffer: unknown, _: number, _data: unknown, from: number, floats: number) => sent.push([buffer, from / 2, floats / 2]) } as unknown as GPUQueue;
  const [first, second] = [{}, {}] as GPUBuffer[];
  for (let i = 0; i < 6; i++) ring.push([i, i / 10]);
  for (const capacity of [3, 8]) {
    const next = ring.resized(capacity), kept = Math.min(4, capacity);
    expect(next.head).toBe(6);
    for (let i = 6 - kept; i < 6; i++) expect(next.data[next.at(i)]).toBe(i);
    expect(next.since(1, 5)).toBe(6 - kept);
  }
  ring.upload(queue, first);
  ring.push([6, .6]);
  ring.upload(queue, first);
  expect(sent.splice(0)).toEqual([[first, 2, 2], [first, 0, 2], [first, 2, 1]]);
  ring.upload(queue, second);
  expect(sent.reduce((sum, [, , count]) => sum + count, 0)).toBe(4);
});

test('puffs are drawn from the farthest to the nearest, those behind the eye not at all', () => {
  const recorder = new EffectsRecorder();
  run(recorder, 0, 2, 60, { spray: 1 }, 1);
  const gather = createGather(recorder), { puffs } = recorder;
  // Looks north from `z`; w is the distance ahead.
  const look = (z: number, reach = 1000) => gather(2, [5, 1, z], [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0], reach);
  const { count } = look(-10);
  const distances = Array.from(gather.order.subarray(0, count), entry => {
    const o = (entry & PLACE) * puffs.floats, age = 2 - puffs.data[o + 3], drag = puffs.data[o + 14];
    expect(age).toBeWithin(0, PUFF_LIFE);
    const thrown = (1 - Math.exp(-drag * age)) / drag;
    return 10 + puffs.data[o + 2] + puffs.data[o + 6] * thrown + WIND[1] * (age - thrown);
  });
  expect(count).toBeGreaterThan(200);
  expect(distances.every((d, i) => i === 0 || d <= distances[i - 1] + .3)).toBe(true);
  expect(look(200).count).toBe(0);
  expect(look(-10, 20).count).toBeLessThan(.6 * count);
});

test('spray climbs above the rear wing, hangs for seconds, and grows with speed and water', () => {
  /** Square metres of shade in the air for each metre of road `from` to `to` seconds after the car, and the height that a tenth of it is above. */
  const wake = (speed: number, spray: number, from: number, to: number) => {
    const recorder = new EffectsRecorder(), { puffs } = recorder, heights: [height: number, shade: number][] = [];
    run(recorder, 0, 6, 60, { speed, spray }, 1);
    for (let i = puffs.since(6, PUFF_LIFE); i < puffs.head; i++) {
      const o = puffs.at(i), { data } = puffs, age = 6 - data[o + 3], drag = data[o + 14], thrown = (1 - Math.exp(-drag * age)) / drag;
      if (age >= from && age < to && age < data[o + 7]) heights.push([data[o + 1] + data[o + 5] * thrown + data[o + 15] * (age - thrown), data[o + 11] * (1 - age / data[o + 7])]);
    }
    const all = heights.reduce((sum, [, shade]) => sum + shade, 0);
    let above = 0;
    const top = heights.sort((a, b) => b[0] - a[0]).find(([, shade]) => (above += shade) > all / 10);
    return { shade: all / (speed * (to - from)), top: top?.[0] ?? 0 };
  };
  const young = wake(60, .6, .15, .5), old = wake(60, .6, 2, 2.5);
  expect(young.top).toBeGreaterThan(1.5);
  expect(old.shade).toBeWithin(.05 * young.shade, .6 * young.shade);
  expect(wake(83, .6, .05, .3).shade).toBeWithin(1, 6);
  expect(wake(30, .6, .15, .5).shade).toBeLessThan(.7 * young.shade);
  expect(wake(60, .2, .15, .5).shade).toBeLessThan(.5 * young.shade);
});

test('puffs are born all along the way of the car, not in heaps from tick to tick', () => {
  const recorder = new EffectsRecorder(), { puffs } = recorder;
  run(recorder, 0, 1, 60, { slips: [-.9, -.9, 0, 0] });
  const inTick = Array.from({ length: puffs.head }, (_, i) => (puffs.data[puffs.at(i) + 2] - 60 * puffs.data[puffs.at(i) + 3]));
  // From the front axle back by the length of the contact patch and what leaves it, wherever in a tick a puff was born.
  expect(Math.max(...inTick) - Math.min(...inTick)).toBeLessThan(.5);
});

test('red lamps take their place among the puffs, before the first metres of the spray behind them, and the wet road mirrors a share of the spray', () => {
  const recorder = new EffectsRecorder(), { puffs } = recorder;
  run(recorder, 0, 2, 60, { spray: 1 }, 1);
  const gather = createGather(recorder), clip = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0];
  const { count, mirrored } = gather(2, [5, 1, -10], clip, 1000, undefined, undefined, [5, .4, 60, 5, .4, -60], .25);
  const order = Array.from(gather.order.subarray(0, count)), lamp = order.indexOf(LAMP);
  expect(order.filter(slot => slot >= LAMP)).toEqual([LAMP]);
  const ahead = (entry: number) => {
    const o = (entry & PLACE) * puffs.floats, age = 2 - puffs.data[o + 3], drag = puffs.data[o + 14], thrown = (1 - Math.exp(-drag * age)) / drag;
    return puffs.data[o + 2] + puffs.data[o + 6] * thrown + WIND[1] * (age - thrown);
  };
  expect(ahead(order[lamp - 1])).toBeGreaterThan(56 - .3);
  expect(ahead(order[lamp + 1])).toBeLessThan(56 + .3);
  expect(mirrored).toBeWithin(.15 * count, .35 * count);
  expect(Array.from(gather.order.subarray(count, count + mirrored)).every(slot => order.includes(slot) && slot < LAMP)).toBe(true);
});

test('spray knows its place on the road, in corners too: the threads in it lie along that', () => {
  const track = getLayout('spa'), recorder = new EffectsRecorder(track), { puffs } = recorder;
  for (let i = 0; i <= 600; i++) recorder.record(i / 60, [car(i / 60, { ...poseAt(track, 100 + i, 2), spray: 1 })], 1);
  let seen = 0;
  for (let i = puffs.since(10, PUFF_LIFE); i < puffs.head; i++) {
    const o = puffs.at(i), [x, , z] = puffs.data.subarray(o, o + 3), [s, right, heading] = puffs.data.subarray(o + 8, o + 11), hit = projectToTrack(track, x, z);
    if (puffs.data[o + 21] !== LOOK.mist) continue;
    seen++;
    expect(Math.abs(s - hit.s)).toBeLessThan(.3);
    expect(Math.abs(right - hit.lateral)).toBeLessThan(.3);
    expect(Math.cos(heading - hit.heading)).toBeGreaterThan(.99);
  }
  expect(seen).toBeGreaterThan(300);
});

test('a car parts the spray that others left, not its own, and it closes again behind it', () => {
  const recorder = new EffectsRecorder(), { puffs } = recorder;
  run(recorder, 0, 2, 60, { spray: 1 }, 1);
  const gather = createGather(recorder), clip = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0];
  /** How much is left on average of the spray `from` to `to` metres ahead of a car at z = 60. */
  const left = (carId: number, from: number, to: number) => {
    const { count } = gather(2, [5, 1, -10], clip, 1000, undefined, undefined, [], 0, [{ carId, x: 5, z: 60, yaw: 0 }]), shares: number[] = [];
    let seen = 0;
    for (const entry of gather.order.subarray(0, count)) {
      const o = (entry & PLACE) * puffs.floats, age = 2 - puffs.data[o + 3], drag = puffs.data[o + 14], thrown = (1 - Math.exp(-drag * age)) / drag;
      const ahead = puffs.data[o + 2] + puffs.data[o + 6] * thrown + WIND[1] * (age - thrown) - 60;
      if (ahead >= from && ahead < to) { seen++; shares.push((entry >> 16) / WHOLE); }
    }
    return { seen, share: shares.reduce((sum, share) => sum + share, 0) / shares.length };
  };
  const own = puffs.data[puffs.at(0) + 22], other = own + 1;
  expect(left(own, -30, 30).share).toBe(1);
  expect(left(other, -30, -8).share).toBe(1);
  expect(left(other, 8, 30).share).toBe(1);
  // What is wholly gone is not drawn at all.
  expect(left(other, -2, 2).seen).toBeLessThan(.3 * left(own, -2, 2).seen);
});

test('the more spray there is before the car one follows, the less of it stays; what is behind the car does not count', () => {
  /** Share of the spray that may stay for an eye `z` metres ahead of the car: the mean over a second, as spray comes in gusts. */
  const clear = (spray: number, z: number) => {
    const recorder = new EffectsRecorder(), gather = createGather(recorder), moments = Array.from({ length: 21 }, (_, i) => 2 + i / 20);
    run(recorder, 0, 3, 60, { spray }, 1);
    return moments.reduce((sum, time) => sum + gather(time, [5, 2.2, 60 * time + z], [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0], 1000, undefined, [0, -1.7, -z]).clear, 0) / moments.length;
  };
  expect(clear(0, -7)).toBe(1);
  expect(clear(1, -7)).toBeLessThan(.3);
  expect(clear(.1, -7)).toBeWithin(clear(1, -7) + .1, 1);
  expect(clear(1, 9)).toBeGreaterThan(.95);
});