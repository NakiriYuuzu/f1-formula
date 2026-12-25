/**
 * FORMULA NOVA — shared contracts (owned by the architect; feature agents must NOT edit this file).
 *
 * WORLD CONVENTIONS (see core/math.ts helpers — use them):
 * - Three.js world space, Y up, meters. Simulation runs on the XZ plane; `y` is visual elevation only.
 * - yaw (rad): forward = (sin yaw, cos yaw), right = (-cos yaw, sin yaw). Turning RIGHT => yaw decreases.
 * - Lateral offsets are signed: + = RIGHT of the driving direction. Curvature signed: + = track turns RIGHT.
 * - steer input / steer angle: + = RIGHT.
 * - Units: m, m/s, s, kg, N, W, J, rad, °C. Unit conversion for display happens in UI only.
 * - All mutable simulation state (WorldState and everything reachable from it) is PLAIN DATA:
 *   numbers, strings, booleans, null, arrays and plain objects. No class instances, Map/Set, functions
 *   or typed arrays — structuredClone(world) must produce an independent, fully working copy (flashback).
 *   BuiltTrack is static (never mutated, never inside WorldState) and may use typed arrays.
 */

import type { AIState } from '../ai/types';
import type { Four } from '../supernova/contract';
import type { CarSpec, PhysicsInternal, WheelRoad } from '../physics/types';
import type { CarRaceInternal, WorldRaceInternal } from '../race/types';

export type { AIState } from '../ai/types';
export type { CarSpec, PhysicsInternal } from '../physics/types';
export type { CarRaceInternal, WorldRaceInternal } from '../race/types';

// ───────────────────────────── enums ─────────────────────────────
export type TireCompound = 'soft' | 'medium' | 'hard' | 'inter' | 'wet';
export type WeatherKind = 'clear' | 'overcast' | 'lightRain' | 'heavyRain';
export type TimeOfDay = 'day' | 'dusk' | 'night';
export type Biome = 'desert' | 'temperate' | 'city' | 'coastal' | 'autumn' | 'tropical';
export type SurfaceKind = 'asphalt' | 'kerb' | 'grass' | 'gravel' | 'runoff' | 'pitlane';
export type ErsMode = 'none' | 'medium' | 'hotlap' | 'overtake';
export type SessionKind = 'practice' | 'qualifying' | 'race' | 'timeTrial';
export type GameMode = 'grandPrix' | 'timeTrial' | 'career' | 'myTeam' | 'story' | 'splitScreen';
export type CameraMode = 'chase' | 'chaseFar' | 'tcam' | 'cockpit' | 'nose' | 'tv';
/** Tiers of the WebGL edition, and what automatic quality picks from. */
export type QualityLevel = 'low' | 'medium' | 'high' | 'ultra';
/** What the player picks. Only the WebGPU renderer has the last one, see webglLevel(). */
export type QualityPreset = QualityLevel | 'extreme';
/** One thing of the picture that the player may set apart from the preset. See core/graphics.ts. */
export type GraphicsItemId =
  | 'resolution' | 'scale' | 'frameRate' | 'antialias' | 'bloom' | 'sharpen' | 'motionBlur' | 'blur' | 'lens'
  | 'sunShadows' | 'lampShadows' | 'occlusion' | 'reflections' | 'sky'
  | 'materials' | 'land' | 'trees' | 'grass' | 'people'
  | 'smoke' | 'rain' | 'marks' | 'debris';
export type RacingLineMode = 'off' | 'corners' | 'full';
export type GearboxMode = 'auto' | 'manual';
export type TractionControl = 'off' | 'medium' | 'full';
export type BrakingAssist = 'off' | 'low' | 'high';
export type DamageLevel = 'off' | 'reduced' | 'full';
export type SpeedUnit = 'kmh' | 'mph';
/** Incident frequency: off = no incidents / neutralisations at all. */
export type SafetyCarSetting = 'off' | 'reduced' | 'standard' | 'increased';
/**
 * Race-control state of a race session:
 * green = racing; formation = formation lap; vsc / vscEnding = virtual safety car (ending = ~10 s warning);
 * sc = safety car deployed; scEnding = "safety car in this lap" (lights off, until the leader crosses the Line);
 * red = race suspended (cars regroup on the grid, then a standing restart).
 */
export type RaceControlMode = 'green' | 'formation' | 'vsc' | 'vscEnding' | 'sc' | 'scEnding' | 'red';
/** Flag shown to one car (HUD). */
export type CarFlag = 'none' | 'green' | 'yellow' | 'doubleYellow' | 'blue' | 'vsc' | 'sc' | 'red';
/**
 * Where the safety car procedure stands (FIA 2023, Article 55): 'joining' ordered out, on its way through the pit lane;
 * 'out' on the track, the field lines up behind it; 'lapped' the lapped cars go past; 'inThisLap' lights out, it comes in
 * at the end of the lap; 'in' back in the pit lane, each car races again once it has crossed the Line.
 */
export type SafetyCarStage = 'joining' | 'out' | 'lapped' | 'inThisLap' | 'in';
/**
 * What the procedure asks of one car: 'queue' keep its place in the line; 'waved' go past the safety car (its green light),
 * nobody else; 'unlap' go past the cars on the lead lap and the safety car; 'restart' keep its place until it has crossed
 * the Line.
 */
export type SafetyCarDuty = 'queue' | 'waved' | 'unlap' | 'restart';

// ───────────────────────────── static data ─────────────────────────────
/** Colors are '#rrggbb'. */
/**
 * Livery layout. 'classic' … 'fade' paint the whole body; the bare-carbon layouts ('arrow' … 'blend') leave part of
 * the lower bodywork as bare carbon (at least 55 % of the body stays painted).
 */
export type LiveryPattern =
  | 'classic'
  | 'stripe'
  | 'chevron'
  | 'split'
  | 'fade'
  | 'arrow'
  | 'sweep'
  | 'tail'
  | 'shard'
  | 'duo'
  | 'flank'
  | 'solid'
  | 'blend';

/** Paint finish of the livery material; default 'gloss'. */
export type LiveryFinish = 'gloss' | 'satin' | 'matte';

/** Optional per-part colours ('#rrggbb') painted over the pattern; an unset part keeps the default look. */
export interface LiveryParts {
  /** bodywork ahead of the cockpit (nose cone) */
  nose?: string;
  /** top of the bodywork behind the cockpit (engine cover, airbox) + shark fin */
  engineCover?: string;
  /** sides of the bodywork along the sidepods */
  sidepods?: string;
  /** lower sides of the whole bodywork, above the carbon underside */
  lower?: string;
  /** halo hoop + centre pillar (default primary) */
  halo?: string;
  /** front wing endplates + upper flaps (default primary) */
  frontWing?: string;
  /** rear wing endplates (default primary) */
  rearWing?: string;
  /** rear wing flap (default secondary) */
  rearFlap?: string;
}

export interface Livery {
  primary: string;
  secondary: string;
  accent: string;
  /** paint layout on the bodywork; default 'classic' */
  pattern?: LiveryPattern;
  /** roster packs: colours of individual parts */
  parts?: LiveryParts;
  finish?: LiveryFinish;
  /** roster packs: the team's colour on the HUD and in the menus (timing tower, minimap, chips, radio), for teams whose
   *  bodywork shares its primary with another team (white / silver cars); the car keeps its livery. Default primary. */
  ident?: string;
}

export interface TeamDef {
  id: string;
  name: string;
  /** 3 uppercase letters */
  shortName: string;
  livery: Livery;
  /** fictional HQ */
  base: string;
  /** fictional power-unit supplier */
  powerUnit: string;
  /** car ratings 0..1 (front-runner ≈ 0.97-1.0, back-marker ≈ 0.86) */
  rating: { aero: number; power: number; chassis: number; reliability: number };
  /** how much of the field's normal downforce loss the car takes in another car's wake; 1 when missing, above 1 loses more */
  dirtyAir?: number;
  /** drag of the bodywork against the ratings' own; 1 when missing */
  drag?: number;
  driverIds: [string, string];
}

/** Car parts developed in season modes (meta/development.ts); 0..5 levels each. */
export type CarPartId =
  | 'frontWing' | 'rearWing' | 'floor' | 'suspension' | 'powerUnit'
  | 'ers' | 'gearbox' | 'brakes' | 'weight' | 'reliability';
/** Achieved development per part, 0..5 (a level that only partly succeeded adds 0.5). Missing = 0. */
export type CarPartGains = Partial<Record<CarPartId, number>>;

export interface DriverDef {
  id: string;
  firstName: string;
  lastName: string;
  /** 3 uppercase letters */
  abbr: string;
  /** 1..99, unique on the grid */
  number: number;
  /** ISO 3166-1 alpha-3, e.g. 'TWN' */
  nationality: string;
  /** '' for free agents / reserves */
  teamId: string;
  /** 0..1 */
  skill: { pace: number; racecraft: number; awareness: number; wet: number; consistency: number };
  helmet: Livery;
}

export interface TrackControlPoint {
  x: number;
  z: number;
  /** elevation (m), default 0. Original circuits keep grades ≤ 5 %; real circuits follow the measured profile. */
  y?: number;
  /** total road width (m) at this point; default TrackDef.width */
  width?: number;
}

export interface TrackDef {
  /** kebab-case, unique */
  id: string;
  /** display name (zh-TW): fictional for original circuits, place-name based for real ones */
  name: string;
  location: string;
  country: string;
  biome: Biome;
  timeOfDay: TimeOfDay;
  /** street circuit: barriers close to the road */
  street: boolean;
  /**
   * Closed loop of control points in DRIVING ORDER (centripetal Catmull-Rom through all points).
   * points[0] must lie in the middle of the main straight: it is the start/finish line (s = 0).
   */
  points: TrackControlPoint[];
  /** default road width (m), 12..16 for the original circuits, 10..16 for real circuits (validated by track/validate.ts) */
  width: number;
  /** laps for a 100 % race distance */
  fullLaps: number;
  /** lap fractions (0..1) where sector 2 and sector 3 begin */
  sectors: [number, number];
  /** lap fractions (0..1) in driving direction; may wrap through 0 */
  drsZones: { detection: number; activation: number; end: number }[];
  /** pit lane along the main straight; lap fractions, entry before the line (e.g. 0.95), exit after it (e.g. 0.05) */
  pit: { side: 'left' | 'right'; entry: number; exit: number; box: number; speedLimitKmh?: number };
  /** short zh-TW blurb for menus */
  description: string;
  /** Real-world circuit metadata. Absent on the original fictional circuits. */
  real?: RealCircuitInfo;
  /** Per-circuit scenery look over the biome's own (absent = the biome look). */
  look?: TrackLook;
}

/** Scenery tones of one circuit; every field is optional and an absent one keeps the biome default. */
export interface TrackLook {
  /** colour multiplier (sRGB hex, '#ffffff' = none) of the grass and ground: verge, terrain, far ground and backdrop hills */
  grass?: string;
  /** weight multipliers of the biome's plant species by name (temperate: pine, spruce, oak, bush); unnamed ones keep 1 */
  trees?: Record<string, number>;
  /** air over the circuit: horizon haze colour (sRGB hex) and how much of the horizon it takes (0..1), fog distance multiplier (< 1 = hazier), extra clear-sky cloud cover (0..1) */
  air?: { haze?: string; amount?: number; fog?: number; cloud?: number };
}

/** A named place along a real circuit, in forward lap fractions (reverse layouts convert them). */
export interface TrackFeature {
  /**
   * 'tunnel' = covered road from `at` to `end`; 'bridge' = structure spanning the road at `at`;
   * 'landmark' = scenery next to the road at `at` (renderer looks up `name`).
   */
  kind: 'tunnel' | 'bridge' | 'landmark';
  at: number;
  /** tunnel end (lap fraction) */
  end?: number;
  /** side of the road in the forward driving direction */
  side?: 'left' | 'right';
  /** distance (m) from the centre line to the landmark's near edge */
  offset?: number;
  /** renderer id in kebab-case, e.g. 'marina', 'ferris-wheel', 'observation-tower', 'hotel-bridge' */
  name: string;
  /** zh-TW label for menus / info panels */
  label?: string;
}

export interface RealCircuitInfo {
  /** official lap length (m) */
  length: number;
  /** official number of turns */
  turns: number;
  /** clockwise / anticlockwise in the forward layout */
  direction: 'clockwise' | 'anticlockwise';
  /** first world-championship Grand Prix year */
  firstGrandPrix: number;
  /** data attribution, e.g. 'Centre line © OpenStreetMap contributors (ODbL); elevation: EU-DEM via OpenTopoData' */
  source: string;
  features?: TrackFeature[];
}

/** Layout = a TrackDef driven forward or in reverse. id = def.id or `${def.id}-rev`. */
export interface LayoutInfo {
  id: string;
  defId: string;
  reverse: boolean;
  displayName: string;
}

export interface TrackCorner {
  /** 1-based in driving order */
  number: number;
  startS: number;
  apexS: number;
  endS: number;
  /** 1 = right-hander, -1 = left-hander */
  direction: 1 | -1;
  /** reference speed at apex (m/s) */
  minSpeed: number;
}

/** Static, pre-sampled track. Arrays have length `count`, samples ~`spacing` m apart, index 0 at s = 0. */
export interface BuiltTrack {
  id: string;
  def: TrackDef;
  reverse: boolean;
  displayName: string;
  length: number;
  count: number;
  spacing: number;
  px: Float64Array;
  py: Float64Array;
  pz: Float64Array;
  /** unit forward (driving direction) */
  tx: Float64Array;
  tz: Float64Array;
  /** unit right = (-tz, tx) */
  rx: Float64Array;
  rz: Float64Array;
  /** cumulative distance at each sample */
  s: Float64Array;
  /** signed curvature 1/m (+ = turns right) */
  curvature: Float64Array;
  /** how sharply the road bends upwards (1/m), negative over a crest */
  bend: Float64Array;
  /** half road width (m) */
  halfWidth: Float64Array;
  /** kerb width beyond the road edge (m), 0 = no kerb */
  kerbLeft: Float64Array;
  kerbRight: Float64Array;
  /** distance from road edge to barrier (m) on each side */
  runoffLeft: Float64Array;
  runoffRight: Float64Array;
  /** runoff surface: 0 grass, 1 gravel, 2 asphalt */
  runoffSurfaceLeft: Uint8Array;
  runoffSurfaceRight: Uint8Array;
  /** lateral offset (m, + right) of the optimal racing line */
  racingLine: Float64Array;
  /** reference target speed (m/s) on the racing line: dry, soft tyres, the fastest car (track/speedProfile.ts referenceCar), no DRS */
  speedProfile: Float64Array;
  /**
   * Grade separation: 1 where this sample is the UPPER road over another part of the lap that crosses it in XZ with
   * an elevation difference ≥ GRADE_CLEARANCE (track/crossings.ts), plus a short margin each side; else 0.
   * Deck samples have close parapet walls (runoff ≤ 3 m), do not pull the terrain up, and the other section is
   * ignored by barrier clamping. All zeros on tracks without a crossing.
   */
  deck: Uint8Array;
  /** s (m) where sectors 1, 2, 3 begin; sectorStarts[0] === 0 */
  sectorStarts: [number, number, number];
  /** s (m) in driving direction; zone may wrap (end < activation) */
  drsZones: { detection: number; activation: number; end: number }[];
  pit: {
    /** +1 = pit lane on the right of the driving direction, -1 = left */
    side: 1 | -1;
    /** s (m) where cars leave the racing surface (before the line) */
    entry: number;
    /** s (m) where cars rejoin (after the line) */
    exit: number;
    /** s (m) of the centre of the pit-box row */
    box: number;
    /** signed lateral offset (m) of the pit-lane centre line in the straight part of the pit zone */
    laneOffset: number;
    /** signed lateral offset (m) of the pit wall separating track and pit lane */
    wallOffset: number;
    /** m/s (80 km/h) */
    speedLimit: number;
    /** pit lane length (m), entry→exit */
    laneLength: number;
  };
  corners: TrackCorner[];
  /** lap time (s) of the reference speed profile */
  referenceLapTime: number;
  bounds: { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number };
}

export interface TrackProjection {
  index: number;
  s: number;
  /** signed lateral offset from centre line (+ right) */
  lateral: number;
  halfWidth: number;
  surface: SurfaceKind;
  /** centre-line elevation at s */
  height: number;
  /** distance from centre line to the barrier on the side the point is on (positive) */
  wallDistance: number;
  /** track yaw at s */
  heading: number;
}

// ───────────────────────────── settings / setup ─────────────────────────────
export interface Assists {
  braking: BrakingAssist;
  abs: boolean;
  traction: TractionControl;
  gearbox: GearboxMode;
  racingLine: RacingLineMode;
  /** automatic ERS mode management */
  ersAssist: boolean;
  /** automatically open DRS when available */
  drsAssist: boolean;
  /** behind the safety car, hold the queue speed (throttle cut, light braking): no passing the car ahead / the safety car */
  scLimiter: boolean;
  /**
   * pit autopilot: drive the whole pit visit (entry road → box → exit road). Off = the driver drives the pit lane
   * (limiter between the speed-limit lines, speeding penalised); only the box stop itself is automatic.
   */
  pitAssist: boolean;
}

/** Car setup. Ranges & zh-TW labels live in core/defaults.ts SETUP_RANGES. */
export interface CarSetup {
  /** 0..50 */
  frontWing: number;
  /** 0..50 */
  rearWing: number;
  /** 10..100 (% lock on throttle) */
  diffOnThrottle: number;
  /** 50..70 (% front) */
  brakeBias: number;
  /** 1..11 soft..stiff */
  suspension: number;
  /** 1..11 low..high */
  rideHeight: number;
  /** 1..11 low..high */
  tyrePressure: number;
}

export type KeyAction =
  | 'throttle'
  | 'brake'
  | 'steerLeft'
  | 'steerRight'
  | 'shiftUp'
  | 'shiftDown'
  | 'drs'
  | 'overtake'
  | 'ersCycle'
  | 'limiter'
  | 'camera'
  | 'lookBack'
  | 'pause'
  | 'flashback'
  | 'mfd'
  | 'pitRequest'
  | 'fullscreen'
  | 'hud';

/**
 * How a touch player steers. `drag`: a horizontal drag in the left thumb zone (a virtual stick). `tilt`: rolling the
 * device like a wheel (motion sensor). `buttons`: ◀ ▶ held through the keyboard steering ramp.
 */
export type TouchSteering = 'drag' | 'tilt' | 'buttons';

/** Device geometry from the media queries in src/app/device.ts. Every non-desktop form has a coarse primary pointer. */
export type DeviceForm = 'desktop' | 'tablet' | 'phone';

export interface Settings {
  quality: QualityPreset;
  /**
   * The game maintains `quality` (a first pick for this GPU, then steps down when races run slow) until the player turns it
   * off or picks a preset. It never touches `graphics`. Absent in settings saved before it existed: those keep the saved tier.
   */
  qualityAuto?: boolean;
  /** what the player set apart from the preset: a level of that item in the renderer's table (core/graphics.ts) */
  graphics: Partial<Record<GraphicsItemId, string>>;
  showFps: boolean;
  /** vertical FOV in degrees for chase cams, 50..90 */
  fov: number;
  masterVolume: number;
  engineVolume: number;
  sfxVolume: number;
  uiVolume: number;
  /** background music level 0..1 */
  musicVolume: number;
  /** original synthesized tracks, the optional local playlist (public/music/, git-ignored), a user-selected local file
   * (kept in IndexedDB), YouTube videos / playlists (`musicYoutube` + `musicYoutubeExtra`), or silence */
  musicSource: 'original' | 'bundled' | 'custom' | 'youtube' | 'off';
  /** YouTube link pasted by the player for musicSource 'youtube' ('' = none) */
  musicYoutube: string;
  /** more YouTube links, played in turn after `musicYoutube` (the whole list loops) */
  musicYoutubeExtra: string[];
  /** keep playing (ducked) during sessions and replays */
  musicInRace: boolean;
  units: SpeedUnit;
  defaultCamera: CameraMode;
  cameraShake: boolean;
  /** no shaking, leaning or widening view; until the player chooses, what the system asks for */
  reduceMotion: boolean;
  /** 0.5..1.5 */
  steeringSensitivity: number;
  /** gamepad stick deadzone 0..0.3 */
  deadzone: number;
  vibration: boolean;
  /** only read on touch devices */
  touchSteering: TouchSteering;
  /** Player 1 bindings: KeyboardEvent.code values */
  keyBindings: Record<KeyAction, string[]>;
  /** Player 2 (split-screen) bindings: KeyboardEvent.code values */
  keyBindingsP2: Partial<Record<KeyAction, string[]>>;
  hud: { minimap: boolean; tower: boolean; telemetry: boolean; radio: boolean };
}

// ───────────────────────────── per-car simulation state ─────────────────────────────
export interface ControlInput {
  /** 0..1 */
  throttle: number;
  /** 0..1 */
  brake: number;
  /** how far the wheel is turned: -1..1 of the lock at this speed (physics/steering.ts), + = right */
  steer: number;
  /** angle of the front wheels (rad, + = right) an AI car asks for in place of `steer` */
  wheel?: number;
  /** ONE-SHOT flags: true for exactly one simulation step, then cleared by the producer */
  shiftUp: boolean;
  shiftDown: boolean;
  drsPressed: boolean;
  ersCycle: boolean;
  limiterToggle: boolean;
  /** held: overtake mode (full ERS deployment) */
  overtakeHeld: boolean;
}

export interface TireState {
  compound: TireCompound;
  /** 0 = new .. 1 = destroyed */
  wear: number;
  /** tread (surface) and carcass temperatures °C (FL, FR, RL, RR): physics/heat.ts */
  tread: Four<number>;
  carcass: Four<number>;
  /** graining (cold rubber torn up, wears off again) and blistering (overheated, stays) of the front and rear pair, 0..1 */
  graining: [number, number];
  blistering: [number, number];
  /** laps on this set */
  laps: number;
}

export interface ErsState {
  /** battery state of charge 0..1 */
  charge: number;
  mode: ErsMode;
  /** J deployed / harvested in the current lap */
  deployedLap: number;
  harvestedLap: number;
  /** runtime-granted: overtake mode may be used (not under yellow, VSC, safety car or red) */
  overtakeAvailable: boolean;
  /** physics-reported: overtake mode currently deploying */
  overtakeActive: boolean;
}

export interface DrsState {
  /** runtime: car may open DRS in the next activation zone */
  eligible: boolean;
  /** runtime: car is inside an activation zone and eligible right now */
  available: boolean;
  /** physics: flap open (opened by input.drsPressed or drsAssist while available, closed by braking or leaving zone) */
  open: boolean;
}

export interface DamageState {
  /** 0 = intact .. 1 = destroyed */
  frontWing: number;
  rearWing: number;
  floor: number;
  /** suspension / structure from heavy impacts: bent costs grip, 1 = broken (no drive, the car retires); a pit stop
   * only straightens a bent one back to a small residual bend, never fully (the red-flag suspension repairs it fully,
   * for a car still running) */
  suspension: number;
}

export interface CarPhysicsState {
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** visual only (radians, + nose up / + roll right side down) */
  pitch: number;
  roll: number;
  /** world-space velocity */
  vx: number;
  vz: number;
  /** rad/s (turning right => negative) */
  yawRate: number;
  /** |v| m/s */
  speed: number;
  /** velocity in car frame: forward / right components */
  vLong: number;
  vLat: number;
  /** front wheel angle (rad, + right) actually applied */
  steerAngle: number;
  /** applied after assists/limiter, 0..1 */
  throttle: number;
  brake: number;
  /** -1 = R, 0 = N, 1..8 */
  gear: number;
  rpm: number;
  /** accumulated wheel rotation (rad) for rendering */
  wheelSpin: number;
  /** slip angles (rad) and rear longitudinal slip ratio, for audio/smoke/TC */
  slipAngleFront: number;
  slipAngleRear: number;
  slipRatio: number;
  /** 0..1 brake lock intensity */
  lockup: number;
  /** body accelerations in g (lat + = right) */
  gLat: number;
  gLong: number;
  tire: TireState;
  /** brake disc temperatures °C (FL, FR, RL, RR) */
  discs: Four<number>;
  fuelKg: number;
  ers: ErsState;
  drs: DrsState;
  damage: DamageState;
  /** corner the damage shows at (0 FL, 1 FR, 2 RL, 3 RR): where the hit that did the most landed, by the suspension
   * bend once it is bent (physics/collision.ts applyImpactDamage) */
  damageCorner: number;
  /** wheels torn off their corner, hanging on their tethers: one bit each (FL 1, FR 2, RL 4, RR 8); absent = none */
  torn?: number;
  /** pit-lane speed limiter engaged */
  limiter: boolean;
  /** last collision impulse (N·s), decays to 0; for audio/fx */
  impact: number;
  /** written by the race runtime from the latest projection */
  surface: SurfaceKind;
  trackIndex: number;
  s: number;
  lateral: number;
  internal: PhysicsInternal;
}

/** Aerodynamic wake a car runs in (cars close ahead, in line): multipliers on its drag (tow, < 1; a car that is followed can
 * have more than 1) and front / rear downforce (dirty air, < 1), and the speed of the air past it as a share of its own. */
export interface AeroWake {
  drag: number;
  frontDownforce: number;
  rearDownforce: number;
  air: number;
}

export interface PhysicsEnv {
  pitSpeedLimit?: number; // m/s
  /** road and water under each wheel */
  wheelRoad: WheelRoad;
  /** track rubber-in 0..1 (slight grip gain) */
  rubber: number;
  /** track temperature °C */
  trackTemp: number;
  /** air temperature °C; absent = ten degrees below the track's */
  airTemp?: number;
  assists: Assists;
  /** braking-assist target speed (m/s) for the upcoming corner, null = no limit */
  assistTargetSpeed: number | null;
  /** 0 disables tyre wear, 1 normal */
  wearMultiplier: number;
  /** 0 disables fuel use, 1 normal */
  fuelMultiplier: number;
  /** 0 = no damage, 0.5 = reduced, 1 = full */
  damageMultiplier: number;
  /** extra grip/power scaling for AI difficulty or My Team upgrades; 1 = neutral */
  performanceScale: number;
  /** aerodynamic wake of the cars ahead; absent = clean air */
  wake?: AeroWake;
}

export type CarStatus = 'grid' | 'running' | 'pitting' | 'finished' | 'retired';

export type PitPhase = 'none' | 'entry' | 'lane' | 'stopped' | 'exit';

/** A slip of the pit crew at a tyre change: a wheel gun jams, a jack fails. */
export type PitFault = 'gun' | 'jack';

export interface PitWork {
  kind: 'penalty' | keyof DamageState | 'fuel' | 'tyres';
  /** the tyre change has gone wrong (absent until it shows) */
  fault?: PitFault;
  /** the same from the first moment of the change: for the picture of the crew alone, nobody is told of it */
  trouble?: PitFault;
  activeSeconds: number;
  progress: number;
  left: number;
  corner: number;
  compound: TireCompound;
  /** length of this job, and of the change of tyres that ends the stop (s) */
  seconds: number;
  tyres: number;
}

export interface PitState {
  /** box at the next pit entry */
  requested: boolean;
  nextCompound: TireCompound;
  phase: PitPhase;
  /** remaining stationary time while phase === 'stopped' */
  timer: number;
  stops: number;
  /** s (m) of this car's pit box */
  boxS: number;
  /** endurance race: fuel (kg) in the tank after the next stop; undefined = the automatic fill (race/endurance.ts) */
  fuelTarget?: number;
}

export interface PenaltyState {
  /** time penalties imposed (s); what is not served in the pit lane (servedSec) is added to the race time */
  timeSec: number;
  /** seconds of timeSec already served stationary at a pit stop (FIA B1.9.6 b) */
  servedSec: number;
  /** disqualified (black flag, tyre rule): no classification, no points */
  disqualified: boolean;
  trackLimitWarnings: number;
  /** zh-TW lines for results */
  log: string[];
}

export interface CarTiming {
  /** current lap being driven, 1-based (0 while on the grid / before the first line crossing) */
  lap: number;
  lapsCompleted: number;
  /** monotonic race distance = lapsCompleted * length + distance since line (may start negative on the grid) */
  progress: number;
  /** world time the current lap started */
  lapStart: number;
  currentLapTime: number;
  lastLap: number | null;
  bestLap: number | null;
  /** 0, 1, 2 */
  sector: number;
  /** sector times of the current lap (null = not yet) */
  sectors: (number | null)[];
  lastSectors: (number | null)[];
  bestSectors: (number | null)[];
  lapValid: boolean;
  /** 1-based classification position */
  position: number;
  gridPosition: number;
  /** seconds behind leader (same lap); see lapsDown */
  gapToLeader: number;
  /** seconds to the car directly ahead */
  interval: number;
  lapsDown: number;
  /** world time the car took the chequered flag (null = not finished) */
  finishTime: number | null;
  topSpeed: number;
}

export interface CarEntry {
  /** index into WorldState.cars */
  id: number;
  driverId: string;
  teamId: string;
  /** -1 = AI, 0–3 = human player index (0 / 1 local split-screen; online up to four) */
  playerIndex: -1 | PlayerIndex;
  displayName: string;
  abbr: string;
  number: number;
  livery: Livery;
  phys: CarPhysicsState;
  spec: CarSpec;
  setup: CarSetup;
  assists: Assists;
  /** AI brain (also present for humans: used by pit-lane autopilot); plain data */
  ai: AIState;
  timing: CarTiming;
  pit: PitState;
  penalties: PenaltyState;
  status: CarStatus;
  race: CarRaceInternal;
  /** flags / neutralisation state shown to this car */
  flags: CarFlagState;
}

export interface CarFlagState {
  /** most important flag for this car right now (HUD) */
  shown: CarFlag;
  /** minimum time under the VSC, and behind the safety car at first (s): ≥ 0 within it, < 0 too fast; null: none applies */
  delta: number | null;
  /** an illegal overtake (under SC / VSC / yellow / formation) must be undone within timeLeft seconds, else a penalty */
  giveBack: { carId: number; timeLeft: number } | null;
  /** what the safety car procedure asks of this car; null: nothing, it may race */
  duty: SafetyCarDuty | null;
  /** black-and-orange flag (dangerous damage, must pit for repairs): control-line crossings left before the black
   * flag; null = not shown. Optional: absent in older worlds = not shown */
  blackOrange?: { crossingsLeft: number } | null;
  /** marshal posts passed under the blue flag with the lapping car right behind (RULEBOOK.flags.blue) */
  bluePosts?: number;
  /** race with the mandatory-stop rule: this car has not used two dry compounds yet (HUD reminder) */
  mandatoryStop?: boolean;
}

// ───────────────────────────── session / world ─────────────────────────────
/** Human player index: 0 / 1 on one computer (split-screen), up to 3 in an online session. */
export type PlayerIndex = 0 | 1 | 2 | 3;

/** Pit plans of a car (ai/plans.ts). */
export type PlanId = 'A' | 'B' | 'C';

/** What a driver is asked to do for the team-mate (race/pitWall.ts): let it by, hold the pack up behind it, give a place back. */
export type TeamOrderKind = 'letBy' | 'holdUp' | 'swapBack';

export interface PlayerSlot {
  playerIndex: PlayerIndex;
  driverId: string;
  teamId: string;
  setup: CarSetup;
  assists: Assists;
  /** race: the pit plan picked before the start (absent = A) */
  plan?: PlanId;
}

export interface GridEntry {
  driverId: string;
  teamId: string;
  playerIndex: -1 | PlayerIndex;
  startCompound: TireCompound;
  /** 1-based qualifying position where the car starts from another one (tyre sets follow it) */
  qualified?: number;
}

/** The weather turns to `kind` from this share of the session (0..1) on. */
export interface WeatherChange {
  at: number;
  kind: WeatherKind;
}

export interface SessionRules {
  tyreWear: boolean;
  fuel: boolean;
  damage: DamageLevel;
  trackLimits: boolean;
  /** race: at least one stop with a different dry compound (dry races only) */
  mandatoryPitStop: boolean;
  /** -1 = unlimited, 0 = disabled */
  flashbacks: number;
  /** allow AI cars to collide with each other / the player */
  collisions: boolean;
  /** race incidents & neutralisations (yellow flags, VSC, safety car). undefined = 'off' (legacy configs) */
  safetyCar?: SafetyCarSetting;
  /** severe incidents may red-flag the race (standing restart from the grid). undefined = false */
  redFlags?: boolean;
  /** race starts with a formation lap, then cars park on the grid for the lights. undefined = false */
  formationLap?: boolean;
  /** race: aerodynamic wake behind other cars (tow, dirty air; race/wake.ts). undefined = true */
  aeroWake?: boolean;
}

export interface GhostData {
  layoutId: string;
  lapTime: number;
  driverId: string;
  teamId: string;
  /** sample interval (s) */
  dt: number;
  /** flattened [x, y, z, yaw] per sample, sample i at time i*dt from the lap start */
  samples: number[];
}

export interface StoryObjective {
  kind: 'finishAtOrAbove' | 'gainPositions' | 'beatDriver' | 'lapUnder' | 'noPenalties';
  /** position / count / lap seconds depending on kind */
  value: number;
  /** for beatDriver */
  driverId?: string;
  /** zh-TW objective text */
  text: string;
}

export interface SessionConfig {
  mode: GameMode;
  kind: SessionKind;
  layoutId: string;
  /** race laps (race only, ≥ 1) */
  laps: number;
  /** practice / qualifying time limit (s); null = unlimited (time trial) */
  timeLimit: number | null;
  /** qualifying: max timed laps (one-shot = 1) */
  qualifyingLaps: number;
  weather: WeatherKind;
  dynamicWeather: boolean;
  /** race kind only: the changes to come, instead of a random forecast */
  forecast?: WeatherChange[];
  timeOfDay: TimeOfDay;
  /** 0..110 */
  aiDifficulty: number;
  players: PlayerSlot[];
  /** every car on track, in starting order (index 0 = pole). Time trial / practice: only player(s). */
  grid: GridEntry[];
  /** teams/drivers available to this session (static data + custom My Team / career player) */
  teams: TeamDef[];
  drivers: DriverDef[];
  rules: SessionRules;
  seed: number;
  ghost: GhostData | null;
  objective: StoryObjective | null;
  /** race kind only: sprint race (short distance, SPRINT_POINTS, no mandatory stop). undefined = false */
  sprint?: boolean;
  /** season modes: achieved part development per team id (meta/development.ts). undefined / missing team = none */
  development?: Record<string, CarPartGains>;
  /** race kind only: how the race is run and decided. undefined = a standard race over `laps` */
  raceFormat?: RaceFormat;
}

/** A race run by another rule than the distance (SessionConfig.raceFormat). */
export type RaceFormat = EliminationFormat | EnduranceFormat;

/**
 * Endurance race: `duration` seconds of racing from lights out, then the leader's lap is the last; classified by laps,
 * then time. The tank does not hold the distance: cars refuel at their stops.
 */
export interface EnduranceFormat {
  kind: 'endurance';
  /** seconds of racing (the clock runs under the safety car and the VSC, and stops under a red flag) */
  duration: number;
}

/** A countdown on world time (SessionState.endurance; EliminationState has the same two fields). */
export interface RaceClock {
  /** world time it runs out while it runs */
  dueAt: number;
  /** seconds left while it is stopped; null = running */
  held: number | null;
}

/**
 * Elimination race: every `interval` seconds of green-flag racing the car last in the running order is out; the last
 * car left wins. No lap target.
 */
export interface EliminationFormat {
  kind: 'elimination';
  /** seconds of green-flag racing between two eliminations */
  interval: number;
  /** seconds of green-flag racing from lights out to the first elimination */
  grace: number;
}

/** Elimination race clock and outcome (SessionState.elimination). */
export interface EliminationState {
  /** world time the next elimination is due while the countdown runs */
  dueAt: number;
  /** seconds left while the countdown is frozen (before the start, under SC / VSC / red flag); null = running */
  held: number | null;
  /** car ids in the order they were eliminated, first out first */
  out: number[];
}

/**
 * pre → (formation → pre) → lights → running → chequered → finished.
 * 'formation': formation lap in progress (cars released, no timing); a red-flag restart goes running → lights → running.
 */
export type SessionPhase = 'pre' | 'formation' | 'lights' | 'running' | 'chequered' | 'finished';

/** The safety car (a separate vehicle, not in WorldState.cars). Pose valid only while onTrack. */
export interface SafetyCarState {
  /** null: not in use (or on its way out of the scene with every car racing again) */
  stage: SafetyCarStage | null;
  onTrack: boolean;
  /** light bar flashing (deployed); off = "safety car in this lap" */
  lightsOn: boolean;
  /** the side of the road it keeps to while it lets cars by (as lateral: +1 right); 0: on its line */
  aside: -1 | 0 | 1;
  s: number;
  lateral: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  speed: number;
  /** accumulated wheel rotation (rad) for rendering */
  wheelSpin: number;
}

export interface RaceControlState {
  mode: RaceControlMode;
  /** world time the current mode began */
  since: number;
  /** per sector (length 3): 0 = green, 1 = yellow, 2 = double yellow */
  sectorFlags: number[];
  /** zh-TW description of the current neutralisation / latest incident ('' = none), e.g. '第 7 彎有車輛停在賽道上' */
  reason: string;
  /** DRS stays disabled until the leader starts this lap after a restart (0 = no lock) */
  drsLockUntilLap: number;
  /** neutralisations so far this session */
  counts: { sc: number; vsc: number; red: number };
  safetyCar: SafetyCarState;
  /** the race is stopped, from the red flag to the restart (null / undefined = it is not) */
  red?: RedFlagState | null;
  /** contacts the stewards look at (src/race/stewards.ts) */
  stewards?: StewardCase[];
  /** foam markers that cars have run through (indices of src/race/markers.ts) */
  brokenMarkers?: number[];
}

/**
 * Red flag: 'return' the cars drive back to the pit lane, 'work' ten minutes on the clock there, 'lap' behind the safety
 * car to the restart, 'over' too few laps are left and the race ends here.
 */
export interface RedFlagState {
  stage: 'return' | 'work' | 'lap' | 'over';
  /** world time the stage ends at the latest */
  until: number;
  /** wet: the race goes on at the line, without the grid */
  rolling: boolean;
}

/** A contact between two cars. The outcome follows from `off`: nobody → a racing incident, else those cars are noted. */
export interface StewardCase {
  at: number;
  lap: number;
  cars: [number, number];
  /** cars with no tyre left on the track at the contact */
  off: number[];
  published: boolean;
}

export interface SessionState {
  kind: SessionKind;
  phase: SessionPhase;
  /** start lights currently lit, 0..5 */
  lightsOn: number;
  /** world time of lights out (race) / session start */
  startTime: number | null;
  totalLaps: number;
  /** seconds remaining for timed sessions; null = no limit */
  timeRemaining: number | null;
  leaderLap: number;
  drsEnabled: boolean;
  chequeredAt: number | null;
  /** car ids in finishing order */
  finishOrder: number[];
  fastestLap: { carId: number; time: number; lap: number } | null;
  /** race control (flags, VSC, safety car, red flag, formation lap). Always present; 'green' outside races. */
  control: RaceControlState;
  /** elimination race only (config.raceFormat): the countdown and who is out */
  elimination?: EliminationState;
  /** endurance race only (config.raceFormat): the race clock */
  endurance?: RaceClock;
}

export interface WeatherState {
  kind: WeatherKind;
  /** current rain intensity 0..1 */
  rain: number;
  /** water on the racing line 0..1 (lags rain) */
  wetness: number;
  /** water on the rest of the road 0..1: the cars dry their line first (race/weather.ts wetnessAt) */
  offLine: number;
  dynamic: boolean;
  /** upcoming changes (world time) */
  forecast: { time: number; kind: WeatherKind }[];
  airTemp: number;
  trackTemp: number;
  /** 0..1 */
  rubber: number;
}

export type GameEvent =
  | { type: 'lightsOn'; count: number }
  | { type: 'lightsOut' }
  | { type: 'sessionStart' }
  | { type: 'sector'; carId: number; sector: number; time: number; personalBest: boolean; overallBest: boolean }
  | { type: 'lapComplete'; carId: number; lap: number; time: number; valid: boolean; personalBest: boolean; overallBest: boolean }
  | { type: 'finalLap' }
  | { type: 'chequered' }
  | { type: 'carFinished'; carId: number; position: number }
  | { type: 'sessionEnd' }
  | { type: 'trackLimits'; carId: number; warnings: number }
  | { type: 'penalty'; carId: number; seconds: number; reason: string }
  | { type: 'collision'; carId: number; otherCarId: number | null; impulse: number }
  | { type: 'damage'; carId: number; part: keyof DamageState; level: number }
  | { type: 'drsEnabled' }
  | { type: 'drsAvailable'; carId: number }
  | { type: 'drsOpen'; carId: number }
  | { type: 'overtake'; carId: number; passedCarId: number; position: number }
  | { type: 'pitRequested'; carId: number; compound: TireCompound }
  | { type: 'pitEntry'; carId: number }
  /** `fuel`: kg put in the tank (endurance race; absent = none) */
  | { type: 'pitStop'; carId: number; duration: number; compound: TireCompound; fuel?: number }
  | { type: 'pitExit'; carId: number }
  | { type: 'weatherChange'; kind: WeatherKind }
  | { type: 'shift'; carId: number; gear: number }
  | { type: 'radio'; carId: number | null; text: string }
  | { type: 'retired'; carId: number; reason: string }
  /** elimination race: the car last in the running order is out, classified at `position` (a 'retired' follows) */
  | { type: 'eliminated'; carId: number; position: number }
  /** the suspension broke (DamageState.suspension reached 1): no drive any more, the car retires once it stops */
  | { type: 'terminalDamage'; carId: number }
  /** black-and-orange flag shown to a car: dangerous damage, pit for repairs */
  | { type: 'blackOrangeFlag'; carId: number }
  /** disqualified (black flag, tyre rule) */
  | { type: 'disqualified'; carId: number; reason: string }
  /** a time penalty served stationary at a pit stop */
  | { type: 'penaltyServed'; carId: number; seconds: number }
  /** race-control mode change (SC / VSC deployed, SC in this lap, red flag, formation lap, green) */
  | { type: 'raceControl'; mode: RaceControlMode; previous: RaceControlMode; reason: string }
  /** local flag change in a sector (0-based); 'clear' = back to green */
  | { type: 'sectorFlag'; sector: number; flag: 'yellow' | 'doubleYellow' | 'clear' }
  /** a car stopped / crashed on or beside the track */
  | { type: 'incident'; carId: number; reason: string }
  /** carId is being lapped by forCarId: let it through */
  | { type: 'blueFlag'; carId: number; forCarId: number }
  /** warning to a car (give a position back, too fast under VSC, ...) */
  | { type: 'controlWarning'; carId: number; reason: string }
  /** the stewards look at a contact / publish the outcome (StewardCase) */
  | { type: 'stewards'; cars: [number, number]; off: number[]; stage: 'open' | 'closed' };

export interface WorldState {
  /** simulation time (s) */
  time: number;
  tick: number;
  config: SessionConfig;
  session: SessionState;
  weather: WeatherState;
  cars: CarEntry[];
  /** events emitted since the consumer last drained them (App drains once per frame) */
  events: GameEvent[];
  rng: { s: number };
  flashbacksUsed: number;
  race: WorldRaceInternal;
}

// ───────────────────────────── render view-model ─────────────────────────────
/** A point of a wrecked car's body on the ground: metres east and south of the car's own point, what the friction there turns
 * into heat (W), and how much of what rubs is metal (0..1, the rest carbon). */
export interface Rub {
  x: number;
  z: number;
  power: number;
  metal: number;
}

/** Everything the renderer and audio need for one car (also used for replays / ghost). */
export interface CarRenderState {
  /** car id; -1 for the time-trial ghost */
  carId: number;
  x: number;
  /** height of the road under the car */
  y: number;
  z: number;
  /** height of the body above its static ride (m; negative: the downforce presses it onto its springs) */
  heave?: number;
  yaw: number;
  /** body pitch (rad, nose up) incl. the road grade */
  pitch: number;
  /** the road under it alone, as the pitch and roll (rad) of a car that stands on it: both are part of `pitch` and `roll` */
  groundPitch?: number;
  groundRoll?: number;
  /** a car off its wheels (it flies, tumbles or lies there): how high (m) `y` is over the road. Yaw, pitch and roll are
   * then its whole attitude, any way up, and the wheels go with the body. Absent: it stands on its wheels */
  lift?: number;
  /** body roll (rad, right side down) incl. the road's slope across the car */
  roll: number;
  speed: number;
  steerAngle: number;
  wheelSpin: number;
  /**
   * FL, FR, RL, RR: turned angle (rad), suspension travel (m), load (N), water under the tyre (m), signed slip ratio,
   * spray 0..1, sliding (combined slip over its peak: 1 = the limit, above it the tyre slides, smokes and marks the
   * road), the height of the floor over the road there (m) and how far the tyre is off the ground (m, only without load)
   */
  wheels?: { spin: number; compression: number; load: number; water: number; slip: number; spray: number; slide: number; ride: number; gap?: number }[];
  /** force (N) of the road on the plank's front and rear titanium skids: it makes the sparks. Worked out by every side for
   * itself, never sent; absent: not known, or none */
  skid?: readonly [number, number];
  /** where a car off its wheels scrapes over the ground with its body (absent: nowhere). Never sent either */
  rubs?: readonly Rub[];
  /** surface temperature (°C) of each tread and brake disc, FL, FR, RL, RR (a disc glows from about 600) */
  tread?: number[];
  discs?: number[];
  throttle: number;
  brake: number;
  rpm: number;
  gear: number;
  drsOpen: boolean;
  compound: TireCompound;
  /** laps on this set of tyres and how worn it is (0..1); absent: somewhere in the middle of its life */
  tyre?: { laps: number; wear: number };
  /** rear rain light on */
  rainLight: boolean;
  /** pit limiter light */
  limiter: boolean;
  /** standing in its pit box (absent otherwise): the tyre change's progress 0 → 1 (the stop ends at 1); below 0 while the
   * car is held before it (an unserved time penalty, then its repairs) */
  pitService?: number;
  pitWork?: PitWork;
  /** in the pits with its stop to come: the tyres that wait for it, and whether something else is done or served before them */
  pitNext?: { compound: TireCompound; held: boolean };
  /** 0..1 per part (DamageState); floor / suspension optional (absent = intact): the renderer shows them as scuffs and a
   * splayed wheel at `corner`, the wings bending to its side (CarPhysicsState.damageCorner, absent = 0); `torn`: the
   * wheels hanging on their tethers (CarPhysicsState.torn) */
  damage: { frontWing: number; rearWing: number; floor?: number; suspension?: number; corner?: number; torn?: number };
  /** 0..1 tyre slip intensity (smoke/squeal) */
  slip: number;
  /** 0..1 lockup intensity */
  lockup: number;
  /** last impact impulse, decays */
  impact: number;
  surface: SurfaceKind;
  /** ERS overtake mode deploying */
  boost: boolean;
  visible: boolean;
  ghost: boolean;
}

export interface SafetyCarRenderState {
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** road grade as a nose-up pitch angle (rad); absent = level */
  pitch?: number;
  speed: number;
  wheelSpin: number;
  lightsOn: boolean;
  /** it signals the cars behind it to pass (55.9) */
  greenLight?: boolean;
}

export interface RenderFrame {
  time: number;
  cars: CarRenderState[];
  startLights: { lit: number; out: boolean };
  /** `wetness` = water on the racing line, `offLine` = on the rest of the road (0..1; absent = the same) */
  weather: { kind: WeatherKind; rain: number; wetness: number; offLine?: number };
  /** safety car pose while it is on track (absent / null otherwise) */
  safetyCar?: SafetyCarRenderState | null;
  /** trackside marshal light panels: mode + per-sector flags (0 green, 1 yellow, 2 double yellow) */
  raceControl?: {
    mode: RaceControlMode;
    sectorFlags: number[];
    /** cars that are shown the blue flag */
    blue?: number[];
    /** race time at which the chequered flag came out */
    chequered?: number;
    /** foam markers that lie in pieces (src/race/markers.ts) */
    brokenMarkers?: readonly number[];
  };
}

export interface ViewSpec {
  carId: number;
  camera: CameraMode;
  lookBack: boolean;
  /** normalized viewport, CSS-like origin at TOP-LEFT */
  viewport: { x: number; y: number; w: number; h: number };
}

// ───────────────────────────── results ─────────────────────────────
export interface StandingRow {
  carId: number;
  position: number;
  abbr: string;
  displayName: string;
  teamId: string;
  livery: Livery;
  lap: number;
  gapToLeader: number;
  interval: number;
  lapsDown: number;
  lastLap: number | null;
  bestLap: number | null;
  compound: TireCompound;
  tyreWear: number;
  inPit: boolean;
  status: CarStatus;
  isPlayer: boolean;
  penaltySec: number;
}

export interface ResultRow {
  carId: number;
  driverId: string;
  teamId: string;
  playerIndex: -1 | PlayerIndex;
  position: number;
  gridPosition: number;
  lapsCompleted: number;
  /** race: total time incl. penalties; quali/practice/TT: best lap */
  time: number | null;
  /** human-readable gap / status, e.g. "+3.214", "+1 圈", "退賽" */
  gapText: string;
  bestLap: number | null;
  pitStops: number;
  /** time penalties imposed (s), served ones included */
  penaltySec: number;
  /** of penaltySec, served at pit stops (not in `time`); undefined = 0 */
  penaltyServedSec?: number;
  /** disqualified (black flag, tyre rule): classified last, no points; undefined = false */
  disqualified?: boolean;
  /** elimination race: out by the countdown (status 'retired', yet classified at its place); undefined = false */
  eliminated?: boolean;
  points: number;
  fastestLap: boolean;
  status: CarStatus;
}

export interface SessionResult {
  kind: SessionKind;
  mode: GameMode;
  layoutId: string;
  rows: ResultRow[];
  fastestLap: { carId: number; time: number; lap: number } | null;
  weather: WeatherKind;
  /** story objective outcome (null if no objective) */
  objectiveMet: boolean | null;
  /** sprint race (points per SPRINT_POINTS) */
  sprint?: boolean;
  /** what race control did: neutralisations, whether the race ended behind the safety car, contacts the stewards looked at */
  control?: {
    sc: number;
    vsc: number;
    red: number;
    finish: 'green' | 'safetyCar' | 'redFlag';
    stewards: StewardCase[];
    /** safety cars and red flags a contact brought out, by the team at fault (absent = none) */
    blame?: Record<string, number>;
  };
}
