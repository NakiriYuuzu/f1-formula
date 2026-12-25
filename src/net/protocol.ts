/**
 * Wire formats of the online mode (docs/plans/phase3-online.md §2):
 * - input packets (client → host, 'state'): the last INPUT_REDUNDANCY input records of the client's fixed steps,
 *   quantised (throttle / brake uint8, steer int8) with cumulative one-shot counters (a lost or repeated packet never
 *   drops or repeats a gear shift: the host fires on a counter change);
 * - snapshots (host → client, 'state'), two datagrams of one packet each (ONE_PACKET_BYTES) with the receiver's
 *   snapshot seq: the frame (the packed render frame of every car, src/app/replay.ts encoding, quantised field by
 *   field, plus ground pitch, how each car is moving (Motion: the receiver carries it on from this one frame alone), the
 *   running order, safety car pose and motion, marshal panels, the phase of the session, how far the host is behind
 *   itself) and the own state (the receiver's car's authoritative physics state, float64 but for its wheels, right after
 *   the last input seq the host's state is final for — later ones may still be replayed — with its host time, and the flag
 *   and the safety car's orders it is shown);
 * - reliable messages (JSON): lobby, session start, events, commands, HUD mirror patches, results, pause, departures.
 * Every decoder returns null for a malformed payload (wrong length / type, non-finite numbers).
 */
import type {
  CarPhysicsState,
  CarRenderState,
  ControlInput,
  ErsMode,
  GameEvent,
  PlanId,
  PlayerIndex,
  RaceControlMode,
  RenderFrame,
  SafetyCarDuty,
  SessionConfig,
  SessionPhase,
  SessionResult,
  SessionRules,
  TeamOrderKind,
  TireCompound,
} from '../core/types';
import type { LineTarget } from '../ai/index';
import { FRAME_LAYOUT, NO_PIT_SERVICE, decodeFrame, encodeFrame } from '../app/replay';
import { TAU, wrapAngle } from '../core/math';
import { refreshDerived } from '../physics/collision';
import { newWreck } from '../physics/wreck';
import { axleGeometry } from '../physics/spec';
import type { Wheel } from '../supernova/contract';
import { cornerHeight, GRAIN } from '../physics/suspension';

/** Bump whenever the messages, the simulation or the rules change: peers must predict the same race. */
export const PROTOCOL_VERSION = 17;

// ───────────────────────────── sequence numbers ─────────────────────────────

export const SEQ_MOD = 0x10000;

/** a is newer than b (uint16 wrap-around). */
export function seqNewer(a: number, b: number): boolean {
  const d = (a - b + SEQ_MOD) % SEQ_MOD;
  return d > 0 && d < SEQ_MOD / 2;
}

export const nextSeq = (s: number): number => (s + 1) % SEQ_MOD;

// ───────────────────────────── inputs ─────────────────────────────

/** One-shot actions as cumulative uint8 counters, in this order. */
export const ONE_SHOTS = ['shiftUp', 'shiftDown', 'drsPressed', 'ersCycle', 'limiterToggle'] as const;
export type OneShot = (typeof ONE_SHOTS)[number];

export interface InputRecord {
  seq: number;
  /** quantised: throttle / brake 0..255, steer −127..127 */
  throttle: number;
  brake: number;
  steer: number;
  overtake: boolean;
  /** cumulative counters (mod 256) of ONE_SHOTS */
  counters: number[];
}

export const INPUT_REDUNDANCY = 6;
const INPUT_TYPE = 1;
const RECORD_BYTES = 11;

const clampInt = (v: number, lo: number, hi: number): number => (Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : 0);

/** Quantise a control input into a record (counters already advanced by the caller). */
export function quantizeInput(seq: number, input: ControlInput, counters: readonly number[]): InputRecord {
  return {
    seq: ((seq % SEQ_MOD) + SEQ_MOD) % SEQ_MOD,
    throttle: clampInt(input.throttle * 255, 0, 255),
    brake: clampInt(input.brake * 255, 0, 255),
    steer: clampInt(input.steer * 127, -127, 127),
    overtake: input.overtakeHeld === true,
    counters: ONE_SHOTS.map((_, i) => ((counters[i] ?? 0) & 0xff) >>> 0),
  };
}

/** Continuous part of a record as a ControlInput (one-shots false: see oneShotsBetween). */
export function recordToInput(r: InputRecord): ControlInput {
  return {
    throttle: r.throttle / 255,
    brake: r.brake / 255,
    steer: r.steer / 127,
    shiftUp: false,
    shiftDown: false,
    drsPressed: false,
    ersCycle: false,
    limiterToggle: false,
    overtakeHeld: r.overtake,
  };
}

/** One-shots that fired between two counter sets (each at most once per step). */
export function oneShotsBetween(prev: readonly number[], next: readonly number[]): Record<OneShot, boolean> {
  const out = {} as Record<OneShot, boolean>;
  ONE_SHOTS.forEach((k, i) => {
    out[k] = ((next[i] ?? 0) & 0xff) !== ((prev[i] ?? 0) & 0xff);
  });
  return out;
}

/** Input packet: records newest first. */
export function encodeInputPacket(records: readonly InputRecord[]): ArrayBuffer {
  const n = Math.min(255, records.length);
  const buf = new ArrayBuffer(2 + n * RECORD_BYTES);
  const v = new DataView(buf);
  v.setUint8(0, INPUT_TYPE);
  v.setUint8(1, n);
  for (let i = 0; i < n; i++) {
    const r = records[i] as InputRecord;
    const o = 2 + i * RECORD_BYTES;
    v.setUint16(o, r.seq & 0xffff);
    v.setUint8(o + 2, clampInt(r.throttle, 0, 255));
    v.setUint8(o + 3, clampInt(r.brake, 0, 255));
    v.setInt8(o + 4, clampInt(r.steer, -127, 127));
    v.setUint8(o + 5, r.overtake ? 1 : 0);
    for (let k = 0; k < ONE_SHOTS.length; k++) v.setUint8(o + 6 + k, (r.counters[k] ?? 0) & 0xff);
  }
  return buf;
}

export function decodeInputPacket(data: unknown): InputRecord[] | null {
  if (!(data instanceof ArrayBuffer) || data.byteLength < 2) return null;
  const v = new DataView(data);
  if (v.getUint8(0) !== INPUT_TYPE) return null;
  const n = v.getUint8(1);
  if (n === 0 || data.byteLength !== 2 + n * RECORD_BYTES) return null;
  const out: InputRecord[] = [];
  for (let i = 0; i < n; i++) {
    const o = 2 + i * RECORD_BYTES;
    const steer = v.getInt8(o + 4);
    if (steer < -127) return null;
    out.push({
      seq: v.getUint16(o),
      throttle: v.getUint8(o + 2),
      brake: v.getUint8(o + 3),
      steer,
      overtake: (v.getUint8(o + 5) & 1) === 1,
      counters: ONE_SHOTS.map((_, k) => v.getUint8(o + 6 + k)),
    });
  }
  return out;
}

// ───────────────────────────── snapshots ─────────────────────────────

/**
 * Largest message (bytes) that still goes in one packet: a WebRTC data channel puts about 1150 bytes of a message in
 * one SCTP packet. A message split over several is lost with any one of them, so each half of a snapshot fits one.
 */
export const ONE_PACKET_BYTES = 1150;

const SNAPSHOT_TYPE = 2;
const OWN_TYPE = 3;
const MODES: readonly RaceControlMode[] = ['green', 'formation', 'vsc', 'vscEnding', 'sc', 'scEnding', 'red'];
/** by their place in the flags, from PHASE_SHIFT on (0: not told) */
const PHASES: readonly (SessionPhase | undefined)[] = [undefined, 'pre', 'formation', 'lights', 'running', 'chequered', 'finished'];
/** type, flags, seq, tick, time, steps behind, cars, fields per car */
const SNAP_HEADER = 1 + 1 + 2 + 4 + 8 + 1 + 1 + 1;
const FLAG_SC = 1;
const PHASE_SHIFT = 1;
/** its pose (float32), then its motion (as a car's) */
const SC_FIELDS = 8;

/** How a car (or the safety car) is moving at a snapshot's time. */
export interface Motion {
  /** direction of travel (rad, as yaw: the car's heading plus its slip) */
  course: number;
  /** change of speed (m/s²) */
  accel: number;
  /** change of course (rad/s) */
  turn: number;
  /** change of yaw (rad/s): a car sliding or spinning does not point where it goes */
  spin: number;
}

/**
 * The frame part of a snapshot, the same for every receiver: the packed render frame of every car (src/app/replay.ts)
 * quantised field by field (CAR_CODECS), ground pitch, each car's motion (by its place in frame.cars), safety car pose
 * and motion, marshal panels. The receiver's own car goes beside it in an OwnState with the same seq.
 */
export interface Snapshot {
  /** the receiver's snapshot seq (uint16, one per snapshot sent to it: a gap is a datagram lost on the way) */
  seq: number;
  tick: number;
  time: number;
  frame: RenderFrame;
  motion: Motion[];
  /** the running order (car ids): the cars go over the wire in it, so it takes no room (absent: as the frame has them) */
  order?: readonly number[];
  /** the safety car's (null: none out) */
  safetyCarMotion: Motion | null;
  /** steps the host still has to run of the time gone by: it stood still, or is slow (absent: none) */
  behind?: number;
  phase?: SessionPhase;
}

/** One packed frame field on the wire. */
interface FieldCodec {
  bytes: number;
  put(v: DataView, o: number, x: number): void;
  get(v: DataView, o: number): number;
}

const F32: FieldCodec = { bytes: 4, put: (v, o, x) => v.setFloat32(o, x), get: (v, o) => v.getFloat32(o) };
const U8: FieldCodec = { bytes: 1, put: (v, o, x) => v.setUint8(o, clampInt(x, 0, 255)), get: (v, o) => v.getUint8(o) };
const I8: FieldCodec = { bytes: 1, put: (v, o, x) => v.setInt8(o, clampInt(x, -128, 127)), get: (v, o) => v.getInt8(o) };
const U16: FieldCodec = { bytes: 2, put: (v, o, x) => v.setUint16(o, clampInt(x, 0, 0xffff)), get: (v, o) => v.getUint16(o) };
/** int16 in steps of 1 / scale */
const i16 = (scale: number): FieldCodec => ({
  bytes: 2,
  put: (v, o, x) => v.setInt16(o, clampInt(x * scale, -32767, 32767)),
  get: (v, o) => v.getInt16(o) / scale,
});
/** 0..1 in 1/255 steps */
const UNIT: FieldCodec = { bytes: 1, put: (v, o, x) => v.setUint8(o, clampInt(x * 255, 0, 255)), get: (v, o) => v.getUint8(o) / 255 };
/** 0..1 damage in 1/255 steps: a scratch never reads as intact, a bend never as broken (1) */
const DAMAGE: FieldCodec = {
  bytes: 1,
  put: (v, o, x) => v.setUint8(o, x >= 1 ? 255 : x > 0 ? clampInt(x * 255, 1, 254) : 0),
  get: (v, o) => v.getUint8(o) / 255,
};
/** heading, wrapped to ±π in 0.1 mrad steps (the client reads headings with angleDiff / wrapAngle only) */
const HEADING: FieldCodec = {
  bytes: 2,
  put: (v, o, x) => v.setInt16(o, clampInt((wrapAngle(Number.isFinite(x) ? x : 0) / Math.PI) * 32767, -32767, 32767)),
  get: (v, o) => (v.getInt16(o) / 32767) * Math.PI,
};
/** small angles (rad: pitch, roll, steering, ground pitch) in 0.1 mrad steps, ±3.2 rad */
const ANGLE = i16(10_000);
/** wheel rotation as 1/256 of a turn (the renderer reads it as an angle) */
const SPIN: FieldCodec = {
  bytes: 1,
  put: (v, o, x) => v.setUint8(o, Math.round(((((Number.isFinite(x) ? x : 0) % TAU) + TAU) % TAU) * (256 / TAU)) & 0xff),
  get: (v, o) => (v.getUint8(o) * TAU) / 256,
};
/** collision impulse (N·s) in steps of 2, up to 131 kN·s (effects and sound start in the thousands) */
const IMPULSE: FieldCodec = { bytes: 2, put: (v, o, x) => v.setUint16(o, clampInt(x / 2, 0, 0xffff)), get: (v, o) => v.getUint16(o) * 2 };
/**
 * A car's motion: course as a heading, acceleration in 0.5 m/s² steps (± 63), turn rate in 0.2 mrad/s steps (± 6.5
 * rad/s), yaw rate in 0.05 rad/s steps (± 6.35: the physics holds it within ± 6)
 */
const ACCEL: FieldCodec = { bytes: 1, put: (v, o, x) => v.setInt8(o, clampInt(x * 2, -127, 127)), get: (v, o) => v.getInt8(o) / 2 };
const TURN = i16(5000);
const YAW_RATE: FieldCodec = { bytes: 1, put: (v, o, x) => v.setInt8(o, clampInt(x * 20, -127, 127)), get: (v, o) => v.getInt8(o) / 20 };
const MOTION_BYTES = HEADING.bytes + ACCEL.bytes + TURN.bytes + YAW_RATE.bytes;
const STILL: Motion = { course: 0, accel: 0, turn: 0, spin: 0 };
/** A packed field the snapshot leaves out: read as a car not standing in its pit box. */
const LEFT_OUT: FieldCodec = { bytes: 0, put: () => {}, get: () => NO_PIT_SERVICE };

function putMotion(v: DataView, o: number, m: Motion): void {
  HEADING.put(v, o, m.course);
  ACCEL.put(v, (o += HEADING.bytes), m.accel);
  TURN.put(v, (o += ACCEL.bytes), m.turn);
  YAW_RATE.put(v, o + TURN.bytes, m.spin);
}

function getMotion(v: DataView, o: number): Motion {
  const course = HEADING.get(v, o);
  const accel = ACCEL.get(v, (o += HEADING.bytes));
  const turn = TURN.get(v, (o += ACCEL.bytes));
  return { course, accel, turn, spin: YAW_RATE.get(v, o + TURN.bytes) };
}

/**
 * Where replay packs the wheel spin and the impact of a car: FRAME_LAYOUT names neither, so a car holding nothing but
 * these two is packed and looked up.
 */
const UNNAMED = (() => {
  const spin = 0.625;
  const impact = 12345.5;
  const car: CarRenderState = {
    carId: 0, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, speed: 0, steerAngle: 0, wheelSpin: spin, throttle: 0, brake: 0, rpm: 0, gear: 0,
    drsOpen: false, compound: 'soft', rainLight: false, limiter: false, damage: { frontWing: 0, rearWing: 0 }, slip: 0, lockup: 0, impact,
    surface: 'asphalt', boost: false, visible: false, ghost: false,
  };
  const packed = encodeFrame({ time: 0, cars: [car], startLights: { lit: 0, out: true }, weather: { kind: 'clear', rain: 0, wetness: 0 }, safetyCar: null });
  const fields = Array.from(packed.subarray(FRAME_LAYOUT.header));
  return { wheelSpin: fields.indexOf(spin), impact: fields.indexOf(impact) };
})();

/** Codec of each packed car field: positions (and any field added later) stay float32. */
const CAR_CODECS: readonly FieldCodec[] = (() => {
  const L = FRAME_LAYOUT;
  const c: FieldCodec[] = Array.from({ length: L.carFields }, () => F32);
  if (UNNAMED.wheelSpin >= 0) c[UNNAMED.wheelSpin] = SPIN;
  if (UNNAMED.impact >= 0) c[UNNAMED.impact] = IMPULSE;
  c[L.id] = U8;
  c[L.yaw] = HEADING;
  c[L.pitch] = ANGLE;
  c[L.roll] = ANGLE;
  c[L.steer] = ANGLE;
  // m/s in 1 cm/s steps
  c[L.speed] = i16(100);
  c[L.throttle] = UNIT;
  c[L.brake] = UNIT;
  c[L.slip] = UNIT;
  c[L.lockup] = UNIT;
  c[L.rpm] = U16;
  c[L.gear] = I8;
  for (const f of L.damage) c[f] = DAMAGE;
  c[L.compound] = U8;
  c[L.surface] = U8;
  c[L.flags] = U8;
  // (the receiver works it out from the mirrored pit state: ClientSession.renderFrame)
  c[L.pitService] = LEFT_OUT;
  return c;
})();
/** bytes per car: its fields, its ground pitch and its motion */
const CAR_BYTES = CAR_CODECS.reduce((n, c) => n + c.bytes, 0) + ANGLE.bytes + MOTION_BYTES;

const finiteOr = (v: number, d = 0): number => (Number.isFinite(v) ? v : d);

const snapshotBytes = (cars: number, sc: boolean): number =>
  SNAP_HEADER + FRAME_LAYOUT.header * 4 + cars * CAR_BYTES + (sc ? SC_FIELDS * 4 + MOTION_BYTES : 0) + 4;

export function encodeSnapshot(s: Snapshot): ArrayBuffer {
  const L = FRAME_LAYOUT;
  const packed = encodeFrame(s.frame);
  const n = Math.min(255, Math.max(0, Math.floor((packed.length - L.header) / L.carFields)));
  const cars = s.frame.cars ?? [];
  const sc = s.frame.safetyCar ?? null;
  const rc = s.frame.raceControl;
  const place = (i: number): number => {
    const at = s.order?.indexOf(cars[i]?.carId ?? -1) ?? -1;
    return at < 0 ? n : at;
  };
  const inOrder = Array.from({ length: n }, (_, i) => i).sort((a, b) => place(a) - place(b));
  const buf = new ArrayBuffer(snapshotBytes(n, sc !== null));
  const v = new DataView(buf);
  let o = 0;
  v.setUint8(o++, SNAPSHOT_TYPE);
  v.setUint8(o++, (sc ? FLAG_SC : 0) | (Math.max(0, PHASES.indexOf(s.phase)) << PHASE_SHIFT));
  v.setUint16(o, s.seq & 0xffff);
  o += 2;
  v.setUint32(o, s.tick >>> 0);
  o += 4;
  v.setFloat64(o, finiteOr(s.time));
  o += 8;
  v.setUint8(o++, clampInt(s.behind ?? 0, 0, 255));
  v.setUint8(o++, n);
  v.setUint8(o++, L.carFields);
  for (let i = 0; i < L.header; i++, o += 4) v.setFloat32(o, packed[i] as number);
  for (const i of inOrder) {
    const base = L.header + i * L.carFields;
    for (let f = 0; f < L.carFields; f++) {
      const c = CAR_CODECS[f] as FieldCodec;
      c.put(v, o, packed[base + f] as number);
      o += c.bytes;
    }
    ANGLE.put(v, o, finiteOr(cars[i]?.groundPitch ?? 0));
    o += ANGLE.bytes;
    putMotion(v, o, s.motion[i] ?? STILL);
    o += MOTION_BYTES;
  }
  if (sc) {
    for (const x of [sc.x, sc.y, sc.z, sc.yaw, sc.pitch ?? 0, sc.speed, sc.wheelSpin, sc.greenLight ? 2 : sc.lightsOn ? 1 : 0]) {
      v.setFloat32(o, finiteOr(x));
      o += 4;
    }
    putMotion(v, o, s.safetyCarMotion ?? STILL);
    o += MOTION_BYTES;
  }
  v.setUint8(o++, rc ? Math.max(0, MODES.indexOf(rc.mode)) : 0);
  for (let k = 0; k < 3; k++) v.setUint8(o++, Math.max(0, Math.min(2, Math.round(rc?.sectorFlags[k] ?? 0))));
  return buf;
}

export function decodeSnapshot(data: unknown): Snapshot | null {
  const L = FRAME_LAYOUT;
  if (!(data instanceof ArrayBuffer) || data.byteLength < snapshotBytes(0, false)) return null;
  const v = new DataView(data);
  let o = 0;
  if (v.getUint8(o++) !== SNAPSHOT_TYPE) return null;
  const flags = v.getUint8(o++);
  const seq = v.getUint16(o);
  o += 2;
  const tick = v.getUint32(o);
  o += 4;
  const time = v.getFloat64(o);
  o += 8;
  const behind = v.getUint8(o++);
  const n = v.getUint8(o++);
  // (a peer with another frame layout is another build: the lobby refuses it by PROTOCOL_VERSION)
  if (v.getUint8(o++) !== L.carFields || !Number.isFinite(time) || data.byteLength !== snapshotBytes(n, (flags & FLAG_SC) !== 0)) return null;
  const packed = new Float32Array(L.header + n * L.carFields);
  for (let i = 0; i < L.header; i++, o += 4) packed[i] = v.getFloat32(o);
  const groundPitch: number[] = [];
  const motion: Motion[] = [];
  for (let i = 0; i < n; i++) {
    const base = L.header + i * L.carFields;
    for (let f = 0; f < L.carFields; f++) {
      const c = CAR_CODECS[f] as FieldCodec;
      packed[base + f] = c.get(v, o);
      o += c.bytes;
    }
    groundPitch.push(ANGLE.get(v, o));
    o += ANGLE.bytes;
    motion.push(getMotion(v, o));
    o += MOTION_BYTES;
  }
  for (const x of packed) if (!Number.isFinite(x)) return null;
  const frame = decodeFrame(time, packed, null, 0);
  frame.cars.forEach((c, i) => ((c as { groundPitch?: number }).groundPitch = groundPitch[i] ?? 0));
  let safetyCarMotion: Motion | null = null;
  if (flags & FLAG_SC) {
    const f: number[] = [];
    for (let k = 0; k < SC_FIELDS; k++, o += 4) f.push(v.getFloat32(o));
    if (f.some((x) => !Number.isFinite(x))) return null;
    frame.safetyCar = { x: f[0]!, y: f[1]!, z: f[2]!, yaw: f[3]!, pitch: f[4]!, speed: f[5]!, wheelSpin: f[6]!, lightsOn: f[7]! > 0.5, greenLight: f[7]! > 1.5 };
    safetyCarMotion = getMotion(v, o);
    o += MOTION_BYTES;
  } else frame.safetyCar = null;
  const mode = MODES[v.getUint8(o++)] ?? 'green';
  const sectorFlags = [v.getUint8(o++), v.getUint8(o++), v.getUint8(o++)].map((x) => Math.min(2, x));
  frame.raceControl = { mode, sectorFlags };
  // (the frame has them by id)
  const order = frame.cars.map((c) => c.carId);
  const byId = order.map((_, i) => i).sort((a, b) => order[a]! - order[b]!);
  frame.cars = byId.map((i) => frame.cars[i]!);
  return { seq, tick, time, frame, motion: byId.map((i) => motion[i]!), order, safetyCarMotion, behind, phase: PHASES[(flags >> PHASE_SHIFT) & 7] };
}

/** The receiver's car as the host has it, right after the last input the host's state is final for. */
export interface OwnState {
  /** seq of the snapshot it goes with */
  seq: number;
  /** the receiver's last input seq the state is final for (null: none yet) */
  ack: number | null;
  carId: number;
  /** host time of this state (earlier than the snapshot's while the host still guesses later inputs) */
  time: number;
  /** what the safety-car limiter has the car follow then; null: nothing */
  target: LineTarget | null;
  /** the blue flag is shown to it, and what the safety car procedure asks of it (absent: nothing) */
  blue?: boolean;
  duty?: SafetyCarDuty | null;
  phys: CarPhysicsState;
}

/**
 * The leaves of CarPhysicsState sent in binary, by dotted path: numbers as float64 (the client predicts on from
 * exactly the host's state), flags as bits, texts as UTF-8; the suspension has its own layout (SUSPENSION_BYTES). As
 * float32, to stay under the upload limit (SUSPENSION_BYTES): readouts no step builds on, small whole numbers (exact),
 * and the lists of the tyres and discs, whose heat moves by less than that error in a step. A leaf not listed here, or
 * holding another kind of value, goes as JSON behind them, so the state always arrives whole (a test lists the leaves
 * of real states: add new ones). The speeds along the car's axes are not sent: the other end works them out as every
 * step does (OWN_DERIVED).
 */
const OWN_NUMBERS: readonly string[] = [
  'x', 'y', 'z', 'yaw', 'pitch', 'roll', 'vx', 'vz', 'yawRate', 'steerAngle', 'throttle', 'brake',
  'rpm', 'wheelSpin', 'slipAngleRear', 'lockup', 'tire.wear', 'fuelKg', 'ers.charge', 'ers.deployedLap', 'ers.harvestedLap',
  'damage.frontWing', 'damage.rearWing', 'damage.floor', 'damage.suspension', 'impact', 's', 'lateral',
  'internal.shiftTimer', 'internal.shiftCooldown', 'internal.brakeHoldTime', 'internal.accelLong', 'internal.accelLat',
  'internal.spin', 'internal.odometer',
];
export const OWN_SINGLES: readonly string[] = [
  'gear', 'damageCorner', 'torn', 'trackIndex', 'tire.laps', 'slipAngleFront', 'slipRatio', 'gLat', 'gLong',
  'internal.ersDeployW', 'internal.ersHarvestW', 'internal.icePowerW',
];
/** by length */
export const OWN_LISTS: Readonly<Record<string, number>> = { 'tire.tread': 4, 'tire.carcass': 4, discs: 4, 'tire.graining': 2, 'tire.blistering': 2 };
const OWN_FLAGS: readonly string[] = [
  'ers.overtakeAvailable', 'ers.overtakeActive', 'drs.eligible', 'drs.available', 'drs.open', 'limiter',
  'internal.held', 'internal.revDriven', 'internal.revArmed',
];
const OWN_TEXTS: readonly string[] = ['tire.compound', 'ers.mode', 'surface'];
type LeafKind = 'number' | 'single' | 'list' | 'boolean' | 'string';
const OWN_LEAVES: readonly [string, LeafKind][] = [
  ...OWN_NUMBERS.map((p) => [p, 'number'] as [string, LeafKind]),
  ...OWN_SINGLES.map((p) => [p, 'single'] as [string, LeafKind]),
  ...Object.keys(OWN_LISTS).map((p) => [p, 'list'] as [string, LeafKind]),
  ...OWN_FLAGS.map((p) => [p, 'boolean'] as [string, LeafKind]),
  ...OWN_TEXTS.map((p) => [p, 'string'] as [string, LeafKind]),
];
const OWN_DERIVED = ['speed', 'vLong', 'vLat'] as const;
/** one bit per OWN_LEAVES entry: present in binary */
const OWN_MASK_BYTES = Math.ceil(OWN_LEAVES.length / 8);
const OWN_FLAG_BYTES = Math.ceil(OWN_FLAGS.length / 8);
/** type, flags, seq, ack, car id, time, present leaves */
const OWN_HEADER = 1 + 1 + 2 + 2 + 2 + 8 + 4 + OWN_MASK_BYTES;
/** What the limiter follows, in two bytes each: metres (up to 430) and m/s per step; the last gap stands for nothing. */
const TARGET_STEPS = { gap: 1 / 150, speed: 1 / 500 };
const NO_TARGET = 0xffff;
const OWN_FLAG_ACK = 1;
const OWN_FLAG_WHEELS = 2;
/** the car is off its wheels: how it tumbles is the host's business, the guest is shown its snapshots */
const OWN_FLAG_WRECK = 4;
const OWN_FLAG_BLUE = 8;
/** by their place in the flags from DUTY_SHIFT on */
const DUTIES: readonly (SafetyCarDuty | null)[] = [null, 'queue', 'waved', 'unlap', 'restart'];
const DUTY_SHIFT = 4;
/**
 * The suspension (physics/types Suspension), small enough for the upload to a full 22-car grid's guest to stay under
 * 50 KB/s. What the next step starts from goes as float32: the body, and each wheel's omega, height and spin (as its
 * difference from the car's wheelSpin: both grow all race long). Its load, what of it the tyre has taken up, its slip,
 * the bend of its tyre and its speed up and down the simulation keeps in whole steps (GRAIN), so they lose nothing on the way. What every step works out anew, and only the picture shows, goes
 * in WHEEL_STEPS. A wheel in the air (load 0) sends its travel in place of its slip; the travel of one on the road
 * follows from how the body stands.
 */
const BODY_FIELDS = ['heave', 'heaveRate', 'pitchRate', 'rollRate'] as const;
const WHEEL_STEPS = { ...GRAIN, water: 1e-5, spray: 1 / 255 };
const WHEEL_BYTES = 3 * 4 + 6 * 2 + 1 + 1;
const SUSPENSION_BYTES = BODY_FIELDS.length * 4 + 4 * WHEEL_BYTES;

function putWheel(v: DataView, o: number, w: Wheel, turned: number): void {
  v.setFloat32(o, w.omega);
  v.setFloat32(o + 4, w.height);
  v.setFloat32(o + 8, w.spin - turned);
  v.setInt16(o + 12, clampInt((w.rate ?? 0) / WHEEL_STEPS.rate, -0x7fff, 0x7fff));
  v.setInt16(o + 14, clampInt(w.load > 0 ? w.slip / WHEEL_STEPS.slip : w.compression / WHEEL_STEPS.compression, -0x7fff, 0x7fff));
  v.setUint16(o + 16, clampInt(w.load / WHEEL_STEPS.load, 0, 0xffff));
  v.setInt16(o + 18, clampInt((w.taken ?? 0) / WHEEL_STEPS.load, -0x7fff, 0x7fff));
  v.setInt16(o + 20, clampInt((w.bendX ?? 0) / WHEEL_STEPS.bend, -0x7fff, 0x7fff));
  v.setInt16(o + 22, clampInt((w.bendY ?? 0) / WHEEL_STEPS.bend, -0x7fff, 0x7fff));
  v.setUint8(o + 24, clampInt(w.water / WHEEL_STEPS.water, 0, 0xff));
  v.setUint8(o + 25, clampInt(w.spray / WHEEL_STEPS.spray, 0, 0xff));
}

/** `corner`: how far (m) the body has risen at this wheel. */
function getWheel(v: DataView, o: number, turned: number, corner: number): Wheel {
  const height = v.getFloat32(o + 4), load = v.getUint16(o + 16) * WHEEL_STEPS.load, shared = v.getInt16(o + 14);
  return {
    omega: v.getFloat32(o),
    height,
    spin: v.getFloat32(o + 8) + turned,
    rate: v.getInt16(o + 12) * WHEEL_STEPS.rate,
    compression: load > 0 ? height - corner : shared * WHEEL_STEPS.compression,
    slip: load > 0 ? shared * WHEEL_STEPS.slip : 0,
    load,
    taken: v.getInt16(o + 18) * WHEEL_STEPS.load,
    bendX: v.getInt16(o + 20) * WHEEL_STEPS.bend,
    bendY: v.getInt16(o + 22) * WHEEL_STEPS.bend,
    water: v.getUint8(o + 24) * WHEEL_STEPS.water,
    spray: v.getUint8(o + 25) * WHEEL_STEPS.spray,
  };
}

function ownLeaves(phys: CarPhysicsState) {
  const leaves = stateLeaves(phys as unknown as Record<string, unknown>);
  if (phys.internal?.suspension) {
    leaves.delete('internal.suspension.wheels');
    leaves.delete('internal.suspension.skid'); // (worked out anew every step)
    for (const name of BODY_FIELDS) leaves.delete(`internal.suspension.${name}`);
  }
  for (const path of leaves.keys()) if (path.startsWith('internal.wreck')) leaves.delete(path);
  const derived = { ...phys };
  refreshDerived(derived);
  for (const name of OWN_DERIVED) if (leaves.get(name) === derived[name]) leaves.delete(name);
  return leaves;
}
/** numbers without which it is no car state */
const OWN_REQUIRED = ['x', 'y', 'z', 'yaw', 'vx', 'vz', 'speed', 'gear', 'rpm', 'fuelKg'];
const OWN_PARTS = ['tire', 'ers', 'drs', 'damage', 'internal'];

const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder();

/** The leaves of a state by dotted path (plain objects are walked, anything else is a leaf). */
export function stateLeaves(obj: Record<string, unknown>, prefix = '', out = new Map<string, unknown>()): Map<string, unknown> {
  for (const [k, val] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (isObj(val)) stateLeaves(val, path, out);
    else out.set(path, val);
  }
  return out;
}

/** Leaves of an own state that do not travel in binary (JSON behind it): none for the states the physics makes. */
export function ownStateExtras(phys: CarPhysicsState): string[] {
  const leaves = ownLeaves(phys);
  for (const [path, kind] of OWN_LEAVES) if (binaryLeaf(path, leaves.get(path), kind)) leaves.delete(path);
  return [...leaves].filter(([, val]) => val !== undefined).map(([path]) => path);
}

function binaryLeaf(path: string, val: unknown, kind: LeafKind): boolean {
  if (kind === 'list') return Array.isArray(val) && val.length === OWN_LISTS[path] && val.every((x) => typeof x === 'number');
  return typeof val === (kind === 'single' ? 'number' : kind) && (kind !== 'string' || utf8.encode(val as string).length <= 255);
}

const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

/** JSON from the other side of a race, which is copied key by key into this one's objects: throws at a key that would lead
 * out of them to what all objects share. */
const parseJson = (text: string): unknown =>
  JSON.parse(text, (key, value) => {
    if (UNSAFE_KEYS.has(key)) throw new SyntaxError(`unsafe key ${key}`);
    return value;
  });

function setPath(obj: Record<string, unknown>, path: string, val: unknown): boolean {
  const keys = path.split('.');
  if (keys.some((k) => k === '' || UNSAFE_KEYS.has(k))) return false;
  let at = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i] as string;
    const next = at[k];
    if (isObj(next)) at = next;
    else {
      const made: Record<string, unknown> = {};
      at[k] = made;
      at = made;
    }
  }
  at[keys[keys.length - 1] as string] = val;
  return true;
}

export function encodeOwnState(s: OwnState): ArrayBuffer {
  const leaves = ownLeaves(s.phys);
  const suspension = s.phys.internal?.suspension;
  const mask = new Uint8Array(OWN_MASK_BYTES);
  const numbers: number[] = [];
  const singles: number[] = [];
  const flagBits = new Uint8Array(OWN_FLAG_BYTES);
  const texts: Uint8Array[] = [];
  OWN_LEAVES.forEach(([path, kind], i) => {
    const val = leaves.get(path);
    if (!binaryLeaf(path, val, kind)) return;
    leaves.delete(path);
    mask[i >> 3]! |= 1 << (i & 7);
    if (kind === 'number') numbers.push(val as number);
    else if (kind === 'single') singles.push(val as number);
    else if (kind === 'list') singles.push(...(val as number[]));
    else if (kind === 'string') texts.push(utf8.encode(val as string));
    else if (val) {
      const k = i - OWN_NUMBERS.length - OWN_SINGLES.length - Object.keys(OWN_LISTS).length;
      flagBits[k >> 3]! |= 1 << (k & 7);
    }
  });
  const rest: Record<string, unknown> = {};
  for (const [path, val] of leaves) if (val !== undefined) rest[path] = val;
  const extra = Object.keys(rest).length > 0 ? utf8.encode(JSON.stringify(rest)) : new Uint8Array(0);
  const size = OWN_HEADER + numbers.length * 8 + singles.length * 4 + OWN_FLAG_BYTES + texts.reduce((n, t) => n + 1 + t.length, 0) + 2 + extra.length;
  const buf = new ArrayBuffer(size + (suspension ? SUSPENSION_BYTES : 0));
  const v = new DataView(buf);
  const bytes = new Uint8Array(buf);
  let o = 0;
  v.setUint8(o++, OWN_TYPE);
  v.setUint8(o++, (s.ack !== null ? OWN_FLAG_ACK : 0) | (suspension ? OWN_FLAG_WHEELS : 0) | (s.phys.internal?.wreck ? OWN_FLAG_WRECK : 0) | (s.blue ? OWN_FLAG_BLUE : 0) | (Math.max(0, DUTIES.indexOf(s.duty ?? null)) << DUTY_SHIFT));
  v.setUint16(o, s.seq & 0xffff);
  o += 2;
  v.setUint16(o, (s.ack ?? 0) & 0xffff);
  o += 2;
  v.setUint16(o, clampInt(s.carId, 0, 0xffff));
  o += 2;
  v.setFloat64(o, s.time);
  o += 8;
  v.setUint16(o, s.target ? clampInt(s.target.gap / TARGET_STEPS.gap, 0, NO_TARGET - 1) : NO_TARGET);
  v.setUint16(o + 2, s.target ? clampInt(s.target.speed / TARGET_STEPS.speed, 0, 0xffff) : 0);
  o += 4;
  bytes.set(mask, o);
  o += OWN_MASK_BYTES;
  for (const x of numbers) {
    v.setFloat64(o, x);
    o += 8;
  }
  for (const x of singles) {
    v.setFloat32(o, x);
    o += 4;
  }
  bytes.set(flagBits, o);
  o += OWN_FLAG_BYTES;
  for (const t of texts) {
    v.setUint8(o++, t.length);
    bytes.set(t, o);
    o += t.length;
  }
  if (suspension) {
    for (const name of BODY_FIELDS) { v.setFloat32(o, suspension[name]); o += 4; }
    const turned = isNum(s.phys.wheelSpin) ? s.phys.wheelSpin : 0;
    for (const wheel of suspension.wheels) { putWheel(v, o, wheel, turned); o += WHEEL_BYTES; }
  }
  v.setUint16(o, extra.length);
  o += 2;
  bytes.set(extra, o);
  return buf;
}

export function decodeOwnState(data: unknown): OwnState | null {
  if (!(data instanceof ArrayBuffer) || data.byteLength < OWN_HEADER + OWN_FLAG_BYTES + 2) return null;
  const end = data.byteLength;
  const v = new DataView(data);
  let o = 0;
  if (v.getUint8(o++) !== OWN_TYPE) return null;
  const flags = v.getUint8(o++);
  const seq = v.getUint16(o);
  o += 2;
  const ack = v.getUint16(o);
  o += 2;
  const carId = v.getUint16(o);
  o += 2;
  const time = v.getFloat64(o);
  o += 8;
  const gap = v.getUint16(o);
  const target = gap === NO_TARGET ? null : { gap: gap * TARGET_STEPS.gap, speed: v.getUint16(o + 2) * TARGET_STEPS.speed };
  o += 4;
  const mask = new Uint8Array(data, o, OWN_MASK_BYTES);
  o += OWN_MASK_BYTES;
  const has = (i: number): boolean => ((mask[i >> 3] ?? 0) & (1 << (i & 7))) !== 0;
  const phys: Record<string, unknown> = {};
  let i = 0;
  for (const path of OWN_NUMBERS) {
    if (!has(i++)) continue;
    if (o + 8 > end) return null;
    setPath(phys, path, v.getFloat64(o));
    o += 8;
  }
  for (const [path, n] of [...OWN_SINGLES.map((p) => [p, 1] as const), ...Object.entries(OWN_LISTS)]) {
    if (!has(i++)) continue;
    if (o + 4 * n > end) return null;
    const got = Array.from({ length: n }, (_, k) => v.getFloat32(o + 4 * k));
    setPath(phys, path, path in OWN_LISTS ? got : got[0]);
    o += 4 * n;
  }
  if (o + OWN_FLAG_BYTES > end) return null;
  OWN_FLAGS.forEach((path, k) => {
    if (has(i + k)) setPath(phys, path, ((v.getUint8(o + (k >> 3)) >> (k & 7)) & 1) === 1);
  });
  i += OWN_FLAGS.length;
  o += OWN_FLAG_BYTES;
  for (const path of OWN_TEXTS) {
    if (!has(i++)) continue;
    if (o + 1 > end) return null;
    const n = v.getUint8(o++);
    if (o + n > end) return null;
    setPath(phys, path, fromUtf8.decode(new Uint8Array(data, o, n)));
    o += n;
  }
  if (flags & OWN_FLAG_WHEELS) {
    if (o + SUSPENSION_BYTES > end) return null;
    const suspension: Record<string, unknown> = {};
    for (const name of BODY_FIELDS) { suspension[name] = v.getFloat32(o); o += 4; }
    const wheels: Wheel[] = [];
    const turned = isNum(phys.wheelSpin) ? phys.wheelSpin : 0;
    const body = { pitch: isNum(phys.pitch) ? phys.pitch : 0, roll: isNum(phys.roll) ? phys.roll : 0 }, at = { heave: suspension.heave as number };
    for (let i = 0; i < 4; i++) { wheels.push(getWheel(v, o, turned, cornerHeight(body, at, axleGeometry(), i))); o += WHEEL_BYTES; }
    setPath(phys, 'internal.suspension', { ...suspension, wheels });
  }
  setPath(phys, 'internal.wreck', flags & OWN_FLAG_WRECK ? newWreck('barrier') : null);
  refreshDerived(phys as unknown as CarPhysicsState);
  if (o + 2 > end) return null;
  const extraLength = v.getUint16(o);
  o += 2;
  if (o + extraLength !== end) return null;
  if (extraLength > 0) {
    let rest: unknown;
    try {
      rest = parseJson(fromUtf8.decode(new Uint8Array(data, o, extraLength)));
    } catch {
      return null;
    }
    if (!isObj(rest)) return null;
    for (const [path, val] of Object.entries(rest)) if (!setPath(phys, path, val)) return null;
  }
  if (!Number.isFinite(time) || !OWN_REQUIRED.every((k) => isNum(phys[k])) || !OWN_PARTS.every((k) => isObj(phys[k]))) return null;
  return { seq, ack: flags & OWN_FLAG_ACK ? ack : null, carId, time, target, blue: (flags & OWN_FLAG_BLUE) !== 0, duty: DUTIES[(flags >> DUTY_SHIFT) & 7] ?? null, phys: phys as unknown as CarPhysicsState };
}

// ───────────────────────────── reliable messages ─────────────────────────────

/** Lobby seat as everyone sees it. */
export interface LobbyPlayer {
  playerIndex: PlayerIndex;
  name: string;
  teamId: string;
  driverId: string;
  ready: boolean;
  /** round trip to the host (ms; host: 0) */
  ping: number;
  connected: boolean;
  /** the player races as their own driver / My Team (meta/onlineEntry.ts); absent: the roster driver */
  entry?: LobbyEntry;
  /** guest: `seq` of its last pick the host has handled, taken or refused (the guest sees which it was) */
  pickSeq?: number;
}

/** A player's own driver / team as the lobby lists it: a driver in `driverId`'s seat, or a team in `teamId`'s place. */
export interface LobbyEntry {
  kind: 'driver' | 'team';
  /** driver entry: the save it comes from */
  source?: 'career' | 'myTeamDriver';
  /** driver display name */
  driver: string;
  /** team entry: its name and #rrggbb colour */
  team?: string;
  color?: string;
}

/** Race settings the host picks in the lobby. */
export interface LobbySettings {
  layoutId: string;
  /** race laps */
  laps: number;
  weather: string;
  aiCount: number;
  aiDifficulty: number;
  format: string;
  rules: LobbyRules;
  /** how the race is decided (meta/options RaceFormatChoice; absent: standard) and its option (absent: the default) */
  raceFormat?: string;
  eliminationInterval?: number;
  enduranceDuration?: number;
}

/** Race-control rules the host picks in the lobby (the other session rules stay at their defaults online). */
export type LobbyRules = Required<Pick<SessionRules, 'safetyCar' | 'redFlags' | 'formationLap' | 'aeroWake'>>;

/** The host's roster as the lobby lists it (the session config carries the full definitions). */
export interface LobbyRoster {
  teams: { id: string; name: string; color: string }[];
  drivers: { id: string; name: string; teamId: string }[];
}

export interface LobbyState {
  code: string;
  players: LobbyPlayer[];
  settings: LobbySettings;
  roster: LobbyRoster;
}

export type ClientCommand =
  /** `fuel`: an endurance race's tank (kg) after the stop (absent: the automatic fill) */
  | { cmd: 'pit'; compound: TireCompound; fuel?: number }
  | { cmd: 'cancelPit' }
  | { cmd: 'ers'; mode: ErsMode }
  /** the pit wall (race/pitWall.ts): another plan, a dummy box call, an order to the team-mate */
  | { cmd: 'plan'; id: PlanId }
  | { cmd: 'bluff' }
  | { cmd: 'order'; kind: TeamOrderKind }
  | { cmd: 'retire' };

export type NetMessage =
  /** client → host on connect */
  | { t: 'join'; version: number; name: string }
  /** host → client: refused (full / version / started) */
  | { t: 'reject'; reason: string }
  /** host → client: your seat */
  | { t: 'welcome'; playerIndex: PlayerIndex }
  | { t: 'lobby'; lobby: LobbyState }
  /** client → host: choices (setup / assists: the host runs this car's physics with them; entry: what the guest races as, absent = unchanged) */
  | { t: 'pick'; teamId: string; driverId: string; setup?: unknown; assists?: unknown; entry?: unknown; seq?: number }
  | { t: 'ready'; ready: boolean }
  /** host → all: a session begins (every player builds the same world from the config) */
  | { t: 'start'; session: number; config: SessionConfig; final: boolean }
  /** host → client: game events of a session in order */
  | { t: 'events'; session: number; seq: number; events: GameEvent[] }
  /** host → client: HUD mirror patch of a session (first one complete) */
  | { t: 'mirror'; session: number; seq: number; patch: unknown }
  | { t: 'cmd'; session: number; command: ClientCommand }
  /** host → all: the session ended with this classification */
  | { t: 'result'; session: number; result: SessionResult; final: boolean }
  | { t: 'pause'; paused: boolean }
  /** host → all: a player left (its car is now driven by the AI) */
  | { t: 'left'; playerIndex: PlayerIndex; name: string }
  /** round-trip probe; in a session the host adds every player's last round trip (ms) by playerIndex (null: none) */
  | { t: 'ping'; at: number; pings?: (number | null)[] }
  | { t: 'pong'; at: number }
  /** host → all: the room is closing (host leaves) */
  | { t: 'bye'; reason: string };

const MESSAGE_TYPES = new Set(['join', 'reject', 'welcome', 'lobby', 'pick', 'ready', 'start', 'events', 'mirror', 'cmd', 'result', 'pause', 'left', 'ping', 'pong', 'bye']);

export function encodeMessage(m: NetMessage): string {
  return JSON.stringify(m);
}

/** Parse and shape-check a reliable message; null if malformed. */
export function decodeMessage(data: unknown): NetMessage | null {
  if (typeof data !== 'string' || data.length > 4_000_000) return null;
  let v: unknown;
  try {
    v = parseJson(data);
  } catch {
    return null;
  }
  if (!isObj(v) || typeof v.t !== 'string' || !MESSAGE_TYPES.has(v.t)) return null;
  switch (v.t) {
    case 'join':
      return isInt(v.version) && typeof v.name === 'string' ? (v as NetMessage) : null;
    case 'reject':
    case 'bye':
      return typeof v.reason === 'string' ? (v as NetMessage) : null;
    case 'welcome':
      return isSeat(v.playerIndex) ? (v as NetMessage) : null;
    case 'lobby':
      return isLobby(v.lobby) ? (v as NetMessage) : null;
    case 'pick':
      return typeof v.teamId === 'string' && typeof v.driverId === 'string' && (v.seq === undefined || isInt(v.seq)) ? (v as NetMessage) : null;
    case 'ready':
      return typeof v.ready === 'boolean' ? (v as NetMessage) : null;
    case 'start':
      return isInt(v.session) && isObj(v.config) && typeof v.config.layoutId === 'string' && Array.isArray(v.config.grid) && typeof v.final === 'boolean'
        ? (v as NetMessage)
        : null;
    case 'events':
      return isInt(v.session) && isInt(v.seq) && Array.isArray(v.events) && v.events.every((e) => isObj(e) && typeof e.type === 'string') ? (v as NetMessage) : null;
    case 'mirror':
      return isInt(v.session) && isInt(v.seq) && isObj(v.patch) ? (v as NetMessage) : null;
    case 'cmd':
      return isInt(v.session) && isCommand(v.command) ? (v as NetMessage) : null;
    case 'result':
      return isInt(v.session) && isObj(v.result) && Array.isArray(v.result.rows) && typeof v.final === 'boolean' ? (v as NetMessage) : null;
    case 'pause':
      return typeof v.paused === 'boolean' ? (v as NetMessage) : null;
    case 'left':
      return isSeat(v.playerIndex) && typeof v.name === 'string' ? (v as NetMessage) : null;
    case 'ping':
      return isNum(v.at) && (v.pings === undefined || (Array.isArray(v.pings) && v.pings.length <= 4 && v.pings.every((x) => x === null || isNum(x))))
        ? (v as NetMessage)
        : null;
    case 'pong':
      return isNum(v.at) ? (v as NetMessage) : null;
    default:
      return null;
  }
}

function isCommand(v: unknown): v is ClientCommand {
  if (!isObj(v)) return false;
  switch (v.cmd) {
    case 'pit':
      return typeof v.compound === 'string' && ['soft', 'medium', 'hard', 'inter', 'wet'].includes(v.compound) && (v.fuel === undefined || isNum(v.fuel));
    case 'cancelPit':
    case 'bluff':
    case 'retire':
      return true;
    case 'plan':
      return typeof v.id === 'string' && ['A', 'B', 'C'].includes(v.id);
    case 'order':
      return typeof v.kind === 'string' && ['letBy', 'holdUp', 'swapBack'].includes(v.kind);
    case 'ers':
      return typeof v.mode === 'string' && ['none', 'medium', 'hotlap', 'overtake'].includes(v.mode);
    default:
      return false;
  }
}

function isLobby(v: unknown): v is LobbyState {
  if (!isObj(v) || typeof v.code !== 'string' || !Array.isArray(v.players) || !isObj(v.settings) || !isObj(v.roster)) return false;
  if (!Array.isArray(v.roster.teams) || !Array.isArray(v.roster.drivers)) return false;
  const s = v.settings;
  if (typeof s.layoutId !== 'string' || !isNum(s.laps) || !isNum(s.aiCount) || !isNum(s.aiDifficulty) || !isObj(s.rules)) return false;
  if ((s.raceFormat !== undefined && typeof s.raceFormat !== 'string') || [s.eliminationInterval, s.enduranceDuration].some((n) => n !== undefined && !isNum(n))) return false;
  return v.players.every(
    (p) =>
      isObj(p) &&
      isSeat(p.playerIndex) &&
      typeof p.name === 'string' &&
      typeof p.teamId === 'string' &&
      typeof p.driverId === 'string' &&
      typeof p.ready === 'boolean' &&
      (p.entry === undefined || isLobbyEntry(p.entry)) &&
      (p.pickSeq === undefined || isInt(p.pickSeq)),
  );
}

function isLobbyEntry(v: unknown): v is LobbyEntry {
  return (
    isObj(v) &&
    (v.kind === 'driver' || v.kind === 'team') &&
    (v.source === undefined || v.source === 'career' || v.source === 'myTeamDriver') &&
    typeof v.driver === 'string' &&
    (v.team === undefined || typeof v.team === 'string') &&
    (v.color === undefined || (typeof v.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(v.color)))
  );
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isInt = (v: unknown): v is number => isNum(v) && Number.isInteger(v) && v >= 0;
export const isSeat = (v: unknown): v is PlayerIndex => v === 0 || v === 1 || v === 2 || v === 3;
