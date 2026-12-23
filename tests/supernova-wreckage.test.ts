import { expect, test } from 'bun:test';
import { turnBetween, uprightness } from '../src/core/attitude';
import type { CarRenderState, RenderFrame } from '../src/core/types';
import { ReplayRecorder, sampleClip } from '../src/app/replay';
import { FILM_GRID } from '../src/data/filmGrid';
import { SEASON_CIRCUITS } from '../src/data/filmSeason';
import { getLayout } from '../src/data/tracks';
import { layoutFeatures } from '../src/render/track/features';
import { TrackFrame } from '../src/render/track/trackFrame';
import { buildCar, type Lod } from '../src/supernova/car';
import { breakable, Breakage, brokenOff, EXCHANGE, harmOf, loosen, PIECE, PIECES, type Harm } from '../src/supernova/car/pieces';
import { furnish } from '../src/supernova/circuit/furniture';
import { sites } from '../src/supernova/circuit/sites';
import type { Part } from '../src/supernova/contract';
import { held } from '../src/supernova/effects/marshal';
import { Jumps, Past, type Recall } from '../src/supernova/effects/recall';
import { EffectsRecorder } from '../src/supernova/effects/recorder';
import { LOAD, Recovery } from '../src/supernova/effects/recovery';
import { Signals, SIGNAL } from '../src/supernova/effects/signals';
import { along, tumble, type Ground, type Shape, type Thrown } from '../src/supernova/effects/tumble';
import type { Moment } from '../src/supernova/effects/work';
import { STAY, Wreckage } from '../src/supernova/effects/wreckage';
import { pack } from '../src/supernova/mesh';
import { inRangeS } from '../src/track/loop';
import { isInPitZone } from '../src/track/pit';
import { barrierLimits, poseAt, projectToTrack } from '../src/track/project';
import { useSeasonTracks } from './seasonFixture';

useSeasonTracks();
const track = getLayout('monza');
const place = (id: string) => {
  const t = getLayout(id), tunnels = layoutFeatures(t, sites[id]).filter(f => f.kind === 'tunnel');
  return { t, tunnels, furniture: furnish(t, new TrackFrame(t), tunnels) };
};
const harm = (damage: Partial<Harm>): Harm => ({ frontWing: 0, rearWing: 0, floor: 0, suspension: 0, corner: 0, ...damage });
const count = (mask: number) => PIECES.filter(piece => mask >> piece & 1).length;

test('more damage never puts a piece back, and an intact car has all of them', () => {
  for (let id = 0; id < 22; id++) for (let corner = 0; corner < 4; corner++) for (const part of ['frontWing', 'rearWing', 'floor', 'suspension'] as const) {
    let last = 0;
    for (let amount = 0; amount <= 1.001; amount += .05) {
      const gone = brokenOff(harm({ [part]: amount, corner }), id);
      expect(last & ~gone).toBe(0);
      last = gone;
    }
    expect(brokenOff(harm({ corner }), id)).toBe(0);
    if (part !== 'suspension') expect(count(last)).toBeGreaterThan(2);
  }
});

test('a car keeps what it lost on the left when it is hit on the right, until the crew has changed the wing', () => {
  const breakage = new Breakage(), left = 1 << PIECE.tip, right = 1 << PIECE.tip + 1;
  expect(breakage.follow(1, harm({ frontWing: .4, corner: 0 })) & (left | right)).toBe(left);
  expect(breakage.follow(1, harm({ frontWing: .5, corner: 1 })) & (left | right)).toBe(left | right);
  const at = (progress: number) => harmOf({ damage: { frontWing: .5, rearWing: 0, corner: 1 }, pitWork: { kind: 'frontWing', progress, compound: 'hard' } });
  expect(breakage.follow(1, at(.2)) & (left | right)).toBe(left | right);
  expect(breakage.follow(1, at(.9))).toBe(0);
});

test('a new wing is whole at the end of a stop of any length, at any frame rate', () => {
  for (const kind of ['frontWing', 'rearWing'] as const) for (const rate of [30, 60, 144]) for (const amount of [.3, .5, .8, 1]) {
    const breakage = new Breakage(), state = (progress?: number) => harmOf({ damage: { frontWing: 0, rearWing: 0, [kind]: amount, corner: 1 },
      pitWork: progress === undefined ? undefined : { kind, progress, compound: 'hard' } }), lost = breakage.follow(1, state());
    expect(lost).not.toBe(0);
    for (let progress = 0; progress < 1; progress += 1 / (8 * rate)) expect(breakage.follow(1, state(progress)) & ~lost).toBe(0);
    expect(breakage.follow(1, harm({}))).toBe(0);
  }
});

test('cutting a car at its tears loses none of it, and every piece can come off', () => {
  const area = (parts: Part[]) => {
    const { vertices, indices } = pack(parts);
    let sum = 0;
    for (let i = 0; i < indices.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map(k => vertices.subarray(indices[i + k] * 14, indices[i + k] * 14 + 3));
      const u = [0, 1, 2].map(k => b[k] - a[k]), v = [0, 1, 2].map(k => c[k] - a[k]);
      sum += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
    }
    return sum;
  };
  for (const lod of ['full', 'mid', 'far'] as Lod[]) {
    const whole = buildCar(FILM_GRID.teams[0], false, lod), parts = breakable(whole);
    // The two dark walls where the nose comes off are not part of the car as it was.
    expect(parts.filter(({ name }) => name === 'bulkhead').length).toBe(2);
    expect(area(parts.filter(({ name }) => name !== 'bulkhead')) / area(whole)).toBeCloseTo(1, 3);
    if (lod !== 'mid') continue;
    const pieces = loosen(pack(parts));
    for (const piece of PIECES) {
      const loose = pieces.get(piece)!;
      expect(loose.mesh.indices.length).toBeGreaterThan(30);
      expect(Math.max(...loose.half)).toBeWithin(.05, 1.2);
    }
  }
});

const flat = (x: number): Ground => ({ height: 0, normal: [0, 1, 0], across: x, right: [1, 0], walls: [{ across: -8, slope: 0 }, { across: 8, slope: 0 }], high: 1.15 });
const wing: Shape = { half: [.35, .1, .3], heavy: 7, bounce: .28, grip: .42 };
const thrown: Thrown = { at: [0, .4, 0], turn: [0, 0, 0, 1], velocity: [6, 3, 30], spin: [8, 3, -5] };

test('what is thrown comes to rest on the ground, on this side of the barrier, and the same throw goes the same way', () => {
  for (const shape of [wing, { ...wing, half: [.18, .36, .36], round: .36, heavy: 80, bounce: .55 } as Shape]) {
    const way = tumble(thrown, shape, x => flat(x)), again = tumble(thrown, shape, x => flat(x)), size = Math.hypot(...shape.half);
    expect(again.samples).toEqual(way.samples);
    expect(way.rest).toBeWithin(1, 14);
    for (let t = 0; t <= way.rest + 1; t += .1) {
      const { at, turn } = along(way, t);
      expect(at[1]).toBeWithin(-.02, .4 + 9 / (2 * 9.81) + size);
      expect(at[0]).toBeLessThan(8 + .1);
      expect(Math.hypot(...turn)).toBeCloseTo(1, 5);
    }
    const [end, later] = [way.rest, way.rest + 30].map(t => along(way, t));
    expect(later).toEqual(end);
    expect(end.at[1]).toBeLessThan(size);
  }
});

test('a way is worked out only as far as somebody looks, and looks the same from whichever side of time', () => {
  const looks = [0, 1 / 60, .5, 2.013], way = tumble(thrown, wing, x => flat(x)), whole = tumble(thrown, wing, x => flat(x)), { rest } = whole;
  const seen = looks.map(t => along(way, t));
  expect(way.samples.length).toBeLessThan(whole.samples.length / 1.5);
  expect(looks.map(t => along(whole, t))).toEqual(seen);
  expect([rest - .01, rest + .01].map(t => tumble(thrown, wing, x => flat(x)).lies(t))).toEqual([false, true]);
});

test('what flies over the barrier stays behind it, and what comes back at it from there stops at its other face', () => {
  const wheel: Shape = { half: [.18, .36, .36], round: .36, heavy: 80, bounce: .55, grip: .8 };
  for (const shape of [wing, wheel]) {
    const over = tumble({ ...thrown, velocity: [22, 7, 30] }, shape, x => flat(x)), back = tumble({ ...thrown, at: [13, 1, 0], velocity: [-16, 1, 20] }, shape, x => flat(x)), size = Math.hypot(...shape.half);
    let behind = false;
    for (let t = 0; t <= over.rest; t += 1 / 60) {
      const { at: [x, y] } = along(over, t);
      if (x > 8 && !behind) { behind = true; expect(y).toBeGreaterThan(1.1); }
      if (behind) expect(x).toBeGreaterThan(8);
      expect(along(back, t).at[0]).toBeGreaterThan(8);
    }
    expect(behind).toBe(true);
    expect(along(over, over.rest).at[1]).toBeLessThan(size);
  }
});

test('a wheel that spins fast does not kick itself off the ground', () => {
  const wheel: Shape = { half: [.18, .36, .36], round: .36, heavy: 80, bounce: .58, grip: .8 };
  const way = tumble({ at: [0, .5, 0], turn: [0, 0, 0, 1], velocity: [0, 0, 60], spin: [150, 1, 1] }, wheel, x => flat(x));
  for (let t = 0; t < 4; t += 1 / 60) expect(along(way, t).at[1]).toBeWithin(.1, .8);
});

test('no piece of a car that hits a barrier passes through it, wherever it bends', () => {
  const loose = loosen(pack(breakable(buildCar(FILM_GRID.teams[0], false, 'far'))));
  for (let s = 100; s < track.length; s += 380) for (const side of [1, -1]) {
    const limits = barrierLimits(track, s, side), at = poseAt(track, s, side > 0 ? limits.max - 2 : limits.min + 2), yaw = at.yaw - side * .4, wreck = new Wreckage(track, undefined, (_, piece) => loose.get(piece));
    const heading = (angle: number, speed: number): [number, number, number] => [Math.sin(angle) * speed, 0, Math.cos(angle) * speed];
    for (const piece of PIECES) wreck.shed(7, piece, 1, { ...at, yaw, grade: 0 } as Moment, heading(at.yaw, 38), heading(yaw, 55));
    for (const { way } of wreck.scraps) {
      let hint: number | undefined, inside = true, high = 0;
      for (let t = 0; t <= way.rest; t += 1 / 60) {
        const { at: [x, y, z] } = along(way, t), hit = projectToTrack(track, x, z, hint, y), wall = barrierLimits(track, hit.s, side), beyond = side > 0 ? hit.lateral - wall.max : wall.min - hit.lateral;
        // The pit wall is not the last one, and another stretch of the lap has its own.
        if (hint !== undefined && (Math.sign(hit.lateral) !== side || isInPitZone(track, hit.s) || Math.abs(hit.index - hint) > 40)) break;
        hint = hit.index;
        high = Math.max(high, y - hit.height);
        if (Math.abs(beyond) < .6) continue;
        if (beyond < 0 !== inside) expect(high).toBeGreaterThan(1.1);
        inside = beyond < 0;
        high = 0;
      }
    }
  }
});

/** Drives along the lap at `speed`, `side` metres right of the middle. */
function drive(wreck: Wreckage, from: number, to: number, { s, side, speed, damage, control }: { s: number; side: number; speed: number; damage?: (t: number) => Partial<Harm>; control?: RenderFrame['raceControl'] }, rate = 60, recorder = new EffectsRecorder(track, undefined, 1024, wreck), coarse = false) {
  for (let i = 0; from + i / rate <= to + 1e-9; i++) {
    const t = from + i / rate, at = poseAt(track, s + speed * t, side);
    const car = { carId: 3, ...at, heave: 0, pitch: 0, roll: 0, speed, steerAngle: 0, throttle: 0, brake: 0, slip: 0, lockup: 0, impact: 0, visible: true, ghost: false, surface: 'asphalt',
      damage: harm(damage?.(t) ?? {}) } as unknown as CarRenderState;
    recorder.record(t, [car], 0, control, coarse);
  }
  return recorder;
}
const pieces = () => ({ mesh: { vertices: new Float32Array(), indices: new Uint32Array() }, centre: [.6, .2, 2.6] as [number, number, number], half: [.3, .1, .3] as [number, number, number] });

test('a wing that breaks lies where it fell until the caution ends, and a flashback puts it back on', () => {
  const wreck = new Wreckage(track, undefined, pieces), state = { s: 200, side: 0, speed: 50, damage: (t: number) => t >= 1 ? { frontWing: .5 } : {} };
  const recorder = drive(wreck, 0, 9, state);
  expect(wreck.scraps).toHaveLength(1);
  const [{ scrap, at, size }] = [...wreck.lying(9)];
  expect([scrap.owner, scrap.piece, size]).toEqual([3, PIECE.tip, 1]);
  const fell = projectToTrack(track, at[0], at[2]);
  expect(fell.s).toBeWithin(250, 330);
  expect(at[1] - fell.height).toBeWithin(0, .5);
  // The caution of its sector comes and goes.
  const yellow = { mode: 'green' as const, sectorFlags: [1, 0, 0] };
  drive(wreck, 9, 12, { ...state, control: yellow }, 60, recorder);
  expect([...wreck.lying(12)]).toHaveLength(1);
  drive(wreck, 12, 14, { ...state, control: { ...yellow, sectorFlags: [0, 0, 0] } }, 60, recorder);
  expect([...wreck.lying(14)]).toHaveLength(0);
  drive(wreck, 11, 11.1, { ...state, control: yellow }, 60, recorder);
  expect([...wreck.lying(11.1)]).toHaveLength(1);
  drive(wreck, .5, .6, state, 60, recorder);
  expect(wreck.scraps).toHaveLength(0);
});

test('what the crew takes off a car is not thrown on the ground', () => {
  for (const [kind, taken] of [['frontWing', EXCHANGE.nose], ['rearWing', EXCHANGE.tail]] as const) {
    const wreck = new Wreckage(track, undefined, pieces), recorder = new EffectsRecorder(track, undefined, 1024, wreck), at = poseAt(track, 200, 0);
    for (let t = 0; t < 8; t += 1 / 60) {
      const state = { damage: harm({ [kind]: .6 }), pitWork: { kind, progress: t / 8, compound: 'hard' } }, off = t > 1.5 && t < 3 ? taken : 0;
      const car = { carId: 3, ...at, pitch: 0, roll: 0, speed: 0, steerAngle: 0, throttle: 0, brake: 0, slip: 0, lockup: 0, impact: 0, visible: true, ghost: false, surface: 'pitlane', ...state,
        gone: brokenOff(harmOf(state as CarRenderState), 3), service: { front: 0, rear: 0, off: 0, gone: off } } as unknown as CarRenderState;
      recorder.record(t, [car], 0);
    }
    expect(wreck.scraps, kind).toHaveLength(0);
  }
});

test('going back to before a caution leaves what lay there then', () => {
  const { furniture } = place('monza'), wreck = new Wreckage(track, furniture, pieces), board = furniture.boards[0], { lateral } = projectToTrack(track, board.x, board.z);
  const sector = track.sectorStarts.findLastIndex(start => board.s >= start), caution = { mode: 'green' as const, sectorFlags: [0, 1, 2].map(i => +(i === sector)) }, green = { mode: 'green' as const, sectorFlags: [0, 0, 0] };
  const state = { s: board.s - 40, side: lateral, speed: 40, damage: (t: number) => t >= .5 ? { frontWing: .5 } : {}, control: green }, there = () => [...wreck.lying(5)].length;
  const recorder = drive(wreck, 0, 5, state), left = there();
  expect(left).toBeGreaterThan(5);
  drive(wreck, 5, 8, { ...state, control: caution }, 60, recorder);
  drive(wreck, 4, 5, state, 60, recorder);
  expect([there(), wreck.boardGone(0, 5)]).toEqual([left, true]);
});

test('a replay that looks back in large steps finds the pieces where the live race left them', () => {
  const state = { s: 200, side: 0, speed: 50, damage: (t: number) => t >= 1 ? { frontWing: .8 } : {} };
  const live = new Wreckage(track, undefined, pieces), seen = new Wreckage(track, undefined, pieces);
  drive(live, 0, 20, state);
  drive(seen, 0, 20, state, 30, undefined, true);
  expect(live.scraps.length).toBeGreaterThan(2);
  expect(seen.scraps.length).toBe(live.scraps.length);
  live.scraps.forEach((scrap, i) => scrap.end.forEach((v, k) => expect(Math.abs(seen.scraps[i].end[k] - v)).toBeLessThan(3)));
});

test('a jump looks back at once, a dragged replay bar only when it rests', () => {
  const jumps = new Jumps(), next = (now: number, jumped = true) => jumps.next(jumped, now);
  expect([next(0), next(16, false), next(1000)]).toEqual(['all', undefined, 'all']);
  expect([next(1016), next(1100), next(1240)]).toEqual(['moment', 'moment', 'moment']);
  expect([next(1300, false), next(1400, false), next(1416, false), next(1500)]).toEqual([undefined, 'all', undefined, 'all']);
  expect([next(1516), next(1700, false), next(1716, false), next(3000)]).toEqual(['moment', 'all', undefined, 'all']);
});

test('a dragged replay bar costs little, and where it stops everything is as after one jump there', () => {
  const { furniture } = place('monza'), board = furniture.boards[0], { lateral } = projectToTrack(track, board.x, board.z), speed = 40, s = board.s - 40 * 30;
  // On the grass: at 10 s a wing breaks, at 30 s the car runs over a marker.
  let looked = 0;
  const history = (t: number) => {
    looked++;
    const time = Math.max(0, t), at = poseAt(track, s + speed * time, lateral);
    return { time, wet: 0, control: undefined, cars: [{ carId: 3, ...at, heave: 0, pitch: 0, roll: 0, speed, steerAngle: 0, throttle: 0, brake: 0, slip: 0, lockup: 0, impact: 0, visible: true, ghost: false, surface: 'asphalt',
      damage: harm(time >= 10.05 ? { frontWing: .8 } : {}) } as unknown as CarRenderState] };
  };
  const replay = () => {
    const wreck = new Wreckage(track, furniture, pieces), recorder = new EffectsRecorder(track, undefined, 1024, wreck), past = new Past(recorder);
    const show = (time: number, how?: Recall) => {
      if (how) past.look(how, time, history);
      const { cars, wet } = history(time);
      recorder.record(time, cars, wet);
      past.reached(time);
      return { lying: [...wreck.lying(time)].map(({ scrap, at }) => [scrap.owner, scrap.piece, scrap.born, ...at]), broken: wreck.boardGone(0, time),
        air: Array.from({ length: recorder.puffs.head - recorder.puffs.since(time, 4) }, (_, i) => recorder.puffs.bornAt(recorder.puffs.since(time, 4) + i)) };
    };
    return show;
  };
  const once = replay()(41, 'all'), show = replay();
  expect(once.lying.length).toBeGreaterThan(8);
  expect([once.broken, once.air.length > 200]).toEqual([true, true]);
  show(60, 'all');
  for (let time = 60; time > 5; time -= .7) { looked = 0; show(time, 'moment'); expect(looked).toBeLessThan(20); }
  for (let time = 5; time < 41; time += .7) { looked = 0; show(time, 'moment'); expect(looked).toBeLessThan(20); }
  show(41, 'moment');
  expect(show(41, 'all')).toEqual(once);
});

test('a brake marker breaks when a car runs over it and is stood up again; soft blocks give way and stay on this side of the barrier', () => {
  const { furniture } = place('monza'), wreck = new Wreckage(track, furniture), { boards, blocks } = furniture;
  const board = boards[0], { lateral } = projectToTrack(track, board.x, board.z);
  drive(wreck, 0, 2, { s: board.s - 40, side: lateral, speed: 40 });
  expect(wreck.boardGone(0, .5)).toBe(false);
  expect(wreck.boardGone(0, 2)).toBe(true);
  expect(wreck.scraps.filter(({ owner }) => typeof owner === 'string').length).toBeGreaterThanOrEqual(6);
  expect(wreck.boardGone(0, 1 + STAY)).toBe(false);
  const n = 5, block = blocks[n], from = projectToTrack(track, block.x, block.z);
  drive(wreck, 100, 101.5, { s: block.s - 30 * 100 - 20, side: from.lateral - block.side * 1.2, speed: 30 });
  const pushed = wreck.shoves.map(shove => shove.block);
  expect(pushed).toContain(n);
  for (const i of new Set(pushed)) {
    const { at } = wreck.blockAt(i, 103), hit = projectToTrack(track, at[0], at[2]), limits = barrierLimits(track, hit.s, hit.lateral);
    expect(Math.hypot(at[0] - blocks[i].x, at[2] - blocks[i].z)).toBeWithin(.01, 4);
    expect(Math.abs(hit.lateral)).toBeLessThan((hit.lateral > 0 ? limits.max : -limits.min) + .1);
    expect(wreck.blockAt(i, 101.5 + STAY).at).toEqual([blocks[i].x, blocks[i].y, blocks[i].z]);
  }
});

test('every circuit has marshals in each sector, and nothing of theirs stands on the road', () => {
  for (const { id } of SEASON_CIRCUITS) {
    const { t, furniture: { posts, boards, blocks }, tunnels } = place(id);
    for (const sector of [0, 1, 2]) expect(posts.filter(post => post.sector === sector).length).toBeGreaterThan(1);
    for (const thing of [...posts, ...boards, ...blocks]) {
      const { lateral, halfWidth, s } = projectToTrack(t, thing.x, thing.z, undefined, thing.y);
      expect(Math.abs(lateral)).toBeGreaterThan(halfWidth + .4);
      expect(tunnels.some(({ s0, s1 }) => inRangeS(t, s, s0, s1))).toBe(false);
    }
  }
});

test('posts show the caution of their sector, green when it ends, blue ahead of a car that is lapped, and the finish', () => {
  const signals = new Signals(track), post = { s: 1000, sector: 0 }, elsewhere = { s: 5000, sector: 2 };
  const green = { mode: 'green' as const, sectorFlags: [0, 0, 0] };
  const shows = (time: number, control: RenderFrame['raceControl'], cars: CarRenderState[] = []) => { signals.update(time, cars, control); return [signals.at(post), signals.at(elsewhere)]; };
  expect(shows(0, green)).toEqual([SIGNAL.none, SIGNAL.none]);
  expect(shows(1, { ...green, sectorFlags: [1, 0, 0] })).toEqual([SIGNAL.yellow, SIGNAL.none]);
  expect(shows(2, { ...green, sectorFlags: [2, 0, 0] })).toEqual([SIGNAL.doubleYellow, SIGNAL.none]);
  expect(shows(3, { mode: 'sc', sectorFlags: [2, 0, 0] })).toEqual([SIGNAL.sc, SIGNAL.sc]);
  expect(shows(4, { mode: 'vscEnding', sectorFlags: [0, 0, 0] })).toEqual([SIGNAL.vsc, SIGNAL.vsc]);
  expect(shows(5, { mode: 'red', sectorFlags: [0, 0, 0] })).toEqual([SIGNAL.red, SIGNAL.red]);
  expect(shows(6, green)).toEqual([SIGNAL.green, SIGNAL.green]);
  for (let t = 7; t < 13; t++) shows(t, green);
  expect(shows(13, green)).toEqual([SIGNAL.none, SIGNAL.none]);
  const lapped = { carId: 7, ...poseAt(track, 900, 0) } as unknown as CarRenderState;
  expect(shows(14, { ...green, blue: [7] }, [lapped])).toEqual([SIGNAL.blue, SIGNAL.none]);
  shows(15, { ...green, chequered: 14.5 });
  expect([signals.finished, signals.at({ s: track.length - 60, sector: 2 }), signals.at(post)]).toEqual([true, SIGNAL.chequered, SIGNAL.none]);
});

test('a marshal holds a flag while he waves and a board while he shows it, and the cloth hangs on the pole', () => {
  for (const task of ['rest', 'watch', 'wave', 'show'] as const) for (let t = 0; t < 4; t += .07) {
    const { pole, cloth, board } = held(task, t, .3);
    expect([!!pole, !!cloth, !!board]).toEqual([task === 'wave', task === 'wave', task === 'show']);
    for (const m of [pole, cloth, board]) if (m) expect(m.determinant()).toBeCloseTo(1, 5);
    if (pole && cloth) for (const k of [4, 5, 6]) expect(cloth.elements[k]).toBeCloseTo(pole.elements[k], 6);
  }
});

test('a stranded car is fetched under a caution, stays to be seen until then, and a flashback puts it back', () => {
  const { t, furniture: { bays } } = place('spa'), recovery = new Recovery(t, bays), bay = bays[3];
  const at = poseAt(t, bay.s + 180, bay.side * (t.halfWidth[0] + 5)), sc = { mode: 'sc' as const, sectorFlags: [1, 1, 1] };
  const car = { carId: 4, ...at, yaw: at.yaw + 1, pitch: 0, roll: 0, speed: 0, surface: 'grass', visible: true, ghost: false, damage: { frontWing: 1, rearWing: 0 } } as unknown as CarRenderState;
  const play = (from: number, to: number, state: CarRenderState, raceControl: RenderFrame['raceControl']) => { for (let time = from; time <= to; time += .25) recovery.update(time, { cars: [state], raceControl }); };
  const busy = (time: number) => recovery.trucks(time).filter(truck => truck.busy);
  play(0, 10, car, { mode: 'green', sectorFlags: [0, 0, 0] });
  expect(busy(10)).toHaveLength(0);
  play(10, 40, car, sc);
  expect(busy(40)).toHaveLength(1);
  const [there] = busy(40);
  expect(Math.hypot(there.x - car.x, there.z - car.z)).toBeCloseTo(LOAD, 1);
  // It waits for race control: the driver might drive on.
  expect(recovery.carried(40)).toHaveLength(0);
  play(40.25, 120, { ...car, visible: false }, sc);
  const [lifted] = recovery.carried(44.5), [home] = recovery.carried(120), y = projectToTrack(t, lifted.x, lifted.z).height;
  expect(lifted).toMatchObject({ carId: 4, visible: true });
  expect(lifted.y - y).toBeWithin(.2, .7);
  expect(busy(120)).toHaveLength(0);
  expect(Math.hypot(home.x - bay.x, home.z - bay.z)).toBeCloseTo(LOAD, 1);
  // On the way nothing jumps.
  for (let time = 11, last = recovery.trucks(11)[3]; time < 120; time += .1) {
    const now = recovery.trucks(time)[3];
    expect(Math.hypot(now.x - last.x, now.z - last.z)).toBeLessThan(1.9);
    last = now;
  }
  recovery.update(20, { cars: [car], raceControl: sc });
  expect(recovery.carried(20)).toHaveLength(0);
  expect(busy(20)).toHaveLength(1);
  // It drives off again: the vehicle turns round.
  play(20.25, 60, { ...car, speed: 30 }, sc);
  expect(busy(60)).toHaveLength(0);
});

test('a car on its roof is lifted off the road and turned over on the way up, without a jump', () => {
  const { t, furniture: { bays } } = place('spa'), recovery = new Recovery(t, bays), bay = bays[3];
  const at = poseAt(t, bay.s + 180, bay.side * (t.halfWidth[0] + 5)), sc = { mode: 'sc' as const, sectorFlags: [1, 1, 1] };
  const car = { carId: 4, ...at, y: at.y + .95, lift: .95, yaw: at.yaw + 1, pitch: 0, roll: 3.1, speed: 0, surface: 'grass', visible: true, ghost: false, damage: { frontWing: 1, rearWing: 1, suspension: 1 } } as unknown as CarRenderState;
  for (let time = 0; time <= 60; time += .25) recovery.update(time, { cars: [{ ...car, visible: time < 40 }], raceControl: sc });
  let last = recovery.carried(40.5)[0];
  expect(last.roll).toBe(3.1);
  for (let time = 40.6; time < 60; time += .1) {
    const [now] = recovery.carried(time), road = projectToTrack(t, now.x, now.z).height;
    // Half a turn in the 1.8 s of the lift, eased in and out: 1.5 x pi / 1.8 rad a second at most.
    expect(turnBetween(last, now)).toBeLessThan(.27);
    expect(Math.abs(now.lift! - last.lift!)).toBeLessThan(.15);
    expect(now.y - road).toBeCloseTo(now.lift!, 2);
    last = now;
  }
  expect(uprightness(last)).toBeGreaterThan(.99);
});

test('a replay knows the flags of its moment', () => {
  const recorder = new ReplayRecorder(30, 60), frame = (time: number, raceControl: RenderFrame['raceControl']) => ({ time, cars: [], startLights: { lit: 0, out: true }, weather: { kind: 'clear', rain: 0, wetness: 0 }, raceControl }) as RenderFrame;
  const flags = (time: number) => time < 5 ? { mode: 'green' as const, sectorFlags: [0, 0, 0] } : { mode: 'sc' as const, sectorFlags: [0, 2, 0], blue: [3], chequered: 7 };
  for (let i = 0; i < 300; i++) recorder.maybeRecord(i / 30, () => frame(i / 30, flags(i / 30)));
  const clip = recorder.toClip();
  expect(sampleClip(clip, 2)!.raceControl).toEqual(flags(2));
  expect(sampleClip(clip, 8)!.raceControl).toEqual(flags(8));
  expect(new Set(clip.details!.map(detail => detail!.control)).size).toBe(2);
});
