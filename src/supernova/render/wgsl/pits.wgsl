// The light of the pits at night: a row of lamps under the edge of the roof lights the lane, and behind it every garage is a white
// room with lamps all over its ceiling. Both follow the row of garages in `floodlights`, see garageRow() in lamps.ts. Reads group 1.

// On the lane before the doors and in the rooms: shares of what a floodlight lays on the road.
const LANE_LIGHT = 1.7;
const ROOM_LIGHT = 2.3;
const PIT_COLOUR = vec3f(1, .985, .94);
// How bright one of the lamps is: what the row must give to light the lane like that.
const PIT_LAMP = 31.;
// The rows of lamps as circuit/racing.ts hangs them: metres out of the door, height, half their width.
const EDGE_LAMPS = vec3f(.9, 4.02, .18);
const DOOR_LAMPS = vec3f(-.52, 3.17, .16);
const OPENING = 3.3; // height of the opening (m)

// A place in the pits. `at`: metres out of the door, negative inside, and height over the lane. `share`: 0 beside the pits.
struct Pits { at: vec2f, out: vec2f, share: f32 }
// Where the surface is that pitLight() lit last: it is the one that mirrors.
var<private> pits = Pits();
// Goes after lampsAt(), which finds the garage.
fn pitsAt(p: vec3f) -> Pits {
  if (garage == 0) { return Pits(); }
  let own = floodlights.garages[garage - 1];
  let here = p - own.door.xyz;
  let at = vec2f(dot(here.xz, own.out), here.y);
  if (at.x > PIT_REACH.x || at.y > 4.9) { return Pits(); }
  let past = dot(here.xz, vec2f(-own.out.y, own.out.x));
  // Before and behind the row its light ends within some metres.
  let share = smoothstep(-PIT_REACH.y, 4, own.along.x + past) * smoothstep(-PIT_REACH.y, 4, own.along.y - past)
    * smoothstep(PIT_REACH.x, PIT_REACH.x - 6, at.x) * smoothstep(-own.door.w - 1, -own.door.w, at.x) * smoothstep(4.9, 4.4, at.y) * smoothstep(-4, -2, at.y);
  return Pits(at, own.out, share);
}
// Light on a surface there, as the radiance of a white one: from all around, and from the lamps over the lane. Goes after floodlight().
fn pitLight(p: vec3f, n: vec3f) -> vec2f {
  pits = pitsAt(p);
  if (pits.share <= 0) { return vec2f(0); }
  let across = dot(n.xz, pits.out);
  let inside = smoothstep(.4, -.5, pits.at.x);
  onRoad += LANE_LIGHT * pits.share * (1 - inside);
  // The room, its light on the lane before it, and what the lane gives back.
  let before = max(pits.at.x, 0) / 2.6;
  let around = ROOM_LIGHT * mix(.42 * (.5 - .5 * across) / (1 + before * before), .82 + .18 * n.y, inside) + .16 * LANE_LIGHT * (1 - inside);
  // Lamps in a row light a surface from both sides, so one that is turned along the lane gets a third of it.
  let to = normalize(EDGE_LAMPS.xy - pits.at);
  let facing = across * to.x + n.y * to.y;
  let aslant = saturate(1 - across * across - n.y * n.y);
  // They are made to light the lane evenly as far as its wall.
  let lamps = LANE_LIGHT * (1 - inside) * .5 * (facing + sqrt(facing * facing + .4 * aslant)) / max(to.y, .3) * smoothstep(0, .3, EDGE_LAMPS.y - pits.at.y);
  return vec2f(around, lamps) * (pits.share * LAMP_LIGHT * .31831);
}
// A row of lamps in a mirror that spreads a ray by so much.
fn rowIn(lamps: vec3f, at: vec2f, ray: vec2f, spread: f32) -> f32 {
  let far = (lamps.y - at.y) / max(ray.y, .01);
  if (far <= 0 || ray.y <= .01) { return 0.; }
  let soft = spread * far / ray.y;
  return saturate((lamps.z + soft - abs(at.x + far * ray.x - lamps.x)) / (2 * soft)) * min(1, lamps.z / soft);
}
// What that surface mirrors of the pits in a direction: the lamps, and the rooms through their doors.
fn pitMirror(ray: vec3f, rough: f32) -> vec3f {
  if (pits.share <= 0) { return vec3f(0); }
  let way = vec2f(dot(ray.xz, pits.out), ray.y);
  let spread = .004 + rough * rough;
  var room = 1.;
  if (pits.at.x > 0) {
    let far = pits.at.x / max(-way.x, .01);
    let high = pits.at.y + far * way.y;
    let soft = .1 + spread * far;
    room = saturate((OPENING - high) / soft + .5) * saturate(high / soft + .5) * smoothstep(0, -.15 - spread, way.x);
  }
  let lamps = rowIn(EDGE_LAMPS, pits.at, way, spread) + rowIn(DOOR_LAMPS, pits.at, way, spread);
  return PIT_COLOUR * (pits.share * (room * .5 * ROOM_LIGHT * LAMP_LIGHT * .31831 + lamps * PIT_LAMP));
}
// How far the lamps are switched on.
fn lampsLit() -> f32 { return saturate((f.night - LAMPS_ON) / (1 - LAMPS_ON)); }
