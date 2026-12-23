import { expect, test } from 'bun:test';
import { Box3, Ray, Vector2, Vector3, type BufferGeometry } from 'three';
import { FILM_GRID } from '../../src/data/filmGrid';
import { APXGP_HELMETS } from '../../src/data/liveries2023';
import { REAL_TEAM_DESIGNS } from '../../src/render/car/designs';
import { buildCar, buildNumbers, lodAt, TRIANGLES } from '../../src/supernova/car';
import { buildHelmet } from '../../src/supernova/car/cockpit';
import { DETAILS, plate } from '../../src/supernova/car/geometry';
import { CONTROLS, print } from '../../src/supernova/car/wheelFace';
import { CORNERS, FLAP_HINGE, STEERING, TYRES, WHEEL_RADIUS, type Part } from '../../src/supernova/contract';

const grid = FILM_GRID.teams.map(team => ({ team, parts: buildCar(team) }));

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

function checkMesh({ name, geometry: g, group, corner }: Part): void {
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
    if (group === 'body') continue;
    // What spins stays within the tyre. The bodywork of the wheel does not spin: it reaches 150 mm inboard of the tyre (3.13.3)
    // and over it up to 425 mm above the axle 100 mm from its inner side (3.15.14).
    const { outer, inner } = TYRES[corner! < 2 ? 'front' : 'rear'], across = a.x * Math.sign(CORNERS[corner!].x);
    const [low, reach] = group === 'hub' ? [-inner - 0.15, 0.43] : [-inner, WHEEL_RADIUS];
    const paint = /-compound-/.test(name) ? 0.0015 : 0; // it lies on the wall
    if (across < low - 0.00001 || across > outer + paint + 0.00001 || Math.hypot(a.y, a.z) > reach + 0.00001) {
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

/** Mean direction of a part's faces, weighted by area. */
function facing({ geometry: g }: Part): Vector3 {
  const sum = new Vector3(), a = new Vector3(), b = new Vector3(), c = new Vector3();
  let area = 0;
  for (let i = 0; i < triangles(g) * 3; i += 3) {
    const [p, q, r] = [a, b, c].map((v, k) => v.fromBufferAttribute(g.getAttribute('position'), g.index?.getX(i + k) ?? i + k));
    const face = q.sub(p).cross(r.sub(p));
    sum.add(face);
    area += face.length();
  }
  return sum.divideScalar(area);
}

for (const { team, parts } of grid) {
  test(`${team.id}: finite, consistently wound meshes within the per-car budget`, () => {
    expect(new Set(parts.map(p => p.name)).size).toBe(parts.length);
    expect(parts.every(p => p.name && Number.isInteger(p.color) && p.color >= 0 && p.color <= 0xffffff
      && p.roughness >= 0 && p.roughness <= 1 && (p.metalness ?? 0) >= 0 && (p.metalness ?? 0) <= 1)).toBe(true);
    for (const part of parts) checkMesh(part);
    expect(parts.reduce((n, p) => n + triangles(p.geometry), 0)).toBeLessThan(TRIANGLES.full);
  });

  test(`${team.id}: the distant meshes keep the outline and the moving parts within their budgets`, () => {
    const outline = (list: Part[]) => list.filter(p => p.group === 'body').reduce((box, p) => box.union(bounds(p)), new Box3());
    const full = outline(parts);
    for (const lod of ['mid', 'far'] as const) {
      const distant = buildCar(team, true, lod);
      for (const part of distant) checkMesh(part);
      expect(distant.reduce((n, p) => n + triangles(p.geometry), 0)).toBeLessThan(TRIANGLES[lod]);
      const box = outline(distant);
      expect(box.min.distanceTo(full.min)).toBeLessThan(0.05);
      expect(box.max.distanceTo(full.max)).toBeLessThan(0.07); // the far car has no camera pod
      for (const finish of ['rubber', 'rainLight'] as const) expect(distant.some(p => p.finish === finish)).toBe(true);
      expect(distant.some(p => p.name === 'rear-swept-flap')).toBe(true);
    }
  });

  test(`${team.id}: road-level assembly, four local spinning wheels and non-spinning brake drums/uprights`, () => {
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
    // as on photographs of two cars of 2023 and 2025: the lip of the intake at 1.03 m, the camera bar at 1.15 to 1.20 m
    const roof = Math.max(...parts.filter(p => p.group === 'body' && !p.name.startsWith('camera-')).map(p => bounds(p).max.y));
    expect(roof).toBeWithin(1.015, 1.045);
    expect(assembled.max.y).toBeWithin(1.15, 1.2);
    expect(assembled.min.x).toBeCloseTo(-assembled.max.x, 5);
    // 2.0 m wide and just under 5.6 m long on a 3.6 m wheelbase
    expect(assembled.max.x).toBeCloseTo(1, 2);
    expect(assembled.min.z).toBeLessThan(-2.45);
    expect(assembled.max.z).toBeCloseTo(3.12, 2);
    expect(assembled.max.z - assembled.min.z).toBeLessThan(5.6);
    CORNERS.forEach(({ x, z }, i) => {
      const corner = parts.filter(p => p.corner === i);
      const tyres = corner.filter(p => p.group === 'wheel' && p.finish === 'rubber');
      expect(tyres).toHaveLength(1);
      const tyre = bounds(tyres[0]);
      // 10.8 of the 2023 rules: 345 to 375 mm wide in front, 440 to 470 mm behind, over the walls
      expect(tyre.max.x - tyre.min.x).toBeCloseTo(i < 2 ? 0.36 : 0.455, 6);
      expect([(tyre.max.y + tyre.min.y) / 2, (tyre.max.z + tyre.min.z) / 2]).toEqual([0, 0]);
      expect(tyre.max.y).toBeCloseTo(0.36, 6);
      expect(tyre.max.z).toBeCloseTo(0.36, 6);
      expect(Math.max(Math.abs(x + tyre.max.x), Math.abs(x + tyre.min.x))).toBeCloseTo(1, 6);
      expect(z).toBe(i < 2 ? 1.8 : -1.8);
      // closed covers hide the disc (3.13.7): one sees it through the air scoop, which does not spin
      expect(corner.filter(p => p.finish === 'brake').map(p => p.group)).toEqual(['hub']);
      expect(corner.some(p => p.group === 'hub' && p.name.endsWith('-drum'))).toBe(true);
      expect(corner.some(p => p.group === 'hub' && bounds(p).containsPoint(new Vector3()))).toBe(true);
    });
  });

  test(`${team.id}: at every level the intake and the tailpipe are dark openings and the wheels show their outer side`, () => {
    for (const lod of ['full', 'mid', 'far'] as const) {
      const car = buildCar(team, false, lod);
      const along = (x: number, y: number, from: number) => firstBodyHit(car, new Vector3(x, y, -1), new Vector3(x, y, from));
      for (const [x, y] of [[0, 0.95], [0.03, 0.94], [-0.04, 0.93], [0.02, 0.91], [-0.05, 0.98]]) expect(along(x, y, -0.05), lod).toBe('airbox');
      for (const [x, y] of [[0, 0.503], [0.03, 0.505], [-0.02, 0.51], [0.01, 0.55]]) expect(along(x, y, -2.6), lod).toBe('exhaust-throat');
      const outer = car.filter(p => p.group === 'wheel' && /-(cover|lock-nut|rim-lip|compound-\d)$/.test(p.name));
      expect(outer).toHaveLength({ full: 20, mid: 20, far: 4 }[lod]);
      for (const part of outer) expect(facing(part).x * Math.sign(CORNERS[part.corner!].x), part.name).toBeGreaterThan(0.4);
      for (const name of ['exhaust-throat', 'exhaust-lip']) expect(facing(named(car, name)).z, name).toBeLessThan(0);
    }
  });

  test(`${team.id}: design-specific surfaces, cooling and team paint overrides`, () => {
    const design = REAL_TEAM_DESIGNS[team.id];
    const { primary, secondary, parts: overrides }: TeamDef['livery'] = team.livery;
    const nose = parts.filter(p => p.name.startsWith('nose')).reduce((box, p) => box.union(bounds(p)), new Box3());
    expect(nose.max.z).toBeCloseTo(design.nose.tip === 'middle' ? 2.87 : 3, 2);
    expect(bounds(named(parts, 'airbox')).max.x / design.airbox).toBeCloseTo(0.1, 2);
    expect(parts.some(p => p.name.startsWith('extractor-gill-'))).toBe(design.louvres > 0);
    expect(parts.some(p => p.name.startsWith('cooling-gill-'))).toBe(design.cover.serrated);
    // four elements in the front wing, a beam wing, closed wheel covers
    for (const name of ['front-mainplane', 'front-slot-left', 'front-slot-upper-left', 'front-cascade-left', 'rear-beam-lower', 'rear-beam-upper',
      'front-left-cover', 'rear-right-cover', 'front-left-tyre-winglet', 'floor-edge-wing-left', 'tunnel-fence-3-right', 'dorsal-sail', 'halo']) named(parts, name);
    const paint = {
      monocoque: primary, nose: overrides?.nose ?? primary, 'power-cover': overrides?.engineCover ?? primary,
      'sidepod-left': overrides?.sidepods ?? primary, 'front-cascade-left': overrides?.frontWing ?? primary,
      'rear-scroll-left': overrides?.rearWing ?? primary, 'rear-swept-flap': overrides?.rearFlap ?? secondary,
    };
    for (const [name, hex] of Object.entries(paint)) {
      expect(named(parts, name)).toMatchObject({ group: 'body', finish: 'paint', color: parseInt(hex.slice(1), 16) });
    }
  });
}

test('the wings stand in the volumes of the 2023 rules, z 1.8 - XF and -1.8 - XR, y Z + 0.06 m', () => {
  const inside = (box: Box3, [y0, y1]: number[], [z0, z1]: number[]) => {
    for (const [value, low, high] of [[box.min.y, y0, y1], [box.max.y, y0, y1], [box.min.z, z0, z1], [box.max.z, z0, z1]]) expect(value).toBeWithin(low - 0.0021, high + 0.0021);
  };
  for (const { parts } of grid) {
    const box = (name: RegExp) => parts.filter(p => name.test(p.name)).reduce((all, p) => all.union(bounds(p)), new Box3());
    // front: elements over XF -1320 to -525 (3.9.1), endplates over XF -950 to -525 and up to Z 470 (3.9.5)
    const front = box(/^front-(mainplane|slot|cascade)/), fence = box(/^front-fence-left/);
    inside(front, [0.16, 0.375], [2.275, 3.15]);
    expect(front.max.z).toBeGreaterThan(3.119);
    expect(front.min.z).toBeLessThan(2.325);
    expect([fence.max.y > 0.53, fence.min.y < 0.26, fence.max.z > 2.75, fence.min.z < 2.325]).toEqual([true, true, true, true]);
    // rear: profiles in XR 140 to 555 and Z 670 to 910 (3.10.1), beam wing in XR 270 to 550 and Z 325 to 500 (3.10.2)
    inside(box(/^rear-(cranked|swept)/), [0.73, 0.97], [-2.355, -1.94]);
    inside(box(/^rear-beam/), [0.385, 0.56], [-2.35, -2.07]);
    // endplates: a foot 0.44 m from the middle, a shoulder at 0.6, and long enough to cover XR 150 to 670 (3.10.3)
    const side = box(/^rear-scroll-(paint.*)?left/), points = parts.filter(p => /^rear-scroll-(paint.*)?left/.test(p.name)).flatMap(p => {
      const at = p.geometry.getAttribute('position');
      return Array.from({ length: at.count }, (_, i) => new Vector3().fromBufferAttribute(at, i));
    });
    const out = (low: number, high: number) => Math.max(...points.filter(p => p.y >= low && p.y <= high).map(p => p.x));
    expect(out(0.38, 0.4)).toBeWithin(0.41, 0.46);
    expect(out(0.71, 0.73)).toBeWithin(0.48, 0.555);
    expect(out(0.85, 0.95)).toBeWithin(0.585, 0.615);
    expect([side.min.z < -2.465, side.max.z > -1.95]).toEqual([true, true]);
  }
});

/** Where the plane at x cuts a part: pieces of its outline in (z, y). */
function outlineAt(parts: Part[], x: number): [Vector2, Vector2][] {
  const lines: [Vector2, Vector2][] = [];
  for (const { geometry: g } of parts) {
    const p = g.getAttribute('position'), corner = (i: number) => new Vector3().fromBufferAttribute(p, g.index!.getX(i));
    for (let i = 0; i < triangles(g) * 3; i += 3) {
      const t = [corner(i), corner(i + 1), corner(i + 2)], ends: Vector2[] = [];
      for (let k = 0; k < 3; k++) {
        const a = t[k], b = t[(k + 1) % 3];
        if (a.x > x !== b.x > x) { const c = a.clone().lerp(b, (x - a.x) / (b.x - a.x)); ends.push(new Vector2(c.z, c.y)); }
      }
      if (ends.length === 2) lines.push([ends[0], ends[1]]);
    }
  }
  return lines;
}
function gap(from: Vector2, lines: [Vector2, Vector2][]): number {
  return Math.min(...lines.map(([a, b]) => {
    const way = b.clone().sub(a), t = Math.max(0, Math.min(1, from.clone().sub(a).dot(way) / Math.max(1e-12, way.lengthSq())));
    return from.distanceTo(a.clone().addScaledVector(way, t));
  }));
}

test('a front wing is four thin cambered elements with slots of 8 to 15 mm, held by a few brackets the size of a finger', () => {
  const crests = new Set<string>();
  for (const { team, parts } of grid) {
    const element = (name: string) => parts.filter(p => new RegExp(`^front-${name}(-root)?(-paint-\\d)?(-left)?$`).test(p.name));
    const cascade = ['mainplane', 'slot', 'slot-upper', 'cascade'].map(element);
    for (const x of [0.32, 0.45, 0.6, 0.75]) {
      const cuts = cascade.map(p => outlineAt(p, x)), slopes: number[] = [];
      for (const [k, lines] of cuts.entries()) {
        const points = lines.flat().sort((a, b) => a.x - b.x), rear = points.filter(p => p.x < points[0].x + 0.0025), nose = points[points.length - 1];
        // The trailing edge is cut off square, 3 to 6 mm thick.
        const edge = Math.max(...rear.flatMap(a => rear.map(b => a.distanceTo(b))));
        expect(edge, `${team.id} ${k} ${x}`).toBeWithin(0.003, 0.006);
        slopes.push((points[0].y - nose.y) / (nose.x - points[0].x));
        if (k < 3) expect(Math.min(...rear.map(p => gap(p, cuts[k + 1]))), `${team.id} slot ${k} ${x}`).toBeWithin(0.008, 0.015);
      }
      // The first lies flat, the last stands steepest.
      expect(slopes[0]).toBeLessThan(0.12);
      expect(slopes[3]).toBeGreaterThan(slopes[1] + 0.1);
    }
    const height = [0.2, 0.35, 0.5, 0.62, 0.75].map(x => Math.max(...outlineAt(cascade[3], x).flat().map(p => p.y)));
    crests.add(`${height.indexOf(Math.max(...height))}`);
    const stays = parts.filter(p => /^front-slot-stay-.*-left/.test(p.name));
    expect(stays.length).toBeWithin(2, 5);
    for (const stay of stays) {
      const size = bounds(stay).getSize(new Vector3());
      expect([size.x < 0.007, Math.hypot(size.y, size.z) < 0.07]).toEqual([true, true]);
    }
  }
  expect(crests.size).toBeGreaterThan(2);
});

test('all eleven cars have distinct physical profiles and paint layouts, without relying on numbers or names', () => {
  const profiles = new Set<string>(), layouts = new Set<string>();
  for (const { parts } of grid) {
    const panels = ['nose', 'sidepod-left', 'ram-scoop', 'rear-scroll-right'].map(name => named(parts, name));
    profiles.add(panels.flatMap(p => bounds(p).getSize(new Vector3()).toArray()).map(n => n.toFixed(3)).join(','));
    layouts.add(panels.map(p => p.color).join(','));
  }
  expect(profiles.size).toBe(11);
  expect(layouts.size).toBe(11);
  const [first] = FILM_GRID.teams, nose = first.livery.parts?.nose ?? first.livery.primary;
  expect(named(buildCar(), 'nose').color).toBe(parseInt(nose.slice(1), 16));
  const roughness = (finish: string) => named(grid.find(({ team }) => (team.livery.finish ?? 'gloss') === finish)!.parts, 'nose').roughness;
  expect(roughness('gloss')).toBeLessThan(roughness('satin'));
  expect(roughness('satin')).toBeLessThan(roughness('matte'));
});

test('one looks at a closed wheel at every level: lip, well, cover, funnel and nut, never the inside of the rim', () => {
  for (const lod of ['full', 'mid', 'far'] as const) {
    const wheels = buildCar(FILM_GRID.teams[0], false, lod).filter(p => p.group === 'wheel');
    for (const corner of [0, 2]) {
      const wheel = wheels.filter(p => p.corner === corner).map((p): Part => ({ ...p, group: 'body' }));
      const seen = new Set<string>();
      for (let r = 0.004; r < 0.35; r += 0.006) for (let k = 0; k < 7; k++) {
        const y = r * Math.cos(k + r), z = r * Math.sin(k + r);
        seen.add(firstBodyHit(wheel, new Vector3(0, y, z), new Vector3(1, y, z), false).replace(/^(front|rear)-left-/, ''));
      }
      expect([...seen].sort(), lod).toEqual({
        full: ['compound-0', 'compound-1', 'cover', 'cover-ring', 'cover-throat', 'lock-nut', 'rim-lip', 'rim-well', 'slick', 'spindle'],
        mid: ['compound-0', 'compound-1', 'cover', 'cover-ring', 'cover-throat', 'lock-nut', 'rim-lip', 'rim-well', 'slick'],
        far: ['cover', 'slick'],
      }[lod]);
    }
  }
});

// Check sight lines against the triangles themselves, with back-face culling unless told otherwise and no renderer.
function firstBodyHit(parts: Part[], target: Vector3, eye = new Vector3(0, 1.95, -6.5), cull = true): string {
  const ray = new Ray(eye, target.clone().sub(eye).normalize());
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), hit = new Vector3();
  let depth = Infinity, name = '';
  for (const part of parts) {
    if (part.group !== 'body' || !ray.intersectsBox(bounds(part))) continue;
    const g = part.geometry;
    const read = (v: Vector3, i: number) => v.fromBufferAttribute(g.getAttribute('position'), g.index?.getX(i) ?? i);
    for (let i = 0; i < triangles(g) * 3; i += 3) {
      if (ray.intersectTriangle(read(a, i), read(b, i + 1), read(c, i + 2), cull, hit) && hit.distanceTo(eye) < depth) {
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
    expect(base.filter(p => /-flight-number-|^camera-/.test(p.name))).toHaveLength(0);
    expect(base).toHaveLength(parts.length - buildNumbers(team, 0).length);
    for (const seat of [0, 1] as const) {
      const { number } = FILM_GRID.drivers.find(d => d.id === team.driverIds[seat])!;
      const marks = buildNumbers(team, seat), numbers = marks.filter(p => p.name.includes('-flight-number-'));
      expect(numbers).toHaveLength(2);
      for (const mark of marks) {
        checkMesh(mark);
        expect(mark.group).toBe('body');
      }
      // the camera on the roll hoop: 225 mm wide, yellow on the second car
      const bar = named(marks, 'camera-bar');
      expect(bounds(bar).getSize(new Vector3()).x).toBeCloseTo(0.225, 3);
      expect(bar.color).toBe(seat ? 0xd8f20a : 0x0e0f11);
      expect(bounds(named(numbers, `nose-flight-number-${number}`)).min.z).toBeGreaterThan(1);
      const mark = named(numbers, `rear-flight-number-${number}`);
      const g = mark.geometry;
      glyphs.add(g.getAttribute('position').array.join(','));
      const target = new Vector3();
      for (let i = 0; i < 3; i++) {
        target.add(new Vector3().fromBufferAttribute(g.getAttribute('position'), g.index?.getX(i) ?? i));
      }
      expect(firstBodyHit([...base, ...numbers], target.divideScalar(3))).toBe(mark.name);
    }
    for (const mark of buildNumbers(team, 0)) {
      expect(named(parts, mark.name).geometry.getAttribute('position').array).toEqual(mark.geometry.getAttribute('position').array);
    }
    // one panel of 105 by 140 mm, its middle 295 to 305 mm above the reference plane (14.3)
    const lamp = named(base, 'rain-light'), panel = bounds(lamp);
    expect(lamp.finish).toBe('rainLight');
    expect(panel.getSize(new Vector3()).x).toBeCloseTo(0.105, 3);
    expect(panel.getSize(new Vector3()).y).toBeCloseTo(0.14, 3);
    expect(panel.getCenter(new Vector3()).y - 0.06).toBeWithin(0.295, 0.3051);
    expect(firstBodyHit(base, bounds(lamp).getCenter(new Vector3()))).toBe(lamp.name);
  }
  expect(glyphs.size).toBe(22);
});

test('a plate faces outwards whichever way its outline is drawn', () => {
  const outline: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]];
  for (const zy of [outline, outline.slice().reverse()]) {
    const g = plate(0, 0.1, zy), p = g.getAttribute('position'), n = g.getAttribute('normal');
    for (let i = 0; i < p.count; i++) expect(p.getX(i) * n.getX(i) + (p.getY(i) - 0.5) * n.getY(i) + (p.getZ(i) - 0.5) * n.getZ(i)).toBeGreaterThan(0);
  }
});

test('APXGP is black with a gold nose, a gold line along the pods and a gold spine; its drivers wear their own helmets', () => {
  const { parts } = grid.find(({ team }) => team.id === 'apxgp')!;
  const black = 0x0b0b0d, gold = 0xc9a24b;
  for (const name of ['monocoque', 'power-cover', 'sidepod-left', 'dorsal-sail', 'rear-scroll-left', 'front-cascade-left']) expect(named(parts, name).color).toBe(black);
  expect(named(parts, 'nose').color).toBe(gold);
  // the numbers: cream on the black arrow that runs into the nose and on the black rear wing
  expect(buildNumbers(FILM_GRID.teams.find(team => team.id === 'apxgp')!, 0).filter(p => p.name.includes('-flight-number-')).map(p => p.color)).toEqual([0xf1ead8, 0xf1ead8]);
  const painted = (prefix: string) => parts.filter(p => p.name.startsWith(prefix) && p.color === gold);
  for (const [prefix, height] of [['sidepod-paint', 0.5], ['power-cover-paint', 1], ['dorsal-sail-paint', 0.18]] as const) {
    const [line] = painted(prefix);
    expect(line, prefix).toBeDefined();
    expect(bounds(line).getSize(new Vector3()).z).toBeGreaterThan(1);
    expect(bounds(line).getSize(new Vector3()).y).toBeLessThan(height);
  }
  // the line on the fin follows its falling upper edge and is no wider than 9 cm anywhere
  const edge = painted('dorsal-sail-paint')[0].geometry.getAttribute('position'), rows = new Map<number, number[]>();
  for (let i = 0; i < edge.count; i++) { const row = Math.round(edge.getZ(i) / 0.02); rows.set(row, [...rows.get(row) ?? [], edge.getY(i)]); }
  for (const ys of rows.values()) expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(0.09);
  const shell = (driver: keyof typeof APXGP_HELMETS) => buildHelmet(APXGP_HELMETS[driver], DETAILS.full);
  expect(named(shell('hayes'), 'helmet').color).toBe(0xcfe6dc);
  expect(named(shell('pearce'), 'helmet').color).toBe(0x0f0f11);
  for (const driver of ['hayes', 'pearce'] as const) {
    const art = shell(driver);
    art.forEach(checkMesh);
    expect(named(art, 'helmet-paint-1').color).toBe(parseInt(APXGP_HELMETS[driver].secondary.slice(1), 16));
    expect(art.filter(p => p.name.startsWith('helmet-dot-'))).toHaveLength(42);
  }
});

test('the shader turns the DRS flap and the steering wheel about the points they are built on', async () => {
  const wgsl = await Bun.file(new URL('../../src/supernova/render/wgsl/mesh.wgsl', import.meta.url)).text();
  const numbers = (source: string) => [...source.matchAll(/-?\d*\.?\d+/g)].map(m => Number(m[0]));
  const flap = /let hinge = vec2f\(([^)]*)\)/.exec(wgsl)!, column = /let d = p - vec3f\(([^)]*)\)/.exec(wgsl)!;
  expect(numbers(flap[1])).toEqual([...FLAP_HINGE]);
  expect(numbers(column[1])).toEqual([0, STEERING.y, STEERING.z]);
  expect(wgsl).toContain('vec3f(0, -sin(' + String(STEERING.tilt).slice(1) + ')');
  expect(wgsl).toContain('cos(' + STEERING.ratio + ' * steer)');
  const { parts } = grid[0];
  expect(bounds(named(parts, 'rear-swept-flap')).max.y).toBeCloseTo(FLAP_HINGE[0], 2);
  expect(wgsl).toContain('kind == STEERING || kind == DISPLAY');
  expect(parts.filter(p => p.finish === 'display').map(p => p.name)).toEqual(['steering-screen', 'steering-shift-lights']);
  const wheel = parts.filter(p => p.finish === 'steering');
  expect(wheel.length).toBeGreaterThan(3);
  const rim = wheel.reduce((box, p) => box.union(bounds(p)), new Box3());
  expect(rim.containsPoint(new Vector3(0, STEERING.y, STEERING.z))).toBe(true);
});

test('a longer lens keeps the finer mesh further out', () => {
  expect([5, 60, 300].map(d => lodAt(d, 50))).toEqual(['full', 'mid', 'far']);
  expect([5, 60, 300].map(d => lodAt(d, 8))).toEqual(['full', 'full', 'mid']);
});

test('nothing on the face of the steering wheel lies on something else, and what is printed there stays on it and clear of it', () => {
  const apart = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]), { words } = print();
  CONTROLS.forEach((a, i) => {
    CONTROLS.slice(i + 1).forEach(b => expect(apart(a.at, b.at)).toBeGreaterThan(a.radius + b.radius));
    // The display is 119 mm wide and reaches from 26 mm under the middle to the top.
    expect(Math.abs(a.at[0]) - a.radius > .0595 || a.at[1] + a.radius < -.026).toBe(true);
    for (const { at, high } of words) expect(apart(a.at, at)).toBeGreaterThan(a.radius + high / 2);
  });
  for (const { at: [x, y] } of words) { expect(Math.abs(x)).toBeLessThan(.105); expect(y).toBeGreaterThan(-.083); }
});
