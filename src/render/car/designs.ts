/**
 * Body concepts of the ground-effect cars with DRS (2022-2025 rules): every car follows the same dimensions (dims.ts), but
 * teams differ in where the nose meets the front wing and how wide / high it is, the sidepod concept (mouth shape, how the
 * top falls away, the gully cut into it, the undercut), the engine cover (cooler hips, gills, fin), louvres, the airbox
 * intake, the wing endplates and whether the suspension is worked by push or pull rods. Looked up by team id (TeamDef.id);
 * team codes are not unique across rosters. Unknown ids (My Team, roster packs) get BASE_DESIGN. Both renderers build from
 * these numbers. Geometry is cached per design id (carGeometry.acquireCarGeometry).
 */
import { carDims, type CarDims } from './dims';

export type NoseTip = 'main' | 'middle';
export type PodInlet = 'oval' | 'letterbox' | 'overbite' | 'tall';
export type FrontEndplate = 'diveplane' | 'winglet' | 'squared' | 'plain';
/** Where the flaps of the front wing stand highest: beside the nose, all along, or before the tyre. */
export type FrontFlaps = 'inboard' | 'level' | 'outboard';
export type RearEndplate = 'round' | 'swage';
export type SpringRod = 'push' | 'pull';

export interface CarDesign {
  /** geometry cache key */
  id: string;
  nose: {
    /** element the nose tip meets: the mainplane (long nose) or the second element (short nose) */
    tip: NoseTip;
    /** width multiplier of the front of the nose (wide ≈ 1.3, slender ≈ 0.85) */
    width: number;
    /** raise (m) of the nose front */
    lift: number;
  };
  pod: {
    inlet: PodInlet;
    /** height (m) of the sidepod top at the inlet */
    inletTop: number;
    /** fore-aft shift (m, + forward) of the inlet */
    inletShift: number;
    /** how fast the top falls behind the inlet: 0 = level shoulder (in-wash), 1 = steep downwash ramp to the floor */
    downwash: number;
    /** depth (m) of the channel along the top (0 = none, 0.06 = a deep water slide) */
    gully: number;
    /** undercut multiplier (0.6 = shallow, 1.3 = full-length deep undercut) */
    undercut: number;
    /** width multiplier (slim pods ≈ 0.85, wide tops ≈ 1.05) */
    width: number;
  };
  cover: {
    /** cooler bulge (m) on the hips of the engine cover */
    saddle: number;
    /** row of cooling gills either side of the spine */
    serrated: boolean;
    /** height of the shark fin above the spine: 1 = level with the airbox, 0 = none */
    fin: number;
  };
  /** rows of cooling louvres on each sidepod top (0 = none) */
  louvres: number;
  /** airbox intake size multiplier */
  airbox: number;
  frontEndplate: FrontEndplate;
  frontFlaps: FrontFlaps;
  rearEndplate: RearEndplate;
  suspension: { front: SpringRod; rear: SpringRod };
}

/** The plain car (also every team without its own concept). */
export const BASE_DESIGN: CarDesign = {
  id: 'base',
  nose: { tip: 'main', width: 1, lift: 0 },
  pod: { inlet: 'oval', inletTop: 0.63, inletShift: 0, downwash: 0.6, gully: 0, undercut: 1, width: 1 },
  cover: { saddle: 0, serrated: false, fin: 0.8 },
  louvres: 0,
  airbox: 1,
  frontEndplate: 'diveplane',
  frontFlaps: 'level',
  rearEndplate: 'round',
  suspension: { front: 'push', rear: 'pull' },
};

type Concept = { [K in keyof Omit<CarDesign, 'id'>]?: CarDesign[K] extends object ? Partial<CarDesign[K]> : CarDesign[K] };
/** A concept given by what sets it apart from the base car. */
const design = (id: string, d: Concept): CarDesign => ({
  ...BASE_DESIGN, ...d, id,
  nose: { ...BASE_DESIGN.nose, ...d.nose }, pod: { ...BASE_DESIGN.pod, ...d.pod }, cover: { ...BASE_DESIGN.cover, ...d.cover },
  suspension: { ...BASE_DESIGN.suspension, ...d.suspension },
});
const PULL_PUSH = { front: 'pull', rear: 'push' } as const;

/** Team id → body concept: fictional teams (data/teams.ts). */
export const TEAM_DESIGNS: Readonly<Record<string, CarDesign>> = {
  // low nose, generous mouths, full-length undercut with a strong downwash, gilled spine
  vanta: design('vanta', { nose: { width: 0.88, lift: -0.01 }, pod: { inletShift: 0.04, downwash: 0.85, undercut: 1.25 }, cover: { serrated: true }, airbox: 0.88, suspension: PULL_PUSH }),
  // high nose, overbite mouth, level shoulder with a shallow gully
  aurora: design('aurora', { nose: { lift: 0.03 }, pod: { inlet: 'overbite', inletTop: 0.64, downwash: 0.25, gully: 0.025, width: 0.97 }, louvres: 2, frontEndplate: 'winglet' }),
  // wide nose, slim pods with a full undercut
  kestrel: design('kestrel', { nose: { width: 1.25 }, pod: { inlet: 'tall', inletTop: 0.61, inletShift: -0.04, downwash: 0.5, undercut: 1.2, width: 0.88 }, cover: { saddle: 0.025, fin: 1 }, airbox: 1.08, frontEndplate: 'squared', rearEndplate: 'swage' }),
  // short nose, wide level pods with a bathtub top and a louvre panel
  nordlys: design('nordlys', { nose: { tip: 'middle', lift: 0.01 }, pod: { inlet: 'tall', inletTop: 0.61, downwash: 0, gully: 0.05, undercut: 0.9, width: 1.04 }, cover: { fin: 0.6 }, louvres: 3 }),
  // wide nose, letterbox mouths over a water slide, big airbox, cooler hips
  helix: design('helix', { nose: { width: 1.2 }, pod: { inlet: 'letterbox', inletTop: 0.6, inletShift: 0.06, downwash: 1, gully: 0.055, undercut: 1.1, width: 0.96 }, cover: { saddle: 0.04, fin: 0.5 }, airbox: 1.18, frontEndplate: 'winglet', suspension: PULL_PUSH }),
  // slender nose, wide shallow pods angled steeply down
  meridian: design('meridian', { nose: { width: 0.84 }, pod: { inlet: 'letterbox', inletTop: 0.61, downwash: 0.85, undercut: 0.75, width: 1.04 }, louvres: 1, frontEndplate: 'winglet', rearEndplate: 'swage' }),
  // short nose, overbite mouth, gilled spine
  tempest: design('tempest', { nose: { tip: 'middle', width: 0.95, lift: 0.02 }, pod: { inlet: 'overbite', inletTop: 0.65, inletShift: 0.02, downwash: 0.55, undercut: 1.1, width: 0.96 }, cover: { serrated: true, fin: 0.95 }, airbox: 0.95, frontEndplate: 'squared' }),
  // plain conservative car: level shoulder, oval mouth, louvres
  solace: design('solace', { nose: { width: 1.05 }, pod: { inletTop: 0.65, downwash: 0.15, undercut: 0.9 }, cover: { saddle: 0.02 }, louvres: 2 }),
  // high nose, tall mouths, strong downwash
  ironbark: design('ironbark', { nose: { width: 0.92, lift: 0.035 }, pod: { inlet: 'tall', inletTop: 0.65, inletShift: 0.03, downwash: 0.75, gully: 0.02, undercut: 1.15, width: 0.94 }, louvres: 1, airbox: 1.1, frontEndplate: 'squared', rearEndplate: 'swage' }),
  // short wide nose, letterbox mouths, cooler hips, gilled spine
  corvid: design('corvid', { nose: { tip: 'middle', width: 1.18 }, pod: { inlet: 'letterbox', inletTop: 0.62, inletShift: -0.02, downwash: 0.5, width: 0.93 }, cover: { saddle: 0.035, serrated: true, fin: 0.7 }, louvres: 2, airbox: 1.05, rearEndplate: 'swage', suspension: PULL_PUSH }),
};

/** Nose tip z of a short nose resting on the second front-wing element (the long nose ends over the mainplane). */
const SHORT_NOSE_TIP_Z = 2.9;

/** Car dimensions with the design's nose length. */
export function designDims(design: CarDesign): CarDims {
  const d = carDims();
  return design.nose.tip === 'middle' ? { ...d, noseTipZ: SHORT_NOSE_TIP_Z } : d;
}

/**
 * Team id → body concept: the ten teams of the 2023 season and APXGP, after what their cars showed of the visible concept
 * (approximations, not measurements), then the teams of later rosters.
 */
export const REAL_TEAM_DESIGNS: Readonly<Record<string, CarDesign>> = {
  // short nose, a full ramp behind low letterbox mouths over the deepest undercut, cooler hips
  'red-bull': design('red-bull', { nose: { tip: 'middle' }, pod: { inlet: 'letterbox', inletTop: 0.62, inletShift: 0.05, downwash: 1, gully: 0.015, undercut: 1.3 }, cover: { saddle: 0.03, fin: 0.85 }, frontEndplate: 'plain', frontFlaps: 'inboard', suspension: PULL_PUSH }),
  // slim pods behind tall narrow mouths, big fin
  mercedes: design('mercedes', { nose: { tip: 'middle', width: 1.04, lift: 0.01 }, pod: { inlet: 'tall', inletTop: 0.62, inletShift: -0.02, downwash: 0.6, undercut: 1.15, width: 0.88 }, cover: { saddle: 0.04, fin: 1 }, louvres: 1, airbox: 1.06, frontEndplate: 'squared', frontFlaps: 'outboard' }),
  // level in-wash pods with a scooped top, letterbox mouths set high, gilled spine
  ferrari: design('ferrari', { nose: { width: 0.92 }, pod: { inlet: 'letterbox', inletTop: 0.655, downwash: 0.12, gully: 0.045, undercut: 0.85, width: 1.04 }, cover: { serrated: true, fin: 0.75 }, louvres: 2, airbox: 0.9, frontEndplate: 'winglet' }),
  // narrow nose; a ramp with a gully over a deep undercut
  mclaren: design('mclaren', { nose: { width: 0.88 }, pod: { inlet: 'oval', inletTop: 0.635, inletShift: 0.02, downwash: 0.88, gully: 0.03, undercut: 1.25, width: 1.01 }, cover: { fin: 0.7 }, frontEndplate: 'winglet', frontFlaps: 'inboard', suspension: PULL_PUSH }),
  // wide mouths into a deep water slide, slatted top
  'aston-martin': design('aston-martin', { nose: { width: 1.1 }, pod: { inlet: 'letterbox', inletTop: 0.645, inletShift: 0.03, downwash: 0.9, gully: 0.06, undercut: 1.25, width: 1.02 }, cover: { saddle: 0.02, fin: 0.6 }, louvres: 2, airbox: 1.08, frontFlaps: 'outboard', rearEndplate: 'swage' }),
  // ramp with a gully, tall fin
  alpine: design('alpine', { nose: { width: 0.97, lift: 0.01 }, pod: { inlet: 'overbite', inletTop: 0.64, downwash: 0.8, gully: 0.035, undercut: 1.15 }, cover: { fin: 0.95 }, louvres: 1, frontFlaps: 'inboard', suspension: { front: 'push', rear: 'push' } }),
  // short, narrow pods with a plain ramp and a small undercut
  williams: design('williams', { nose: { width: 0.95 }, pod: { inlet: 'oval', inletTop: 0.625, inletShift: -0.03, downwash: 0.7, undercut: 0.95, width: 0.93 }, cover: { saddle: 0.015, fin: 0.65 }, rearEndplate: 'swage' }),
  // letterbox mouths under a rounded shoulder, half ramp
  alphatauri: design('alphatauri', { nose: { tip: 'middle', width: 0.94 }, pod: { inlet: 'letterbox', inletTop: 0.63, inletShift: 0.02, downwash: 0.72, gully: 0.012, undercut: 1.1, width: 0.97 }, cover: { fin: 0.9 }, frontEndplate: 'squared', frontFlaps: 'inboard', suspension: { front: 'push', rear: 'push' } }),
  // forward upper lip, strong ramp, cooler hips with gills
  'alfa-romeo': design('alfa-romeo', { nose: { width: 0.86, lift: 0.015 }, pod: { inlet: 'overbite', inletTop: 0.635, inletShift: 0.03, downwash: 0.84, undercut: 1.22, width: 0.98 }, cover: { saddle: 0.03, serrated: true, fin: 0.55 }, airbox: 1.08, frontEndplate: 'plain', suspension: { front: 'push', rear: 'push' } }),
  // in-wash pods with a slatted, lightly scooped top
  haas: design('haas', { nose: { width: 1.02 }, pod: { inlet: 'oval', inletTop: 0.65, downwash: 0.35, gully: 0.03, undercut: 0.9 }, cover: { fin: 0.7 }, louvres: 3, airbox: 1.04, frontFlaps: 'inboard' }),
  // the film's car: long slim nose, plain downwash pods with louvres on top, wide open tunnels, tall fin
  apxgp: design('apxgp', { nose: { width: 0.94, lift: 0.005 }, pod: { inlet: 'oval', inletTop: 0.64, inletShift: 0.01, downwash: 0.78, undercut: 1.18, width: 0.99 }, cover: { saddle: 0.018, fin: 1 }, louvres: 2, frontEndplate: 'winglet', frontFlaps: 'outboard' }),

  'racing-bulls': design('racing-bulls', { pod: { inletTop: 0.635, downwash: 0.8, gully: 0.02, undercut: 1.1, width: 0.98 }, cover: { fin: 0.88 }, airbox: 1.05, frontEndplate: 'squared', frontFlaps: 'inboard', suspension: PULL_PUSH }),
  audi: design('audi', { nose: { width: 1.05, lift: -0.01 }, pod: { inlet: 'tall', inletTop: 0.64, inletShift: 0.05, downwash: 0.8, undercut: 1.1, width: 0.95 }, rearEndplate: 'swage' }),
  cadillac: design('cadillac', { nose: { lift: 0.01 }, pod: { inlet: 'letterbox', inletTop: 0.65, downwash: 0.5, undercut: 0.9, width: 1.03 }, cover: { fin: 0.6 } }),
  sauber: design('sauber', { nose: { width: 0.92, lift: 0.01 }, pod: { inlet: 'letterbox', inletTop: 0.645, inletShift: 0.03, downwash: 0.85, gully: 0.02, undercut: 1.2 }, cover: { saddle: 0.02, fin: 0.9 }, louvres: 2, airbox: 1.08, frontEndplate: 'plain' }),
};

/** Body concept of a team (by TeamDef.id; BASE_DESIGN for My Team and unknown teams). */
export function designForTeam(teamId: string | undefined): CarDesign {
  if (!teamId) return BASE_DESIGN;
  if (Object.hasOwn(TEAM_DESIGNS, teamId)) return TEAM_DESIGNS[teamId];
  if (Object.hasOwn(REAL_TEAM_DESIGNS, teamId)) return REAL_TEAM_DESIGNS[teamId];
  return BASE_DESIGN;
}
