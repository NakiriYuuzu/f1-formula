import { expect, test } from 'bun:test';
import { Matrix4, Vector3 } from 'three';
import { Rng } from '../../src/render/core/canvas';
import { Frame, leafGrandstand, newChannels, type ArchEnv } from '../../src/render/track/landmarkArch';
import { FILM_GRID } from '../../src/data/filmGrid';
import { buildLayout, circuits } from '../../src/supernova/circuit/catalog';
import { layTown } from '../../src/supernova/city';
import { seatsOf } from '../../src/supernova/city/stands';
import { buildCircuit } from '../../src/supernova/circuit/scenery';
import { buildWorld } from '../../src/supernova/circuit/world';
import { STEERING } from '../../src/supernova/contract';
import { CAST, fillRow, flagsOf, LOOKS, lookOf, PITCH, spectators, styleOf, type Seat } from '../../src/supernova/people/crowd';
import { engineers } from '../../src/supernova/people/garage';
import { Standing } from '../../src/supernova/people/motion/standing';
import { gripOf, kitOf, type Person } from '../../src/supernova/people/person';
import { BENCH, DRIVER, drive, headLean } from '../../src/supernova/people/poses';
import { createFigure, JOINT_FLOATS, JOINTS, type Joint } from '../../src/supernova/people/skeleton';
import { CLOTHES, dress } from '../../src/supernova/people/wardrobe';
import { held } from '../../src/supernova/effects/marshal';
import type { FrameView } from '../../src/supernova/render/layer';
import { projectToTrack } from '../../src/track/project';
import { groundFor, landOf } from '../supernova-circuit/land';

const at = (figure: Float32Array, joint: Joint) => new Vector3().fromArray(figure, JOINTS.indexOf(joint) * JOINT_FLOATS);
const alone = (figure: Person['figure']): Person => ({ figure, x: 0, y: 0, z: 0, yaw: 0, scale: 1, outfit: 'crew', seed: .5 });

test('the hands of the driver stay on the rim where mesh.wgsl turns it, to either lock, and the arms reach', async () => {
  const wgsl = await Bun.file('src/supernova/render/wgsl/mesh.wgsl').text(), hub = new Vector3(0, STEERING.y, STEERING.z), axis = new Vector3(0, -Math.sin(STEERING.tilt), Math.cos(STEERING.tilt));
  // The rim turns by minus nine times the angle of the front wheel, seen along its column; the layer hands the same angle to drive().
  expect(wgsl).toContain('d * cos(9 * steer) - cross(axis, d) * sin(9 * steer)');
  expect(await Bun.file('src/supernova/render/layers/people.ts').text()).toContain('drive(figure, -9 * steer,');
  for (const steer of [-.21, -.12, -.03, 0, .05, .15, .21]) {
    const figure = createFigure();
    drive(figure, -9 * steer, 0);
    for (const [side, s] of [['L', 1], ['R', -1]] as const) {
      const spot = new Vector3(s * DRIVER.hands.across, DRIVER.hands.up * Math.cos(STEERING.tilt), DRIVER.hands.up * Math.sin(STEERING.tilt)).applyAxisAngle(axis, -9 * steer).add(hub);
      const palm = new Vector3().setFromMatrixPosition(gripOf(alone(figure), side));
      expect(palm.distanceTo(spot), `${side} at ${steer}`).toBeLessThan(.02);
      // In reach: the wrist is where the forearm ends.
      expect(at(figure, `hand${side}`).distanceTo(at(figure, `foreArm${side}`))).toBeCloseTo(.26, 1);
      for (let i = 0; i < figure.length; i++) if (!Number.isFinite(figure[i])) throw Error(`joint ${i} at ${steer}`);
    }
  }
});

test('the helmet that the car draws leans with the head of the body, into the corner', async () => {
  const wgsl = await Bun.file('src/supernova/render/wgsl/mesh.wgsl').text();
  expect(wgsl).toContain(`let lean = ${String(DRIVER.lean).slice(1)} * clamp(`);
  expect(headLean(100)).toBe(DRIVER.lean);
  const [upright, left] = [0, headLean(45)].map(lean => { const figure = createFigure(); drive(figure, 0, lean); return at(figure, 'head'); });
  // mesh.wgsl turns the helmet about a line .6 m up: a point h above it moves h * sin(lean) to the left.
  expect(left.x - upright.x).toBeCloseTo((upright.y - .6) * Math.sin(DRIVER.lean), 2);
  expect(left.x).toBeGreaterThan(upright.x);
});

test('nobody in a row looks like the one beside, and a crowd wears the colours that were counted in photographs', () => {
  const all = spectators();
  expect(all.length).toBe(2 * LOOKS);
  expect(CLOTHES.reduce((sum, [, share]) => sum + share, 0)).toBeCloseTo(1, 6);
  const seats = Array.from({ length: 4000 }, (_, i) => (i * .7548776662) % 1), looks: number[] = [];
  for (const seed of seats) looks.push(lookOf(seed, looks.slice(-24)));
  for (let i = 1; i < looks.length; i++) expect(looks.slice(Math.max(0, i - 24), i)).not.toContain(looks[i]);
  expect(new Set(looks).size).toBe(LOOKS);
  // Every look is a person of its own, not a repaint of another.
  expect(new Set(all.slice(0, LOOKS).map(look => look.colours.join())).size).toBe(LOOKS);
  const luma = all.slice(0, LOOKS).map(({ colours }) => .2126 * colours[0] + .7152 * colours[1] + .0722 * colours[2]), dark = luma.filter(l => l < .06).length / LOOKS;
  const expected = .56; // black, navy and the two dark greys of CLOTHES
  expect(Math.abs(dark - expected)).toBeLessThan(.12);
  for (const scale of all.map(look => look.scale)) { expect(scale).toBeGreaterThan(.86); expect(scale).toBeLessThan(1.06); }
  for (const look of all.slice(LOOKS)) expect(look.parts.some(part => part === 'poncho' || part === 'umbrella')).toBe(true);
  for (const { cast } of all.slice(0, LOOKS)) expect(CAST[cast].wet).toBeUndefined();
});

test('the grandstands give seats, not cut-out people: uneven, with gaps, facing the road, and a bench under every one', async () => {
  for (const id of ['spa', 'monza']) {
    const track = buildLayout(id), seats = seatsOf(layTown(track, await landOf(track)));
    expect(seats.length).toBeGreaterThan(1000);
    expect(new Set(seats.map(seat => seat.seed)).size).toBeGreaterThan(seats.length * .99);
    // A sample of them looks towards the nearest road.
    for (let i = 0; i < seats.length; i += 97) {
      const { x, y, z, yaw } = seats[i], near = projectToTrack(track, x, z), step = 3, ahead = projectToTrack(track, x + step * Math.sin(yaw), z + step * Math.cos(yaw));
      expect(Number.isFinite(y)).toBe(true);
      expect(Math.abs(ahead.lateral)).toBeLessThan(Math.abs(near.lateral));
    }
  }
  const seats: Seat[] = [];
  buildCircuit([], seats);
  expect(seats.length).toBeGreaterThan(1000);
  expect(BENCH).toBeCloseTo(.42, 6);
}, 60000);

test('a row is as full as in the photographs: shoulder to shoulder, one place in fifty free, some of them in groups that do the same', () => {
  const rng = new Rng(9), row: Seat[] = [], length = 2000;
  fillRow(row, { x: 0, y: 1, z: 5 }, { x: length, y: 1, z: 5 }, .3, () => rng.next());
  expect(PITCH).toBeGreaterThanOrEqual(.45);
  expect(PITCH).toBeLessThanOrEqual(.5);
  expect(row.length / (length / PITCH)).toBeGreaterThan(.97);
  for (let i = 0; i < row.length; i++) {
    expect([row[i].y, row[i].z, row[i].yaw]).toEqual([1, 5, .3]);
    if (i) expect(row[i].x - row[i - 1].x).toBeGreaterThan(PITCH - 1e-6);
  }
  const alike = row.filter((seat, i) => i && Math.abs(seat.seed - row[i - 1].seed) < .07).length / row.length;
  // By chance it would be one in seven.
  expect(alike).toBeGreaterThan(.18);
  const flags = flagsOf(row);
  expect(row.length / flags.length).toBeGreaterThan(200);
  expect(row.length / flags.length).toBeLessThan(330);
  const share = (id: string) => { const { colour } = styleOf(id), red = spectators(styleOf(id)).slice(0, LOOKS).filter(({ colours: [r, g, b] }) => r > .12 && r > 6 * g && r > 6 * b).length / LOOKS; return { colour, red }; };
  expect(share('monza').red).toBeGreaterThan(.2);
  expect(share('silverstone').red).toBeLessThan(.2);
});

test('the leaf grandstand has people on both of its slopes, each with the back to the spine and a step under the feet, and no blocks of colour', async () => {
  const people: { at: Vector3; yaw: number }[] = [], depth = 60, length = 120, built = (sit?: ArchEnv['sit']) => {
    const parts = newChannels();
    leafGrandstand(parts, new Frame(100, -40, .7, 3), { rng: new Rng(5), level: 'medium', biome: 'tropical', night: false, ground: () => 3, sit }, depth, length, .4, true);
    return parts.struct.build().getAttribute('position');
  };
  const luck = new Rng(2), steps = built((from, to, yaw) => { const row: Seat[] = []; fillRow(row, from, to, yaw, () => luck.next()); people.push(...row.map(({ x, y, z }) => ({ at: new Vector3(x, y, z), yaw }))); }), spine = new Frame(100, -40, .7, 3).w(depth / 2, 0, 0);
  expect(steps.count).toBe(built().count);
  expect(people.length).toBeGreaterThan(4000);
  const heights = [...new Set(Array.from({ length: steps.count }, (_, i) => Math.round(steps.getY(i) * 1000) / 1000))], ways = people.map(({ at, yaw }) => (at.x - spine.x) * Math.cos(.7) - (at.z - spine.z) * Math.sin(.7) < 0 ? yaw - (.7 - Math.PI / 2) : yaw - (.7 + Math.PI / 2));
  expect(Math.max(...ways.map(Math.abs))).toBeLessThan(1e-6);
  for (const { at } of people) if (!heights.some(h => Math.abs(h - at.y) < .035)) throw Error(`nothing under the feet at ${at.y}`);
  const seats: Seat[] = [];
  const sepang = buildLayout('sepang');
  buildWorld(sepang, 'race', await groundFor(sepang), [], seats);
  expect(seats.length).toBeGreaterThan(10000);
}, 60000);

test('race engineers stand in the garages and at the pit wall of every circuit, never in the lane, in the shirt of their team', () => {
  const kits = FILM_GRID.teams.map(({ livery }) => kitOf(livery)), view = { view: { time: 12 }, cars: [] } as unknown as FrameView;
  for (const { id } of circuits.filter(({ id }) => id !== 'coast')) {
    const track = buildLayout(id), { side, laneOffset } = track.pit, people = engineers(track, kits)(view);
    expect(people.length, id).toBeGreaterThanOrEqual(3 * kits.length);
    for (const { x, y, z, kit, outfit } of people) {
      const { lateral } = projectToTrack(track, x, z, undefined, y), off = side * (lateral - laneOffset);
      expect([outfit, kits.includes(kit!)]).toEqual(['engineer', true]);
      // The fast lane is 3 m to each side of its middle, and the cars are serviced 4 m out.
      expect(off < -2 || off > 5.5, `${id}: ${off.toFixed(2)} m from the middle of the pit lane`).toBe(true);
    }
    expect(people[0].figure.every(Number.isFinite)).toBe(true);
  }
}, 120000);

test('a marshal keeps the pole of the flag in both hands while waving, and both feet on the ground', () => {
  for (const time of [0, .37, .81, 1.6, 2.9]) {
    const { pole } = held('wave', time, .3), man = new Standing('wave', .3), figure = createFigure(), line = new Vector3().setFromMatrixPosition(pole!), way = new Vector3(0, 1, 0).transformDirection(pole as Matrix4);
    man.pose(time, figure, undefined, pole!.elements);
    for (const side of ['L', 'R'] as const) {
      const palm = new Vector3().setFromMatrixPosition(gripOf({ ...alone(figure), scale: man.scale }, side)).sub(line);
      expect(palm.addScaledVector(way, -palm.dot(way)).length(), `${side} at ${time}`).toBeLessThan(.03);
      expect(at(figure, `foot${side}`).y).toBeCloseTo(.085, 1);
    }
  }
  expect(dress('marshal', .3).parts).toContain('overalls');
});
