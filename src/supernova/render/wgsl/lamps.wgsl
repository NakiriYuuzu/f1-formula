// The floodlights of the whole circuit, from the tables of lamps.ts. Reads group 1.

override ON_ROAD: bool = false; // the clear layer is water on the road, see lensInWater()
// Light on a surface that faces the lens, straight below it.
const LAMP_LIGHT = 2.6;
// The share of a layer of `shadowBlocks` that the map of a lamp fills, see shadows.ts.
const LAMP_BLOCKS = vec2f(.5, .25);
// The lens is this long along the road and this wide across it (m).
const LENS = vec2f(4.16, 1.65);
// Half the edge of a square lens as large, halved again: a mirror turns light by twice its own turn.
const LENS_SIZE = .65;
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
// All lamps that may light a place: the first and the end of their list in `cells`.
fn lampsAt(p: vec3f) -> vec2u {
  let cell = vec2i(floor((p.xz - floodlights.corner) / LAMP_CELL));
  if (any(cell < vec2i(0)) || cell.x >= i32(floodlights.width) || cell.y >= i32(floodlights.depth)) { return vec2u(0); }
  let list = floodlights.cells[u32(cell.y) * floodlights.width + u32(cell.x)];
  return (list >> 8) + vec2u(0, list & 255);
}
// The share of the lens that a point sees. A lens 4 m long and 12 m up throws no sharp shadows.
fn lampVisibility(map: u32, lamp: Floodlight, place: vec3f, n: vec3f) -> f32 {
  // Light grazes a wall. Look in front of it, so far that no sample falls behind it.
  let p = place + n * (.6 * (1 - abs(n.y)));
  let along = vec2f(-lamp.aim.y, lamp.aim.x);
  let off = p - lamp.at.xyz;
  let below = -off.y;
  let window = vec2f(2 * BEAM_ALONG, BEAM_BEHIND + BEAM_ACROSS);
  let slopes = (vec2f(dot(off.xz, along), dot(off.xz, lamp.aim.xy)) / below + vec2f(BEAM_ALONG, BEAM_BEHIND)) / window;
  let at = vec2f(slopes.x, 1 - slopes.y);
  let scale = LAMP_FAR / (LAMP_FAR - LAMP_NEAR);
  // Is there anything in the light within 4 texels? See reduce.wgsl.
  if (textureSampleCompareLevel(shadowBlocks, shadowSampler, at * LAMP_BLOCKS, CASCADES + map, scale * (1 - LAMP_NEAR / (below - .12))) >= 1) { return 1.; }
  // How the surface falls for each metre along and across the road.
  var fall = vec2f(dot(n.xz, along), dot(n.xz, lamp.aim.xy)) / max(n.y, .001);
  fall *= min(1, 4 / max(length(fall), .001));
  let size = vec2f(textureDimensions(lampShadow));
  let texel = window / size * below; // metres
  let tilt = vec2f(1, -1) / (below * window);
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
  let gap = sum / max(count, 1);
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
fn noBrighter(highlight: f32) -> f32 { return highlight / (1 + highlight * LAMP_LIGHT / dot(LENS_GLOW, LUMA)); }
// The highlight of a lens on a clear layer that mirrors everything, for light of strength 1: a rough mirror (Beckmann) made rougher by the size of the lens.
// Seen from low above a road it is narrow and long, and so is this.
fn lensInFilm(n: vec3f, v: vec3f, l: vec3f, h: vec3f, far: f32, rough: f32) -> f32 {
  let nv = max(dot(n, v), .03);
  let nl = dot(n, l);
  let up = max(dot(n, h), .05);
  // The slope that would mirror the lens straight into the eye, towards the eye and across.
  let level = normalize(v - n * nv + vec3f(1e-4, 0, 1e-4));
  let off = vec2f(dot(h, level), dot(h, cross(n, level))) / up;
  let size = LENS_SIZE / far;
  let wide = pow(rough, 4) + size * size * vec2f(1, 1 / (nv * nv));
  return select(0., nl * exp(-dot(off * off, 1 / wide)) / (3.14159 * sqrt(wide.x * wide.y) * pow(up, 4) * 4 * mix(nl, 1, .15) * mix(nv, 1, .15)), nl > 0);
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
// How much the stone still shines under it. Under water it hardly does: both bend light nearly alike.
fn drained(film: Film) -> f32 { return saturate(1 - film.share / .6); }
// All of them on one surface. `face`: its normal without bumps.
fn floodlight(s: Surface, film: Film, face: vec3f, diffuse: vec3f, f0: vec3f) -> vec3f {
  let p = s.p;
  let seen = film.share * schlick(film.f0, dot(film.n, s.v));
  var sum = vec3f(0);
  // The light of the two lamps that have a shadow map.
  var first = vec3f(0);
  var second = vec3f(0);
  let over = max(dot(film.n, s.v), .02);
  let level = normalize(s.v - film.n * over + vec3f(1e-4, 0, 1e-4));
  let aside = cross(film.n, level);
  let gloss = select(1, drained(film), ON_ROAD);
  let list = lampsAt(p);
  for (var k = list.x; k < list.y; k++) {
    let index = floodlights.cells[k];
    let lamp = floodlights.lamps[index];
    let off = lamp.at.xyz - p;
    let slopes = -vec2f(off.z * lamp.aim.x - off.x * lamp.aim.y, dot(off.xz, lamp.aim.xy)) / max(off.y, .8);
    let power = lampBeam(slopes, off.y);
    if (power <= 0 || off.y < .8) { continue; }
    // The same light on every metre of level road: a head shines the brighter to a side, the farther it has to reach.
    let far = length(off);
    let dir = off / far;
    let strength = power * sqrt(1 + dot(slopes, slopes));
    let h = normalize(s.v + dir);
    let nl = saturate(dot(s.n, dir));
    var light = strength * nl * .31831 * diffuse;
    if (gloss > 0) {
      let fr = fresnel(f0, dot(h, s.v));
      let shine = noBrighter(strength * nl * microfacets(nl, max(.001, dot(s.n, s.v)), saturate(dot(s.n, h)), s.rough));
      light = mix(light, vec3f(shine), fr * gloss);
    }
    light *= 1 - seen;
    if (ON_ROAD) {
      if (film.share > 0 && dot(film.n, dir) > 0) { light += power * lensInWater(film, over, level, aside, s.v + dir, far); }
    } else if (film.share > 0) { light += film.share * schlick(film.f0, dot(h, s.v)) * noBrighter(strength * lensInFilm(film.n, s.v, dir, h, far, film.rough)); }
    sum += light;
    first += light * f32(f.lampShadows.x == f32(index));
    second += light * f32(f.lampShadows.z == f32(index));
  }
  for (var map = 0u; map < 2; map++) {
    let light = select(first, second, map > 0);
    let owner = select(f.lampShadows.xy, f.lampShadows.zw, map > 0);
    if (dot(light, LUMA) * owner.y <= .02 * dot(sum, LUMA)) { continue; }
    sum -= light * owner.y * (1 - lampVisibility(map, floodlights.lamps[u32(owner.x)], p, face));
  }
  return sum * LAMP_LIGHT * vec3f(.98, .97, .92);
}
