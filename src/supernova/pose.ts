import { Color, Matrix4, Plane, Vector3, WebGPUCoordinateSystem, type PerspectiveCamera } from 'three';
import { COMPOUND_INFO } from '../core/defaults';
import type { DashReading } from '../app/sceneCars';
import type { BuiltTrack, CarRenderState, RacingLineMode, RenderFrame, SafetyCarRenderState } from '../core/types';
import { SC_AXLE_Z, SC_WHEEL_RADIUS, SC_WHEEL_X } from '../render/car/safetyCarGeometry';
import { rearLight } from '../render/car/rearLight';
import { lightBarPhase } from '../render/car/safetyCarMath';
import { hangingWheel, shadeOf, wheelTravel } from '../render/car/wreckPose';
import { projectToTrack } from '../track/project';
import { footings } from '../track/road';
import { FILM_GRID } from '../data/filmGrid';
import { tyreHalf } from '../physics/hull';
import type { axleGeometry } from '../physics/spec';
import { brokenOff, frontSag, harmOf, PIECE, PUNCTURE, type Harm } from './car/pieces';
import { CORNERS, TYRES, WHEEL_RADIUS, type Vehicle, type Wheel } from './contract';
import { plainSky, type Sky } from './daylight';
import type { Glass } from './effects/glass';
import type { Recall } from './effects/recall';
import type { Truck } from './effects/recovery';
import { Floodlights, type Garage } from './lamps';
import { JOINTS } from './mesh';
import { headOf } from './people/motion/driver';
import { excess, span } from './people/motion/math';
import type { Service, WheelSet } from './people/motion/pitLane';
import { DROOP } from './people/motion/stop';
import { FRAME, FRAME_FLOATS, LIGHTS, setFrame } from './render/frame';
import { crossing, RoadMap } from './render/roadMap';
import { SHARP, type Exposure } from './shutter';

export const FLEET = FILM_GRID.teams.length * 2;
export const RACE_CAPACITY = 24 + 2; // grid, ghost, safety car
/** Sets of wheels that are not on their car: two for each box. And noses and wings, where one is exchanged. */
export const WHEEL_SETS = 32;
export const SAFETY_CAR = -2;
type Contact = Pick<Wheel, 'compression' | 'load' | 'spin' | 'slip' | 'spray' | 'water'> & { gap?: number };
export type DrawCar = Vehicle | (CarRenderState & {
  wheels?: readonly Contact[];
  /** the pieces it has lost, see car/pieces.ts: by default those its damage costs */
  gone?: number;
  /** what its crew does to it, see people/motion/pitLane.ts */
  service?: Service;
  /** hangs from a recovery vehicle, or has been put down by one */
  carried?: boolean;
})
  | (SafetyCarRenderState & { carId: typeof SAFETY_CAR; pitch: number; roll: 0; steerAngle: 0 });
export interface RaceView {
  axles?: ReturnType<typeof axleGeometry>;
  target: CarRenderState;
  camera: PerspectiveCamera;
  /** the camera goes along with the car, it does not stand beside the track */
  rides: boolean;
  /** where on the target the picture comes from: the bar on its roll hoop, or its driver's eyes. That part is not in the picture */
  from?: 'camera' | 'head';
  /** what it looks through, a broadcast lens by default */
  glass?: Glass;
  rect: { x: number; y: number; w: number; h: number }; // place on the canvas
  scale?: number; // share of its width and height the scene is drawn at, 1 by default
  slot?: number; // which view of a split screen, 0 by default
  first: boolean;
  last: boolean;
  seek: boolean;
  line: RacingLineMode;
  lit: number;
  rain: number;
  wet: number;
  sky: Sky;
  /** less motion, as set in the menu: no light flashes */
  calm?: boolean;
  /** what moves in the picture while the shutter is open, and what the lens has in focus: by default everything stands and is sharp */
  exposure?: Exposure;
  time: number;
  dt: number;
  control?: RenderFrame['raceControl'];
  trucks?: readonly Truck[];
  /** posts whose second marshal has run to a car, see effects/recovery.ts */
  away?: ReadonlySet<number>;
  /** wheels in the hands of the crews: they take the poses after those of the cars */
  sets?: readonly WheelSet[];
  /** what the cars did at an earlier race time, where that is known */
  history?: (time: number) => { time: number; cars: DrawCar[]; wet: number; control?: RenderFrame['raceControl'] } | undefined;
  /** how much of it to look up in this frame */
  recall?: Recall;
  /** what the target's steering wheel shows beyond that */
  dash?: DashReading;
}
export const POSE_FLOATS = 20;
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
/** The floodlights reach the road once the day is this dark. LAMPS_ON in wgsl/light.wgsl. */
export const LAMPS_ON = .12;
/** Grooves in the tread, for wgsl/car.wgsl. */
const TREADS = { inter: 1, wet: 2 } as Partial<Record<CarRenderState['compound'], number>>;
const up = new Vector3(0, 1, 0);
const hidden = new Vector3(0, 0, 0);
/** How far the body leans to a corner without its wheel (rad), and the share of that with a flat tyre there. A flat tyre is so much lower (m). */
const LEAN = { roll: .045, pitch: .022 }, FLAT = { share: .4, sink: .075 };
/** What a tyre gives under its load: N per metre, at most so much (m). Estimates, the maker publishes neither. On its wheels at rest a car presses with some 2 kN each. */
const TYRE = { stiffness: 270_000, most: .038, resting: 2000 };
/** The slopes of the ground under a tyre, along the car and to its left, as one number for the shader: 1/4096 each, 0 is level. mesh.wgsl takes it apart. */
export function packSlopes(along: number, across: number) {
  const steps = (slope: number) => Math.round(4096 * Math.max(-.499, Math.min(.499, slope)));
  return 4096 * steps(along) + steps(across);
}
export function unpackSlopes(packed: number): [along: number, across: number] {
  const along = Math.round(packed / 4096);
  return [along / 4096, packed / 4096 - along];
}
/** Between the axles; the middle there is so far ahead of where the car is (m). */
const WHEELBASE = 3.6, AHEAD = .18;
/** The DRS opens its gap from 12 to 85 mm. How long the flap takes (s) is an estimate. */
const DRS = { angle: 24 * Math.PI / 180, time: .15 };

/** Laps on a set of tyres in eighths, and above them its wear in 255ths, in one number for car.wgsl. */
export const tyreState = ({ laps, wear }: { laps: number; wear: number }) => Math.floor(Math.min(laps, 31) * 8) * 256 + Math.round(Math.min(1, Math.max(0, wear)) * 255);
/** Of a car whose frames do not tell. */
const USED = { laps: 3, wear: .3 };

export class SceneData {
  /** The Frame uniform, laid out by render/frame.ts. */
  readonly frame = new Float32Array(FRAME_FLOATS);
  readonly ground = new Plane(new Vector3(0, 1, 0), 0);
  readonly poses: Float32Array<ArrayBuffer>;
  private readonly compound = new Color();
  /** How far the DRS flap of each car is open, 0..1. */
  private readonly flaps = new Map<number, number>();
  /** The tyres of each car as last seen. */
  private readonly sets = new Map<number, Parameters<typeof tyreState>[0]>();
  private heights?: RoadMap;
  private readonly crossing: ReturnType<typeof crossing>;
  private readonly transform = new Matrix4();
  private readonly rotation = new Matrix4();
  private readonly body = new Matrix4();
  private readonly head = { yaw: 0, nod: 0, bob: 0 };
  /** The poses after those of all cars: where each of them shades the road, and how dark. */
  readonly shades: number;

  constructor(lamps: Float32Array, private readonly layout?: BuiltTrack, readonly capacity = FLEET, garages?: readonly Garage[], readonly floodlights = new Floodlights(lamps, layout, garages)) {
    this.crossing = layout && crossing(layout);
    this.shades = 1 + (capacity + WHEEL_SETS) * JOINTS;
    this.poses = new Float32Array((this.shades + capacity) * POSE_FLOATS);
    this.transform.toArray(this.poses, 0);
  }

  /** Built when a renderer first asks for it. */
  get road(): RoadMap { return this.heights ??= new RoadMap(this.layout); }

  /** Under a car on its wheels the shade goes with the chassis. Off them it lies flat on the road, as long and as wide as the car is seen from above. */
  private shade(wreck: CarRenderState | undefined, start: number, at: number) {
    const { poses } = this;
    if (!wreck) {
      poses.copyWithin(at, start, start + 16);
      poses.set([1, 1, 0, 0], at + 16);
      return;
    }
    const { x, z, yaw, length, width, strength, tyres } = shadeOf(wreck), sin = Math.sin(yaw), cos = Math.cos(yaw);
    const slope = Math.tan(wreck.groundPitch ?? 0), up = 1 / Math.hypot(1, slope);
    this.transform.set(
      cos * width, -slope * sin * up, sin * length, wreck.x + x,
      0, up, slope * length, wreck.y - wreck.lift! + .008 + slope * (x * sin + z * cos),
      -sin * width, -slope * cos * up, cos * length, wreck.z + z,
      0, 0, 0, 1).toArray(poses, at);
    poses.set([strength, tyres, 1, 0], at + 16);
  }

  /** The frames count the laps of a set from the start line, so there the tyres of the grid would be new again. */
  private aged({ carId, tyre = USED }: CarRenderState) {
    const last = this.sets.get(carId), now = last && tyre.wear >= last.wear && tyre.laps < last.laps && tyre.laps > last.laps - 1 ? { ...tyre, laps: last.laps } : tyre;
    this.sets.set(carId, now);
    return now;
  }
  /** The colour of the tyres, and their grooves with their state. */
  private wear(compound: CarRenderState['compound'], used: Parameters<typeof tyreState>[0], at: number) {
    this.compound.set(COMPOUND_INFO[compound].color).toArray(this.poses, at);
    this.poses[at + 3] = 4 * tyreState(used) + (TREADS[compound] ?? 0);
  }
  /** Wheels without a car: only their joints count. A nose or a wing hangs on the chassis of a car that is not there. */
  private place({ matrices, shown, compound, used, y, part, harm, carId }: WheelSet, start: number, axles: RaceView['axles']) {
    const { poses, transform } = this;
    poses.fill(0, start, start + JOINTS * POSE_FLOATS);
    if (part) {
      transform.fromArray(matrices);
      if (axles) this.fit(axles);
      transform.toArray(poses, start);
      if (harm) this.bend(harm, start);
      poses[start + 8 * POSE_FLOATS + 16] = harm ? brokenOff(harm, carId) : 0;
    }
    for (let w = 0; w < 4; w++) if (shown >> w & 1) for (let k = 0; k < 16; k++) poses[start + (1 + w) * POSE_FLOATS + k] = matrices[16 * w + k];
    this.wear(compound, used, start + 6 * POSE_FLOATS + 16);
    poses[start + 7 * POSE_FLOATS + 18] = y;
  }

  /** The editable chassis is centred between the axles. Only stretch the chassis, never the rotating tyres. */
  private fit(axles: NonNullable<RaceView['axles']>) {
    const offset = (axles.cgToFront - axles.cgToRear) / 2;
    this.transform.multiply(this.rotation.makeScale(axles.width / 2, 1, axles.wheelbase / (CORNERS[0].z - CORNERS[2].z)).setPosition(0, 0, offset));
  }
  /** Slopes of the wings, down on the side that was hit. */
  private bend(harm: Harm | undefined, start: number) {
    const side = (harm?.corner ?? 0) % 2 ? -1 : 1;
    this.poses[start + 16] = side * frontSag(harm?.frontWing ?? 0);
    this.poses[start + 17] = side * .3 * (harm?.rearWing ?? 0) ** 2;
  }

  update(cars: readonly DrawCar[], view: View | RaceView, width: number, height: number): Sky {
    const { frame, poses, transform, rotation } = this;
    const sky = 'target' in view ? view.sky : plainSky(view.night, view.wet), sets = 'target' in view ? view.sets ?? [] : [];
    sets.forEach((set, i) => this.place(set, (1 + (cars.length + i) * JOINTS) * POSE_FLOATS, 'target' in view ? view.axles : undefined));
    const [heating, jumped] = 'target' in view ? [view.first ? view.dt : 0, view.seek] : [view.dt, false];
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i];
      const start = (1 + i * JOINTS) * POSE_FLOATS;
      const state = 'damage' in car ? car : undefined;
      const harm = state && harmOf(state), films = 'target' in view && view.target.carId === state?.carId ? view.from : undefined;
      const gone = (state && harm ? state.gone ?? brokenOff(harm, state.carId) : 0) | (state?.service?.gone ?? 0) | (films ? 1 << PIECE[films] : 0);
      const corner = harm?.corner ?? 0, side = corner % 2 ? -1 : 1, lost = gone >> (PIECE.wheel + corner) & 1;
      // Off its wheels: its attitude is all of it, and they go with the body.
      const wreck = state?.lift === undefined ? undefined : state;
      const flat = harm && !lost && !wreck && harm.suspension >= PUNCTURE ? 1 : 0, lean = lost + FLAT.share * flat;
      const service = state?.service, tilt = service ? (service.front - service.rear) / WHEELBASE : 0;
      transform.makeRotationY(car.yaw).multiply(rotation.makeRotationX((corner < 2 ? 1 : -1) * LEAN.pitch * lean - car.pitch - tilt))
        .multiply(rotation.makeRotationZ(car.roll - side * LEAN.roll * lean));
      const safety = 'lightsOn' in car;
      const axles = state && 'target' in view ? view.axles : undefined;
      const body = car.y + ('heave' in car ? car.heave ?? 0 : 0);
      transform.setPosition(car.x, body + (service ? (service.front + service.rear) / 2 - tilt * AHEAD : 0), car.z);
      if (wreck) this.body.copy(transform);
      if (axles) this.fit(axles);
      transform.toArray(poses, start);
      this.shade(wreck, start, (this.shades + i) * POSE_FLOATS);
      this.bend(harm, start);
      poses[start + 8 * POSE_FLOATS + 16] = gone;
      poses[start + 8 * POSE_FLOATS + 17] = flat * (2 + corner); // as the wheel is numbered in the mesh, see pack()
      const open = Number(state?.drsOpen ?? false), step = heating / DRS.time;
      const was = (state && !jumped ? this.flaps.get(state.carId) : undefined) ?? open, flap = Math.min(was + step, Math.max(was - step, open));
      if (state) this.flaps.set(state.carId, flap);
      poses[start + 18] = DRS.angle * flap * flap * (3 - 2 * flap);
      poses[start + 19] = car.speed;
      // Upright matrices use only the first 16 floats; their spare vec4s carry per-car shader inputs.
      const lights = start + 5 * POSE_FLOATS + 16;
      // Its rear light: 0 off, 1 on but dark between two flashes, 2 lit. Whoever asks for a calm picture sees it burn without a break.
      const lamp = state ? state.rainLight || state.limiter : view.wet && !safety;
      poses[lights] = !lamp ? 0 : 'calm' in view && view.calm || rearLight(state?.carId ?? i, view.time) ? 2 : 1;
      // 1: the ghost, -1: the safety car.
      poses[lights + 1] = safety ? -1 : Number(state?.ghost ?? false);
      const flash = safety ? lightBarPhase(view.time, car.lightsOn) : null;
      // 0: dark, 1 and 2: which pod is lit, 3 and 4: the same in green.
      poses[lights + 2] = flash === null ? 0 : 1 + flash + (safety && car.greenLight ? 2 : 0);
      poses[lights + 3] = state?.brake ?? 0;
      poses[start + 7 * POSE_FLOATS + 18] = car.y - (wreck?.lift ?? 0);
      if (state) {
        const { yaw, nod, bob } = headOf(state, view.time, this.head);
        poses[start + 7 * POSE_FLOATS + 16] = yaw; poses[start + 7 * POSE_FLOATS + 17] = nod; poses[start + 8 * POSE_FLOATS + 19] = bob;
      }
      // For the display on the steering wheel: gear, and the engine's speed in thousands of turns a minute.
      poses[start + 7 * POSE_FLOATS + 19] = state?.gear ?? 0;
      poses[start + 8 * POSE_FLOATS + 18] = (state?.rpm ?? 0) / 1000;
      if (state) this.wear(state.compound, this.aged(state), lights + POSE_FLOATS);
      const sin = Math.sin(car.yaw), cos = Math.cos(car.yaw), grade = state?.groundPitch ?? car.pitch;
      const places = CORNERS.map((corner, w) => safety ? { x: w % 2 ? -SC_WHEEL_X : SC_WHEEL_X, z: w < 2 ? SC_AXLE_Z : -SC_AXLE_Z }
        : { x: corner.x * (axles ? axles.width / 2 : 1), z: axles ? (w < 2 ? axles.cgToFront : -axles.cgToRear) : corner.z });
      // The ground where each tyre is drawn, over that under the middle of the car: this is what it stands on.
      const ground = this.layout && (state || safety) && !wreck && !state?.carried ? footings(this.layout, car, places.map(({ x, z }, w) => {
        const { outer, inner, tread } = w < 2 ? TYRES.front : TYRES.rear;
        return { left: safety ? x : x + Math.sign(x) * (outer - inner) / 2, ahead: z, half: tread / 2 };
      })) : undefined;
      for (let w = 0; w < 4; w++) {
        const wheel: Contact | undefined = safety ? undefined : car.wheels?.[w];
        const { x, z } = places[w];
        const offset = start + (1 + w) * POSE_FLOATS;
        const hub = offset + 4 * POSE_FLOATS;
        const { along, across: tilt, height } = ground?.[w] ?? { along: Math.tan(grade), across: 0, height: undefined }, gap = wheel?.gap ?? 0;
        const ride = height !== undefined ? height + gap + car.y - body : wheel ? car.pitch * z + car.roll * x + wheel.compression : grade * z;
        const radius = safety ? SC_WHEEL_RADIUS : WHEEL_RADIUS, camber = safety ? 0 : (w < 2 ? TYRES.front : TYRES.rear).camber;
        const loose = wreck && hangingWheel(wreck, w, x, z, WHEEL_RADIUS, tyreHalf(w));
        // On the jacks the springs push the wheels down until they hang.
        const lift = service ? w < 2 ? service.front : service.rear : 0, off = service && service.off >> w & 1, hangs = service ? excess(lift - DROOP, .012) : 0;
        const sink = safety || loose ? 0 : (flat && w === corner ? FLAT.sink : Math.min(TYRE.most, (wheel?.load ?? (wreck ? 0 : TYRE.resting)) / TYRE.stiffness)) * (1 - span(lift, 0, DROOP));
        // The wheel leans about the place where it stands, so its hub moves in.
        const across = x - Math.sign(x) * Math.sin(camber) * (radius - sink);
        if (loose) transform.makeBasis(new Vector3(...loose.axle), new Vector3(...loose.up), new Vector3(...loose.ahead)).setPosition(...loose.at).premultiply(this.body);
        else {
          transform.makeRotationY((wreck ? 0 : car.yaw) - (w < 2 ? car.steerAngle : 0));
          transform.multiply(rotation.makeRotationZ(Math.sign(x) * (camber + (harm && w === corner ? harm.suspension * .48 : 0))));
          if (wreck) transform.setPosition(across, radius - sink + (wheel?.compression ?? wheelTravel(wreck, x, z)), z).premultiply(this.body);
          else transform.setPosition(car.x + across * cos + z * sin, body + ride + radius - sink + hangs, car.z + z * cos - across * sin);
        }
        transform.toArray(poses, hub);
        const spin = wheel?.spin ?? ('wheelSpin' in car ? car.wheelSpin : 0);
        transform.multiply(rotation.makeRotationX(spin)).toArray(poses, offset);
        if (off) {
          // The new wheel that is on already stands as the car's own would: nothing moves when it becomes that.
          const set = sets.findIndex(s => s.carId === state?.carId && s.seated >> w & 1);
          if (set >= 0) transform.toArray(poses, offset + (cars.length + set - i) * JOINTS * POSE_FLOATS);
          transform.scale(hidden).toArray(poses, offset);
        }
        // Heat of the disc (1000 degrees C), how far the tyre is pressed in (m, negative: so far off the ground), slopes of the ground, speed of the tread (m/s).
        poses[offset + 16] = (state?.discs?.[w] ?? 0) / 1000;
        poses[offset + 17] = sink || -(gap + hangs);
        poses[offset + 18] = packSlopes(along, tilt);
        poses[offset + 19] = car.speed * (1 + (wheel?.slip ?? 0));
      }
    }
    const car = 'target' in view ? view.target : cars[0];
    const forward = new Vector3(Math.sin(car.yaw), 0, Math.cos(car.yaw));
    const aim = new Vector3(car.x, car.y, car.z);
    const clip = new Matrix4();
    const eye = aim.clone();
    const t = this.layout;
    let bridge = 0;
    if (t) {
      const { index: k, height } = projectToTrack(t, car.x, car.z, undefined, car.y);
      const slope = (t.py[(k + 1) % t.count] - t.py[(k + t.count - 1) % t.count]) / (2 * t.spacing);
      this.ground.setComponents(-slope * t.tx[k], 1, -slope * t.tz[k],
        slope * (car.x * t.tx[k] + car.z * t.tz[k]) - height).normalize();
      bridge = this.crossing?.over[k] ?? 0;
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
    // Keep the normal projection for CPU culling and unprojection. Depth is drawn as near / distance: reversed and without a
    // far end, so that mountains beyond the camera's own far plane still show.
    const near = clip.elements[14] / clip.elements[10];
    const inverse = 'target' in view ? view.camera.matrixWorldInverse : transform.lookAt(eye, aim, up).setPosition(eye).invert();
    // Without the place of the eye: 32-bit floats would lose pixels of the direction a kilometre from the origin.
    clip.clone().multiply(rotation.extractRotation(inverse)).invert().toArray(frame, FRAME.unproject);
    clip.multiply(inverse).toArray(frame, FRAME.clip);
    const race = 'target' in view ? view : undefined;
    setFrame(frame, { // the renderer sets what depends on the split screen and the quality tier
      eye: eye.toArray(), time: view.time, sun: sky.light, night: sky.night,
      size: [width, height], wet: +view.wet, dt: view.dt, cars: cars.length, near, bridge,
      roadPlane: [...this.ground.normal.toArray(), this.ground.constant],
      startLights: race?.lit ?? 0, rain: race?.rain ?? 0,
      probe: [car.x, car.y + .84, car.z],
      dash: race?.dash ? [race.dash.charge, race.dash.delta ?? 99, race.dash.lap, race.dash.lapTime] : [-1, 99, 0, 0],
      dashLit: [+!!race?.target.drsOpen, +!!race?.target.boost], treads: race?.target.tread ?? [0, 0, 0, 0],
      ...race?.exposure ?? SHARP,
    });
    frame.fill(0, FRAME.lamps, FRAME.lamps + LIGHTS * 4);
    if (sky.night > LAMPS_ON) this.floodlights.glowing(eye.x, eye.z).forEach(({ x, y, z, strength }, i) => frame.set([x, y, z, strength], FRAME.lamps + 4 * i));
    return sky;
  }
}