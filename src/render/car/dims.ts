/**
 * Car dimensions (model space: +Z nose, +Y up, +X = car's LEFT, origin on the ground midway between the axles).
 * A ground-effect car with DRS (2022-2025 rules): 2.0 m wide on a 3.6 m wheelbase with tyres 360 / 455 mm wide over the sidewalls
 * (305 / 405 mm of tread), and the wings where the rules put them (front 3.9, rear 3.10). Shared by the
 * geometry builder, livery painter, cameras and effects.
 */
export interface CarDims {
  length: number;
  width: number;
  wheelbase: number;
  /** z of front / rear axle */
  frontAxleZ: number;
  rearAxleZ: number;
  /** half track (wheel centre x) */
  frontHalfTrack: number;
  rearHalfTrack: number;
  /** largest tyre radius (the axle radii below are what the geometry uses) */
  wheelRadius: number;
  frontWheelRadius: number;
  rearWheelRadius: number;
  frontTyreWidth: number;
  rearTyreWidth: number;
  /** front wing half span and z range */
  frontWingHalfSpan: number;
  frontWingZ0: number;
  frontWingZ1: number;
  rearWingHalfSpan: number;
  rearWingZ0: number;
  rearWingZ1: number;
  /** nose tip z */
  noseTipZ: number;
  /** where the nose cone bolts to the monocoque */
  bulkheadZ: number;
  /** cockpit opening z range + driver */
  cockpitZ0: number;
  cockpitZ1: number;
  helmetZ: number;
  helmetY: number;
  helmetR: number;
  /** driver eye (cockpit camera) */
  eyeY: number;
  eyeZ: number;
  /** steering wheel centre */
  wheelHubY: number;
  wheelHubZ: number;
  /** shark fin extent (side-projected livery panel) */
  finZ0: number;
  finZ1: number;
  /** livery decal anchors */
  noseNumberZ: number;
  sidepodTextZ: number;
  /** rear light position */
  rainLightZ: number;
  rainLightY: number;
  /** z extent of the cylindrical livery wrap (its axis height follows the body sections, see carGeometry) */
  wrapZMin: number;
  wrapZMax: number;
}

const DIMS: CarDims = {
  length: 5.6,
  width: 2,
  wheelbase: 3.6,
  frontAxleZ: 1.8,
  rearAxleZ: -1.8,
  frontHalfTrack: 0.82,
  rearHalfTrack: 0.7725,
  wheelRadius: 0.36,
  frontWheelRadius: 0.36,
  rearWheelRadius: 0.36,
  frontTyreWidth: 0.36,
  rearTyreWidth: 0.455,
  frontWingHalfSpan: 1,
  frontWingZ0: 2.52,
  frontWingZ1: 3.12,
  rearWingHalfSpan: 0.49,
  rearWingZ0: -2.47,
  rearWingZ1: -2.01,
  noseTipZ: 3.04,
  bulkheadZ: 1.42,
  cockpitZ0: -0.32,
  cockpitZ1: 0.54,
  helmetZ: -0.14,
  helmetY: 0.78,
  helmetR: 0.135,
  eyeY: 0.8,
  eyeZ: -0.06,
  wheelHubY: 0.6,
  wheelHubZ: 0.35,
  finZ0: -2.03,
  finZ1: -0.82,
  noseNumberZ: 2.05,
  sidepodTextZ: -0.25,
  rainLightZ: -2.45,
  rainLightY: 0.34,
  wrapZMin: -2.95,
  wrapZMax: 3.12,
};

export function carDims(): CarDims {
  return DIMS;
}
