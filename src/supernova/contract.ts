import type { BufferGeometry } from 'three';

// Metres, seconds, radians. +Y up, +Z forward, -X driver right. Positive yaw turns left.
export const DT = 1 / 120;
export const WHEEL_RADIUS = 0.36;
// Wheel hubs of a 2.0 m wide car on a 3.6 m wheelbase.
export const CORNERS = [
  { x: 0.8475, z: 1.80 }, { x: -0.8475, z: 1.80 },
  { x: 0.7975, z: -1.80 }, { x: -0.7975, z: -1.80 },
] as const;
/**
 * The tyres of the 2023 rules: 305 and 405 mm of tread between walls that stand 360 and 455 mm apart (10.8: 345 to 375, 440 to
 * 470). `outer` and `inner`: from the hub's x to each face (m), the outer one 1.000 m from the middle of the car. `camber`: the top leans in (rad).
 */
export const TYRES = {
  front: { outer: 0.1525, inner: 0.2075, tread: 0.305, camber: 3 * Math.PI / 180 },
  rear: { outer: 0.2025, inner: 0.2525, tread: 0.405, camber: 1.75 * Math.PI / 180 },
} as const;
/** Trailing edge of the DRS flap (y, z): render/wgsl/mesh.wgsl turns the flap about it. */
export const FLAP_HINGE = [0.962, -2.352] as const;
/** Steering wheel hub, the column's tilt and how far the rim turns per road-wheel angle, as in mesh.wgsl. */
export const STEERING = { y: 0.625, z: 0.61, tilt: 0.3, ratio: 9 } as const;
export type Four<T> = [T, T, T, T]; // FL, FR, RL, RR
export interface Surface {
  height: number;
  water: number; // metres
  kind: 'asphalt' | 'kerb' | 'grass';
}
export const WATER = { asphalt: .0024, kerb: .0008, grass: .0025 }; // depth of a fully wet surface (m)
export type SampleSurface = (x: number, z: number) => Surface;
export interface Controls { throttle: number; brake: number; steer: number } // steer +1 right
export interface Wheel {
  compression: number; // displacement from static ride, + upwards (m)
  load: number; // normal force (N), zero when airborne
  spin: number; // accumulated forward angle (rad)
  omega: number; // rad/s
  slip: number; // signed longitudinal ratio
  water: number;
  height: number;
  spray: number; // normalised emission 0..1
  rate?: number; // speed of the hub upwards (m/s), against the road under the car; absent: at rest there
  taken?: number; // load beside weight and downforce its tyre has taken up (N): grip follows it with a delay; absent: all of it
  bendX?: number; // how far the road holds the tread ahead of its rim, along the wheel, and to its right (m); absent: as far as its slip bends it
  bendY?: number;
}
export interface Vehicle {
  x: number; y: number; z: number; // model origin at road level at rest
  yaw: number; pitch: number; roll: number; // positive nose up, right side down
  speed: number; // forward m/s
  lateral: number; // right m/s
  yawRate: number;
  steerAngle: number; // front wheels, positive right
  wheels: Four<Wheel>;
}

// Geometry in group-local coordinates. Colour is sRGB 0xRRGGBB. Normals required.
export interface Part {
  name: string;
  assembly?: string; // static assembly, vertices in circuit coordinates until export
  geometry: BufferGeometry;
  color: number;
  roughness: number;
  metalness?: number;
  finish?: 'paint' | 'asphalt' | 'gravelBed' | 'grass' | 'kerb' | 'lamp' | 'rubber' | 'brake' | 'rainLight' | 'glass'
    | 'line' | 'start' | 'podLeft' | 'podRight' | 'centre' | 'headlight' | 'compound' | 'flap' | 'frontWing' | 'rearWing' | 'terrain' | 'barrier' | 'meshFence' | 'crew' | 'steering' | 'sand'
    | 'carbon' | 'visor' | 'roadPaint' | 'tyreWall' | 'guardRail' | 'panel' | 'cloth' | 'display' | 'hoarding' | 'belt' | 'indoor';
  startLight?: number; // 1..5, left to right from the grid
  group?: 'body' | 'wheel' | 'hub'; // wheel rotates, hub only steers/compresses
  corner?: 0 | 1 | 2 | 3;
  piece?: number; // what of the car it breaks off with, see car/pieces.ts
  painted?: (x: number, y: number, z: number) => number; // of a wing: metres inside its painted field, below zero on the bare carbon round it
}
