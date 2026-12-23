// Behind everything: the sky with sun, moon and stars. In front of everything: the air.
fn seenBeams() -> Beams { return Beams(skylight.cloudSun.rgb, skylight.above.rgb, skylight.below.rgb); }

fn sunDisc(ray: vec3f) -> vec3f {
  let off = length(ray - a.sun) / .00465;
  if (off > 1.2) { return vec3f(0); }
  let limb = .4 + .6 * sqrt(saturate(1 - off * off));
  let light = a.solar * lightThrough(EYE, ray.y) * 900 * limb * smoothstep(1.08, .94, off);
  // Bright enough to blind, not so bright that its colour is lost.
  return light * min(1, 260 / max(max(light.r, light.g), max(light.b, 1e-6)));
}
fn moonDisc(ray: vec3f) -> vec3f {
  // Drawn half as large again as it is, as in most films.
  let radius = .0068;
  let right = normalize(cross(a.moon, vec3f(0, 1, 0)));
  let q = vec2f(dot(ray, right), dot(ray, cross(right, a.moon))) / radius;
  let edge = length(q);
  if (edge > 1.1 || dot(ray, a.moon) < 0) { return vec3f(0); }
  let n = right * q.x + cross(right, a.moon) * q.y - a.moon * sqrt(saturate(1 - edge * edge));
  let seas = smoothstep(.36, .66, .6 * noise(q * 1.7 + 4) + .4 * noise(q * 4.6 + 9));
  let craters = .9 + .2 * noise(q * 13);
  let lit = pow(saturate(dot(n, a.sun) * 1.15), .55);
  return vec3f(1, .95, .86) * 7 * a.lunar * lit * (.42 + .58 * seas) * craters * smoothstep(1.06, .95, edge);
}
fn stars(ray: vec3f) -> vec3f {
  let p = ray * 170;
  let cell = floor(p);
  let seed = hash(cell.xy + cell.z * 57.3);
  if (seed < .975) { return vec3f(0); }
  let place = cell + .3 + .4 * vec3f(hash(cell.yz + 3.1), hash(cell.zx + 7.7), hash(cell.xy + 1.9));
  let off = length(p - normalize(place) * 170);
  let magnitude = pow(hash(cell.zy + 11.3), 7) + .06;
  return mix(vec3f(1, .82, .62), vec3f(.7, .83, 1), hash(cell.xz + 5)) * magnitude * smoothstep(.16, .03, off) * 2.6 * a.lunar
    * saturate(1.15 - 46 * a.glow.r); // city light drowns them
}

fn behindAll(ray: vec3f, beyond: vec3f) -> vec3f {
  if (ray.y > 0) { return heavens(ray, seenBeams(), beyond); }
  // Where the scenery ends, plain ground runs on to the horizon.
  let height = max(.002, dot(f.roadPlane, vec4f(f.eye, 1)) / 1000);
  let air = airTo(ray, height / max(-ray.y, 1e-5));
  return air.rgb + skylight.below.rgb * air.a;
}
@fragment fn firmament(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let ray = viewRay(pos.xy);
  var beyond = sunDisc(ray);
  if (a.lunar > 0) { beyond += (moonDisc(ray) + stars(ray)) * lightThrough(EYE, ray.y); }
  return vec4f(behindAll(ray, beyond), 1);
}

// Light of the nearest floodlights caught by the air between the eye and a surface: the integral of 1 / distance^2 along
// the ray, for each lamp (Sun et al., "A practical analytic single scattering model", 2005). Without what the drops take from it.
fn floodlit(ray: vec3f, distance: f32) -> f32 {
  var sum = 0.;
  for (var i = 0u; i < LIGHTS; i++) {
    let to = f.lamps[i].xyz - f.eye;
    let along = dot(to, ray);
    let square = dot(to, to);
    let off2 = max(.16, square - along * along);
    let off = inverseSqrt(off2);
    // Haze and drops throw light on in the direction it travels, so lamps in front of the eye glow most: cosine^24.
    let c2 = select(0, along * along / square, along > 0);
    let c4 = c2 * c2;
    let c8 = c4 * c4;
    // The angle the stretch of ray fills, seen from the lamp, by its cosine.
    let rest = distance - along;
    let cosine = (off2 - along * rest) * inverseSqrt(max(square, .16) * (off2 + rest * rest));
    let half = (1.5707963 - .156583 * abs(cosine)) * sqrt(max(0, 1 - abs(cosine)));
    sum += f.lamps[i].w * (.35 + 1.9 * c8 * c4) * select(half, PI - half, cosine < 0) * off;
  }
  return sum * 485 / (4 * PI);
}
const GLOW_REACH = 400.;
// At half size, and beside it the distance it is for: light in the air has no detail of its own.
@fragment fn lampGlow(@builtin(position) pos: vec4f) -> @location(0) vec2f {
  let pixel = floor(pos.xy) * 2 + .5;
  let ray = viewRay(pixel);
  let far = min(distanceAt(pixel, ray, 0), GLOW_REACH);
  return vec2f(floodlit(ray, far), far);
}
// The same for a whole pixel. Where the four around it are not for this distance, at the edges of things, it has to be worked out.
fn floodlitAt(pixel: vec2f, ray: vec3f, distance: f32) -> f32 {
  let place = floor(pixel) * .5;
  let size = vec2f(textureDimensions(glowing));
  let off = abs(textureGather(1, glowing, linearSampler, (floor(place) + 1) / size) - distance);
  if (all(off < vec4f(.08 * distance))) { return textureSampleLevel(glowing, linearSampler, (place + .5) / size, 0).r; }
  return floodlit(ray, distance);
}

// The MSAA samples of an edge are averaged, so that wires keep their edges against far hills.
@fragment fn clearAir(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let ray = viewRay(pos.xy);
  var d: array<f32, SAMPLES>;
  var nearest = 1e9;
  var farthest = 0.;
  for (var i = 0; i < SAMPLES; i++) {
    d[i] = distanceAt(pos.xy, ray, i);
    nearest = min(nearest, d[i]);
    farthest = max(farthest, d[i]);
  }
  var veil = vec4f(0, 0, 0, 1);
  if (farthest <= nearest * 1.05) {
    if (nearest < 1e8) { veil = airTo(ray, nearest / 1000); }
  } else {
    // Two distances stand for all samples of an edge.
    var away = nearest;
    for (var i = 0; i < SAMPLES; i++) { if (d[i] < 1e8) { away = max(away, d[i]); } }
    let front = airTo(ray, nearest / 1000);
    var behind = front;
    if (away > nearest * 1.05) { behind = airTo(ray, away / 1000); }
    veil = vec4f(0);
    var open = 0.;
    for (var i = 0; i < SAMPLES; i++) {
      if (d[i] < 1e8) { veil += select(behind, front, d[i] * d[i] < nearest * away); } else { open += 1; }
    }
    let covered = f32(SAMPLES) - open;
    veil = vec4f(veil.rgb / f32(SAMPLES), veil.a / covered);
    // The picture is already averaged. Dimming it for the surface has dimmed the sky beside it too: give that back.
    if (open > 0) { veil += vec4f(behindAll(ray, vec3f(0)) * (1 - veil.a) * open / f32(SAMPLES), 0); }
  }
  if (f.night > .12) { veil += vec4f(floodlitAt(pos.xy, ray, min(nearest, GLOW_REACH)) * mediumAt(0).droplets / 1000 * vec3f(1, .97, .9), 0); }
  return vec4f(veil.rgb, 1 - veil.a);
}
