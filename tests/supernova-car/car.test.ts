import { expect, test } from 'bun:test';
import { Box3, Ray, Vector3, type BufferGeometry } from 'three';
import { REAL_GRID } from '../../src/data/realGrid';
import { REAL_TEAM_DESIGNS } from '../../src/render/car/designs';
import { buildCar, buildNumbers } from '../../src/supernova/car';
import { CORNERS, WHEEL_RADIUS, type Part } from '../../src/supernova/contract';

const grid = REAL_GRID.teams.map(team => ({ team, parts: buildCar(team) }));

function named(parts: Part[], name: string): Part {
  const found = parts.find(p => p.name === name);
  if (!found) throw new Error(`Missing ${name}`);
  return found;
}

function bounds({ geometry }: Part): Box3 {
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  if (!geometry.boundingBox) throw new Error('Missing bounds');
  return geometry.boundingBox;
}

function triangles(g: BufferGeometry): number {
  return (g.index?.count ?? g.getAttribute('position').count) / 3;
}

function checkMesh({ name, geometry: g, group }: Part): void {
  const p = g.getAttribute('position'), n = g.getAttribute('normal');
  const count = triangles(g);
  if (!Number.isInteger(count) || count < 1 || p.itemSize !== 3 || n.itemSize !== 3 || p.count !== n.count) {
    throw new Error(`${name}: malformed triangle buffers`);
  }
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), normal = new Vector3();
  for (let i = 0; i < p.count; i++) {
    a.fromBufferAttribute(p, i);
    normal.fromBufferAttribute(n, i);
    if (!Number.isFinite(a.lengthSq()) || !(Math.abs(normal.lengthSq() - 1) < 0.0001)) {
      throw new Error(`${name}: invalid vertex or non-unit normal at ${i}`);
    }
    if (group !== 'body' && (Math.abs(a.x) > 0.26 || Math.hypot(a.y, a.z) > WHEEL_RADIUS + 0.00001)) {
      throw new Error(`${name}: outside the wheel's local rotation envelope`);
    }
  }
  const index = (i: number) => g.index?.getX(i) ?? i;
  for (let i = 0; i < count * 3; i += 3) {
    const j = index(i), k = index(i + 1), l = index(i + 2);
    if (Math.min(j, k, l) < 0 || Math.max(j, k, l) >= p.count) throw new Error(`${name}: index out of range`);
    a.fromBufferAttribute(p, j);
    const face = b.fromBufferAttribute(p, k).sub(a).cross(c.fromBufferAttribute(p, l).sub(a));
    normal.fromBufferAttribute(n, j).add(a.fromBufferAttribute(n, k)).add(c.fromBufferAttribute(n, l));
    if (!(face.dot(normal) > 0)) throw new Error(`${name}: degenerate or inverted triangle ${i / 3}`);
  }
}

for (const { team, parts } of grid) {
  test(`${team.id}: finite, consistently wound meshes within the per-car budget`, () => {
    expect(new Set(parts.map(p => p.name)).size).toBe(parts.length);
    expect(parts.every(p => p.name && Number.isInteger(p.color) && p.color >= 0 && p.color <= 0xffffff
      && p.roughness >= 0 && p.roughness <= 1 && (p.metalness ?? 0) >= 0 && (p.metalness ?? 0) <= 1)).toBe(true);
    for (const part of parts) checkMesh(part);
    expect(parts.reduce((n, p) => n + triangles(p.geometry), 0)).toBeLessThan(55_000);
  });

  test(`${team.id}: road-level assembly, four local spinning wheels and non-spinning calipers/uprights`, () => {
    const assembled = new Box3();
    for (const part of parts) {
      const box = bounds(part).clone();
      if (part.group === 'body') {
        if (part.corner !== undefined || box.min.y <= 0) throw new Error(`Bad body placement: ${part.name}`);
      } else {
        if (part.corner === undefined || (part.group !== 'wheel' && part.group !== 'hub')) throw new Error(part.name);
        const { x, z } = CORNERS[part.corner];
        box.translate(new Vector3(x, WHEEL_RADIUS, z));
      }
      assembled.union(box);
    }
    expect(assembled.min.y).toBeCloseTo(0, 6);
    expect(assembled.max.y).toBeGreaterThan(0.9);
    expect(assembled.max.y).toBeLessThan(1.12);
    expect(assembled.min.x).toBeCloseTo(-assembled.max.x, 5);
    expect(assembled.max.x).toBeLessThanOrEqual(1);
    expect(assembled.min.z).toBeLessThan(-2.3);
    expect(assembled.max.z).toBeGreaterThan(2.55);
    expect(assembled.max.z - assembled.min.z).toBeLessThan(5.5);
    CORNERS.forEach(({ x, z }, i) => {
      const corner = parts.filter(p => p.corner === i);
      const tyres = corner.filter(p => p.group === 'wheel' && p.finish === 'rubber');
      expect(tyres).toHaveLength(1);
      const tyre = bounds(tyres[0]);
      expect(tyre.getCenter(new Vector3()).length()).toBeCloseTo(0, 6);
      expect(tyre.max.y).toBeCloseTo(0.36, 6);
      expect(tyre.max.z).toBeCloseTo(0.36, 6);
      expect(Math.abs(x) + tyre.max.x).toBeLessThanOrEqual(1);
      expect(z).toBe(i < 2 ? 1.7 : -1.7);
      expect(corner.some(p => p.group === 'wheel' && p.finish === 'brake')).toBe(true);
      expect(corner.some(p => p.group === 'hub' && p.name.endsWith('-caliper'))).toBe(true);
      expect(corner.some(p => p.group === 'hub' && bounds(p).containsPoint(new Vector3()))).toBe(true);
    });
  });

  test(`${team.id}: design-specific surfaces, cooling and team paint overrides`, () => {
    const design = REAL_TEAM_DESIGNS[team.id];
    const { primary, secondary, accent, parts: overrides } = team.livery;
    expect(bounds(named(parts, 'nose')).max.z).toBeCloseTo(design.nose.tip === 'middle' ? 2.4 : 2.68, 2);
    expect(bounds(named(parts, 'airbox')).max.x).toBeCloseTo(design.airbox * 0.098, 4);
    expect(parts.filter(p => p.name.startsWith('extractor-gill-'))).toHaveLength(2 * design.louvres);
    expect(parts.filter(p => p.name.includes('-turbine-'))).toHaveLength(4 * design.rimSpokes);
    const paint = {
      nose: overrides?.nose ?? primary, 'power-cover': overrides?.engineCover ?? primary,
      'sidepod-left': overrides?.sidepods ?? primary, 'sidepod-lower-right': overrides?.lower ?? secondary,
      halo: overrides?.halo ?? primary, 'front-cascade': overrides?.frontWing ?? primary,
      'rear-scroll-left': overrides?.rearWing ?? primary, 'rear-swept-flap': overrides?.rearFlap ?? secondary,
      'cockpit-shoulder-left': primary, 'sidepod-piping-left': secondary, 'nose-shoulder-right': accent,
    };
    for (const [name, hex] of Object.entries(paint)) {
      expect(named(parts, name)).toMatchObject({ group: 'body', finish: 'paint', color: parseInt(hex.slice(1), 16) });
    }
  });
}

test('all eleven cars have distinct physical profiles and paint layouts, without relying on numbers or names', () => {
  const profiles = new Set<string>(), layouts = new Set<string>();
  for (const { parts } of grid) {
    const panels = ['nose', 'sidepod-left', 'ram-scoop', 'rear-scroll-right'].map(name => named(parts, name));
    profiles.add(panels.flatMap(p => bounds(p).getSize(new Vector3()).toArray()).map(n => n.toFixed(2)).join(','));
    layouts.add(panels.map(p => p.color).join(','));
  }
  expect(profiles.size).toBe(11);
  expect(layouts.size).toBe(11);
  const first = named(buildCar(), 'nose');
  expect(first.color).toBe(named(grid[0].parts, 'nose').color);
  const roughness = (finish: string) => named(grid.find(({ team }) => (team.livery.finish ?? 'gloss') === finish)!.parts, 'nose').roughness;
  expect(roughness('gloss')).toBeLessThan(roughness('satin'));
  expect(roughness('satin')).toBeLessThan(roughness('matte'));
});

// Check sight lines against the triangles themselves, with back-face culling and no renderer.
function firstBodyHit(parts: Part[], target: Vector3): string {
  const eye = new Vector3(0, 1.95, -6.5);
  const ray = new Ray(eye, target.clone().sub(eye).normalize());
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), hit = new Vector3();
  let depth = Infinity, name = '';
  for (const part of parts) {
    if (part.group !== 'body' || !ray.intersectsBox(bounds(part))) continue;
    const g = part.geometry;
    const read = (v: Vector3, i: number) => v.fromBufferAttribute(g.getAttribute('position'), g.index?.getX(i) ?? i);
    for (let i = 0; i < triangles(g) * 3; i += 3) {
      if (ray.intersectTriangle(read(a, i), read(b, i + 1), read(c, i + 2), true, hit) && hit.distanceTo(eye) < depth) {
        depth = hit.distanceTo(eye);
        name = part.name;
      }
    }
  }
  return name;
}

test('shared cars have no numbers; both seats get distinct, visible marks for all 22 drivers', () => {
  const glyphs = new Set<string>();
  for (const { team, parts } of grid) {
    const base = buildCar(team, false);
    expect(base.filter(p => p.name.includes('-flight-number-'))).toHaveLength(0);
    expect(base).toHaveLength(parts.length - 2);
    for (const seat of [0, 1] as const) {
      const driver = REAL_GRID.drivers.find(d => d.id === team.driverIds[seat]);
      if (!driver) throw new Error(`Missing driver for ${team.id} seat ${seat}`);
      const numbers = buildNumbers(team, seat);
      expect(numbers).toHaveLength(2);
      for (const mark of numbers) {
        checkMesh(mark);
        expect(mark.group).toBe('body');
        if (seat === 0) {
          const included = named(parts, mark.name);
          expect(included.geometry.getAttribute('position').array).toEqual(mark.geometry.getAttribute('position').array);
        }
      }
      expect(bounds(named(numbers, `nose-flight-number-${driver.number}`)).min.z).toBeGreaterThan(1);
      const mark = named(numbers, `rear-flight-number-${driver.number}`);
      const g = mark.geometry;
      glyphs.add(g.getAttribute('position').array.join(','));
      const target = new Vector3();
      for (let i = 0; i < 3; i++) {
        target.add(new Vector3().fromBufferAttribute(g.getAttribute('position'), g.index?.getX(i) ?? i));
      }
      expect(firstBodyHit([...base, ...numbers], target.divideScalar(3))).toBe(mark.name);
    }
    const lamp = named(base, 'rain-light-7');
    expect(lamp.finish).toBe('rainLight');
    expect(firstBodyHit(base, bounds(lamp).getCenter(new Vector3()))).toBe(lamp.name);
  }
  expect(glyphs.size).toBe(22);
});
