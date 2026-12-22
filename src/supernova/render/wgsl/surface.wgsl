// The solid finishes of mesh.ts: tarmac, land, buildings, cars. Nothing here may discard.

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
  s.dielectric = select(.04, .078, in.kind == PAINT);
  s.pixel = in.clip.xy;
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
fn concrete(s: ptr<function, Surface>, k: Slopes) {
  let grain = textureSampleGrad(surfaceDetail, tileSampler, k.wall / 4.5, k.wallDx / 4.5, k.wallDy / 4.5).b;
  (*s).base *= clamp(1 + (grain - .51) * 5, .43, 1.43);
}
fn barrier(s: ptr<function, Surface>, k: Slopes) {
  concrete(s, k);
  let joint = abs(fract(k.wall.x / 3.2) - .5);
  (*s).base *= mix(.39, 1., smoothstep(.002, .009, joint));
}
fn facade(s: ptr<function, Surface>, k: Slopes, tile: vec2f) {
  // One seed per pane: taken before the concrete varies the colour from pixel to pixel.
  let wall = (*s).base;
  let variation = hash(floor(tile) + floor(wall.rb * 15));
  let office = step(wall.r, wall.b);
  concrete(s, k);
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

// What tarmac, kerbs, grass and open land have in common: patches and grain.
struct Ground { coarse: f32, micro: f32, footprint: f32 }
fn ground(s: ptr<function, Surface>, k: Slopes) -> Ground {
  let uv = (*s).p.xz;
  let g = Ground(noise(uv * .81), noise(uv * 76.0), max(length(k.dx), length(k.dz)));
  let grain = (g.micro - .5) * (1 - smoothstep(.003, .013, g.footprint));
  (*s).base *= .89 + .22 * g.coarse + .6 * grain;
  return g;
}
fn grass(s: ptr<function, Surface>, k: Slopes) {
  let uv = (*s).p.xz;
  let turf = textureSampleGrad(surfaceDetail, tileSampler, uv / 3.4, k.dx / 3.4, k.dz / 3.4).b;
  let stripe = .91 + .09 * sin(dot(uv, vec2f(.74, .42)));
  let dryness = noise(uv * .14);
  let base = mix((*s).base * vec3f(1.09, .81, .94), vec3f(.21, .147, .059), .27 * dryness);
  (*s).base = base * (stripe * (.84 + .26 * dryness) * clamp(.96 + (turf - .51) * 6., .41, 1.57));
}
// Returns how much rubber the racing line has laid down.
fn asphalt(s: ptr<function, Surface>, k: Slopes, g: Ground, road: vec2f) -> f32 {
  let uv = (*s).p.xz;
  let aggregate = textureSampleGrad(tarmac, tileSampler, uv / 18, k.dx / 18, k.dz / 18).rgb;
  let wear = textureSampleGrad(tarmac, tileSampler, uv.yx / 53, k.dx.yx / 53, k.dz.yx / 53).g;
  (*s).base *= clamp(aggregate.g * 4.6 + wear * 2.4, .28, 1.62);
  let bumps = textureSampleGrad(surfaceDetail, tileSampler, uv / 18, k.dx / 18, k.dz / 18).rg - vec2f(.534);
  (*s).n = normalize((*s).n + vec3f(bumps.x, 0, -bumps.y) * (1.7 - f.wet));
  (*s).rough = clamp(.58 + aggregate.g, .56, .93);
  (*s).metal = 0;
  if (road.y < 1) { return 0.; }
  // Offsets follow the local racing line through each bend, not a world-axis stripe.
  let lateral = road.x;
  let along = road.y;
  let lane = abs(lateral + (noise(vec2f(along * .035, 2.)) - .5) * .47);
  let rub = 1 - smoothstep(.03, .66, abs(lane - .78));
  let streaks = noise(vec2f(lateral * 13., along * .11));
  let resolve = 1 - smoothstep(.024, .15, max(abs(k.du.x), abs(k.dv.x)));
  let racing = (1 - smoothstep(.72, 2.52, lane)) * (.29 + .16 * g.coarse) + rub * (.24 + .3 * (streaks - .5) * resolve);
  // Loose stones off the line. They fade before they are as small as a pixel, or they join into dashes.
  let specks = smoothstep(.5, .95, g.micro) * smoothstep(1.65, 3.6, lane) * (1 - smoothstep(.003, .011, g.footprint));
  (*s).base *= 1 - racing * .46 - specks * .3;
  (*s).rough -= racing * .19;
  return racing;
}
fn soak(s: ptr<function, Surface>, g: Ground, waterMM: f32, racing: f32) {
  let uv = (*s).p.xz;
  let pool = smoothstep(.31, .72, noise(uv * .32) * .74 + .26 * g.coarse);
  let wet = f.wet * saturate(waterMM * .62 + .12) * (.67 + .33 * pool) * (1 - .34 * racing);
  let streak = noise(uv * vec2f(18, 3));
  let ripple = vec2f(streak - .5, noise(uv * 11.0) - .5) * (1 - smoothstep(.018, .08, g.footprint));
  (*s).n = normalize((*s).n + vec3f(ripple.x, 0, ripple.y) * .04);
  (*s).base *= 1 - wet * .51;
  (*s).rough = mix((*s).rough, .145 + .10 * g.coarse, wet);
  (*s).wet = wet;
  (*s).ripple = ripple;
}
fn tyre(s: ptr<function, Surface>, local: vec3f) {
  let shoulder = smoothstep(.308, .355, length(local.yz));
  let wear = noise(vec2f(local.x * 185., 0.)) - .5;
  let band = smoothstep(.32, .341, length(local.yz));
  (*s).base *= .78 + shoulder * (.43 + wear * .54) + .16 * band;
  (*s).rough = mix(.69, .63 + .15 * wear - .29 * f.wet, shoulder);
}
fn solid(in: Fragment) -> vec4f {
  var s = surfaceOf(in);
  let k = slopes(in, s.n);
  let kind = in.kind;
  switch (kind) {
    case ASPHALT: {
      let g = ground(&s, k);
      soak(&s, g, in.material.w, asphalt(&s, k, g, in.material.xy));
    }
    case KERB: { let g = ground(&s, k); soak(&s, g, in.material.w, 0); }
    case GRASS: { _ = ground(&s, k); grass(&s, k); }
    case TERRAIN: { land(&s); _ = ground(&s, k); }
    case BARRIER: { barrier(&s, k); }
    case FACADE: { facade(&s, k, in.material.xy); }
    case RUBBER: { tyre(&s, in.local); }
    default: {}
  }
  s.coat = kind == PAINT || kind == GLASS || (kind >= FLAP && kind <= REAR_WING);
  s.probed = in.vehicle > 0u && (s.coat || s.metal > .2 || kind == RUBBER);
  // Added last: a branch right before the lighting makes the compiled shader much slower (scene pass 4.1 against 2.5 ms).
  let light = lit(s);
  let glow = emission(in);
  let seen = dot(light.rgb, LUMA);
  return vec4f(light.rgb + glow, light.a * seen / max(seen + dot(glow, LUMA), .0001));
}
@fragment fn opaque(in: Fragment) -> @location(0) vec4f { return solid(in); }
