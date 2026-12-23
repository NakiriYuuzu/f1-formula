// The vertex format of mesh.ts, shared by the circuit, the cars and the crew.
struct Vertex {
  @location(0) p: vec3f,
  @location(1) normal: vec3f,
  @location(2) color: vec3f,
  @location(3) material: vec4f, // roughness, metalness, finish, joint
  @location(4) waterMM: f32, // of the road: the share of the rain a roof keeps off. Of a car: its piece. Of a start light: minus its number
  @builtin(instance_index) instance: u32,
}
struct Fragment {
  @builtin(position) clip: vec4f,
  @location(0) p: vec3f,
  @location(1) normal: vec3f,
  @location(2) color: vec3f,
  @location(3) material: vec4f,
  @location(4) @interpolate(flat) signals: vec4f,
  @location(5) @interpolate(flat) kind: u32,
  @location(6) local: vec3f,
  @location(7) @interpolate(flat) vehicle: u32,
  // Of a car: height of the road below it, disc temperature at this wheel (1000 degrees C), kind of tread (0 slick, 1 inter, 2 wet), speed.
  @location(8) @interpolate(flat) car: vec4f,
}
fn poseIndex(v: Vertex) -> u32 {
  if (u32(v.material.z) == CREW) { return v.instance; }
  return u32(v.material.w) + 9u * v.instance;
}
fn articulated(v: Vertex, p: vec3f, point: f32) -> vec3f {
  let kind = u32(v.material.z);
  if (kind == STEERING) {
    // Turns about its tilted column with the left front upright.
    let chassis = poses[1u + v.instance * 9u].model;
    let steer = asin(clamp(dot(normalize(chassis[0].xyz), normalize(poses[6u + v.instance * 9u].model[2].xyz)), -1, 1));
    let axis = vec3f(0, -sin(.3), cos(.3));
    let d = p - vec3f(0, .6, .5) * point;
    return p - d + d * cos(9 * steer) - cross(axis, d) * sin(9 * steer) + axis * dot(axis, d) * (1 - cos(9 * steer));
  }
  if (kind < FLAP || kind > REAR_WING) { return p; }
  let state = poses[1u + v.instance * 9u].data;
  var yz = p.yz;
  if (kind == FLAP && state.z > .5) {
    let hinge = vec2f(.955, -2.505) * point;
    let d = yz - hinge;
    yz = hinge + vec2f(.8 * d.x + .6 * d.y, -.6 * d.x + .8 * d.y);
  }
  let repair = poses[8u + v.instance * 9u].data.xy;
  yz += select(vec2f(.11, -.08) * repair.y, vec2f(.16, .33) * repair.x, kind == FRONT_WING) * point;
  // The front wing hangs on the side that was hit, the rear wing leans to it.
  if (kind == FRONT_WING) { return vec3f(p.x, yz.x - select(0., state.x, v.p.x * state.x > 0) * (p.x - .1 * sign(v.p.x) * point), yz.y); }
  return vec3f(p.x, yz.x - state.y * (p.x + .5 * sign(state.y) * point), yz.y);
}
// A piece of a car that has come off, see car/pieces.ts.
fn missing(v: Vertex) -> bool {
  if (v.material.w == 0 || v.waterMM < 1 || u32(v.material.z) == CREW) { return false; }
  return ((u32(poses[9u + v.instance * 9u].data.x) >> u32(v.waterMM)) & 1u) == 1u;
}
const NOWHERE = vec4f(2, 2, 2, 1);
// Where a vertex of the car stands in the world. A flat tyre lies on the road under its rim and bulges.
fn placed(v: Vertex) -> vec3f {
  let model = poses[poseIndex(v)].model;
  var p = (model * vec4f(articulated(v, v.p, 1), 1)).xyz;
  if (u32(v.material.z) == RUBBER && v.material.w > 0 && poses[9u + v.instance * 9u].data.y == v.material.w) {
    let below = model[3].y - .285 - p.y;
    if (below > 0) { p += normalize(model[0].xyz) * sign(v.p.x) * below * .9 + vec3f(0, below, 0); }
  }
  return p;
}
fn transform(v: Vertex) -> Fragment {
  let model = poses[poseIndex(v)].model;
  if (missing(v)) { var none: Fragment; none.clip = NOWHERE; return none; }
  let p = placed(v);
  var signals = vec4f(0);
  var car = vec4f(0);
  var color = v.color;
  let crew = u32(v.material.z) == CREW;
  if (crew) {
    color *= mix(vec3f(1), poses[v.instance].data.rgb, v.material.w);
  } else if (v.material.w > 0) {
    let first = v.instance * 9u;
    signals = poses[6u + first].data;
    car = vec4f(poses[8u + first].data.z, poses[2u + first + ((u32(v.material.w) + 2u) & 3u)].data.x, poses[7u + first].data.w, poses[1u + first].data.w);
    if (u32(v.material.z) == COMPOUND) { color = poses[7u + v.instance * 9u].data.xyz; }
  }
  var normal = articulated(v, v.normal, 0);
  if (!crew && v.material.w == 1) {
    normal.x /= dot(model[0].xyz, model[0].xyz);
    normal.z /= dot(model[2].xyz, model[2].xyz);
  }
  return Fragment(projectWorld(p), p,
    (model * vec4f(normal, 0)).xyz, color, vec4f(v.material.xyz, select(v.waterMM, 0, v.material.w > 0)), signals, u32(v.material.z), v.p, select(u32(v.material.w), 0u, crew), car);
}
@vertex fn scene(v: Vertex) -> Fragment { return transform(v); }

// Light of hot carbon: a dull red from about 500 degrees C, orange near 1000.
fn glowing(heat: f32) -> vec3f {
  let x = saturate((heat - .46) / .62);
  return vec3f(24, 1.6 + 9 * x, 1.3 * x * x) * x * x;
}
fn emission(in: Fragment) -> vec3f {
  switch (in.kind) {
    case LAMP: { return LENS_GLOW * mix(.025, 1., f.night); }
    case BRAKE: { return glowing(in.car.y); }
    case RAIN_LIGHT: { return vec3f(5, .025, .002) * in.signals.x * step(.38, fract(f.time * 3.2)); }
    case LINE: { return in.color * 1.5; }
    case START: { return vec3f(9, .015, .001) * step(-in.material.w, f.startLights); }
    case POD_LEFT, POD_RIGHT: { return vec3f(8, 2.1, .01) * select(0., 1., u32(in.signals.z) == in.kind - 11u); }
    case CENTRE: { return in.color * step(.5, in.signals.z); }
    case HEADLIGHT: { return in.color * 2.; }
    default: { return vec3f(0); }
  }
}
