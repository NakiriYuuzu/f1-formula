/**
 * Car shape (src/render/car): every car is a ground-effect car with DRS (2.00 m wide, 3.60 m wheelbase, 18" tyres of
 * one radius, 360 / 455 mm wide) in its team's body design (designs.ts); wheel geometry that still touches the ground, wing spans,
 * the parts of the generation (four-element front wing, beam wing, one DRS flap, wheel covers and winglets, rear lights),
 * per-team differences, triangle budgets
 * against the pre-rework model, and the livery wrap (no stretched triangles, swatches clear of the fin panel).
 */
import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { FILM_GRID } from '../src/data/filmGrid';
import { TEAMS } from '../src/data/teams';
import { BODY_V0, FIN_U0, SWATCH_V0, SWATCH_V1, SWATCHES, swatchUV, wrapUV } from '../src/render/car/atlas';
import { buildCarGeometry } from '../src/render/car/carGeometry';
import { BASE_DESIGN, designDims, designForTeam, REAL_TEAM_DESIGNS, TEAM_DESIGNS } from '../src/render/car/designs';
import { carDims } from '../src/render/car/dims';
import { bodyWrap, carBodyStations, podLoft } from '../src/render/car/sharedParts';
import { loft } from '../src/render/car/shapes';
import { TYRES } from '../src/supernova/contract';

const DESIGNS = [BASE_DESIGN, ...Object.values(TEAM_DESIGNS), ...Object.values(REAL_TEAM_DESIGNS)];
const REAL_TEAMS = FILM_GRID.teams;
const tris = (g: THREE.BufferGeometry | null): number => (g ? (g.index ? g.index.count : g.getAttribute('position').count) / 3 : 0);
const box = (g: THREE.BufferGeometry): THREE.Box3 => {
  g.computeBoundingBox();
  return (g.boundingBox ?? new THREE.Box3()).clone();
};

/** Triangle counts of the model before the realism rework (LOD0 / LOD1 / LOD2, summed like car.lod.test.ts). */
const BASELINE = [12408, 2510, 372] as const;

describe('dimensions', () => {
  test('2.00 m wide, 3.60 m wheelbase, tyres of 0.72 m diameter, 360 / 455 mm over the sidewalls', () => {
    const d = carDims();
    expect(d.width).toBe(2);
    expect(d.wheelbase).toBeCloseTo(3.6, 6);
    expect(d.frontAxleZ - d.rearAxleZ).toBeCloseTo(d.wheelbase, 6);
    // (305 / 405 mm of tread on them; the same widths as the WebGPU car)
    expect(d.frontTyreWidth).toBeCloseTo(TYRES.front.outer + TYRES.front.inner, 6);
    expect(d.rearTyreWidth).toBeCloseTo(TYRES.rear.outer + TYRES.rear.inner, 6);
    expect(d.frontWheelRadius).toBeCloseTo(0.36, 6);
    expect(d.rearWheelRadius).toBeCloseTo(0.36, 6);
  });
  test('tyres stay inside the maximum width and the spans follow the regulation', () => {
    const d = carDims();
    expect(d.frontHalfTrack + d.frontTyreWidth / 2).toBeLessThanOrEqual(d.width / 2);
    expect(d.rearHalfTrack + d.rearTyreWidth / 2).toBeLessThanOrEqual(d.width / 2);
    expect(d.frontWingHalfSpan).toBeLessThanOrEqual(d.width / 2);
    expect(d.rearWingHalfSpan * 2).toBeLessThan(1.05);
    expect(d.frontWingHalfSpan * 2).toBeGreaterThan(1.95);
    // the front wing reaches 1.32 m ahead of the front axle, the rear endplates 0.67 m behind the rear one
    expect(d.frontWingZ1 - d.frontAxleZ).toBeCloseTo(1.32, 6);
    expect(d.rearAxleZ - d.rearWingZ0).toBeCloseTo(0.67, 6);
    expect(d.frontWingZ1 - d.rearWingZ0).toBeCloseTo(d.length, 1);
  });
});

describe('team body designs', () => {
  test('every team of both rosters has its own design, looked up by team id; unknown teams get the base design', () => {
    for (const roster of [TEAMS, REAL_TEAMS]) {
      const ids = roster.map((t) => designForTeam(t.id).id);
      expect(new Set(ids).size).toBe(roster.length);
      expect(ids).not.toContain(BASE_DESIGN.id);
    }
    // team codes repeat across rosters (MER): the id decides
    const shared = TEAMS.filter((t) => REAL_TEAMS.some((r) => r.shortName === t.shortName));
    for (const t of shared) expect(designForTeam(t.id)).not.toBe(designForTeam(REAL_TEAMS.find((r) => r.shortName === t.shortName)!.id));
    expect(designForTeam('my-team')).toBe(BASE_DESIGN);
    expect(designForTeam('constructor')).toBe(BASE_DESIGN);
    expect(designForTeam(undefined)).toBe(BASE_DESIGN);
  });
  test('no two teams share a concept, and the spread covers every nose, inlet and endplate variant', () => {
    const key = (x: (typeof DESIGNS)[number]): string => JSON.stringify({ ...x, id: '' });
    expect(new Set(DESIGNS.map(key)).size).toBe(DESIGNS.length);
    const teams = Object.values(TEAM_DESIGNS);
    expect(new Set(teams.map((x) => x.nose.tip))).toEqual(new Set(['main', 'middle']));
    expect(new Set(teams.map((x) => x.pod.inlet))).toEqual(new Set(['oval', 'letterbox', 'overbite', 'tall']));
    expect(new Set(teams.map((x) => x.frontEndplate))).toEqual(new Set(['diveplane', 'winglet', 'squared']));
    expect(new Set(teams.map((x) => x.rearEndplate))).toEqual(new Set(['round', 'swage']));
  });
  test('designs change the body: short noses end over the middle element, pods follow width / height', () => {
    const short = DESIGNS.find((x) => x.nose.tip === 'middle');
    expect(short).toBeDefined();
    if (!short) return;
    const base = buildCarGeometry(BASE_DESIGN);
    const s = buildCarGeometry(short);
    expect(designDims(short).noseTipZ).toBeLessThan(carDims().noseTipZ - 0.05);
    expect(tris(s.body)).not.toBe(tris(base.body));
    const pod = (x: (typeof DESIGNS)[number]): THREE.Box3 => box(podLoft(carBodyStations(designDims(x), x), x, 16));
    const narrow = DESIGNS.reduce((a, b) => (b.pod.width < a.pod.width ? b : a));
    const wide = DESIGNS.reduce((a, b) => (b.pod.width > a.pod.width ? b : a));
    expect(pod(narrow).max.x).toBeLessThan(pod(wide).max.x - 0.03);
    const low = DESIGNS.reduce((a, b) => (b.pod.inletTop < a.pod.inletTop ? b : a));
    const high = DESIGNS.reduce((a, b) => (b.pod.inletTop > a.pod.inletTop ? b : a));
    expect(pod(low).max.y).toBeLessThan(pod(high).max.y);
  });
});

describe('geometry extents', () => {
  for (const design of DESIGNS) {
    test(`${design.id}: everything stays inside the width and length; floor off the ground, wheels on it`, () => {
      const s = buildCarGeometry(design);
      const d = s.dims;
      const tol = 0.012;
      for (const g of [s.body, s.frontWing, s.frontWingDamaged, s.lod1.body, s.lod1.frontWing]) {
        const b = box(g);
        expect(b.max.x).toBeLessThanOrEqual(d.width / 2 + tol);
        expect(b.min.x).toBeGreaterThanOrEqual(-d.width / 2 - tol);
        expect(b.min.y).toBeGreaterThanOrEqual(0.025);
        expect(b.min.z).toBeGreaterThanOrEqual(d.rearWingZ0 - 1e-4);
        expect(b.max.z).toBeLessThanOrEqual(d.frontWingZ1 + 1e-4);
        expect(b.max.y).toBeLessThan(1.1);
      }
      // front wing spans the regulation width; the damaged wing lost its +X half
      const fw = box(s.frontWing);
      expect(fw.max.x - fw.min.x).toBeGreaterThan(1.95);
      expect(box(s.frontWingDamaged).max.x).toBeLessThan(0.5);
      // per-axle wheels: radius, nominal width (+ drum behind the inner face) and the ground
      for (const [g, w, r] of [
        [s.wheelFront, d.frontTyreWidth, d.frontWheelRadius],
        [s.wheelRear, d.rearTyreWidth, d.rearWheelRadius],
        [s.lod1.wheelFront, d.frontTyreWidth, d.frontWheelRadius],
        [s.lod1.wheelRear, d.rearTyreWidth, d.rearWheelRadius],
      ] as [THREE.BufferGeometry, number, number][]) {
        const b = box(g);
        expect(b.max.y).toBeCloseTo(r, 3);
        expect(b.min.y).toBeCloseTo(-r, 3);
        expect(b.max.x).toBeGreaterThanOrEqual(w / 2 - 1e-3);
        expect(b.max.x).toBeLessThan(w / 2 + 0.01);
      }
      // the LOD0 wheel carries the brake-duct drum on its inner side
      expect(box(s.wheelFront).min.x).toBeLessThan(-d.frontTyreWidth / 2 - 0.08);
      // low-poly silhouette tyres touch the ground too
      expect(box(s.lod2).min.y).toBeCloseTo(0, 2);
    });
  }
});

describe('parts of the 2022-2025 generation', () => {
  /** vertices of the body with |x| in [x0, x1], z in [z0, z1] and y in [y0, y1] */
  const count = (g: THREE.BufferGeometry, x0: number, x1: number, z0: number, z1: number, y0: number, y1: number): number => {
    const p = g.getAttribute('position');
    let n = 0;
    for (let i = 0; i < p.count; i++) {
      const x = Math.abs(p.getX(i));
      if (x >= x0 && x <= x1 && p.getZ(i) >= z0 && p.getZ(i) <= z1 && p.getY(i) >= y0 && p.getY(i) <= y1) n++;
    }
    return n;
  };
  test('a beam wing between the endplates below the mainplane, on any design and in the simplified body too', () => {
    for (const design of DESIGNS) {
      const s = buildCarGeometry(design);
      for (const g of [s.body, s.lod1.body]) expect(count(g, 0.3, 0.5, s.dims.rearWingZ0, s.dims.rearWingZ1 - 0.08, 0.4, 0.54)).toBeGreaterThan(0);
    }
  });
  test('winglets over the inner shoulder of the front tyres', () => {
    const { wheelFairing, dims: d } = buildCarGeometry();
    expect(count(wheelFairing, 0, d.frontTyreWidth / 2, -0.3, 0.3, 0.7 - d.frontWheelRadius, 0.8 - d.frontWheelRadius)).toBeGreaterThan(0);
    expect(box(wheelFairing).max.x).toBeLessThan(0);
  });
  test('the front wheel is closed by a cover: no way through from the rim to the nut', () => {
    const { wheelFront: g, dims: d } = buildCarGeometry();
    // rays along the axle from outside hit the outer half of the wheel at every radius
    const ray = new THREE.Raycaster();
    const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial());
    for (const r of [0.02, 0.05, 0.1, 0.15, 0.2, 0.22]) {
      for (let k = 0; k < 7; k++) {
        ray.set(new THREE.Vector3(1, r * Math.cos(k), r * Math.sin(k)), new THREE.Vector3(-1, 0, 0));
        expect(ray.intersectObject(mesh)[0]?.point.x).toBeGreaterThan(d.frontTyreWidth / 2 - 0.04);
      }
    }
  });
  test('three rear lights and two lateral lights', () => {
    const b = buildCarGeometry().rainLight;
    expect(tris(b)).toBe(5 * 12);
    expect(box(b).max.x).toBeGreaterThan(0.4);
    // two of them sit at the sides of the tail (x ~ 0.13)
    expect(count(b, 0.1, 0.15, -3, 0, 0, 1)).toBeGreaterThan(0);
  });
  test('four front wing elements stacked up to the nose, and one DRS flap that opens flat', () => {
    const s = buildCarGeometry();
    // walk back from the leading edge at x = 0.6: each element starts above the tail of the one ahead of it (a slot)
    const ray = new THREE.Raycaster();
    const wing = new THREE.Mesh(s.frontWing, new THREE.MeshBasicMaterial());
    let slots = 0;
    let stacked = false;
    for (let z = s.dims.frontWingZ1; z > s.dims.frontWingZ0; z -= 0.005) {
      ray.set(new THREE.Vector3(0.6, 1, z), new THREE.Vector3(0, -1, 0));
      const two = ray.intersectObject(wing).length > 1;
      if (two && !stacked) slots++;
      stacked = two;
    }
    expect(slots).toBe(3);
    const f = box(s.rearFlap);
    expect(f.max.x - f.min.x).toBeGreaterThan(0.8);
    expect(s.rearFlapOpen).toBeLessThan(s.rearFlapClosed - 0.4);
  });
});

describe('triangle budgets', () => {
  for (const design of DESIGNS) {
    test(`${design.id}: LOD0 <= +35 %, LOD1 <= +10 %, LOD2 <= 400 against the pre-rework model`, () => {
      const s = buildCarGeometry(design);
      const lod0 = tris(s.body) + tris(s.frontWing) + tris(s.rearFlap) + 2 * tris(s.wheelFairing) + 2 * tris(s.wheelFront) + 2 * tris(s.wheelRear);
      const lod1 = tris(s.lod1.body) + tris(s.lod1.frontWing) + 2 * tris(s.lod1.wheelFront) + 2 * tris(s.lod1.wheelRear);
      const [b0, b1] = BASELINE;
      expect(lod0).toBeLessThanOrEqual(b0 * 1.35);
      expect(lod1).toBeLessThanOrEqual(b1 * 1.1);
      expect(tris(s.lod2)).toBeLessThanOrEqual(400);
    });
  }
});

describe('livery wrap', () => {
  for (const design of DESIGNS) {
    test(`${design.id}: no stretched wrap triangles on the lofted body parts`, () => {
      const d = designDims(design);
      const st = carBodyStations(d, design);
      const axis = (bodyWrap(d, st) as { axisY: (z: number) => number }).axisY;
      const parts: [string, THREE.BufferGeometry][] = [
        ['mono', loft(st.mono, { segments: 40, cutHalfWidth: 0.25, cutSegments: 10, capStart: true, capEnd: true })],
        ['cover', loft(st.cover, { segments: 36, capStart: true, capEnd: true })],
        ['airbox', loft(st.airbox, { segments: 28, capStart: true, capEnd: false })],
        ['pod', podLoft(st, design, 32)],
      ];
      const P = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
      for (const [name, g] of parts) {
        const pos = g.getAttribute('position');
        const inner = g.getAttribute('inner');
        let stretched = 0;
        let seam = 0;
        for (let t = 0; t + 2 < pos.count; t += 3) {
          P.forEach((p, k) => p.fromBufferAttribute(pos, t + k));
          if (inner && [0, 1, 2].some((k) => inner.getX(t + k) > 0.5)) continue;
          if (Math.abs(P[0].z - P[1].z) < 1e-6 && Math.abs(P[0].z - P[2].z) < 1e-6) continue; // single-colour end cap
          const vs = P.map((p) => wrapUV(d, p.x, p.y, p.z, axis(p.z))[1]);
          const span = Math.max(...vs) - Math.min(...vs);
          if (span > (1 - BODY_V0) * 0.5) {
            seam++; // straddles the underside seam: painted carbon by the part mapper
            continue;
          }
          const edge = Math.max(P[0].distanceTo(P[1]), P[1].distanceTo(P[2]), P[0].distanceTo(P[2]));
          if ((span / (1 - BODY_V0)) * 360 > 60 && edge < 0.12) stretched++;
        }
        expect(stretched).toBe(0);
        // the seam stays on the monocoque underside only
        if (name !== 'mono') expect(seam).toBe(0);
        g.dispose();
      }
    });
  }
  test('swatch cells do not overlap the fin panel and stay distinct', () => {
    const uvs = SWATCHES.map((n) => swatchUV(n));
    expect(new Set(uvs.map(([u, v]) => `${u}:${v}`)).size).toBe(SWATCHES.length);
    for (const [u, v] of uvs) {
      expect(u).toBeLessThan(FIN_U0);
      expect(v).toBeGreaterThan(SWATCH_V0);
      expect(v).toBeLessThan(SWATCH_V1);
    }
    expect(SWATCHES).toContain('satin');
    // per-part swatches (LiveryParts) sit in their own row below the base swatches
    for (const part of ['halo', 'frontWing', 'rearWing', 'rearFlap'] as const) expect(swatchUV(part)[1]).toBeLessThan(swatchUV('primary')[1]);
  });
});
