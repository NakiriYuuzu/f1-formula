// Things with a place and turn of their own: pieces that broke off a car, markers and blocks, marshals with their flags, light
// panels. The vertex format is that of mesh.ts; every instance is a Prop.
struct Prop {
  model: mat4x4f,
  tint: vec4f, // of what the mesh leaves to it
  data: vec4f, // signal of a panel or a flag, phase of its waving, how hard it is waved, time since it broke
}
struct PropVertex {
  @location(0) p: vec3f,
  @location(1) normal: vec3f,
  @location(2) color: vec3f,
  @location(3) material: vec4f, // roughness, metalness, finish, share of the tint
  @location(4) spare: f32,
  @builtin(instance_index) instance: u32,
}
struct Thing {
  @builtin(position) clip: vec4f,
  @location(0) p: vec3f,
  @location(1) normal: vec3f,
  @location(2) color: vec3f,
  @location(3) material: vec2f, // roughness and metalness, or the place on a panel or a flag from its lower left corner
  @location(4) @interpolate(flat) kind: u32,
  @location(5) @interpolate(flat) data: vec4f,
  @location(6) above: f32, // the wet road that mirrors it (m)
  @location(7) local: vec3f,
}
const YELLOW = 1u;
const DOUBLE_YELLOW = 2u;
const VIRTUAL_CAR = 3u;
const SAFETY_CAR = 4u;
const RED = 5u;
const GREEN = 6u;
const BLUE = 7u;
const CHEQUERED = 8u;
const BOARD = 16u; // a board with the letters instead of lamps

// Cloth on a pole: x along the fly, y up the pole. Waves run out along it, larger to the free end.
fn cloth(at: vec2f, data: vec4f) -> vec3f {
  let t = f.time * (5.5 + 5 * data.z) + data.y;
  let free = at.x * at.x;
  let wave = .085 * sin(at.x * 7.5 - t * 1.7 + at.y * 1.3) + .04 * sin(at.x * 14 - t * 2.9 - at.y * 3.1) + .05 * sin(at.y * 2.2 + t * .8);
  return vec3f(at.x - .1 * free * (1 + .6 * sin(t * .9)), at.y - .13 * free * (1.4 - data.z), wave * sqrt(at.x) * 1.35);
}
fn thingAt(v: PropVertex) -> Thing {
  let prop = props[v.instance];
  let kind = u32(v.material.z);
  var p = v.p;
  var normal = v.normal;
  if (kind == CLOTH) {
    let e = vec2f(.02, 0);
    p = cloth(v.p.xy, prop.data);
    normal = normalize(cross(cloth(v.p.xy + e, prop.data) - p, cloth(v.p.xy + e.yx, prop.data) - p));
  }
  var out: Thing;
  out.p = (prop.model * vec4f(p, 1)).xyz;
  out.clip = projectWorld(out.p);
  out.normal = (prop.model * vec4f(normal, 0)).xyz;
  out.color = v.color * mix(vec3f(1), prop.tint.rgb, select(0., v.material.w, kind == CREW));
  if (kind == RUBBER) { out.color = prop.tint.rgb; }
  out.local = v.p;
  out.material = select(v.material.xy, v.material.xy - vec2f(0, 1), kind == CLOTH || kind == PANEL);
  out.kind = kind;
  out.data = prop.data;
  return out;
}
@vertex fn thing(v: PropVertex) -> Thing { return thingAt(v); }
@vertex fn thingShadow(v: PropVertex) -> @builtin(position) vec4f {
  let prop = props[v.instance];
  var p = v.p;
  if (u32(v.material.z) == CLOTH) { p = cloth(v.p.xy, prop.data); }
  return castShadow((prop.model * vec4f(p, 1)).xyz);
}
@vertex fn thingMirrored(v: PropVertex) -> Thing {
  var out = thingAt(v);
  let road = mirrorHeight(out.p.xz);
  out.clip = projectWorld(vec3f(out.p.x, 2 * road - out.p.y, out.p.z));
  out.above = out.p.y - road;
  return out;
}

// Letters of three by five cells, a bit each, from the upper left.
fn letter(glyph: u32, at: vec2f) -> bool {
  let cell = floor(at);
  if (any(cell < vec2f(0)) || cell.x > 2 || cell.y > 4) { return false; }
  return ((glyph >> u32(14 - cell.x - 3 * cell.y)) & 1u) == 1u;
}
const S = 0x79CFu; // 111 100 111 001 111
const C = 0x7927u; // 111 100 100 100 111
const V = 0x5B6Au; // 101 101 101 101 010
fn word(signal: u32, at: vec2f) -> bool {
  // `at` in cells from the upper left of the text.
  if (signal == VIRTUAL_CAR) { return letter(V, at) || letter(S, at - vec2f(4, 0)) || letter(C, at - vec2f(8, 0)); }
  return letter(S, at) || letter(C, at - vec2f(4, 0));
}
fn flagColour(signal: u32) -> vec3f {
  switch (signal) {
    case YELLOW, DOUBLE_YELLOW, VIRTUAL_CAR, SAFETY_CAR: { return vec3f(1, .56, .008); }
    case RED: { return vec3f(.86, .014, .012); }
    case GREEN: { return vec3f(.012, .46, .07); }
    case BLUE: { return vec3f(.012, .1, .74); }
    default: { return vec3f(.86); }
  }
}
// Rows of lamps behind a black grille: 40 by 28.
const LAMP_ROWS = vec2f(40, 28);
fn panel(s: ptr<function, Surface>, uv: vec2f, data: vec4f, slope: vec2f) {
  let signal = u32(data.x) % BOARD;
  let at = uv * LAMP_ROWS;
  if (u32(data.x) >= BOARD) {
    // Black letters on a white board.
    let wide = select(7., 11., signal == VIRTUAL_CAR);
    let size = select(4.6, 3.3, signal == VIRTUAL_CAR);
    let text = vec2f(at.x - (LAMP_ROWS.x - wide * size) * .5, (LAMP_ROWS.y - at.y) - (LAMP_ROWS.y - 5 * size) * .5) / size;
    (*s).base = select(vec3f(.84), vec3f(.02), word(signal, text));
    return;
  }
  let cell = floor(at);
  // About once and a half a second. Both halves take turns for a double yellow flag.
  let beat = fract(f.time * 1.5) < .5;
  var on = 1.;
  switch (signal) {
    case 0u: { on = 0; }
    case YELLOW: { on = f32(beat); }
    case DOUBLE_YELLOW: { on = f32((cell.x < 20) == beat); }
    case VIRTUAL_CAR: { on = f32(word(signal, vec2f(cell.x - 3.5, 23.5 - cell.y) / vec2f(3, 4))); }
    case SAFETY_CAR: { on = f32(word(signal, vec2f(cell.x - 5.5, 23.5 - cell.y) / 4)); }
    case GREEN, BLUE: { on = f32(beat || signal == GREEN); }
    case CHEQUERED: { on = f32(((u32(cell.x / 5) + u32(cell.y / 5)) & 1u) == 0u); }
    default: {}
  }
  // Around the letters a frame of lamps blinks.
  if ((signal == VIRTUAL_CAR || signal == SAFETY_CAR) && (cell.x < 2 || cell.y < 2 || cell.x > 37 || cell.y > 25)) { on = f32(beat); }
  let bulb = 1 - smoothstep(.26, .44, length(fract(at) - .5));
  let blur = smoothstep(.25, .8, max(slope.x, slope.y));
  let lamp = mix(bulb, .36, blur);
  (*s).base = vec3f(.012 + .03 * lamp);
  (*s).rough = .45;
  // Saturated light: a lamp of the panel has one colour, and the glow makes it look bright.
  let colour = flagColour(signal);
  (*s).glow = colour * colour * on * lamp * mix(26., 11., f.night) * smoothstep(-.1, .5, dot((*s).n, (*s).v));
}

fn surfaceOfThing(in: Thing) -> Surface {
  let view = f.eye - in.p;
  var s: Surface;
  s.p = in.p;
  s.v = view / max(length(view), .0001);
  s.n = normalize(in.normal + vec3f(0, 1e-7, 0));
  if (dot(s.n, s.v) < 0) { s.n = select(normalize(s.n - s.v * dot(s.n, s.v)), -s.n, dot(s.n, s.v) < -.3 || in.kind == CLOTH); }
  s.base = in.color;
  s.face = s.n;
  s.rough = clamp(in.material.x, .09, .97);
  s.metal = in.material.y;
  s.dielectric = .04;
  // Pieces of cars: varnish over paint or carbon. What the mesh calls metal are the flakes in the paint, see car.wgsl.
  if (in.kind == PAINT || in.kind == CARBON || (in.kind >= FLAP && in.kind <= REAR_WING)) {
    s.rough = clamp(in.material.x * select(1., .5, abs(in.material.y - .12) < .005), .09, .5);
    s.metal = 0;
    s.dielectric = .045;
  }
  // A wheel that came off: `tint` is the colour of the band on its tyre, as car.wgsl draws it.
  if (in.kind == RUBBER) {
    let turn = fract(atan2(in.local.y, in.local.z) / 3.14159 + .112);
    s.base = select(vec3f(.0095), in.color * .85, abs(length(in.local.yz) - .3015) < .0115 && turn < .455);
    s.metal = 0;
  }
  return s;
}
@fragment fn standing(in: Thing) -> @location(0) vec4f {
  var s = surfaceOfThing(in);
  let slope = fwidth(in.material * LAMP_ROWS);
  switch (in.kind) {
    case PANEL: { s.metal = 0; s.rough = .5; panel(&s, in.material, in.data, slope); }
    case CLOTH: {
      let signal = u32(in.data.x);
      let square = floor(in.material * vec2f(8, 6));
      s.base = select(flagColour(signal), vec3f(select(.02, .86, (u32(square.x + square.y) & 1u) == 0u)), signal == CHEQUERED);
      s.rough = .8;
      s.metal = 0;
      // Thin cloth lets some of the sun through.
      s.glow = s.base * skylight.sun.rgb * max(-dot(s.n, f.sun), 0) * .13;
    }
    // Orange beacons take turns, a white work lamp does not.
    case LAMP: { s.glow = in.color * select(0., 14., in.data.x > .5 && fract(f.time * 1.7 + in.data.y) < .28); }
    default: {}
  }
  return lit(s);
}
@fragment fn mirroredThing(in: Thing) -> @location(0) vec4f {
  if (in.above < .025) { discard; }
  var s = surfaceOfThing(in);
  if (in.kind == PANEL) { panel(&s, in.material, in.data, vec2f(1)); }
  if (in.kind == CLOTH) { s.base = flagColour(u32(in.data.x)); }
  return mirroredLight(in.p, s.n, s.base, s.glow, in.above);
}
