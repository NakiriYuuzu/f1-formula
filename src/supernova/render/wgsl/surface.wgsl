// The solid finishes of mesh.ts that no other file has: land, buildings, barriers. Nothing here may discard.

// Screen-space slopes of the coordinates the textures use. Taken before any branch, where derivatives are defined.
struct Slopes { dx: vec2f, dz: vec2f, du: vec2f, dv: vec2f, wall: vec2f, wallDx: vec2f, wallDy: vec2f }
fn slopes(in: Fragment, n: vec3f) -> Slopes {
  let wall = vec2f(dot(in.p.xz, vec2f(n.z, -n.x)), in.p.y);
  return Slopes(dpdx(in.p.xz), dpdy(in.p.xz), dpdx(in.material.xy), dpdy(in.material.xy), wall, dpdx(wall), dpdy(wall));
}
fn surfaceOf(in: Fragment) -> Surface {
  let view = f.eye - in.p;
  let v = view / max(length(view), .0001);
  var n = normalize(in.normal + vec3f(0, 1e-7, 0));
  // Turn over what is seen from behind. A normal that only just leans away belongs to the rim of something round.
  let facing = dot(n, v);
  if (facing < -.3) { n = -n; } else if (facing < 0) { n = normalize(n - v * facing); }
  var s: Surface;
  s.p = in.p;
  s.v = v;
  s.n = n;
  s.face = n;
  s.base = in.color;
  s.rough = clamp(in.material.x, .09, .97);
  s.metal = in.material.y;
  s.dielectric = .04;
  return s;
}

fn land(s: ptr<function, Surface>) {
  if (f.earth.z <= 0) { return; }
  let offset = ((*s).p.xz * f.earth.w - f.earth.xy) * f.earth.z;
  let photo = textureSampleLevel(satellite, linearSampler, offset + .5, 0).rgb;
  let fade = 1 - smoothstep(.45, .5, max(abs(offset.x), abs(offset.y)));
  let mask = textureSampleLevel(streets, linearSampler, offset + .5, 0).r;
  let road = 1 - smoothstep(.12, .28, abs(mask - .5));
  let water = smoothstep(.65, .93, mask) * fade;
  var base = mix((*s).base, photo * 1.23, fade * .91);
  base = mix(base, vec3f(.102, .105, .112), road * fade);
  base = mix(base, vec3f(.013, .082, .091), water);
  let waves = noise((*s).p.xz * vec2f(.28, .76) + f.time * .18);
  (*s).n = normalize(mix((*s).n, vec3f((waves - .5) * .14, 1, (waves - .5) * .09), water));
  (*s).rough = mix((*s).rough, .19, water);
  (*s).base = base;
  (*s).water = water;
}
fn concrete(s: ptr<function, Surface>, k: Slopes, contrast: f32) {
  let grain = textureSampleGrad(surfaceDetail, tileSampler, k.wall / 4.5, k.wallDx / 4.5, k.wallDy / 4.5).b;
  (*s).base *= clamp(1 + (grain - .51) * contrast, .43, 1.43);
}
fn facade(s: ptr<function, Surface>, k: Slopes, tile: vec2f) {
  // One seed per pane: taken before the concrete varies the colour from pixel to pixel.
  let wall = (*s).base;
  let variation = hash(floor(tile) + floor(wall.rb * 15));
  let office = step(wall.r, wall.b);
  concrete(s, k, 5);
  let base = (*s).base;
  let edge = abs(fract(tile) - .5);
  let span = mix(vec2f(.315, .325), vec2f(.47, .405), office);
  let lod = smoothstep(.09, .42, max(length(k.du), length(k.dv)));
  let pane = 1 - smoothstep(-.014, .014, max(edge.x - span.x, edge.y - span.y));
  let glass = mix(pane, mix(.41, .75, office), lod);
  let frame = (1 - smoothstep(.008, .022, edge.x)) * (1 - lod);
  let blind = step(fract(tile.y), variation * .7) * step(.64, variation) * (1 - office);
  let reflected = sky(reflect(-(*s).v, (*s).n), .1) * (.08 + .13 * variation);
  let interior = mix(vec3f(.016, .027, .035) + reflected, vec3f(.28, .245, .21), blind * .68);
  let overhang = mix(.6 + .4 * smoothstep(0, .18, fract(tile.y)), 1., lod);
  (*s).base = mix(base, mix(interior, vec3f(.022), frame), glass) * overhang;
  (*s).rough = mix(.79, .26, glass);
  (*s).metal = 0;
  (*s).glow = vec3f(1.0, .72, .39) * f.night * glass * step(.76, variation) * .82 * (1 - frame);
}

// What grass and open land have in common: patches and grain.
fn ground(s: ptr<function, Surface>, k: Slopes) {
  let uv = (*s).p.xz;
  let grain = (noise(uv * 76.0) - .5) * (1 - smoothstep(.003, .013, max(length(k.dx), length(k.dz))));
  (*s).base *= .89 + .22 * noise(uv * .81) + .6 * grain;
}
fn grass(s: ptr<function, Surface>, k: Slopes) {
  let uv = (*s).p.xz;
  let turf = textureSampleGrad(surfaceDetail, tileSampler, uv / 3.4, k.dx / 3.4, k.dz / 3.4).b;
  let stripe = .91 + .09 * sin(dot(uv, vec2f(.74, .42)));
  let dryness = noise(uv * .14);
  let base = mix((*s).base * vec3f(1.09, .81, .94), vec3f(.21, .147, .059), .27 * dryness);
  (*s).base = base * (stripe * (.84 + .26 * dryness) * clamp(.96 + (turf - .51) * 6., .41, 1.57));
}
fn solid(in: Fragment) -> vec4f {
  var s = surfaceOf(in);
  let k = slopes(in, s.n);
  switch (in.kind) {
    case GRASS: { ground(&s, k); grass(&s, k); }
    case TERRAIN: { land(&s); ground(&s, k); }
    case BARRIER: { barrier(&s, k, placeOn(in, k)); }
    case GUARD_RAIL: { guardRail(&s, placeOn(in, k)); }
    case TYRE_WALL: { tyreWall(&s, placeOn(in, k), in.color); }
    case FACADE: { facade(&s, k, in.material.xy); }
    default: {}
  }
  // Added last: a branch right before the lighting makes the compiled shader much slower (scene pass 4.1 against 2.5 ms).
  let light = lit(s);
  let glow = emission(in);
  let seen = dot(light.rgb, LUMA);
  return vec4f(light.rgb + glow, light.a * seen / max(seen + dot(glow, LUMA), .0001));
}
@fragment fn opaque(in: Fragment) -> @location(0) vec4f { return solid(in); }
