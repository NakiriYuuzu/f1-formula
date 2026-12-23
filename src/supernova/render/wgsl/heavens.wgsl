// Sky, clouds and haze put together from the tables. Reads `skyView`, `haze` and the two cloud panoramas.

// What the air adds to a view over a distance (rgb) and the share it lets through (a).
fn airTo(ray: vec3f, kilometres: f32) -> vec4f {
  let w = sqrt(saturate(kilometres / REACH));
  let first = .5 / HAZE.z;
  let air = textureSampleLevel(haze, linearSampler, vec3f(inset(skyCoord(ray), HAZE.xy), w), 0);
  let start = saturate(w * w / (first * first));
  return vec4f(air.rgb * start, mix(1, air.a, start));
}
fn openSky(ray: vec3f) -> vec3f { return textureSampleLevel(skyView, linearSampler, inset(skyCoord(ray), SKY_VIEW), 0).rgb; }

fn cloudCoord(ray: vec3f, near: f32, blown: vec2f) -> vec2f {
  let q = normalize(ray * near - vec3f(blown.x, 0, blown.y));
  return vec2f(atan2(q.z, q.x) / (2 * PI) + .5, clamp(sqrt(asin(saturate(q.y)) / (.5 * PI)), .001, .999));
}
// Light on the clouds: of the sun or the moon, of the sky above, from the ground.
struct Beams { sun: vec3f, above: vec3f, below: vec3f }
// `beyond`: light from outside the air in this direction, sun, moon and stars.
fn heavens(ray: vec3f, beams: Beams, beyond: vec3f) -> vec3f {
  let sky = openSky(ray) + beyond;
  if (ray.y <= 0) { return sky; }
  let near = distanceToHeight(ray.y, CLOUD_BASE);
  // Most of the time only one of the two is on show.
  var c = vec4f(0);
  if (a.turnover < 1) { c = textureSampleLevel(cloudsA, tileSampler, cloudCoord(ray, near, a.blown.xy), 0) * (1 - a.turnover); }
  if (a.turnover > 0) { c += textureSampleLevel(cloudsB, tileSampler, cloudCoord(ray, near, a.blown.zw), 0) * a.turnover; }
  var lit = vec3f(0);
  if (a.overcast < 1) {
    let facing = dot(ray, a.light);
    let once = c.r * c.r * (.6 * lobe(facing, .82) + .4 * lobe(facing, -.18));
    lit = beams.sun * (once + c.g * c.g * .22) + mix(beams.below * c.a, beams.above * c.a, c.b / max(c.a, .001)) * .8;
  }
  // Overcast: three times as bright overhead as at the horizon, as the CIE has it.
  let deck = a.deck * c.b * 2 * (.43 + .86 * ray.y) * vec3f(.97, .99, 1.02) + a.overcast * beams.below * .5;
  let shown = c.a * smoothstep(112, 60, near);
  let air = airTo(ray, near * 1.04);
  let cloud = mix(lit * (1 - a.overcast), deck, a.overcast) * smoothstep(112, 60, near);
  // Rain falls from the thick parts of the deck: the air below them is as dark as they are.
  let folds = 1 + .75 * a.overcast * (c.b - .5) * smoothstep(.01, .16, ray.y);
  return (sky * (1 - shown) + cloud * air.a + air.rgb * shown) * folds;
}
