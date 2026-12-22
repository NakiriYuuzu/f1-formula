import { Color, Matrix4, Plane, Vector3, WebGPUCoordinateSystem, type PerspectiveCamera } from 'three';
import { COMPOUND_INFO } from '../core/defaults';
import { smoothstep } from '../core/math';
import type { BuiltTrack, CarRenderState, RacingLineMode, SafetyCarRenderState } from '../core/types';
import { SC_AXLE_Z, SC_WHEEL_RADIUS, SC_WHEEL_X } from '../render/car/safetyCarGeometry';
import { lightBarPhase } from '../render/car/safetyCarMath';
import { CREW_SERVICE, serviceClock } from '../render/track/pitCrewMath';
import { projectToTrack } from '../track/project';
import { FILM_GRID } from '../data/filmGrid';
import type { axleGeometry } from '../physics/spec';
import { CORNERS, WATER, WHEEL_RADIUS, type Vehicle, type Wheel } from './contract';
import { JOINTS } from './mesh';
import earth from './circuit/earth.json';

export const FLEET = FILM_GRID.teams.length * 2;
export const RACE_CAPACITY = 24 + 2; // grid, ghost, safety car
export const SAFETY_CAR = -2;
type Contact = Pick<Wheel, 'compression' | 'load' | 'spin' | 'slip' | 'spray' | 'water'>;
export type DrawCar = Vehicle | (CarRenderState & { wheels?: readonly Contact[] })
  | (SafetyCarRenderState & { carId: typeof SAFETY_CAR; pitch: number; roll: 0; steerAngle: 0 });
export interface RaceView {
  axles?: ReturnType<typeof axleGeometry>;
  target: CarRenderState;
  camera: PerspectiveCamera;
  rect: { x: number; y: number; w: number; h: number };
  first: boolean;
  last: boolean;
  seek: boolean;
  line: RacingLineMode;
  lit: number;
  rain: number;
  wet: number;
  night: number;
  time: number;
  dt: number;
}
export const POSE_FLOATS = 20;
export const LIGHTS = 8;
export type Camera = 'chase' | 'onboard' | 'quarter' | 'front' | 'side' | 'aerial';
export interface View {
  camera: Camera;
  team: number;
  night: boolean;
  wet: boolean;
  time: number;
  dt: number;
}
// Left, forward, height, look ahead (m), vertical field of view (degrees).
const cameraRig = {
  chase: [0, -7.15, 1.95, 4.8, 51],
  onboard: [0, -0.7, 1.24, 22, 68],
  quarter: [3.35, -5.9, 1.12, 0.4, 40],
  front: [2.62, 22, 7.85, .28, 7.95],
  side: [6.1, 0.4, 0.82, 0.05, 36],
  aerial: [86, -145, 245, 62, 58],
};
const up = new Vector3(0, 1, 0);
const hiddenWheel = new Vector3(0, 0, 0);

export class SceneData {
  readonly satelliteId?: string;
  readonly frame = new Float32Array(80 + LIGHTS * 4);
  readonly ground = new Plane(new Vector3(0, 1, 0), 0);
  readonly poses: Float32Array<ArrayBuffer>;
  private readonly compound = new Color();
  private readonly transform = new Matrix4();
  private readonly rotation = new Matrix4();
  private readonly nearest = new Float32Array(LIGHTS);

  constructor(private readonly lamps: Float32Array, private readonly layout?: BuiltTrack, capacity = FLEET) {
    this.poses = new Float32Array((1 + capacity * JOINTS) * POSE_FLOATS);
    this.transform.toArray(this.poses, 0);
    if (layout && Object.hasOwn(earth, layout.def.id)) {
      this.satelliteId = layout.def.id;
      const map = earth[layout.def.id as keyof typeof earth];
      // Season layouts scale the surveyed coordinates to the scheduled lap length.
      this.frame.set([map.x, map.z, 1 / map.span, map.length / layout.length], this.frame.length - 4);
    }
  }

  update(cars: readonly DrawCar[], view: View | RaceView, width: number, height: number): void {
    const { frame, poses, transform, rotation } = this;
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i];
      const start = (1 + i * JOINTS) * POSE_FLOATS;
      transform.makeRotationY(car.yaw).multiply(rotation.makeRotationX(-car.pitch)).multiply(rotation.makeRotationZ(car.roll));
      const state = 'damage' in car ? car : undefined;
      const safety = 'lightsOn' in car;
      const axles = state && 'target' in view ? view.axles : undefined;
      const body = car.y + ('heave' in car ? car.heave ?? 0 : 0);
      transform.setPosition(car.x, body, car.z);
      if (axles) {
        // The editable chassis is centred between the axles. Only stretch the chassis, never the rotating tyres.
        const offset = (axles.cgToFront - axles.cgToRear) / 2;
        transform.multiply(rotation.makeScale(axles.width / 2, 1, axles.wheelbase / (CORNERS[0].z - CORNERS[2].z)).setPosition(0, 0, offset));
      }
      transform.toArray(poses, start);
      const job = state?.pitWork;
      const front = job?.kind === 'frontWing' ? job.progress : job && job.kind !== 'penalty' ? 1 : 0;
      const rear = job?.kind === 'rearWing' ? job.progress : job && job.kind !== 'penalty' && job.kind !== 'frontWing' ? 1 : 0;
      poses[start + 16] = (state?.damage.frontWing ?? 0) * (1 - smoothstep(.3, .65, front));
      poses[start + 17] = (state?.damage.rearWing ?? 0) * (1 - smoothstep(.3, .65, rear));
      poses[start + 7 * POSE_FLOATS + 16] = Math.sin(Math.PI * front) ** 2;
      poses[start + 7 * POSE_FLOATS + 17] = Math.sin(Math.PI * rear) ** 2;
      poses[start + 18] = Number(state?.drsOpen ?? false);
      poses[start + 19] = car.speed;
      // Upright matrices use only the first 16 floats; their spare vec4s carry per-car shader inputs.
      const lights = start + 5 * POSE_FLOATS + 16;
      poses[lights] = state ? Number(state.rainLight || state.limiter) : +view.wet;
      poses[lights + 1] = Number(state?.ghost ?? false);
      poses[lights + 2] = safety ? 1 + (lightBarPhase(view.time, car.lightsOn) ?? -1) : 0;
      poses[lights + 3] = state?.brake ?? 0;
      const service = serviceClock(state?.pitService ?? 0);
      const wheelsOff = service >= CREW_SERVICE.tyreOff && service < CREW_SERVICE.tyreOn;
      if (state) {
        const compound = service >= CREW_SERVICE.tyreOn && state.pitWork ? state.pitWork.compound : state.compound;
        this.compound.set(COMPOUND_INFO[compound].color).toArray(poses, lights + POSE_FLOATS);
      }
      const sin = Math.sin(car.yaw), cos = Math.cos(car.yaw);
      for (let w = 0; w < 4; w++) {
        const wheel = safety ? undefined : car.wheels?.[w];
        const x = safety ? (w % 2 ? -SC_WHEEL_X : SC_WHEEL_X) : CORNERS[w].x * (axles ? axles.width / 2 : 1);
        const z = safety ? (w < 2 ? SC_AXLE_Z : -SC_AXLE_Z) : axles ? (w < 2 ? axles.cgToFront : -axles.cgToRear) : CORNERS[w].z;
        const offset = start + (1 + w) * POSE_FLOATS;
        const hub = offset + 4 * POSE_FLOATS;
        const ride = wheel ? car.pitch * z + car.roll * x + wheel.compression : (state?.groundPitch ?? car.pitch) * z;
        const y = body + ride + (safety ? SC_WHEEL_RADIUS : WHEEL_RADIUS);
        transform.makeRotationY(car.yaw - (w < 2 ? car.steerAngle : 0));
        if (state?.damage.suspension && w === (state.damage.corner ?? 0)) {
          const aligned = job?.kind === 'suspension' ? job.progress : job && (job.kind === 'tyres' || job.kind === 'fuel') ? 1 : 0;
          const bend = state.damage.suspension - Math.max(0, state.damage.suspension - .25) * aligned;
          transform.multiply(rotation.makeRotationZ(Math.sign(x) * bend * .48));
        }
        transform.setPosition(car.x + x * cos + z * sin, y, car.z + z * cos - x * sin);
        transform.toArray(poses, hub);
        const spin = wheel?.spin ?? ('wheelSpin' in car ? car.wheelSpin : 0);
        if (wheelsOff) transform.scale(hiddenWheel);
        transform.multiply(rotation.makeRotationX(spin)).toArray(poses, offset);
        const dry = state?.ghost || state?.visible === false;
        poses[offset + 16] = dry ? 0 : wheel?.spray ?? +view.wet * Math.min(1, Math.abs(car.speed) / 48);
        poses[offset + 17] = wheel?.water ?? +view.wet * WATER.asphalt;
        poses[offset + 18] = wheel?.slip ?? state?.slip ?? 0;
        poses[offset + 19] = wheel?.load ?? 1;
      }
    }
    const car = 'target' in view ? view.target : cars[0];
    frame.set([car.x, car.y + .84, car.z, 0], frame.length - 8);
    const forward = new Vector3(Math.sin(car.yaw), 0, Math.cos(car.yaw));
    const aim = new Vector3(car.x, car.y, car.z);
    const clip = new Matrix4();
    const eye = aim.clone();
    const t = this.layout;
    if (t) {
      const { index: k, height } = projectToTrack(t, car.x, car.z, undefined, car.y);
      const slope = (t.py[(k + 1) % t.count] - t.py[(k + t.count - 1) % t.count]) / (2 * t.spacing);
      this.ground.setComponents(-slope * t.tx[k], 1, -slope * t.tz[k],
        slope * (car.x * t.tx[k] + car.z * t.tz[k]) - height).normalize();
    }
    if ('target' in view) {
      eye.copy(view.camera.position);
      clip.copy(view.camera.projectionMatrix);
    } else {
      const [offset, distance, eyeHeight, focus, angle] = cameraRig[view.camera];
      eye.addScaledVector(forward, distance).addScaledVector(new Vector3(forward.z, 0, -forward.x), offset);
      aim.addScaledVector(forward, focus);
      if (t && view.camera !== 'aerial') {
        const { x, y, z } = this.ground.normal;
        eye.y -= (x * (eye.x - car.x) + z * (eye.z - car.z)) / y;
        aim.y -= (x * (aim.x - car.x) + z * (aim.z - car.z)) / y;
      }
      eye.y += eyeHeight;
      aim.y += view.camera === 'onboard' ? .52 + (t ? 0 : car.pitch * 15) : .46;
      const fov = view.camera === 'front' ? Math.max(angle, 7.1 * height / width) : angle + Math.min(5, Math.abs(car.speed) * 0.065);
      const near = .08;
      const h = near * Math.tan(fov * Math.PI / 360), w = h * width / height;
      clip.makePerspective(-w, w, h, -h, near, 1550, WebGPUCoordinateSystem);
    }
    // Keep the normal projection for CPU culling and unprojection. Reverse depth only for rasterisation.
    const depthOffset = -clip.elements[14], depthScale = 1 + clip.elements[10];
    clip.multiply('target' in view ? view.camera.matrixWorldInverse : transform.lookAt(eye, aim, up).setPosition(eye).invert());
    clip.toArray(frame, 0);
    clip.invert().toArray(frame, 32);
    const sun = view.night ? new Vector3(-0.45, 0.8, 0.21) : new Vector3(-0.7, 0.48, 0.58);
    sun.normalize();
    const center = aim.clone().addScaledVector(forward, 28);
    const aerial = view.camera === 'aerial';
    const radius = aerial ? 490 : 68;
    const source = center.clone().addScaledVector(sun, aerial ? 850 : 160);
    const shadow = new Matrix4().makeOrthographic(-radius, radius, radius, -radius, 1, aerial ? 1700 : 330, WebGPUCoordinateSystem);
    shadow.multiply(transform.lookAt(source, center, up).setPosition(source).invert());
    // Lock world-space shadows to whole texels as the 2048px light map follows the car.
    for (const i of [12, 13]) shadow.elements[i] = Math.round(shadow.elements[i] * 1024) / 1024;
    shadow.toArray(frame, 16);
    frame.set([eye.x, eye.y, eye.z, view.time, sun.x, sun.y, sun.z, +view.night,
      width, height, +view.wet, view.dt, cars.length, depthOffset, depthScale, car.speed], 48);
    frame.fill(0, 64, 72 + LIGHTS * 4);
    this.ground.normal.toArray(frame, 64 + LIGHTS * 4);
    frame[67 + LIGHTS * 4] = this.ground.constant;
    if ('target' in view) frame.set([view.rect.x, view.rect.y, view.lit, view.rain], 68 + LIGHTS * 4);
    if (!view.night) return;
    this.nearest.fill(Infinity);
    let cutoff = 125 ** 2;
    for (let j = 0; j < this.lamps.length; j += 3) {
      const d = (this.lamps[j] - eye.x) ** 2 + (this.lamps[j + 2] - eye.z) ** 2;
      if (d >= cutoff) continue;
      let index = 0;
      for (let k = 1; k < LIGHTS; k++) if (this.nearest[k] > this.nearest[index]) index = k;
      // Fade against the closest excluded light, so exchanging two slots doesn't flash the road.
      cutoff = Math.min(cutoff, Math.max(d, this.nearest[index]));
      if (d >= this.nearest[index]) continue;
      this.nearest[index] = d;
      frame.set(this.lamps.subarray(j, j + 3), 64 + index * 4);
    }
    const reach = Math.sqrt(cutoff);
    for (let i = 0; i < LIGHTS; i++) {
      frame[67 + i * 4] = 1 - smoothstep(reach * .78, reach, Math.sqrt(this.nearest[i]));
    }
  }
}
