/**
 * Car parts shared by the levels of detail: body loft stations, the livery wrap axis that follows them, flap
 * pivots / angles, wheel atlas UVs, and part builders with a detail parameter (floor, suspension, halo, fin,
 * wings, flaps). LOD0 (carGeometry) and LOD1 (carLodGeometry) build from the same numbers, so silhouettes and
 * paint line up when a car switches level.
 */
import * as THREE from 'three';
import type { CarDims } from './dims';
import { BASE_DESIGN, type CarDesign, type FrontEndplate, type PodInlet } from './designs';
import { reflectX, type PartList, type UVMap } from './parts';
import { airfoil, blade, loft, plateXZ, plateZY, rod, type LoftStation } from './shapes';

export interface BodyStations {
  /** monocoque + nose (open cockpit U-section between cockpitZ0 and cockpitZ1) */
  mono: LoftStation[];
  /** engine cover from the gearbox to the cockpit */
  cover: LoftStation[];
  /** airbox / roll hoop above the driver (front is the intake) */
  airbox: LoftStation[];
  /** left sidepod with undercut (mirror for the right one); the last station is the inlet */
  pod: LoftStation[];
}

export function carBodyStations(d: CarDims, design: CarDesign = BASE_DESIGN): BodyStations {
  const fz = d.frontAxleZ;
  const rz = d.rearAxleZ;
  const kx = d.width / 2.0;
  const { nose, pod: P, cover: C } = design;
  // nose: width blends in ahead of the front bulkhead, lift (high nose) from behind the front axle
  const noseW = (z: number): number => 1 + (nose.width - 1) * smooth((z - (fz - 0.5)) / 0.85);
  const noseL = (z: number): number => nose.lift * smooth((z - 0.9) / (fz + 0.35 - 0.9));
  const ns = (z: number, hw: number, yb: number, yt: number, n: number): LoftStation => ({ z, hw: hw * noseW(z), yb: yb + noseL(z), yt: yt + noseL(z), n });
  // sidepod top: level shoulder (downwash 0) → steep ramp (1); pods narrower / wider about a fixed inboard edge
  const top = P.inletTop;
  const dw = P.downwash;
  const tuck = (t: number): number => Math.min(0.85, t * P.undercut);
  const podSt = (z: number, xc: number, hw: number, yb: number, level: number, steep: number, n: number, t = 0): LoftStation => ({
    z,
    xc: (xc + hw * (P.width - 1)) * kx,
    hw: hw * P.width,
    yb,
    yt: level + (steep - level) * dw,
    n,
    tuck: tuck(t),
  });
  const zi = 0.8 + P.inletShift;
  // inlet mouth: oval (D-shape), letterbox (wide low slot over a sloping chin), overbite (upper lip ahead of a
  // receding lower edge) or tall (narrow and deep)
  const mouth = (): LoftStation[] => {
    const shoulder = podSt(0.5 + P.inletShift * 0.6, 0.42, 0.185, 0.22, top, top - 0.03, 3.3, 0.55);
    switch (P.inlet) {
      case 'letterbox':
        return [shoulder, { ...podSt(zi, 0.41, 0.17, top - 0.16, top - 0.03, top - 0.03, 3.8, 0.1), tuck: 0 }];
      case 'overbite':
        return [{ ...shoulder, yb: 0.3 }, { ...podSt(zi + 0.04, 0.41, 0.16, top - 0.2, top - 0.03, top - 0.03, 3.4, 0), tuck: 0 }];
      case 'tall':
        return [shoulder, podSt(zi, 0.4, 0.12, 0.3, top - 0.02, top - 0.02, 3.2, 0.25)];
      default:
        return [shoulder, podSt(zi, 0.41, 0.165, 0.34, top - 0.04, top - 0.04, 3.5, 0.3)];
    }
  };
  const ab = design.airbox;
  return {
    mono: [
      { z: d.cockpitZ0 - 0.02, hw: 0.4, yb: 0.1, yt: 0.7, cut: 0, n: 3 },
      { z: d.cockpitZ0 + 0.02, hw: 0.4, yb: 0.1, yt: 0.7, cut: 0.4, n: 3 },
      { z: 0.0, hw: 0.41, yb: 0.08, yt: 0.7, cut: 0.4, n: 3 },
      { z: 0.3, hw: 0.39, yb: 0.1, yt: 0.7, cut: 0.37, n: 3 },
      { z: d.cockpitZ1 - 0.04, hw: 0.37, yb: 0.12, yt: 0.7, cut: 0.33, n: 3 },
      { z: d.cockpitZ1, hw: 0.36, yb: 0.12, yt: 0.7, cut: 0, n: 3 },
      ns(0.9, 0.32, 0.16, 0.67, 2.8),
      ns(fz - 0.5, 0.26, 0.2, 0.62, 2.6),
      ns(fz - 0.15, 0.2, 0.21, 0.5, 2.5),
      // raised nose that drops onto the front wing pylons (blunt tip, like the 2022+ noses)
      ns(Math.min(fz + 0.35, d.noseTipZ - 0.24), 0.135, 0.2, 0.4, 2.4),
      ns(d.noseTipZ - 0.12, 0.095, 0.17, 0.31, 2.3),
      ns(d.noseTipZ - 0.025, 0.075, 0.162, 0.268, 2.2),
      ns(d.noseTipZ, 0.045, 0.175, 0.238, 2.2),
    ],
    cover: [
      // slim tail between the rear wheels, then the coke-bottle spine widening towards the cockpit; a saddle cooler
      // bulges the shoulders above the power unit
      { z: rz - 0.35, hw: 0.09, yb: 0.2, yt: 0.4, n: 2.4 },
      { z: rz - 0.05, hw: 0.13, yb: 0.17, yt: 0.48, n: 2.4 },
      { z: -1.45, hw: 0.18 + C.saddle * 0.4, yb: 0.14, yt: 0.58 + C.saddle * 0.3, n: 2.4 },
      { z: -1.0, hw: 0.26 + C.saddle * 1.2, yb: 0.11, yt: 0.7 + C.saddle * 0.6, n: 2.5 + C.saddle * 6 },
      { z: -0.6, hw: 0.36 + C.saddle * 0.8, yb: 0.09, yt: 0.78 + C.saddle * 0.3, n: 2.6 + C.saddle * 4 },
      { z: d.cockpitZ0, hw: 0.4, yb: 0.1, yt: 0.72, n: 2.8 },
    ],
    airbox: [
      { z: -1.3, hw: 0.06, yb: 0.62, yt: 0.78, n: 2.6 },
      { z: -0.95, hw: 0.11 * Math.sqrt(ab), yb: 0.68, yt: 0.92, n: 2.8 },
      { z: -0.62, hw: 0.135 * Math.sqrt(ab), yb: 0.72, yt: 0.99, n: 3 },
      { z: -0.4, hw: 0.115 * ab, yb: 1.01 - 0.23 * ab, yt: 1.01, n: 3 },
    ],
    pod: [
      podSt(-1.75, 0.15, 0.07, 0.16, 0.3, 0.24, 2.4),
      podSt(-1.35, 0.22, 0.12, 0.13, 0.4, 0.29, 2.6, 0.2),
      podSt(-0.9, 0.32, 0.17, 0.11, 0.56, 0.38, 2.8, 0.4),
      podSt(-0.4, 0.39, 0.19, 0.11, top, 0.5, 3, 0.55),
      podSt(0.1, 0.42, 0.19, 0.13, top, top - 0.07, 3.1, 0.6),
      ...mouth(),
    ],
  };
}

/** Airbox intake ellipse (radii, centre height) inside the front airbox station. */
export function airboxIntake(st: BodyStations): { rx: number; ry: number; y: number; z: number } {
  const s = st.airbox[st.airbox.length - 1];
  return { rx: s.hw * 0.91, ry: ((s.yt - s.yb) / 2) * 0.95, y: (s.yt + s.yb) / 2, z: s.z - 0.01 };
}

/**
 * Livery wrap axis height along z: the mid-height of the given centreline sections, linearly interpolated
 * (clamped at the ends). Keeps the wrap seam under the low nose and tail instead of across their top.
 */
export function wrapAxis(stations: readonly LoftStation[]): (z: number) => number {
  const pts = stations.map((s) => [s.z, (s.yb + s.yt) / 2] as const).sort((a, b) => a[0] - b[0]);
  return (z) => {
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (!first || !last) return 0.4;
    if (z <= first[0]) return first[1];
    if (z >= last[0]) return last[1];
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i - 1] as readonly [number, number];
      const q = pts[i] as readonly [number, number];
      if (z <= q[0]) return q[0] - p[0] < 1e-9 ? q[1] : p[1] + ((q[1] - p[1]) * (z - p[0])) / (q[0] - p[0]);
    }
    return last[1];
  };
}

/** One shared wrap mapping for every wrapped part so the paint lines up where parts (and levels) meet. */
export function bodyWrap(d: CarDims, st: BodyStations): UVMap {
  return { kind: 'wrap', axisY: wrapAxis([...st.cover, ...st.mono.filter((s) => s.z > d.cockpitZ0)]) };
}

/** DRS flap rotation.x when closed / open (rad). */
export const REAR_FLAP_CLOSED = 0.62;
export const REAR_FLAP_OPEN = 0.12;

/** Front wing element half span and the leading z of its main plane. */
export function frontWingSpan(d: CarDims): { fs: number; fwz: number } {
  // 0.05 m in from the full width: endplate (0.02) + outboard footplate (0.03) fill the rest
  return { fs: d.frontWingHalfSpan - 0.05, fwz: d.frontWingZ1 - 0.02 };
}

/** Pivot of the DRS flap (flap geometry is pivot-local, chord towards -Z). */
export function rearFlapPivotOf(d: CarDims): THREE.Vector3 {
  return new THREE.Vector3(0, 0.88, d.rearWingZ1 - 0.2);
}

/**
 * Wheel atlas rows (top to bottom) of the per-compound wheel texture: rubber, compound band, wheel cover, nut, the
 * cooling slots of the cover.
 */
export const WHEEL_KEYS = ['rubber', 'band', 'rim', 'nut', 'slot'] as const;
export const WHEEL_ROWS = 8;
export const WHEEL_UV: Record<string, [number, number]> = Object.fromEntries(
  WHEEL_KEYS.map((k, i) => [k, [0.5, 1 - (i + 0.5) / WHEEL_ROWS] as [number, number]]),
);

const v3 = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);
const CARBON: UVMap = { kind: 'swatch', name: 'carbon' };
const SATIN: UVMap = { kind: 'swatch', name: 'satin' };
const BLACK: UVMap = { kind: 'swatch', name: 'black' };
const LAMP: UVMap = { kind: 'swatch', name: 'lamp' };
const HALO: UVMap = { kind: 'swatch', name: 'halo' };
const FRONT_WING: UVMap = { kind: 'swatch', name: 'frontWing' };
const REAR_WING: UVMap = { kind: 'swatch', name: 'rearWing' };
const REAR_FLAP: UVMap = { kind: 'swatch', name: 'rearFlap' };

const smooth = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** Points of a quadratic Bezier (n + 1 points, both ends included). */
function quadCurve(p0: [number, number], p1: [number, number], p2: [number, number], n: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const a = (1 - t) * (1 - t);
    const b = 2 * (1 - t) * t;
    const c = t * t;
    out.push([a * p0[0] + b * p1[0] + c * p2[0], a * p0[1] + b * p1[1] + c * p2[1]]);
  }
  return out;
}

/** Arc points (centre cz, cy; radius r; angles in rad), n + 1 points. */
function arcPoints(cz: number, cy: number, r: number, a0: number, a1: number, n: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n;
    out.push([cz + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return out;
}

/** Vertical (z, y) plate leaning outwards by `roll` (rad) about its bottom edge; built for the left (+X) side. */
function tiltedPlate(outline: [number, number][], x: number, y: number, roll: number, thickness: number): THREE.BufferGeometry {
  const g = plateZY(outline, 0, thickness);
  g.rotateZ(-roll);
  g.translate(x, y + thickness * Math.sin(roll), 0); // keep the lowest corner at y
  return g;
}

/** Add a part built for the car's left side to the left side, the right side or both. */
function addSides(list: PartList, build: () => THREE.BufferGeometry, map: UVMap, left: boolean, right: boolean): void {
  if (left && right) list.add(build(), map, true);
  else if (left) list.add(build(), map);
  else if (right) {
    const g = build();
    const flat = g.index ? g.toNonIndexed() : g;
    if (flat !== g) g.dispose();
    reflectX(flat);
    list.add(flat, map);
  }
}

/** Centre-line height of the engine cover top at z (linear between its stations, clamped). */
function coverTop(cover: readonly LoftStation[], z: number): number {
  const st = [...cover].sort((a, b) => a.z - b.z);
  if (z <= st[0].z) return st[0].yt;
  for (let i = 1; i < st.length; i++) {
    if (z <= st[i].z) return st[i - 1].yt + ((st[i].yt - st[i - 1].yt) * (z - st[i - 1].z)) / (st[i].z - st[i - 1].z);
  }
  return st[st.length - 1].yt;
}

/** Mouth rake per inlet type: z shift per metre of height above the mouth centre (overbite: upper lip ahead). */
const POD_RAKE: Record<PodInlet, number> = { oval: 0.12, letterbox: 0.2, overbite: 0.55, tall: 0.15 };

/** Sidepod loft (left side) with the mouth raked back from its upper lip as the design's inlet asks. */
export function podLoft(st: BodyStations, design: CarDesign, segments: number): THREE.BufferGeometry {
  const g = loft(st.pod, { segments, capStart: true, capEnd: false });
  const s = st.pod[st.pod.length - 1];
  const rake = POD_RAKE[design.pod.inlet];
  const yc = (s.yb + s.yt) / 2;
  const p = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    if (Math.abs(p.getZ(i) - s.z) < 1e-6) p.setZ(i, s.z + rake * (p.getY(i) - yc));
  }
  // (normals stay those of the unraked loft: the merged loft is non-indexed, recomputing would facet it)
  return g;
}

/** Sidepod inlet: a slanted D-shaped opening (outboard top corner high, inboard low) just inside the raked pod mouth. */
export function addPodInlet(list: PartList, st: BodyStations, design: CarDesign, fine: boolean): void {
  const s = st.pod[st.pod.length - 1];
  const a = s.hw * 0.88;
  const b = ((s.yt - s.yb) / 2) * 0.84;
  const n = fine ? 16 : 8;
  const shape = new THREE.Shape();
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    const cx = Math.sign(Math.cos(t)) * Math.pow(Math.abs(Math.cos(t)), 2 / 3);
    let sy = Math.sign(Math.sin(t)) * Math.pow(Math.abs(Math.sin(t)), 2 / 3);
    if (sy > 0) sy += 0.22 * cx; // mirrored lip
    else sy = sy * 0.9 - 0.1; // flatter, lower edge
    if (i === 0) shape.moveTo(cx * a, sy * b);
    else shape.lineTo(cx * a, sy * b);
  }
  shape.closePath();
  const g = new THREE.ShapeGeometry(shape);
  const rake = Math.atan(POD_RAKE[design.pod.inlet]);
  g.scale(1, 1 / Math.cos(rake), 1).rotateX(rake);
  g.translate(s.xc ?? 0, (s.yb + s.yt) / 2, s.z - 0.012);
  list.add(g, BLACK, true);
}

/** Interpolated loft section at z (stations sorted by z, clamped at the ends). */
function sectionAt(stations: readonly LoftStation[], z: number): LoftStation {
  const st = [...stations].sort((a, b) => a.z - b.z);
  if (z <= st[0].z) return st[0];
  for (let i = 1; i < st.length; i++) {
    const p = st[i - 1];
    const q = st[i];
    if (z <= q.z) {
      const t = (z - p.z) / (q.z - p.z);
      const m = (a: number | undefined, b: number | undefined): number => (a ?? 0) + ((b ?? 0) - (a ?? 0)) * t;
      return { z, xc: m(p.xc, q.xc), hw: m(p.hw, q.hw), yb: m(p.yb, q.yb), yt: m(p.yt, q.yt), n: m(p.n ?? 2.6, q.n ?? 2.6) };
    }
  }
  return st[st.length - 1];
}

/** Height of a loft's upper surface at (x, z). */
function loftTop(stations: readonly LoftStation[], x: number, z: number): number {
  const s = sectionAt(stations, z);
  const n = s.n ?? 2.6;
  const u = Math.min(1, Math.abs(x - (s.xc ?? 0)) / s.hw);
  return (s.yb + s.yt) / 2 + ((s.yt - s.yb) / 2) * Math.pow(Math.max(0, 1 - Math.pow(u, n)), 1 / n);
}

/** Sidepod louvre panel: slats (count), their spacing along z, the first slat z, panel spacing across x. */
const POD_LOUVRES = { slats: 5, pitch: 0.07, z0: -0.38, panelGap: 0.075 } as const;

/**
 * Design details on the body (LOD0, mirrored): louvre panels on each sidepod top, and a serrated cooling spine either
 * side of the engine cover running into the fin.
 */
export function addDesignDetails(list: PartList, st: BodyStations, design: CarDesign): void {
  const L = POD_LOUVRES;
  for (let i = 0; i < design.louvres; i++) {
    for (let k = 0; k < L.slats; k++) {
      const z = L.z0 - k * L.pitch;
      const s = sectionAt(st.pod, z);
      const x = (s.xc ?? 0) + (i - (design.louvres - 1) / 2) * L.panelGap;
      const y = loftTop(st.pod, x, z);
      const slope = Math.atan2(loftTop(st.pod, x, z + 0.02) - loftTop(st.pod, x, z - 0.02), 0.04);
      list.add(new THREE.BoxGeometry(0.058, 0.007, 0.024).rotateX(-slope - 0.25).translate(x, y + 0.002, z), BLACK, true);
    }
  }
  if (design.cover.serrated) {
    for (let k = 0; k < 7; k++) {
      const z = -1.08 - k * 0.075;
      const s = sectionAt(st.cover, z);
      const x = s.hw * 0.5;
      const y = loftTop(st.cover, x, z) - 0.006;
      list.add(plateZY([[z + 0.03, y], [z - 0.025, y + 0.026], [z - 0.035, y]], x - 0.003, 0.006), CARBON, true);
    }
  }
}

/**
 * Floor plate, edge fence and the tall diffuser of the ground-effect floor. `fine` adds the small parts (side walls,
 * strakes, exit cavity, edge wing).
 */
export function addFloor(list: PartList, d: CarDims, fine: boolean): void {
  const fz = d.frontAxleZ;
  const rz = d.rearAxleZ;
  const kx = d.width / 2.0;
  const inset = 0.03;
  const half: [number, number][] = [
    [0.3, fz - 0.5],
    [0.62, fz - 0.8],
    [0.78, 0.6],
    [0.8, -1.2],
    [0.56, rz + 0.3],
    [0.55, rz - 0.25],
  ];
  const outline: [number, number][] = [
    ...half.map(([x, z]) => [x * kx - inset, z] as [number, number]),
    ...[...half].reverse().map(([x, z]) => [-(x * kx - inset), z] as [number, number]),
  ];
  list.add(plateXZ(outline, 0.035, 0.03), SATIN);
  const ex = 0.78 * kx - inset - 0.01;
  // plain low edge fence
  list.add(plateZY([[0.6, 0.035], [0.6, 0.075], [-1.2, 0.085], [-1.2, 0.035]], ex, 0.012), SATIN, true);
  // diffuser ramp, upswept to the tail; when fine: side walls, vertical strakes that stand proud of a recessed dark exit
  // cavity and a lighter trailing-edge slab, so the rear reads as a tunnelled diffuser instead of one black box
  const dz0 = rz + 0.2;
  const dz1 = rz - 0.4;
  const top = 0.29;
  list.add(plateZY([[dz0, 0.035], [dz1, top], [dz1, top + 0.03], [dz0, 0.065]], -0.5 * kx, 1.0 * kx), SATIN);
  if (!fine) return;
  // edge wing: a strip above the fence, kicked up ahead of the rear tyre
  list.add(plateZY([[0.25, 0.096], [-0.8, 0.104], [-1.1, 0.16], [-1.1, 0.153], [-0.8, 0.097], [0.25, 0.089]], ex - 0.045, 0.07), CARBON, true);
  const lip = 0.07;
  list.add(plateZY([[dz0, 0.035], [dz1, top + 0.03], [dz1 - lip, top + 0.03], [dz1 - lip, 0.03]], 0.5 * kx - 0.022, 0.022), SATIN, true);
  for (const x of [0.16, 0.32]) {
    list.add(plateZY([[dz0, 0.035], [dz1, top], [dz1 - lip, top], [dz1 - lip, 0.03]], x * kx - 0.011, 0.022), SATIN, true);
  }
  list.add(new THREE.BoxGeometry(1.0 * kx - 0.04, top - 0.07, 0.01).translate(0, 0.035 + (top - 0.07) / 2, dz1 + 0.05), CARBON);
  list.add(new THREE.BoxGeometry(1.0 * kx - 0.04, 0.012, 0.09).translate(0, 0.035 + (top - 0.07) * 0.55, dz1 - 0.005), SATIN);
  list.add(new THREE.BoxGeometry(1.0 * kx, 0.026, 0.1).translate(0, top + 0.017, dz1 - 0.02), SATIN);
}

/**
 * Tail: crash structure ending in the rain-light unit (white frame, black lens; the red lamp mesh sits on it) and,
 * when fine, a brake-duct fairing (louvres between cheeks) behind each rear wheel.
 */
export function addRearEnd(list: PartList, d: CarDims, fine: boolean): void {
  const rz = d.rearAxleZ;
  const zEnd = d.rainLightZ + 0.008;
  const zFront = rz - 0.33;
  list.add(new THREE.BoxGeometry(0.2, 0.16, zFront - zEnd).translate(0, 0.34, (zFront + zEnd) / 2), SATIN);
  list.add(new THREE.BoxGeometry(0.14, 0.078, 0.016).translate(0, d.rainLightY, d.rainLightZ), BLACK);
  list.add(new THREE.BoxGeometry(0.1, 0.05, 0.02).translate(0, d.rainLightY, d.rainLightZ), LAMP);
  if (!fine) return;
  const x = d.rearHalfTrack - d.rearTyreWidth / 2 - 0.08;
  const zc = rz - 0.23;
  for (const y of [0.2, 0.27, 0.34]) list.add(new THREE.BoxGeometry(0.13, 0.012, 0.14).translate(x, y, zc), CARBON, true);
  for (const dx of [-0.065, 0.065]) list.add(new THREE.BoxGeometry(0.012, 0.2, 0.14).translate(x + dx, 0.27, zc), SATIN, true);
}

/**
 * Suspension (mirrored): aero-faired wishbones, then (when `full`) the design's push / pull rods and track rods, then
 * driveshafts. Outboard ends sit on the brake drum behind each wheel. `radial` = section segments.
 */
export function addSuspension(list: PartList, d: CarDims, design: CarDesign, full: boolean, radial: number): void {
  const fz = d.frontAxleZ;
  const rz = d.rearAxleZ;
  const r = 0.014;
  const arm = (a: THREE.Vector3, b: THREE.Vector3): void => list.add(blade(a, b, 0.055, 0.016, radial), CARBON, true);
  const hx = d.frontHalfTrack - d.frontTyreWidth / 2 - 0.09;
  const links: [THREE.Vector3, THREE.Vector3][] = [
    [v3(0.12, 0.38, fz + 0.25), v3(hx, 0.48, fz + 0.02)],
    [v3(0.18, 0.47, fz - 0.3), v3(hx, 0.48, fz - 0.02)],
    [v3(0.12, 0.22, fz + 0.3), v3(hx, 0.2, fz + 0.02)],
    [v3(0.19, 0.22, fz - 0.34), v3(hx, 0.2, fz - 0.02)],
  ];
  for (const [a, b] of links) arm(a, b);
  if (full) {
    // push (low at the wheel) or pull rod (high at the wheel), and the track rod
    const [out, inb] = design.suspension.front === 'push' ? [0.22, 0.47] : [0.46, 0.24];
    list.add(rod(v3(hx - 0.01, out, fz), v3(0.18, inb, fz - 0.08), r, radial), CARBON, true);
    arm(v3(0.15, 0.32, fz + 0.12), v3(hx, 0.34, fz + 0.12));
  }
  const rx = d.rearHalfTrack - d.rearTyreWidth / 2 - 0.09;
  const rear: [THREE.Vector3, THREE.Vector3][] = [
    [v3(0.14, 0.48, rz + 0.25), v3(rx, 0.5, rz + 0.02)],
    [v3(0.14, 0.46, rz - 0.25), v3(rx, 0.5, rz - 0.02)],
    [v3(0.14, 0.2, rz + 0.3), v3(rx, 0.18, rz)],
    [v3(0.14, 0.2, rz - 0.25), v3(rx, 0.18, rz)],
  ];
  for (const [a, b] of rear) arm(a, b);
  if (full) {
    const [out, inb] = design.suspension.rear === 'push' ? [0.2, 0.47] : [0.48, 0.24];
    list.add(rod(v3(rx - 0.01, out, rz), v3(0.14, inb, rz + 0.1), r, radial), CARBON, true);
  }
  list.add(rod(v3(0.1, d.rearWheelRadius, rz), v3(rx, d.rearWheelRadius, rz), 0.024, radial), { kind: 'swatch', name: 'metal' }, true);
}

/**
 * Fairing on the upright of the left front wheel (LOD0) with its two winglets over the tyre's inner shoulder, about the
 * wheel centre: it turns with the steering and does not spin.
 */
export function addWheelFairing(list: PartList, d: CarDims): void {
  const R = d.frontWheelRadius;
  const inner = -d.frontTyreWidth / 2;
  list.add(plateZY([[0.2, 0.2 - R], [0.05, 0.5 - R], [0.04, 0.745 - R], [-0.06, 0.745 - R], [-0.16, 0.5 - R], [-0.22, 0.2 - R]], inner - 0.03, 0.014), CARBON);
  const arch = (from: number, to: number, r: number, n: number): [number, number][] => [...arcPoints(0, 0, R + r + 0.01, from, to, n), ...arcPoints(0, 0, R + r, to, from, n)];
  list.add(plateZY(arch(0.95, 2.5, 0.02, 8), inner - 0.016, 0.12), CARBON);
  list.add(plateZY(arch(2.56, 3.05, 0.016, 3), inner - 0.016, 0.07), CARBON);
}

/** Fences standing on the front edge of the floor (LOD0). */
export function addFloorFences(list: PartList): void {
  for (const [x, lead] of [[0.33, 1.2], [0.46, 1.12], [0.59, 1.0]]) {
    list.add(plateZY([[lead, 0.05], [lead - 0.03, 0.21], [lead - 0.14, 0.2], [0.62, 0.09], [0.62, 0.05]], x, 0.008), CARBON, true);
  }
}

/** Halo hoop + centre pillar tubes. */
export function addHalo(list: PartList, hoopSegments: number, pillarSegments: number, radial: number): void {
  const hoop = new THREE.CatmullRomCurve3([
    v3(0.3, 0.66, -0.3),
    v3(0.31, 0.82, -0.24),
    v3(0.29, 0.885, -0.02),
    v3(0.2, 0.9, 0.24),
    v3(0, 0.905, 0.38),
    v3(-0.2, 0.9, 0.24),
    v3(-0.29, 0.885, -0.02),
    v3(-0.31, 0.82, -0.24),
    v3(-0.3, 0.66, -0.3),
  ]);
  list.add(new THREE.TubeGeometry(hoop, hoopSegments, 0.028, radial, false), HALO);
  const pillar = new THREE.CatmullRomCurve3([v3(0, 0.905, 0.38), v3(0, 0.865, 0.5), v3(0, 0.77, 0.58), v3(0, 0.68, 0.63)]);
  list.add(new THREE.TubeGeometry(pillar, pillarSegments, 0.03, radial, false), HALO);
}

/** Shark fin (livery panel) of the design's height: rises out of the airbox and runs along the cover to the tail. */
export function addFin(list: PartList, d: CarDims, st: BodyStations, design: CarDesign): void {
  const z0 = d.finZ0;
  const z1 = d.finZ1;
  const rz = d.rearAxleZ;
  const bottom = (z: number): number => coverTop(st.cover, z) - 0.03;
  // top edge: falls towards the tail, its height above the cover scaled by the design
  const ridge = [[z1, 0.94], [-1.3, 0.91], [-1.75, 0.87], [z0 + 0.06, 0.81]].map(([z, y]): [number, number] => [z, bottom(z) + Math.max(0.05, (y - bottom(z)) * design.cover.fin)]);
  const top = (z: number): number => {
    const i = Math.max(1, ridge.findIndex(([at]) => at <= z));
    const [p, q] = [ridge[i - 1], ridge[i]];
    return p[1] + ((q[1] - p[1]) * (z - p[0])) / (q[0] - p[0]);
  };
  list.add(
    plateZY(
      [
        ...ridge,
        [z0, bottom(z0) + 0.02],
        [rz - 0.05, bottom(rz - 0.05)],
        [-1.45, bottom(-1.45)],
        [-1.0, bottom(-1.0)],
        [z1, bottom(z1)],
      ],
      -0.006,
      0.012,
    ),
    { kind: 'fin', span: (z) => [bottom(z), top(z)] },
  );
}

/** Rear-wing endplate outline (z, y): rounded at the top, where the flap tips roll into it, and drawn in below the beam wing. */
function rearEndplate(d: CarDims, fine: boolean): [number, number][] {
  const z1 = d.rearWingZ1;
  const z0 = d.rearWingZ0;
  const bottom = 0.4;
  const top = 0.95;
  const na = fine ? 4 : 2;
  return [
    [z1 - 0.06, bottom],
    [z1, 0.6],
    ...arcPoints(z1 - 0.12, top - 0.12, 0.12, 0, Math.PI / 2, na),
    [z0, top],
    ...quadCurve([z0, 0.72], [z0 + 0.05, bottom], [z1 - 0.26, bottom], fine ? 4 : 2),
  ];
}

/** Half width (m) taken by the rolled tip at each end of the rear flap. */
const REAR_TIP = 0.06;

/** Rolled wing tip (left side): the flap's section turning down into the endplate, seen from both sides. */
function rearTip(d: CarDims): THREE.BufferGeometry {
  const p = rearFlapPivotOf(d);
  const x0 = d.rearWingHalfSpan - REAR_TIP;
  const base = 0.86;
  const pos: number[] = [];
  const point = (i: number, j: number): [number, number, number] => {
    const t = i / 3;
    const a = (j / 5) * (Math.PI / 2);
    const lead = p.y + 0.125 * t;
    return [x0 + (REAR_TIP + 0.012) * Math.sin(a), base + (lead - base) * Math.cos(a), p.z - 0.175 * t];
  };
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 5; j++) {
      const [a, b, c, e] = [point(i, j), point(i, j + 1), point(i + 1, j + 1), point(i + 1, j)];
      pos.push(...a, ...b, ...c, ...a, ...c, ...e, ...a, ...c, ...b, ...a, ...e, ...c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

/** Rear endplate louvres (LOD0): count, spacing (m), slat chord (m), drop towards the trailing edge (rad). */
const REAR_LOUVRES = { count: 4, pitch: 0.034, chord: 0.15, drop: 0.12 } as const;

/** Rear wing pylons: two swan necks (mandatory double mounts) at ±x, plate thickness. */
const REAR_PYLON = { x: 0.055, thickness: 0.016 } as const;

/**
 * Rear wing: rounded endplates, mainplane, beam wing, twin swan-neck pylons; LOD0 adds the rolled flap tips, louvre slats
 * on the endplates, a trailing-edge strip and, on 'swage' designs, the steep upwash crease on the outer face of each
 * endplate. The DRS flap is the separate rear-flap part.
 */
export function addRearWing(list: PartList, d: CarDims, design: CarDesign, foil: number, fine: boolean): void {
  const rs = d.rearWingHalfSpan;
  const z1 = d.rearWingZ1;
  const z0 = d.rearWingZ0;
  list.add(plateZY(rearEndplate(d, fine), rs, 0.02), REAR_WING, true);
  list.add(airfoil(-rs, rs, 0.76, z1 - 0.02, 0.3, 0.1, 0.22, 0.06, foil), CARBON);
  // beam wing: two elements between the feet of the endplates (LOD1: one)
  list.add(airfoil(-rs, rs, 0.415, z1 - 0.07, 0.17, 0.09, 0.3, 0.06, foil), CARBON);
  if (fine) {
    list.add(airfoil(-rs, rs, 0.475, z1 - 0.2, 0.11, 0.09, 0.55, 0.05, foil), CARBON);
    list.add(rearTip(d), REAR_WING, true);
  }
  // swan-neck pylons: lean forward from the crash structure, then curve back over the mainplane
  const n = fine ? 5 : 2;
  const spine = quadCurve([z1 + 0.04, 0.38], [z1 + 0.04, 0.78], [z1 - 0.14, 0.79], n);
  const pylon: [number, number][] = [
    ...spine.map(([z, y]) => [z + 0.02, y] as [number, number]),
    ...[...spine].reverse().map(([z, y]) => [z - 0.025, y - 0.012] as [number, number]),
  ];
  // (LOD1: one centre pylon stands in for the pair)
  if (fine) list.add(plateZY(pylon, REAR_PYLON.x - REAR_PYLON.thickness / 2, REAR_PYLON.thickness), CARBON, true);
  else list.add(plateZY(pylon, -0.01, 0.02), CARBON);
  if (fine) {
    const L = REAR_LOUVRES;
    const x = rs + 0.02 + 0.003;
    for (let i = 0; i < L.count; i++) {
      const y = 0.88 - i * L.pitch;
      list.add(new THREE.BoxGeometry(0.006, 0.008, L.chord).rotateX(-L.drop).translate(x, y, z1 - 0.05 - L.chord / 2), CARBON, true);
    }
    list.add(new THREE.BoxGeometry(0.008, 0.2, 0.012).translate(rs + 0.02 + 0.004, 0.83, z0 + 0.012), CARBON, true);
    if (design.rearEndplate === 'swage') {
      // crease rising steeply towards the trailing edge, from the foot of the plate to under the louvres
      const [za, ya, zb, yb] = [z1 - 0.08, 0.5, z0 + 0.1, 0.74];
      const len = Math.hypot(zb - za, yb - ya);
      list.add(
        new THREE.BoxGeometry(0.008, 0.014, len).rotateX(Math.atan2(yb - ya, za - zb)).translate(x + 0.001, (ya + yb) / 2, (za + zb) / 2),
        CARBON,
        true,
      );
    }
  }
}

/**
 * DRS flap with the actuator pod on its centre; pivot-local. `closedInPlace` (LOD1): the whole span without the rolled
 * tips, rotated closed and moved to its pivot.
 */
export function addRearFlap(list: PartList, d: CarDims, foil: number, closedInPlace: boolean): void {
  const half = d.rearWingHalfSpan - (closedInPlace ? 0.005 : REAR_TIP);
  const flap = airfoil(-half, half, 0, 0, 0.215, 0.08, 0, 0.06, foil);
  if (closedInPlace) {
    const p = rearFlapPivotOf(d);
    list.add(flap.rotateX(REAR_FLAP_CLOSED).translate(p.x, p.y, p.z), REAR_FLAP);
    return;
  }
  list.add(flap, REAR_FLAP);
  // actuator pod: a slim bullet fairing ahead of the leading edge
  list.add(new THREE.CapsuleGeometry(0.018, 0.09, 3, 8).rotateX(Math.PI / 2).translate(0, -0.03, 0.05), CARBON);
}

/** Wing element in `steps` pieces along the span, whose height and pitch rise towards the endplates. */
function curvedElement(list: PartList, x0: number, x1: number, steps: number, y: number, zLead: number, chord: number, pitch: number, map: UVMap, foil: number): void {
  const g = airfoil(x0, x1, 0, 0, chord, 0.1, pitch, 0.04, foil, steps);
  const p = g.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const e = smooth((Math.abs(p.getX(i)) - 0.35) / 0.55);
    p.setY(i, p.getY(i) + y + (0.03 - 0.1 * p.getZ(i)) * e);
  }
  g.computeVertexNormals();
  list.add(g.translate(0, 0, zLead), map);
}

/**
 * Front endplate detail (LOD0): outboard dive plane (chord, span out of the plate — no wider than the footplate, so
 * within the car width —, height, pitch) and an inboard fence; 'winglet' endplates carry two stacked, longer planes.
 */
const FRONT_DIVE_PLANE = { chord: 0.16, span: 0.03, y: 0.205, pitch: 0.2 } as const;
const FRONT_WINGLETS = [
  { chord: 0.22, span: 0.03, y: 0.19, pitch: 0.24 },
  { chord: 0.15, span: 0.03, y: 0.25, pitch: 0.34 },
] as const;

/**
 * One front endplate built for the left (+X) side at x: plate, footplate and, per style, the outboard curl ('diveplane'
 * / 'winglet' / 'plain') or a squared plate with a ridged footplate and twin vanes ('squared'); LOD0 adds the planes on
 * the outside ('plain': none) and a low fence on the inside.
 */
function frontEndplateParts(d: CarDims, fs: number, style: FrontEndplate, fine: boolean): [() => THREE.BufferGeometry, UVMap][] {
  const z1 = d.frontWingZ1;
  const z0 = d.frontWingZ0;
  const squared = style === 'squared';
  const plate: [number, number][] = squared
    ? [[z1, 0.03], [z1, 0.24], [z1 - 0.05, 0.3], [z0, 0.3], [z0, 0.03]]
    : [[z1, 0.03], [z1, 0.17], [z1 - 0.1, 0.27], [z1 - 0.3, 0.3], [z0 + 0.12, 0.3], [z0, 0.22], [z0, 0.03]];
  const parts: [() => THREE.BufferGeometry, UVMap][] = [
    [() => plateZY(plate, fs, 0.02), FRONT_WING],
    [() => new THREE.BoxGeometry(0.05, 0.012, z1 - z0 - 0.04).translate(fs + 0.025, 0.036, (z1 + z0) / 2), CARBON],
  ];
  if (!fine) return parts;
  if (squared) {
    // ridgeline along the footplate and two small vanes standing on it
    parts.push([() => new THREE.BoxGeometry(0.008, 0.016, z1 - z0 - 0.1).translate(fs + 0.03, 0.05, (z1 + z0) / 2), CARBON]);
    for (const z of [z1 - 0.12, z1 - 0.26]) {
      parts.push([() => plateZY([[z, 0.042], [z - 0.02, 0.1], [z - 0.1, 0.1], [z - 0.11, 0.042]], fs + 0.036, 0.006), CARBON]);
    }
  } else {
    // upper edge curls outboard
    parts.push([() => tiltedPlate([[z1 - 0.16, 0], [z1 - 0.3, 0.06], [z0 + 0.12, 0.06], [z0 + 0.04, 0]], fs + 0.005, 0.292, 0.7, 0.008), FRONT_WING]);
    const planes = style === 'winglet' ? FRONT_WINGLETS : style === 'plain' ? [] : [FRONT_DIVE_PLANE];
    for (const dp of planes) {
      parts.push([() => new THREE.BoxGeometry(dp.span, 0.006, dp.chord).rotateX(dp.pitch).translate(fs + 0.02 + dp.span / 2, dp.y, z1 - 0.06 - dp.chord / 2), CARBON]);
    }
  }
  parts.push([() => plateZY([[z0 + 0.28, 0.04], [z0 + 0.26, 0.15], [z0 + 0.06, 0.13], [z0 + 0.04, 0.04]], fs - 0.01, 0.01), CARBON]);
  return parts;
}

/** The elements behind the mainplane: height, distance behind its leading edge, chord, pitch, inner end of the span. */
const FRONT_FLAPS: { y: number; dz: number; chord: number; pitch: number; x: number; map: UVMap }[] = [
  { y: 0.116, dz: 0.2, chord: 0.17, pitch: 0.28, x: 0, map: CARBON },
  { y: 0.166, dz: 0.325, chord: 0.15, pitch: 0.42, x: 0.07, map: FRONT_WING },
  { y: 0.225, dz: 0.435, chord: 0.135, pitch: 0.55, x: 0.09, map: FRONT_WING },
];

/**
 * Front wing: four elements whose upper ones run into the nose, the nose pylons and the design's endplates with
 * footplates; damaged = the +X half missing. Without `fine` (LOD1) the lower two elements are one and all of them are straight.
 */
export function addFrontWing(list: PartList, d: CarDims, design: CarDesign, damaged: boolean, foil: number, fine = true): void {
  const { fs, fwz } = frontWingSpan(d);
  curvedElement(list, -fs, damaged ? 0.3 : fs, fine ? 8 : 2, 0.075, fwz, fine ? 0.26 : 0.37, fine ? 0.08 : 0.15, CARBON, foil);
  for (const [k, el] of FRONT_FLAPS.entries()) {
    if (!fine && k === 0) continue;
    const spans: [number, number][] = el.x ? [[-fs, -el.x], [el.x, fs]] : [[-fs, fs]];
    for (const [x0, x1] of spans) {
      if (damaged && x0 > 0 && k > 1) continue;
      curvedElement(list, x0, damaged ? Math.min(x1, 0.36) : x1, fine ? (el.x ? 4 : 8) : 1, el.y, fwz - el.dz, el.chord, el.pitch, el.map, foil);
    }
  }
  // nose pylons: from the nose down to the mainplane, or (short nose) onto the second element
  const tip = d.noseTipZ;
  const top = 0.19 + design.nose.lift;
  const px = 0.05 * Math.min(1, design.nose.width);
  if (design.nose.tip === 'middle') {
    // (LOD1: the nose simply rests on the element)
    if (fine) list.add(plateZY([[tip + 0.01, top], [tip + 0.01, 0.13], [tip - 0.12, 0.17], [tip - 0.18, top]], px, 0.02), CARBON, true);
  } else {
    list.add(plateZY([[tip + 0.01, top], [tip - 0.02, 0.08], [tip - 0.16, 0.1], [tip - 0.26, top]], px, 0.02), CARBON, true);
  }
  for (const [build, map] of frontEndplateParts(d, fs, design.frontEndplate, fine)) addSides(list, build, map, !damaged, true);
}
