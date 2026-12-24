// The floodlights of the whole circuit, from the tables of lamps.ts. Reads group 1.

override ON_ROAD: bool = false; // the clear layer is water on the road, see lensInWater()
// Light on a surface that faces the lens, straight below it.
const LAMP_LIGHT = 2.6;
// The lens is this long along the road and this wide across it (m).
const LENS = vec2f(4.16, 1.65);
// Half the edge of a square lens as large, halved again: a mirror turns light by twice its own turn.
const LENS_SIZE = .65;
// A real circuit has many more masts than this one, and each lamp here stands for a row of them. This share of its light still
// arrives where the lamp itself is hidden, but not under a car, where no lamp shines.
const OTHER_MASTS = .45;
// How bright a lens looks. A mirror never shows it brighter, however narrow its highlight is: noBrighter() scales what LAMP_LIGHT will multiply.
const LENS_GLOW = vec3f(6.15, 5.41, 4.06);

// The heads are made to light the road evenly from mast to mast. The beam ends in soft edges, along the road, behind the mast,
// on the far verge and some way below the road. `slopes`: metres along and across the road for each metre below the lens.
fn lampBeam(slopes: vec2f, below: f32) -> f32 {
  return smoothstep(BEAM_ALONG, BEAM_ALONG * .3, abs(slopes.x)) * smoothstep(-BEAM_BEHIND, 0, slopes.y) * smoothstep(BEAM_ACROSS, BEAM_ACROSS * .5, slopes.y)
    * smoothstep(LAMP_FAR, LAMP_FAR * .7, below);
}
// One lamp from a place in the air: the direction to its lens and how strongly it shines there. floodlight() gives every metre of
// level road the same light, however flat it comes. In the air nothing lies flat to it, so there is no such gain.
fn lampAt(lamp: Floodlight, p: vec3f) -> vec4f {
  let off = lamp.at.xyz - p;
  let slopes = -vec2f(off.z * lamp.aim.x - off.x * lamp.aim.y, dot(off.xz, lamp.aim.xy)) / max(off.y, .8);
  return vec4f(normalize(off), select(lampBeam(slopes, off.y), 0, off.y < .8));
}
// The garage whose lamps reach the place that lampsAt() looked at last, from 1. See pits.wgsl.
var<private> garage = 0u;
// All lamps that may light a place: the first and the end of their list in `cells`.
fn lampsAt(p: vec3f) -> vec2u {
  let cell = vec2i(floor((p.xz - floodlights.corner) / LAMP_CELL));
  garage = 0;
  if (any(cell < vec2i(0)) || cell.x >= i32(floodlights.width) || cell.y >= i32(floodlights.depth)) { return vec2u(0); }
  let list = floodlights.cells[u32(cell.y) * floodlights.width + u32(cell.x)];
  garage = list >> PIT_BITS;
  return (extractBits(list, 8, PIT_BITS - 8)) + vec2u(0, list & 255);
}
// What the map of a lamp shows: metres for each metre below the lens.
const LAMP_VIEW = vec2f(2 * BEAM_ALONG, BEAM_BEHIND + BEAM_ACROSS);
// Where a place lies in it, and how far below the lens.
fn inLampMap(lamp: Floodlight, p: vec3f) -> vec3f {
  let off = p - lamp.at.xyz;
  let slopes = (vec2f(dot(off.xz, vec2f(-lamp.aim.y, lamp.aim.x)), dot(off.xz, lamp.aim.xy)) / -off.y + vec2f(BEAM_ALONG, BEAM_BEHIND)) / LAMP_VIEW;
  return vec3f(slopes.x, 1 - slopes.y, -off.y);
}
// The share of the lens that a point sees. A lens 4 m long and 12 m up throws no sharp shadows.
fn lampVisibility(map: u32, lamp: Floodlight, place: vec3f, n: vec3f) -> f32 {
  // Light grazes a wall. Look in front of it, so far that no sample falls behind it.
  let p = place + n * (.6 * (1 - abs(n.y)));
  let along = vec2f(-lamp.aim.y, lamp.aim.x);
  let there = inLampMap(lamp, p);
  let at = there.xy;
  let below = there.z;
  let scale = LAMP_FAR / (LAMP_FAR - LAMP_NEAR);
  // Is there anything in the light within 4 texels? See reduce.wgsl.
  if (textureSampleCompareLevel(shadowBlocks, shadowSampler, at * LAMP_BLOCKS, CASCADES + map, scale * (1 - LAMP_NEAR / (below - .12))) >= 1) { return 1.; }
  // How the surface falls for each metre along and across the road.
  var fall = vec2f(dot(n.xz, along), dot(n.xz, lamp.aim.xy)) / max(n.y, .001);
  fall *= min(1, 4 / max(length(fall), .001));
  let size = vec2f(textureDimensions(lampShadow));
  let texel = LAMP_VIEW / size * below; // metres
  let tilt = vec2f(1, -1) / (below * LAMP_VIEW);
  // Mean height above the surface of what stands in the light.
  let reach = max(LENS * .1, 1.5 * texel);
  var sum = 0.;
  var count = 0.;
  var turn = FIRST_TURN;
  for (var k = 0u; k < 8; k++) {
    let off = onDisc(turn, k, 8) * reach;
    turn = nextTurn(turn);
    let gap = below + dot(fall, off) - LAMP_NEAR / (1 - textureLoad(lampShadow, vec2i((at + off * tilt) * size), map, 0) / scale);
    if (gap > .1) { sum += gap; count += 1; }
  }
  if (count == 0) { return 1.; }
  let gap = sum / count;
  let radius = clamp(.5 * LENS * gap / max(below - gap, 1), 1.3 * texel, max(3.5 * texel, reach));
  var light = 0.;
  turn = FIRST_TURN;
  for (var k = 0u; k < 8; k++) {
    let off = onDisc(turn, k, 8) * radius;
    turn = nextTurn(turn);
    light += textureSampleCompareLevel(lampShadow, shadowSampler, at + off * tilt, map, scale * (1 - LAMP_NEAR / (below + dot(fall, off) - .05)));
  }
  return light / 8;
}
// The same for level ground, quicker: every shadow is as soft as that of a car.
fn lampOverGround(map: u32, lamp: Floodlight, p: vec3f) -> f32 {
  let there = inLampMap(lamp, p);
  let depth = LAMP_FAR / (LAMP_FAR - LAMP_NEAR) * (1 - LAMP_NEAR / (there.z - .1));
  if (textureSampleCompareLevel(shadowBlocks, shadowSampler, there.xy * LAMP_BLOCKS, CASCADES + map, depth) >= 1) { return 1.; }
  let soft = LENS * .025 / (there.z * LAMP_VIEW);
  var light = 0.;
  for (var k = 0; k < 4; k++) { light += textureSampleCompareLevel(lampShadow, shadowSampler, there.xy + soft * (vec2f(f32(k & 1), f32(k >> 1)) * 2 - 1), map, depth); }
  return light / 4;
}
fn noBrighter(highlight: f32) -> f32 { return highlight / (1 + highlight * LAMP_LIGHT / dot(LENS_GLOW, LUMA)); }
// What all lamps together lay on a level road there, of which one gives 1. Set by floodlight(): the road beside a car is lit like the car.
var<private> onRoad = 0.;
// The colour of all of them, and a road seen from afar.
const LAMP_COLOUR = vec3f(.98, .97, .92);
const ROAD_GREY = vec3f(.08, .081, .083);
// Light that comes back up from the lit road, as the radiance of a white surface.
fn fromRoad(n: vec3f) -> vec3f { return ROAD_GREY * LAMP_COLOUR * (onRoad * LAMP_LIGHT * .31831 * (.5 - .5 * n.y)); }
// The highlight of a lens on a clear layer that mirrors everything, for light of strength 1: a rough mirror (Beckmann) made rougher by the size of the lens.
// Seen from low above a road it is narrow and long, and so is this. `level`, `aside`: along the layer towards the eye, and across.
fn lensInFilm(film: Film, nl: f32, nv: f32, level: vec3f, aside: vec3f, h: vec3f, far: f32) -> f32 {
  let up = max(dot(film.n, h), .05);
  // The slope that would mirror the lens straight into the eye.
  let off = vec2f(dot(h, level), dot(h, aside)) / up;
  let size = LENS_SIZE / far;
  let wide = squared(squared(film.rough)) + size * size * vec2f(1, 1 / (nv * nv));
  return nl * exp(-dot(off * off, 1 / wide)) / (3.14159 * sqrt(wide.x * wide.y) * squared(squared(up)) * 4 * mix(nl, 1, .15) * mix(nv, 1, .15));
}
// The same for water on the road, for which a picture of the lens is right: as bright as the lens is, times the share of the slopes of the water
// that show it. Those fill a small ellipse, long towards the eye. `level`, `aside`: along the water towards the eye, and across.
// `between`: the directions to the eye and to the lens, added up.
fn lensInWater(film: Film, nv: f32, level: vec3f, aside: vec3f, between: vec3f, far: f32) -> f32 {
  let off = vec2f(dot(between, level), dot(between, aside)) / max(dot(film.n, between), .05);
  let size = LENS_SIZE / far;
  let slopes = film.rough * film.rough;
  let wide = slopes * slopes + size * size * vec2f(1, 1 / (nv * nv));
  // Most lamps stand in the water somewhere else.
  let aslant = dot(off * off, 1 / wide);
  if (aslant > 10) { return 0.; }
  // Sides that lean towards the eye show more of themselves than those that lean away.
  let facing = .5 * length(between);
  let shown = min(facing / (nv + .5 * slopes), 3);
  let share = min(1, 1.27 * size * size / (nv * sqrt(wide.x * wide.y))) * exp(-aslant) * shown;
  // The picture shows a lens darker than it is. Its image is as bright as that at most, its faint sides are those of the real one.
  return film.share * schlick(film.f0, facing) * share * LENS_TRUTH / (1 + share * (LENS_TRUTH - 1)) * dot(LENS_GLOW, LUMA) / LAMP_LIGHT;
}
// The share of the light of all lamps that shadows leave. `shaded`: how bright each lamp is that has a shadow map, `whole`: all lamps.
// `face`: the normal of the surface, 0 for level ground of which many layers lie over one another.
fn keptOf(shaded: vec4f, whole: f32, p: vec3f, face: vec3f) -> f32 {
  let bright = shaded * f.lampStrength / max(whole, 1e-6);
  var lost = 0.;
  var open = 0.;
  for (var map = 0u; map < LAMP_MAPS; map++) {
    var shadow = 0.;
    // Nobody sees the shadow of a lamp that gives a twentieth of the light. By degrees: a pixel that jumped into one would flicker.
    let counts = smoothstep(.05, .1, bright[map]);
    if (counts > 0) {
      let lamp = floodlights.lamps[u32(f.lampShadows[map])];
      if (all(face == vec3f(0))) { shadow = counts * (1 - lampOverGround(map, lamp, p)); } else { shadow = counts * (1 - lampVisibility(map, lamp, p, face)); }
    }
    lost += bright[map] * shadow;
    open = max(open, 1 - shadow * f.lampStrength[map]);
  }
  return 1 - lost * (1 - OTHER_MASTS * open);
}
// What a matt white surface sends back of them that lies level on the ground.
fn floodlitGround(p: vec3f) -> vec3f {
  var shaded = vec4f(0);
  var sum = 0.;
  let list = lampsAt(p);
  for (var k = list.x; k < list.y; k++) {
    let index = floodlights.cells[k];
    let lamp = floodlights.lamps[index];
    let off = lamp.at.xyz - p;
    if (off.y < .8) { continue; }
    // Every metre of level ground gets the same light, see floodlight().
    let power = lampBeam(-vec2f(off.z * lamp.aim.x - off.x * lamp.aim.y, dot(off.xz, lamp.aim.xy)) / off.y, off.y);
    sum += power;
    shaded += select(vec4f(0), vec4f(power), f.lampShadows == vec4f(f32(index)));
  }
  let kept = select(sum * keptOf(shaded, sum, p, vec3f(0)), 0, sum == 0);
  return (kept * LAMP_COLOUR + LANE_LIGHT * pitsAt(p).share * PIT_COLOUR) * (.31831 * LAMP_LIGHT);
}
// All of them on one surface. `face`: its normal without bumps. `diffuse`: see direct().
fn floodlight(s: Surface, film: Film, face: vec3f, diffuse: vec3f, f0: vec3f) -> vec3f {
  let p = s.p;
  onRoad = 0;
  let under = 1 - film.share * schlick(film.f0, dot(film.n, s.v));
  let matt = diffuse * (.31831 * under);
  // All lamps have one colour, so the loop only adds up how much light leaves as the colour of the matt part, as that of f0, and white.
  var sum = vec3f(0);
  let each = vec3f(dot(matt, LUMA), dot(f0, LUMA) * under, 1);
  // How bright each lamp is that has a shadow map.
  var shaded = vec4f(0);
  let wide = s.rough * s.rough;
  let nv = max(.001, dot(s.n, s.v));
  let over = max(.03, dot(film.n, s.v));
  let level = normalize(s.v - film.n * over + vec3f(1e-4, 0, 1e-4));
  let aside = cross(film.n, level);
  let list = lampsAt(p);
  for (var k = list.x; k < list.y; k++) {
    let index = floodlights.cells[k];
    let lamp = floodlights.lamps[index];
    let off = lamp.at.xyz - p;
    let slopes = -vec2f(off.z * lamp.aim.x - off.x * lamp.aim.y, dot(off.xz, lamp.aim.xy)) / max(off.y, .8);
    let power = lampBeam(slopes, off.y);
    if (power <= 0 || off.y < .8) { continue; }
    onRoad += power;
    let far = length(off);
    let dir = off / far;
    let nl = saturate(dot(s.n, dir));
    let onFilm = film.share * saturate(dot(film.n, dir));
    if (nl + onFilm <= 0) { continue; }
    // The same light on every metre of level road: a head shines the brighter to a side, the farther it has to reach.
    let strength = power * far / off.y;
    let h = normalize(s.v + dir);
    let rise = fifth(1 - saturate(dot(h, s.v)));
    let shine = noBrighter(strength * nl * microfacets(nl, nv, saturate(dot(s.n, h)), wide));
    let edge = (1 - film.share) * rise;
    var light = vec3f(strength * nl, shine * (1 - edge), shine * edge * under);
    if (onFilm > 0 && ON_ROAD) { light.z += power * lensInWater(film, over, level, aside, s.v + dir, far); }
    else if (onFilm > 0) { light.z += film.share * mix(rise, 1, film.f0) * noBrighter(strength * lensInFilm(film, onFilm / film.share, over, level, aside, h, far)); }
    sum += light;
    // (every slot at once: with a loop over the maps in here two of them cost more than four)
    shaded += select(vec4f(0), vec4f(dot(light, each)), f.lampShadows == vec4f(f32(index)));
  }
  let kept = keptOf(shaded, dot(sum, each), p, face);
  return (matt * sum.x + f0 * (under * sum.y) + sum.z) * (kept * LAMP_LIGHT) * LAMP_COLOUR;
}
