import type { BufferGeometry } from 'three';

// Metres, seconds, radians. +Y up, +Z forward, -X driver right. Positive yaw turns left.
export const DT = 1 / 120;
export const WHEEL_RADIUS = 0.36;
export const CORNERS = [
  { x: 0.79, z: 1.70 }, { x: -0.79, z: 1.70 },
  { x: 0.79, z: -1.70 }, { x: -0.79, z: -1.70 },
] as const;
export type Four<T> = [T, T, T, T]; // FL, FR, RL, RR
export interface Surface {
  height: number;
  water: number; // metres
  kind: 'asphalt' | 'kerb' | 'grass';
}
export const WATER = { asphalt: .0016, kerb: .0008, grass: .002 };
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
  finish?: 'paint' | 'asphalt' | 'grass' | 'kerb' | 'lamp' | 'rubber' | 'brake' | 'rainLight' | 'glass'
    | 'line' | 'start' | 'podLeft' | 'podRight' | 'centre' | 'headlight' | 'compound' | 'flap' | 'frontWing' | 'rearWing' | 'terrain' | 'leaves' | 'facade' | 'barrier' | 'meshFence' | 'crew' | 'spectator';
  startLight?: number; // 1..5, left to right from the grid
  group?: 'body' | 'wheel' | 'hub'; // wheel rotates, hub only steers/compresses
  corner?: 0 | 1 | 2 | 3;
}
