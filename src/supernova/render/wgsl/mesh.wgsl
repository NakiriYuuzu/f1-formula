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
  @location(4) @interpolate(flat) signals: vec4f, // poses[6].data. Of a tyre the colour of its band
  @location(5) @interpolate(flat) kind: u32,
  @location(6) local: vec3f,
  @location(7) @interpolate(flat) vehicle: u32,
  // Of a car: height of the road below it, disc temperature at this wheel (1000 degrees C), kind of tread (0 slick, 1 inter, 2 wet),
  // speed. Of a tyre the second is its state, see tyreState() in pose.ts. Of the display they are thousands of turns a minute and the gear.
  // Of a wheel, the speed of its tread instead: that of a locked one is 0. Of bodywork they are the way ahead in the world, x and z.
  @location(8) @interpolate(flat) car: vec4f,
}
fn poseIndex(v: Vertex) -> u32 {
  if (u32(v.material.z) == CREW) { return v.instance; }
  return u32(v.material.w) + 9u * v.instance;
}
const HEAD = 18; // as in car/pieces.ts
// The driver's head turns, nods and shakes about the neck (people/motion/driver.ts), and leans into the corner as the rest of the body does: headLean() and DRIVER in people/poses.ts.
fn leaning(v: Vertex, p: vec3f, point: f32) -> vec3f {
  let chassis = poses[1u + v.instance * 9u];
  let steer = asin(clamp(dot(normalize(chassis.model[0].xyz), normalize(poses[6u + v.instance * 9u].model[2].xyz)), -1, 1));
  let speed = chassis.data.w;
  let lean = .16 * clamp(speed * speed * steer / (3.6 * (1 + speed * speed / 2025)) / 45, -1, 1);
  let look = poses[8u + v.instance * 9u].data.xy;
  let neck = vec3f(0, .639, .193) * point;
  let e = p - neck;
  let nodding = vec3f(e.x, e.y * cos(look.y) - e.z * sin(look.y), e.z * cos(look.y) + e.y * sin(look.y));
  let q = neck + vec3f(nodding.x * cos(look.x) + nodding.z * sin(look.x), nodding.y + poses[9u + v.instance * 9u].data.w * point, nodding.z * cos(look.x) - nodding.x * sin(look.x));
  let d = q.xy - vec2f(0, .6) * point;
  return vec3f(d.x * cos(lean) + d.y * sin(lean), d.y * cos(lean) - d.x * sin(lean) + .6 * point, q.z);
}
fn articulated(v: Vertex, p: vec3f, point: f32) -> vec3f {
  let kind = u32(v.material.z);
  if (v.material.w == 1 && u32(v.waterMM) == HEAD) { return leaning(v, p, point); }
  if (kind == STEERING || kind == DISPLAY) {
    // Turns about its tilted column with the left front upright.
    let chassis = poses[1u + v.instance * 9u].model;
    let steer = asin(clamp(dot(normalize(chassis[0].xyz), normalize(poses[6u + v.instance * 9u].model[2].xyz)), -1, 1));
    let axis = vec3f(0, -sin(.3), cos(.3));
    let d = p - vec3f(0, .625, .61) * point;
    return p - d + d * cos(9 * steer) - cross(axis, d) * sin(9 * steer) + axis * dot(axis, d) * (1 - cos(9 * steer));
  }
  // (the lamps on the rear wing's endplates go with it)
  if ((kind < FLAP || kind > REAR_WING) && !(kind == RAIN_LIGHT && abs(v.p.x) > .3)) { return p; }
  let state = poses[1u + v.instance * 9u].data;
  var yz = p.yz;
  if (kind == FLAP) {
    let hinge = vec2f(.962, -2.352) * point;
    let d = yz - hinge;
    yz = hinge + vec2f(cos(state.z) * d.x + sin(state.z) * d.y, cos(state.z) * d.y - sin(state.z) * d.x);
  }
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
// Where a vertex of the car stands in the world. Its load presses a tyre flat on the road and its walls out above that; one
// without air lies there under its rim.
fn placed(v: Vertex) -> vec3f {
  let joint = poseIndex(v);
  let model = poses[joint].model;
  let p = (model * vec4f(articulated(v, v.p, 1), 1)).xyz;
  let kind = u32(v.material.z);
  let tyre = poses[joint].data; // y: how far it is pressed in (negative: off the ground), z: slopes of the ground, packSlopes in pose.ts
  if (kind != RUBBER || v.material.w < 2 || v.material.w > 5 || tyre.y == 0) { return p; }
  let flat = poses[9u + v.instance * 9u].data.y == v.material.w;
  let d = p - model[3].xyz;
  let ahead = normalize(poses[1u + v.instance * 9u].model[2].xz);
  let along = round(tyre.z / 4096);
  let slope = ahead * along / 4096 + vec2f(ahead.y, -ahead.x) * (tyre.z / 4096 - along);
  let below = max(0, dot(d.xz, slope) - (.36 - tyre.y) - d.y);
  let r = length(v.p.yz);
  let bulge = .5 * max(tyre.y, 0) * smoothstep(.82, 1, -d.y / r) * smoothstep(.25, .3, r) * (1 - smoothstep(.315, .36, r));
  return p + normalize(model[0].xyz) * sign(v.p.x) * select(bulge + .3 * below, .9 * below, flat) + vec3f(0, below, 0);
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
    let tyres = poses[7u + first].data; // colour, and 4 * tyreState() + kind of tread
    car = vec4f(poses[8u + first].data.z, poses[2u + first + ((u32(v.material.w) + 2u) & 3u)].data.x, tyres.w % 4, poses[1u + first].data.w);
    if (v.material.w >= 2 && v.material.w <= 5) { car.w = poses[poseIndex(v)].data.w; }
    switch (u32(v.material.z)) {
      case RUBBER: { signals = tyres; car.y = floor(tyres.w / 4); }
      case DISPLAY: { car.y = poses[9u + first].data.z; car.z = poses[8u + first].data.w; }
      case PAINT, CARBON, FLAP, FRONT_WING, REAR_WING: { let ahead = normalize(model[2].xz); car.y = ahead.x; car.z = ahead.y; }
      default: {}
    }
  }
  var normal = articulated(v, v.normal, 0);
  if (!crew && v.material.w == 1) {
    normal.x /= dot(model[0].xyz, model[0].xyz);
    normal.z /= dot(model[2].xyz, model[2].xyz);
  }
  return Fragment(projectWorld(p), p,
    (model * vec4f(normal, 0)).xyz, color, vec4f(v.material.xyz, select(v.waterMM, fract(v.waterMM), v.material.w > 0)), signals, u32(v.material.z), v.p, select(u32(v.material.w), 0u, crew), car);
}
@vertex fn scene(v: Vertex) -> Fragment { return transform(v); }

// Light of hot carbon: a dull red from about 500 degrees C, orange near 1000.
fn glowing(heat: f32) -> vec3f {
  let x = saturate((heat - .46) / .62);
  return vec3f(24, 1.6 + 9 * x, 1.3 * x * x) * x * x;
}
fn emission(in: Fragment) -> vec3f {
  switch (in.kind) {
    case LAMP: { return LENS_GLOW * mix(.025 * in.color.g, 1., f.night); }
    case BRAKE: { return glowing(in.car.y); }
    case RAIN_LIGHT: { return RAIN_LIGHT_COLOUR * (RAIN_LIGHT_LUMINANCE * f.candela * lampNow(in.signals.x)); }
    case LINE: { return in.color * 1.5; }
    // In a room whose lamps are on by day as well. At night pits.wgsl lights it.
    case INDOOR: { return in.color * vec3f(.68, .64, .6) * (1 - f.night); }
    case START: { return vec3f(9, .015, .001) * step(-in.material.w, f.startLights); }
    case POD_LEFT, POD_RIGHT: {
      let lit = u32(in.signals.z); // 1, 2: left and right in orange; 3, 4: in green, for the cars it lets by
      return select(vec3f(8, 2.1, .01), vec3f(.05, 8, .9), lit > 2) * select(0., 1., select(lit, lit - 2, lit > 2) == in.kind - 11u);
    }
    case CENTRE: { return in.color * step(.5, in.signals.z); }
    case HEADLIGHT: { return in.color * 2.; }
    default: { return vec3f(0); }
  }
}
