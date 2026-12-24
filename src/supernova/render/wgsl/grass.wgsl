// Blades of grass on the verge beside the track. The mesh below them is coloured by grass() in surface.wgsl: from afar the
// blades sink into it, and nothing changes but the last pixels of relief.
// Where the verge starts after the kerb with its width, the same a sample on, outward here and there, metres along the lap and to the next
// sample, and how much cars drive over it here and there.
struct Verge { inner: vec4f, next: vec4f, outward: vec4f, lap: vec4f }
struct Blade { @builtin(position) clip: vec4f, @location(0) p: vec3f, @location(1) n: vec3f, @location(2) @interpolate(flat) tint: vec3f, @location(3) up: f32 }

const HIDDEN = Blade(vec4f(0, 0, 0, 1), vec3f(0), vec3f(0, 1, 0), vec3f(0), 0);
fn random2(seed: vec2f) -> vec2f { return vec2f(hash(seed), hash(seed.yx + 19.19)); }

// Every instance is a metre of verge across and a sample of the lap along. Three corners a blade.
@vertex fn grass(@builtin(vertex_index) id: u32, @location(0) cell: vec2u) -> Blade {
  let index = id / 3;
  let v = verges[cell.x];
  let seed = vec2f(f32(cell.x % 977) + .37 * f32(cell.y), f32(index) * .731 + f32(cell.x / 977) * 3.1);
  let place = random2(seed);
  let looks = random2(seed + 7.7);
  let width = mix(v.inner.w, v.next.w, place.x);
  let beside = f32(cell.y) + place.y;
  if (beside > width) { return HIDDEN; }
  let outward = mix(v.outward.xy, v.outward.zw, place.x);
  var p = mix(v.inner.xyz, v.next.xyz, place.x);
  p += vec3f(outward.x, 0, outward.y) * beside;

  // Fewer and broader from further away, through a long lens from nearer. The last of them shrink to nothing.
  let away = distance(p, f.eye) * NEARER / length(vec3f(f.clip[0].y, f.clip[1].y, f.clip[2].y));
  let wanted = f32(BLADES) * min(DENSEST, pow(9 / away, 1.35)) * field.colour.a;
  let present = saturate((wanted - f32(index)) / (.15 * wanted)) * (1 - smoothstep(.6 * REACH, REACH, away));
  if (present == 0) { return HIDDEN; }
  let along = v.lap.x + place.x * v.lap.y;
  let worn = wornAt(beside, along, p.xz, mix(v.lap.z, v.lap.w, place.x));
  if (worn > .35 + .5 * looks.x) { return HIDDEN; }
  // Mown short, except along the wall, where the mower does not reach, and ragged at the edge of the tarmac.
  let wall = 1 - smoothstep(.12, .7, width - beside + .3 * (noise(vec2f(along * .9, 3)) - .5));
  let tuft = noise(p.xz * 1.9);
  let tall = (.026 + .026 * looks.y + .03 * tuft * tuft + wall * (.05 + .24 * looks.y * noise(vec2f(along * 1.7, 9)))) * present;
  let half = (.0019 + .0018 * looks.x) * max(1, pow(away / 2.6, .9)) / max(.45, sqrt(field.colour.a));

  let angle = 6.283 * looks.x;
  let side = vec3f(cos(angle), 0, sin(angle));
  let facing = vec3f(-side.z, 0, side.x);
  let gust = sin(f.time * 1.7 + p.x * .21 + p.z * .17) + .6 * sin(f.time * 3.1 + p.x * .9);
  let bend = facing * (.35 + .5 * looks.y) * tall + vec3f(.008, 0, .005) * gust * (tall / .08);
  let corner = id % 3;
  if (corner == 2) { p += vec3f(0, tall, 0) + bend; } else { p += side * (f32(corner) * 2 - 1) * half - vec3f(0, .01, 0); }
  // Lit mostly as the meadow it is part of.
  let n = normalize(vec3f(0, 1, 0) + facing * .3 + side * .5 * (looks.y - .5));
  // Here and there a dead one, the more the drier the place.
  let way = normalize(v.next.xz - v.inner.xz);
  let sort = sward(beside, along, p.xz, way, normalize(f.eye - p), wall, .01);
  let dead = step(.9 - .5 * saturate((sort.r / sort.g - 1) * 1.6), looks.x);
  let tint = mix(vec3f(.92, 1.02, .84), vec3f(1.75, 1.35, 1.3), dead * .6) * (.72 + .56 * looks.y);
  return Blade(projectWorld(p), p, n, tint * sort, f32(corner == 2));
}
@fragment fn blade(in: Blade) -> @location(0) vec4f {
  var s: Surface;
  s.p = in.p;
  s.v = normalize(f.eye - in.p);
  s.n = normalize(in.n);
  // Light passes through a blade: against the sun the verge glows.
  let against = pow(saturate(-dot(s.v, f.sun)), 3);
  s.base = field.colour.rgb * in.tint * mix(.5, 1.6, in.up) * (1 + .9 * against * in.up);
  s.rough = mix(.8, .6, f.wet);
  s.dielectric = .03;
  s.base = mix(s.base, drenched(s.base) * vec3f(.95, 1.02, .9), f.wet);
  return lit(s);
}
