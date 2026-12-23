// The air over one circuit: what it is made of, and how the look-up tables of the atmosphere are laid out (Hillaire, "A
// Scalable and Production Ready Sky and Atmosphere", 2020). Kilometres; heights are above the circuit. Reads the uniform `a`.
const PI = 3.14159265;
const EARTH = 6360.;
const SHELL = 100.; // where the air ends, above the sea
const REACH = 48.; // how far the haze table goes
const CLOUD_BASE = 1.4;
const EYE = .02; // the eye of the tables. Cameras stay within 200 m of it, which nobody sees

struct Medium { molecules: vec3f, droplets: vec3f, lost: vec3f } // scattering by gas, scattering by haze and rain, all losses
fn mediumAt(height: f32) -> Medium {
  let h = max(0., height);
  let sea = h + a.altitude;
  let molecules = vec3f(.005802, .013558, .0331) * exp(-sea / 8);
  let haze = a.haze * exp(-h / 1.3);
  let mist = a.mist * exp(-h / .9);
  let ozone = vec3f(.00065, .001881, .000085) * max(0., 1 - abs(sea - 25) / 15);
  return Medium(molecules, haze + mist, molecules + haze * 1.07 + mist + ozone);
}
fn floorRadius() -> f32 { return EARTH + a.altitude; }
// Written with heights instead of radii: a float cannot tell metres apart at 6000 km.
fn distanceToTop(height: f32, up: f32) -> f32 {
  let r = floorRadius() + height;
  let gap = SHELL - a.altitude - height;
  return -r * up + sqrt(max(0., r * r * up * up + gap * (2 * r + gap)));
}
// Negative: the ray misses the ground.
fn distanceToFloor(height: f32, up: f32) -> f32 {
  let r = floorRadius() + height;
  let inside = r * r * up * up - height * (2 * floorRadius() + height);
  if (inside < 0 || up >= 0) { return -1.; }
  return -r * up - sqrt(inside);
}
fn heightAlong(height: f32, up: f32, t: f32) -> f32 { return height + t * up + t * t * (1 - up * up) / (2 * (floorRadius() + height)); }
fn distanceToHeight(up: f32, height: f32) -> f32 {
  let r = floorRadius();
  return -r * up + sqrt(r * r * up * up + height * (2 * r + height));
}

// A closed deck is five times as bright overhead as at the horizon. The CIE's mean overcast sky has three, but on photographs of races the road
// has .34 to .5 of the light of the sky low over it. The mean, by the light on open ground, is 1.
fn underDeck(up: f32) -> f32 { return .26 + 1.11 * max(up, 0); }
fn molecularPhase(cosine: f32) -> f32 { return .0596831 * (1 + cosine * cosine); }
fn lobe(cosine: f32, g: f32) -> f32 {
  return .0795775 * (1 - g * g) / pow(max(1e-4, 1 + g * g - 2 * g * cosine), 1.5);
}
fn dropletPhase(cosine: f32, forward: f32) -> f32 { return .85 * lobe(cosine, forward) + .15 * lobe(cosine, -.25); }

// Texel centres hold the ends of the range, so that nothing is extrapolated.
fn inset(x: vec2f, size: vec2f) -> vec2f { return (x * (size - 1) + .5) / size; }
fn outset(uv: vec2f, size: vec2f) -> vec2f { return saturate((uv * size - .5) / (size - 1)); }

const THROUGH = vec2f(256, 64);
fn throughCoord(height: f32, up: f32) -> vec2f {
  let r = floorRadius() + height;
  let gap = SHELL - a.altitude;
  let full = sqrt(gap * (2 * floorRadius() + gap));
  let rho = sqrt(max(0., height * (2 * floorRadius() + height)));
  let shortest = gap - height;
  return inset(vec2f((distanceToTop(height, up) - shortest) / (rho + full - shortest), rho / full), THROUGH);
}
const AROUND = vec2f(32, 32);
fn aroundCoord(height: f32, up: f32) -> vec2f {
  return inset(vec2f(up * .5 + .5, sqrt(saturate(height / (SHELL - a.altitude)))), AROUND);
}

// Sky and haze tables: azimuth from the sun, finest beside it, and angle above the horizon, finest at the horizon.
const SKY_VIEW = vec2f(192, 128);
const HAZE = vec3f(48, 64, 32);
fn skyCoord(ray: vec3f) -> vec2f {
  let latitude = asin(clamp(ray.y, -1, 1));
  let across = dot(normalize(ray.xz + 1e-7), normalize(a.sun.xz + 1e-7));
  return vec2f(sqrt(acos(clamp(across, -1, 1)) / PI), .5 + .5 * sign(latitude) * sqrt(abs(latitude) / (.5 * PI)));
}
// The way back, in a frame where the sun stands over +x.
fn skyRay(coord: vec2f) -> vec3f {
  let v = coord.y * 2 - 1;
  let latitude = v * abs(v) * .5 * PI;
  let azimuth = coord.x * coord.x * PI;
  return vec3f(cos(latitude) * cos(azimuth), sin(latitude), cos(latitude) * sin(azimuth));
}

// The sky as a square: the zenith in the middle, the horizon a diamond, the nadir in the corners.
fn domeCoord(ray: vec3f) -> vec2f {
  let p = ray.xz / (abs(ray.x) + abs(ray.y) + abs(ray.z));
  return select((1 - abs(p.yx)) * select(vec2f(-1), vec2f(1), p >= vec2f(0)), p, ray.y >= 0) * .5 + .5;
}
fn domeRay(uv: vec2f) -> vec3f {
  let p = uv * 2 - 1;
  let y = 1 - abs(p.x) - abs(p.y);
  let q = select((1 - abs(p.yx)) * select(vec2f(-1), vec2f(1), p >= vec2f(0)), p, y >= 0);
  return normalize(vec3f(q.x, y, q.y));
}
