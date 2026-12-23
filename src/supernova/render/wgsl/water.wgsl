// The sheet of water over the bed that terrain.wgsl draws: seas, harbours, lakes, rivers and pools. Its maps come from
// circuit/waterMaps.ts, its waves from waves.wgsl. Reads the uniform `sea`.
struct SheetPoint { @builtin(position) clip: vec4f, @location(0) p: vec3f }
@vertex fn sheet(@location(0) p: vec3f) -> SheetPoint { return SheetPoint(projectWorld(p), p); }

const POOL = 0u;
const SEA = 3u;
struct Place {
  off: f32, // metres from the shore
  depth: f32,
  fetch: f32, // doublings of a metre of open water upwind
  kind: u32, // POOL to SEA
  current: vec2f, // m/s
  under: f32, // metres that the sheet goes on under the ground
}
fn placeAt(at: vec2f, footprint: f32) -> Place {
  let inner = (at - sea.beside.xy) * sea.beside.zw;
  let near = (at - sea.rings[0].xy) * sea.rings[0].z;
  var read: vec4f;
  var current = vec2f(0);
  var reach = SHORE_REACH.x;
  var under = 2.5;
  if (all(inner > vec2f(.003)) && all(inner < vec2f(.992))) { read = textureSampleLevel(besideShore, mapSampler, inner, log2(max(1, footprint / sea.steps.x))); under = .6; }
  else if (all(near > vec2f(.002)) && all(near < vec2f(.994))) { read = textureSampleLevel(rings, mapSampler, near, 0, log2(max(1, footprint / sea.steps.y))); }
  else {
    reach = SHORE_REACH.y;
    read = textureSampleLevel(rings, mapSampler, (at - sea.rings[1].xy) * sea.rings[1].z, 1, log2(max(1, footprint / sea.steps.z)));
  }
  if (sea.flows > 0 && all(near > vec2f(0)) && all(near < vec2f(.994))) {
    let flow = textureSampleLevel(rings, mapSampler, near, 2, 0).rg * 2 - 1.004;
    current = flow * FASTEST * step(.02, length(flow));
  }
  return Place((1 - 2 * read.r) * reach, read.g * read.g * DEEPEST, read.b * FETCHES, u32(read.a * 3 + .5), current, under);
}

// Slopes of the resolved waves, their height over the usual, and the mean square of the slopes too small to see here.
struct Waves { lean: vec2f, crest: f32, rest: f32 }
fn turn(v: vec2f, by: vec2f) -> vec2f { return vec2f(v.x * by.x - v.y * by.y, v.x * by.y + v.y * by.x); }
fn wavesAt(at: vec2f, dx: vec2f, dy: vec2f, steep: vec4f) -> Waves {
  var out = Waves(vec2f(0), 0, 0);
  // The smallest waves are all there is on small waters. Two tiles of them, lying across each other, hide that they repeat.
  // The ripples are a third one, much smaller.
  let shares = array<f32, 5>(steep.x, steep.y, .5 * steep.z, .5 * steep.z, steep.w);
  for (var i = 0; i < 5; i++) {
    let place = sea.bands[i];
    var variance = shares[i];
    if (i == 4) {
      let blurred = smoothstep(.001, .01, max(dot(dx, dx), dot(dy, dy)));
      out.rest += variance * blurred;
      variance *= 1 - blurred;
    }
    if (variance < 1e-5) { continue; }
    let back = vec2f(place.x, -place.y);
    let wave = textureSampleGrad(waves, tileSampler, turn(at, back) * place.z, min(i, 2), turn(dx, back) * place.z, turn(dy, back) * place.z);
    out.lean += turn(wave.xy, place.xy) * sqrt(variance);
    out.rest += variance * max(0, wave.w - dot(wave.xy, wave.xy));
    out.crest += wave.z * variance;
  }
  out.crest /= max(1e-5, steep.x + steep.y + steep.z);
  return out;
}

// Rings where drops fall: every cell has one drop at a time. Slope of their waves.
fn ringsAt(at: vec2f) -> vec2f {
  var lean = vec2f(0);
  for (var layer = 0; layer < 3; layer++) {
    let q = at * 2.6 + vec2f(f32(layer) * 17.3, f32(layer) * 5.9);
    let cell = floor(q);
    let clock = f.time * 1.25 + hash(cell + 3.7);
    let seed = cell + floor(clock) * 7.13;
    let age = fract(clock);
    let off = fract(q) - .5 - (vec2f(hash(seed), hash(seed + 41.7)) - .5) * .5;
    let d = length(off);
    let ring = (d - age * .36) * 42;
    lean += off / max(d, .02) * sin(ring) * exp(-ring * ring * .12) * (1 - age) * step(hash(seed + 9.1), .35 + .65 * f.rain) * smoothstep(.5, .4, d);
  }
  return lean * .5;
}

fn froth(at: vec2f) -> f32 { return .5 * noise(at * 1.7) + .3 * noise(at * 4.3 + 5) + .2 * noise(at * 11 - 3); }
// Share of the surface under foam: swell that breaks on shallow coasts, a fringe on every shore, crests that the wind breaks.
fn foamAt(at: vec2f, place: Place, steep: vec4f, crest: f32, footprint: f32) -> f32 {
  let off = place.off;
  let rough = sqrt(steep.x + steep.y);
  let seen = 1 - smoothstep(.15, 1.5, footprint);
  let grain = mix(.5, froth(at + place.current * f.time), seen);
  // Sets of waves run up the beach: the front is sharp, the foam behind it trails.
  let coast = smoothstep(.03, .1, rough) * select(0., 1., place.kind == SEA);
  let bent = off + 5 * noise(at / 23) + 1.5 * noise(at / 6);
  let run = fract(bent / 9 + f.time * .13);
  let surf = coast * (1 - smoothstep(4, 26, off)) * pow(run, 3) * smoothstep(1, .93, run) * smoothstep(.75, .35, grain) * (1 - smoothstep(1.2, 3.2, place.depth));
  let edge = (.12 + 2.2 * rough) * (.6 + .8 * noise(at / 3.1 + f.time * .12) + .5 * sin(f.time * .9 + noise(at / 9) * 9) * rough * 4);
  let fringe = (1 - smoothstep(.3 * edge, edge, off + .5 * edge * (grain - .5))) * smoothstep(.62, .3, grain) * smoothstep(.02, .12, rough);
  let caps = smoothstep(1.5, 2.6, crest + 1.4 * (grain - .5)) * smoothstep(.1, .17, rough) * seen;
  return saturate(max(surf, max(.8 * fringe, .7 * caps)));
}

// What waves of this unseen steepness mirror of the scene along their mean direction: the mirror of the road, or of this
// water when the road is dry (renderer.ts). They smear it towards the eye.
fn around(p: vec3f, v: vec3f, n: vec3f, spread: f32, rough: f32, jitter: f32) -> vec3f {
  // A river may have fallen below the level that the mirror lies at.
  var level = 1 - smoothstep(.3, 1.6, abs(f.mirrorLevel - p.y)) * step(f.wet, 0);
  if (f.wet == 0) { level *= sea.mirrored * step(-1e5, f.mirrorLevel); }
  let ahead = normalize(v.xz + 1e-6);
  // Every ray stands for the rows of the mirror up to the next one: a smaller copy of it holds their mean, if it has one.
  let rows = 2 * 2.6 * spread / f32(TAPS) * .5 * f32(textureDimensions(reflection).y) * length(vec3f(f.clip[0].y, f.clip[1].y, f.clip[2].y));
  let copy = clamp(log2(max(1, rows)), 0, f32(textureNumLevels(reflection)) - 1);
  var sum = vec3f(0);
  for (var i = 0; i < TAPS; i++) {
    let lean = spread * ((f32(i) + jitter) / f32(TAPS) * 2.6 - 1.3);
    let m = normalize(n + vec3f(ahead.x, 0, ahead.y) * lean);
    var ray = reflect(-v, m);
    ray.y = max(abs(ray.y), .004);
    // The mirror holds every place turned over at its plane.
    let place = p + ray * 160;
    let image = f.clip * vec4f(place - f.roadPlane.xyz * (2 * dot(f.roadPlane, vec4f(place, 1))), 1);
    let read = textureSampleLevel(reflection, linearSampler, image.xy / image.w * vec2f(.5, -.5) + .5, copy) * level * step(.01, image.w);
    // Every one of these rays stands for a few degrees. A wider look at the sky would take in the ground below the horizon.
    sum += read.rgb + (1 - read.a) * sky(ray, .35 * rough);
  }
  return sum / f32(TAPS);
}

@fragment fn water(in: SheetPoint) -> @location(0) vec4f {
  let at = in.p.xz;
  let dx = dpdx(at);
  let dy = dpdy(at);
  let view = f.eye - in.p;
  let away = length(view);
  let v = view / away;
  let footprint = max(length(dx), length(dy));
  let place = placeAt(at, min(length(dx), length(dy)));
  let pool = place.kind == POOL;
  // The sheet goes on a little way under the ground, which may fall away again behind the shore.
  if (place.off < select(-place.under, -.2, pool)) { discard; }

  // How steep the waves are here. Gusts darken patches of the surface.
  let row = clamp((place.fetch - 4) / 2, 0, f32(ROWS) - 1.001);
  var steep = mix(sea.steep[u32(row)], sea.steep[u32(row) + 1], fract(row));
  let gusts = .55 + .9 * noise(at / 370 - sea.wind.xy * f.time * .012) * mix(.6 + .8 * noise(at / 83 - sea.wind.xy * f.time * .05), 1, smoothstep(20, 90, footprint));
  // The long ones die down on the shore.
  steep *= vec4f(vec2f(gusts * smoothstep(-.5, 3, place.off)), gusts * smoothstep(-.5, .4, place.off), 1);
  if (pool) { steep = vec4f(0, 0, .002, .0006); }

  var waves: Waves;
  let speed = length(place.current);
  if (speed > .05) {
    // The water carries its ripples along. Two copies take turns, so that neither is stretched for long.
    let phase = f.time / 5;
    let a = fract(phase);
    let b = fract(phase + .5);
    steep += vec4f(0, .001, .004, 0) * min(1, speed);
    let one = wavesAt(at - place.current * (a - .5) * 5 + floor(phase) * 1.7, dx, dy, steep);
    let two = wavesAt(at - place.current * (b - .5) * 5 + floor(phase + .5) * 1.7 + 9.3, dx, dy, steep);
    let t = abs(2 * a - 1);
    waves = Waves(mix(one.lean, two.lean, t) / sqrt(t * t + (1 - t) * (1 - t)), mix(one.crest, two.crest, t), mix(one.rest, two.rest, t));
  } else { waves = wavesAt(at, dx, dy, steep); }
  if (f.rain > 0) {
    let seen = 1 - smoothstep(.02, .09, footprint);
    if (seen > 0) { waves.lean += ringsAt(at) * seen * min(1, .4 + f.rain); }
    waves.rest += .012 * f.rain;
  }
  // Waves lean both ways, but from the side one mostly sees the slopes that face the eye.
  let unseen = sqrt(.5 * waves.rest);
  waves.lean -= normalize(v.xz + 1e-6) * min(.8 * unseen, unseen * unseen / max(v.y, .02));
  let n0 = normalize(vec3f(-waves.lean.x, 1, -waves.lean.y));
  let facing = dot(n0, v);
  var n = n0;
  if (facing < .02) { n = normalize(n0 + v * (.02 - facing)); }

  let loss = sea.loss[place.kind].rgb;
  // Light goes down to the bed and comes back on a slant.
  let bent = sqrt(1 - .5653 * (1 - v.y * v.y));
  let depth = max(0, place.depth);
  let through = exp(-loss * depth * (1.08 + 1 / bent));
  let least = min(through.r, min(through.g, through.b));

  var s: Surface;
  s.p = in.p;
  s.v = v;
  s.n = n;
  s.pixel = in.clip.xy;
  s.dielectric = .02;
  s.rough = clamp(pow(2 * waves.rest, .25), .08, .75);
  // What the drawn bed keeps of its light is the least of the three colours. The rest of it is added here.
  let bed = select(select(vec3f(.15, .135, .095), vec3f(.27, .24, .18), place.kind == SEA), vec3f(.5, .62, .64), pool);
  s.base = sea.deep[place.kind].rgb * (1 - through) + bed * (through - least);
  let foam = foamAt(at, place, steep, waves.crest, footprint);
  // Lamps and the glow of a city light the water at a slant, and little of that comes back out of it.
  if (!pool) { s.base *= 1 - .65 * f.night; }
  s.base = mix(s.base, vec3f(.78, .8, .8), foam);
  s.rough = mix(s.rough, .9, foam);
  let mirror = mirrored(vec3f(s.dielectric), s.rough, saturate(dot(n, v))).g;
  var light = shade(s);
  if (foam < .9) {
    let grain = fract(52.9829 * fract(dot(floor(in.clip.xy), vec2f(.06711, .00584))));
    light += (around(s.p, v, n, unseen, s.rough, grain) - sky(reflect(-v, n), s.rough)) * mirror;
  }
  return vec4f(light, 1 - (1 - mirror) * least * (1 - foam));
}
