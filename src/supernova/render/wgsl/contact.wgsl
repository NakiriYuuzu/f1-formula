// Soft occlusion under a car, on a quad just above the road. Where there is ambient occlusion it belongs to that, otherwise it
// darkens the road itself. The instance is the pose of the shade, see shade() in pose.ts. Its data: how dark it is, how dark that
// of the tyres, and 1 where it lies at any angle to the slope.
struct Contact { @builtin(position) clip: vec4f, @location(0) local: vec2f, @location(1) @interpolate(flat) pose: u32 }
@vertex fn chassisShadow(@builtin(vertex_index) vertex: u32, @builtin(instance_index) pose: u32) -> Contact {
  let shade = poses[pose];
  let corners = array<vec2f, 6>(vec2f(-1,-1), vec2f(1,-1), vec2f(1,1), vec2f(-1,-1), vec2f(1,1), vec2f(-1,1));
  let p = corners[vertex] * vec2f(1.55, 3.25);
  var clip = projectWorld((shade.model * vec4f(p.x, .022, p.y, 1)).xyz);
  // (.2 m nearer the camera: the ground's rise does not cut it)
  if (shade.data.z > 0) { clip.z *= clip.w / max(clip.w - .2, .1); }
  return Contact(clip, p, pose);
}
// How far a place is from where the nearest tyre stands, TYRES in contract.ts. Metres sideways and forward from the middle of the car.
fn besideTyre(place: vec2f) -> f32 {
  return length(max(abs(abs(place) - vec2f(select(.7725, .82, place.y > 0), 1.8)) - vec2f(.15, .06), vec2f(0)));
}
// The share of the light that gets there.
fn underCar(place: vec2f, dark: vec2f) -> f32 {
  let p = abs(place);
  let front = place.y > 0;
  let underbody = 1 - smoothstep(.08, .89, length(max(p - vec2f(.62, select(1.84, 2.06, front)), vec2f(0))));
  let tyre = exp(-besideTyre(place) / .13);
  let floor = 1 - smoothstep(.27, .92, length(max(p - vec2f(.28, 1.03), vec2f(0))));
  // Beside the floor a sixth of the light is left on a photograph, at the foot of a tyre a hundredth. A wheel is half as high again as
  // the 0.45 m within which it hides the sky: a hand's breadth beside it half of the light is back.
  return min(pow(1 - (underbody * .62 + floor * .24) * dark.x, 1.2), 1 - .99 * tyre * dark.y);
}
@fragment fn contactShade(i: Contact) -> @location(0) vec4f { return vec4f(0, 0, 0, 1 - underCar(i.local, poses[i.pose].data.xy)); }
@fragment fn contactOcclusion(i: Contact) -> @location(0) vec4f {
  let shade = poses[i.pose];
  let m = shade.model;
  let place = f.eye + fromEye(floor(i.clip.xy) * 2 + .5, textureLoad(halfDepth, vec2i(i.clip.xy), 0).r) - m[3].xyz;
  let local = vec3f(dot(place, m[0].xyz) / dot(m[0], m[0]), dot(place, m[1].xyz), dot(place, m[2].xyz) / dot(m[2], m[2]));
  return vec4f(mix(underCar(local.xz, shade.data.xy), 1, smoothstep(.04, .2, abs(local.y))));
}

// What a car takes from the light of the floodlights: one quad for all of them close to its tyres and floor, where they shine past it from
// one side only, and one over the shadow of each lamp that has no shadow map.
struct Cast { @builtin(position) clip: vec4f, @location(0) local: vec2f, @location(1) @interpolate(flat) lean: vec2f, @location(2) @interpolate(flat) dark: f32 }
@vertex fn lampCast(@builtin(vertex_index) vertex: u32, @builtin(instance_index) pose: u32) -> Cast {
  let model = poses[pose].model;
  let p = model[3].xyz;
  // What each lamp there adds to the light of the road.
  let list = lampsAt(p);
  var all = 0.;
  var own = 0.;
  var way = vec3f(0, 1, 0);
  var place = 0u;
  for (var k = list.x; k < list.y; k++) {
    let index = floodlights.cells[k];
    let lamp = lampAt(floodlights.lamps[index], p);
    if (lamp.w <= 0) { continue; }
    all += lamp.w;
    if (any(vec4f(f32(index)) == f.lampShadows)) { continue; }
    place++;
    if (place == vertex / 6) { own = lamp.w; way = lamp.xyz; }
  }
  all += LANE_LIGHT * pitsAt(p).share;
  let close = vertex < 6;
  if (close) { own = all; }
  let lamps = LAMP_LIGHT * .31831 * lampsLit();
  let rest = dot(ambient(vec3f(0, 1, 0)) + skylight.sun.rgb * (.31831 * max(f.sun.y, 0)), LUMA);
  // Water shows the lamps, not their shadows.
  let dark = own * lamps / max(all * lamps + rest, 1e-4) * (1 - smoothstep(.15, .6, f.wet));
  if (dark < .01) { return Cast(vec4f(0, 0, -1, 1), vec2f(0), vec2f(0), 0); }
  // Metres sideways and ahead for each metre of height, in the coordinates of the car.
  let lean = select(-vec2f(dot(way, normalize(model[0].xyz)), dot(way, normalize(model[2].xyz))) / max(dot(way, normalize(model[1].xyz)), .1), vec2f(0), close);
  let corners = array<vec2f, 6>(vec2f(-1,-1), vec2f(1,-1), vec2f(1,1), vec2f(-1,-1), vec2f(1,1), vec2f(-1,1));
  let corner = corners[vertex % 6];
  let local = corner * vec2f(1.2, 3.1) + select(vec2f(0), lean, corner * lean > vec2f(0));
  var clip = projectWorld((model * vec4f(local.x, .022, local.y, 1)).xyz);
  clip.z *= clip.w / max(clip.w - .15, .1);
  return Cast(clip, local, lean, dark);
}
// The shadow of a box that reaches from one height over the road to another, with the soft edge that a lens some metres long gives it.
fn boxCast(i: Cast, low: f32, top: f32, middle: vec2f, half: vec2f) -> f32 {
  // Which of its heights lies before the lamp here?
  let high = clamp(dot(i.local - middle, i.lean) / max(dot(i.lean, i.lean), .01), low, top);
  let soft = .06 + high * (.2 + .08 * length(i.lean));
  let inside = saturate((half + .5 * soft - abs(i.local - middle - i.lean * high)) / soft);
  let s = inside * inside * (3 - 2 * inside);
  // Close under it no other mast shines in either.
  return s.x * s.y * (1 - OTHER_MASTS * smoothstep(0, .4, high));
}
// Which of the light of lamps on all sides the tyres and the floor hide from the road beside them.
fn besideCar(place: vec2f) -> f32 {
  let p = abs(place);
  let floor = length(max(p - vec2f(.62, 1.75), vec2f(0)));
  return max(.9 * (1 - smoothstep(0, .32, besideTyre(place))), .6 * (1 - smoothstep(0, .4, floor)));
}
@fragment fn lampShade(i: Cast) -> @location(0) vec4f {
  if (all(i.lean == vec2f(0))) { return vec4f(0, 0, 0, i.dark * besideCar(i.local)); }
  // Floor, front wing, nose, pods, engine cover, gearbox, rear wing and the four wheels.
  var all = boxCast(i, 0, .1, vec2f(0, -.2), vec2f(.76, 1.75));
  all = max(all, boxCast(i, .05, .25, vec2f(0, 2.6), vec2f(.95, .22)));
  all = max(all, boxCast(i, .15, .45, vec2f(0, 1.75), vec2f(.17, .95)));
  all = max(all, boxCast(i, .1, .55, vec2f(0, .1), vec2f(.68, .75)));
  all = max(all, boxCast(i, .3, .85, vec2f(0, -.75), vec2f(.2, 1.2)));
  all = max(all, boxCast(i, .1, .4, vec2f(0, -1.9), vec2f(.25, .45)));
  all = max(all, boxCast(i, .3, .88, vec2f(0, -2.15), vec2f(.48, .18)));
  for (var end = -1.; end < 2; end += 2) { for (var side = -1.; side < 2; side += 2) { all = max(all, boxCast(i, 0, .62, vec2f(side * .81, end * 1.8), vec2f(.17, .28))); } }
  return vec4f(0, 0, 0, i.dark * all);
}
