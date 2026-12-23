/**
 * Race-runtime-owned internal types (owner: race/AI agent). Plain data only (lives inside WorldState).
 * Other modules must treat these as opaque.
 */
import type { AeroWake, PitFault, PitWork, PlanId, RaceClock, TeamOrderKind, TireCompound } from '../core/types';
import type { StopPlan } from '../ai/plans';
import type { TyreSet } from './tyreSets';

/** An order this car has been given (pitWall.ts): a human may ignore it. */
export interface TeamOrder {
  kind: TeamOrderKind;
  /** the team-mate it is for (car id) */
  mate: number;
  from: 'wall' | 'player';
  /** the last lap it stands */
  until: number;
}

export interface CarRaceInternal {
  /** s (m) of the latest projection, used for progress / crossing detection */
  lastS: number;
  /** pose at the start of the current step (ghost interpolation) */
  prevX: number;
  prevY: number;
  prevZ: number;
  prevYaw: number;
  /** world time the current sector started */
  sectorStart: number;
  /** checkpoint timing for gaps: time of the latest pass of each checkpoint slot and its absolute index */
  cpTimes: number[];
  cpAbs: number[];
  /** highest absolute checkpoint index passed */
  cpLast: number;
  /** last crossing time of each DRS detection point */
  drsDetTimes: number[];
  /** DRS zone index the car's eligibility applies to (-1 none) */
  drsZone: number;
  /** Personal number of completed laps needed for DRS after a start or SC restart. */
  drsAfterLap: number;
  /** time beyond the track limits in a corner (s) and whether this excursion was already flagged */
  limitTimer: number;
  limitFlagged: boolean;
  /** pit autopilot */
  pitStartLat: number;
  pitSpeed: number;
  /** lateral (m) of the kinematic pit path at the previous step */
  pitLat: number;
  /** its slope (lateral m per m along the track) at the previous step: the car's heading against the track */
  pitSlope: number;
  /** s (m) the car stops at: own box or the queue spot behind a team-mate */
  pitStopS: number;
  /** this visit queued beside the fast lane (pitlane.ts QUEUE_LATERAL): crosses back to the box from there */
  pitQueued: boolean;
  pitStopTotal: number;
  /** `fault`: what goes wrong with the tyre change (drawn as the car stops) */
  pitJobs: { kind: PitWork['kind']; seconds: number; fault?: PitFault }[];
  /**
   * seconds of the current stop the car stands before its tyres are changed: an unserved time penalty, then repairs,
   * then the part of a fill longer than the tyre change
   */
  pitHold: number;
  /** seconds of refuelling in the current stop (endurance race; 0 = none) from the end of any penalty and repairs; the
   * stop lasts the longer of it and the tyre change, which ends with the stop */
  pitFuel: number;
  pitRepair: boolean;
  /**
   * driver-driven pit visit (no pit assist): physics + driver inputs except while pitAuto, the kinematic
   * box manoeuvre (approach → stop → back to the lane centre); pitSpeeding = already penalised this visit
   */
  pitManual: boolean;
  pitAuto: boolean;
  pitSpeeding: boolean;
  /** dry compounds used (mandatory-stop rule) and whether a wet-weather tyre was used */
  usedCompounds: TireCompound[];
  usedWetTyre: boolean;
  /** tyre sets in the garage (tyreSets.ts); null: not counted, outside races */
  sets: TyreSet[] | null;
  /** race: the pit plans A, B and C as they stand (ai/plans.ts; empty: none, the weather decides) and the one it runs */
  plans: StopPlan[];
  plan: PlanId;
  /** the window (or safety car) the radio last reminded of, so each is said once */
  planTold: string;
  /** a dummy box call, until this race distance (m, the pit entry it is for), and the last rival it took in (-1); how many so far */
  bluff: { until: number; fell: number } | null;
  bluffs: number;
  teamOrder: TeamOrder | null;
  /** the team-mate this car has let by: car id, on which lap, and the position it got */
  lent: { to: number; lap: number; position: number } | null;
  /** the lap the pit wall last asked this driver something (-99 never), and has it asked to hold the pack up yet */
  askedLap: number;
  askedHold: boolean;
  mandatoryPenaltyApplied: boolean;
  /** AI stuck watchdog: seconds without progress and the progress at the start of that window */
  stuckTime: number;
  stuckProgress: number;
  /** continuous time (s) below walking pace */
  slowTime: number;
  /** event bookkeeping */
  collisionCooldown: number;
  /** damage levels last reported [frontWing, rearWing, floor, suspension] */
  reportedDamage: number[];
  drsWasAvailable: boolean;
  drsWasOpen: boolean;
  /** race radio */
  radioCooldown: number;
  radioWearWarned: boolean;
  radioDamageWarned: boolean;
  radioWeatherWarned: boolean;
  radioMandatoryWarned: boolean;
  radioGapTimer: number;
  /** ghost recording (human cars outside races): flattened [x, y, z, yaw] */
  ghostCur: number[];
  ghostBest: number[];
  ghostBestTime: number | null;
  /** world time the car retired (classification order of retirements) */
  retiredAt: number | null;
  /** current lap touched the pit lane (in / out lap), and completed laps that did not (qualifying timed laps) */
  pitLap: boolean;
  timedLaps: number;
  /** current lap ran (partly) under a neutralisation (SC / VSC / red) or from a standing start: not a clean lap */
  neutralLap: boolean;
  /** latest clean race lap (s, 0 = none): AIState.cleanLap is the better of it and the clean lap before */
  lastCleanLap: number;

  // ── race control ──
  /** own grid slot (race start / red-flag restart) */
  gridS: number;
  gridLat: number;
  /** formation lap: distance driven (m), auto-parking into the grid slot, parked, autopilot for an idle human */
  formationDist: number;
  parking: boolean;
  parked: boolean;
  parkStartD: number;
  parkStartLat: number;
  formationAuto: boolean;
  /** formation lap: passed while in trouble, it no longer has a place to be given back */
  placeLost: boolean;
  /** red flag, or a start from the pit lane: in the queue at the pit exit, until it is let out */
  laneQueue: boolean;
  /** it fell too far behind on the formation lap and starts from the pit lane, until it is let out behind the field */
  pitStart: boolean;
  /** formation lap: held up by a car that was sent to the pit lane, and not back with the field yet */
  heldUp: boolean;
  formationIdle: number;
  /** seconds below walking pace while racing (natural incident detection) */
  stopTime: number;
  /** largest contact impulse (N·s) since the last race-control step (heavy-impact detection) */
  impactPeak: number;
  /** the other car of that contact (null: a barrier) */
  impactCar: number | null;
  /** world time of the last car-vs-car contact above the collision-event impulse (was another car involved in a crash) */
  carContactAt: number | null;
  /** a front wing broke off in a hit with another car: when, and what it took (N·s). What hits next is the same hit. */
  wingHit: { at: number; impulse: number } | null;
  /** the car that ran into the other in that contact (id) */
  contactBlame: number;
  /** retired but still visible on / beside the track until the marshals recover it */
  hazard: boolean;
  /** world time the suspension broke (terminal damage, null = intact) and seconds stopped since (damageRules.ts) */
  brokenAt: number | null;
  brokenStill: number;
  /** black-and-orange flag: completed laps when it was shown (-1 = not shown) */
  blackOrangeLaps: number;
  /** s at the previous race-control step (VSC delta / formation distance) */
  ctlS: number;
  /** VSC: penalty already given this period; cooldown of the next 'controlWarning' */
  vscPenalised: boolean;
  warnCooldown: number;
  /** blue flag: id of the car lapping us (-1 none) and seconds since it was last close */
  blueFor: number;
  blueTimer: number;
  /** marshal sector the car is in, and whether it entered it in this step */
  post: number;
  atPost: boolean;
  /** safety car: seconds the race leader has been ahead of it after it picked the leader up (0 = behind) */
  scAheadTime: number;
  /** aero wake the car ran in at its last physics step (HUD) */
  wake: AeroWake;
  /** online host: this step drives the car on a guess (the player's input is late; replayed once it arrives): no
   * contact reports, no track limits; guessed for a while (netGhost) no car-vs-car contacts either — a guess leaves
   * nothing that a replay cannot undo */
  netGuess?: boolean;
  netGhost?: boolean;
  /** online host: the car waits this step (its player's timeline slipped a step later: no input of theirs is due) */
  netHold?: boolean;
  /** online host: drawn offset (m) of the car's held / extra steps, decaying (render only: the step spread out) */
  netDraw?: { x: number; y: number; z: number };
  /** world time of the last car-vs-car overlap handled, whatever its impulse (online host: ends a replay window) */
  touchAt?: number;
}

export type IncidentKind = 'crash' | 'failure' | 'debris' | 'stopped';
export type IncidentResponse = 'yellow' | 'vsc' | 'sc' | 'red';

/** A hazard on / beside the track (plain data). */
export interface Incident {
  id: number;
  kind: IncidentKind;
  /** car involved, -1 = debris */
  carId: number;
  s: number;
  lateral: number;
  onSurface: boolean;
  /** s the yellow flag is shown at: fixed when the incident starts, moved once the car has come to rest */
  flagS: number;
  /** decided response; null while the car involved is still moving (spinning / pulling over) */
  response: IncidentResponse | null;
  /** forced response (debug hook) */
  forced: IncidentResponse | null;
  startedAt: number;
  /** world time the marshals clear it (null = clears when the car drives away) */
  recoverAt: number | null;
  resolved: boolean;
  /** human crash: peak contact impulse (N·s) that started it; 0 = not from an impact */
  impact: number;
  /** human crash: another car was involved in the hit that started it (just before it, or the hit itself) */
  otherCar: boolean;
  /** the car whose contact with another car, a barrier or a marker started it (id, -1: nobody's) */
  blame: number;
  /** debris: chances of a (virtual) safety car, when they do not follow from the impact */
  odds?: { vsc: number; sc: number };
}

export interface WorldRaceInternal {
  /** 2025 Articles 5 and 6. The scheduled distance stays in config.laps. */
  sporting: { clock: RaceClock; deadline: number; neutralisedLap: number; greenLaps: number } | null;
  vscEndingSeconds: number;
  /** world time the first start light comes on (race) */
  lightsStart: number;
  /** random hold after the fifth light (s) */
  lightsHold: number;
  /** car ids in classification order (hysteresis applied) */
  order: number[];
  /** checkpoint count / spacing (m) used for gaps */
  cpCount: number;
  cpSpacing: number;
  /** overall best valid sector times (solo qualifying: seeded with the simulated AI benchmark) */
  bestSectors: (number | null)[];
  /** solo qualifying: best simulated AI lap a lap must beat to count as overall best (null = none) */
  benchLap: number | null;
  finalLapAnnounced: boolean;
  /** forecast entry already announced on the radio (index), -1 none */
  forecastWarned: number;
  /** session end requested by the player */
  endRequested: boolean;

  // ── race control ──
  /** formation lap already driven (or not required) */
  formationDone: boolean;
  incidents: Incident[];
  incidentSeq: number;
  /** neutralisations debris has caused (RULEBOOK.incidents.cap) */
  debrisNeutral: number;
  /** the car at fault (id) of every safety car or red flag a contact brought out */
  blamed: number[];
  /** leader lap of the latest random-incident draw and the world time a drawn incident happens (null = none) */
  incidentDrawLap: number;
  incidentDueAt: number | null;
  /** leader's completed laps when the safety car was deployed / when it left the track (-1 = n/a) */
  scDeployLaps: number;
  scGoneLaps: number;
  /** distance (m) the safety car has driven down the pit lane after coming in (-1 = on track) */
  scPitDist: number;
  /** the safety car waits in the pit lane (not on the scene) to be released in front of the leader */
  scHeld: boolean;
  /** distance (m) the safety car still drives down the pit lane before it rejoins at pit.exit (-1 = on track) */
  scExitDist: number;
  /** the safety car has picked up the race leader (until then the cars in between are waved past) */
  scPickedUp: boolean;
  /** world time the safety car was due in but the leader had not closed up (null = n/a) */
  scDueSince: number | null;
  /** red flag: world time the last player's car came to rest in the pit lane (null = one is still out) */
  redPlayersIn: number | null;
  /** world time a neutralisation ended / each sector flag cleared (green flag display) */
  greenAt: number;
  sectorClearedAt: number[];
}
