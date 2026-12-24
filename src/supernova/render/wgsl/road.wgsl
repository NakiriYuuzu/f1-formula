// The lap itself: asphalt, kerbs, painted lines, gravel, and the water on them.

// What is wider than a hand, read once for every kind of ground. `mottled`: brightness of old asphalt over its mean; `clouds`:
// 0 to 1 without a grid; `stains`: as `mottled`, but as strong as where nobody sweeps. `footprint`: metres to the next pixel.
struct Ground { mottled: f32, stains: f32, clouds: f32, footprint: f32 }
fn wide(at: vec2f, dx: vec2f, dz: vec2f) -> vec4f { return textureSampleGrad(gritty, tileSampler, at, WIDE, dx, dz); }
fn broadly(uv: vec2f, k: Slopes) -> Ground {
  // The picture from the air is 15 m wide. A second look, three times as large and turned, hides that it repeats.
  let turn = mat2x2f(.0174, -.0121, .0121, .0174);
  let near = wide(uv.yx / 15, k.dx.yx / 15, k.dz.yx / 15);
  let far = wide(turn * uv, turn * k.dx, turn * k.dz);
  let mottled = mix(1, near.b * 2.5, .55) * mix(1, far.b * 2.5, .35);
  return Ground(mottled, mix(1, near.b * 2.5, .8) * mix(1, far.b * 2.5, .5), saturate(.5 + (near.a - .5) * .7 + (far.a - .5) * .9), max(length(k.dx), length(k.dz)));
}
fn seam(distance: f32, half: f32, footprint: f32) -> f32 {
  let wide = max(half, footprint * .6);
  return (1 - smoothstep(wide * .5, wide, abs(distance))) * half / wide;
}

// What the water needs to know of the ground: height of the stones, how low the place lies, how well the tyres clear it.
struct Bed { height: f32, low: f32, dry: f32 }

// `lap`: metres from the racing line and along the lap + 1. `road`: metres from the middle, half the width.
fn asphalt(s: ptr<function, Surface>, k: Slopes, g: Ground, lap: vec2f, road: vec2f) -> Bed {
  let uv = (*s).p.xz;
  if (lap.y < 1) {
    // Beside the lap: laid in one go, seldom driven on, never swept.
    let tone = dot((*s).base, LUMA) * 1.05 * g.stains;
    let grain = strewn(SCAN_WORN, uv, k.dx, k.dz);
    paved(s, grain, tone, saturate(.3 + 1.3 * (g.clouds - .5)));
    (*s).base = mix((*s).base, roadMap.dust * grain.shade, .16 * smoothstep(.45, .8, g.clouds));
    return Bed(grain.height, .36 + .5 * (g.clouds - .5), 0);
  }
  let along = lap.y - 1;
  // The lap unrolled, see lapMap.ts.
  let across = clamp(road.x / road.y * .5 + .5, .004, .996);
  let scale = vec2f(.5 / road.y, roadMap.lap);
  let there = textureSampleGrad(unrolled, tileSampler, vec2f(across, along * roadMap.lap), k.du * scale, k.dv * scale);
  let lane = wide(lap / LANE, k.du / LANE, k.dv / LANE);
  let off = abs(lap.x);

  // Laid by pavers side by side, so two joints along the lap: open here, closed by the tyres there. And mended in places.
  let joint = abs(road.x + (g.clouds - .5) * .12) - road.y / 3;
  let gapes = smoothstep(-.2, .9, sin(along * .071 + sin(along * .023) * 2.6 + road.x));
  let strip = select(-.025, .03, joint > 0) * smoothstep(0, .3, abs(joint));
  let inside = (there.a - .5) * 3;
  let sealed = seam(joint, .012, g.footprint) * .4 * gapes;

  let old = strewn(SCAN_WORN, uv, k.dx, k.dz);
  let tone = roadMap.tar * g.mottled * (1 + strip + (lane.g - .5) * .2);
  var grain = old;
  // How well the gaps are filled changes from place to place, and tyres press them shut.
  let filled = saturate(.35 + 2 * (g.clouds - .5) + .6 * (lane.g - .5) + .5 * there.r);
  paved(s, old, tone, filled);
  // Fresh bitumen still covers the stones: their tips come through first.
  let fresh = smoothstep(-.25, .25, inside + old.height * .35 + (g.clouds - .5) * .5);
  if (fresh > .01) {
    let young = strewn(SCAN_LAID, uv, k.dx, k.dz);
    let base = vec3f(roadMap.tar * .7) * young.shade * g.mottled;
    (*s).base = mix((*s).base, base, fresh * .8);
    grain.height = mix(old.height, young.height, fresh);
  }
  // Tyres lay down rubber on the tips of the stones, car by car, most of it where they brake and turn.
  // Rain washes it off again: the line that dries is a pale one.
  let laid = (1 - exp(-lane.r * (.35 + 1.3 * there.r) - .25 * there.r * mix(.5, 1.5, lane.g))) * (1 - .7 * smoothstep(0, .4, f.wet));
  let cover = saturate(laid + grain.height * 1.6 * laid * (1 - laid));
  (*s).base = mix((*s).base, vec3f(.0205, .0205, .0215), cover * .86) * (1 - sealed);
  (*s).n = normalize(mix((*s).n, (*s).face, laid * .5));
  (*s).rough = mix((*s).rough, .55, cover * .8);
  // Off the line dust settles between the stones, and near the eye lie the crumbs of rubber that the tyres throw there.
  let dusty = there.g * (.55 + .9 * g.clouds);
  (*s).base = mix((*s).base, roadMap.dust * (.55 + .45 * grain.shade), saturate(dusty * (.12 - .3 * grain.height)));
  if (FINE && g.footprint < .012 && dusty > .3) {
    let crumb = strewn(SCAN_GRAVEL, uv * 1.35, k.dx * 1.35, k.dz * 1.35);
    let lies = smoothstep(.3, .38, crumb.height - .3 * (1 - smoothstep(.3, .9, dusty + (g.clouds - .5) * .8))) * (1 - smoothstep(.005, .012, g.footprint));
    (*s).base = mix((*s).base, vec3f(.019) * (.5 + .5 * crumb.shade), lies);
    (*s).n = normalize((*s).n + vec3f(crumb.lean.x, 0, crumb.lean.y) * .5 * lies);
  }
  // The line that dries first, as wide as the cars wander.
  let used = off + (lane.g - .5) * .9 + (g.clouds - .5) * .5;
  let dry = max(.9 * (1 - smoothstep(1, 3.4, used)), 1 - smoothstep(.14, .6, abs(used - .82)));
  return Bed(grain.height, there.b + (g.clouds - .5) * .62 + (lane.g - .5) * .05, dry);
}

// Paint on asphalt: it bridges the fine gaps, the deep ones stay open. Where tyres cross it wears off the tips and turns grey.
fn coated(s: ptr<function, Surface>, k: Slopes, g: Ground, at: vec2f) -> Bed {
  let uv = (*s).p.xz;
  let paint = (*s).base;
  let grain = strewn(SCAN_WORN, uv, k.dx, k.dz);
  let lap = select(vec2f(3, uv.y), at, at.y >= 1);
  let lane = wide(lap / LANE, k.du / LANE, k.dv / LANE);
  let crossed = select(.12, 1 - smoothstep(.8, 3.2, abs(at.x)), at.y >= 1);
  paved(s, grain, roadMap.tar, .4);
  let stone = (*s).base;
  let open = (1 - smoothstep(-.42, -.2, grain.height)) * .75;
  let worn = smoothstep(.38, .75, grain.height * .7 + .16 + .5 * crossed * (.35 + 1.3 * lane.r) + (g.clouds - .5) * .5);
  let dirt = (.95 - .2 * g.clouds) * mix(1, clamp(g.stains, .5, 1.15), .55) * (.82 + .18 * min(grain.shade, 1.4));
  let rubber = saturate(crossed * (.12 + 1.1 * lane.r) * (.7 + 1.2 * grain.height));
  (*s).base = mix(mix(paint * dirt, vec3f(.028), rubber * .8), stone, max(open, worn * .85));
  (*s).n = normalize(mix((*s).n, (*s).face, .35 * (1 - worn)));
  (*s).rough = mix(blurred(.52, grain.blurred), (*s).rough, max(worn, rubber));
  return Bed(grain.height * .5, .38 + .4 * (g.clouds - .5), crossed * .5);
}

// `at`: metres from the tarmac, metres along the lap + 1. `way`: direction of the lap. `broad`: width of the kerb, `scheme`: its colours.
fn kerb(s: ptr<function, Surface>, k: Slopes, g: Ground, at: vec2f, way: vec3f, broad: f32, scheme: f32) -> Bed {
  let fp = g.footprint;
  let along = at.y - 1;
  let uv = (*s).p.xz;
  let grain = strewn(SCAN_CONCRETE, uv, k.dx, k.dz);
  if (at.y < 1) {
    (*s).base *= (.85 + .3 * g.clouds) * grain.shade;
    (*s).rough = .7;
    return Bed(grain.height, .3, 0);
  }
  // Sand in the paint: rubber, dirt and wear keep to its tips or its gaps.
  let grit = strewn(SCAN_WORN, uv * 1.6, k.dx * 1.6, k.dz * 1.6);
  // Cast in blocks of 1.2 m, red and white in turn, with a joint between two of them.
  let block = along / 1.2;
  let edge = (abs(fract(block) - .5) - .5) * 1.2;
  let blur = min(max(length(vec2f(k.du.y, k.dv.y)), .004), .6);
  let other = select(1., 0., (i32(floor(block)) & 1) == 0);
  let red = mix(other, 1 - other, .5 * smoothstep(-blur, 0, edge));
  // KERB_PAINT in circuit/world.ts: white and red, yellow and red, white and green.
  let paint = mix(mix(vec3f(.71, .7, .67), vec3f(.72, .43, .02), f32(scheme == 1)), mix(vec3f(.47, .026, .03), vec3f(.012, .2, .07), f32(scheme == 2)), red);
  // Ribs across the kerb, 25 mm high on the outer half: a slow rise and a steep fall each 0.3 m.
  let rib = fract(along / .3);
  let shape = smoothstep(.16, .4, at.x / max(broad, .2)) * (1 - smoothstep(.02, .11, fp));
  (*s).n = normalize((*s).n + way * (mix(-.12, .6, smoothstep(.8, .9, rib)) * shape) + vec3f(grain.lean.x, 0, grain.lean.y) * 1.4 + vec3f(grit.lean.x, 0, grit.lean.y) * .45);

  // Cars ride the inner half and leave it at a slant: their tyres rub paint off and leave black lines.
  let slant = mat2x2f(3 / LANE.x, 0, .45 / LANE.x, 1. / 9);
  let lane = wide(slant * vec2f(at.x, along), slant * k.du, slant * k.dv);
  let ridden = 1 - smoothstep(.2, .95, at.x / max(broad, .2) + (g.clouds - .5) * .5);
  let marked = ridden * saturate((lane.r - .15) * 1.7);
  let grime = saturate((.25 + .75 * (1 - smoothstep(0, .45, at.x))) * smoothstep(.15, .65, g.clouds) * (.7 - 1.3 * grit.height));
  let bare = smoothstep(.55, .95, .1 + marked * .75 + grit.height * 1.1 + (g.clouds - .5) * .5) * .8;
  let black = saturate(marked * (.8 + 1.5 * grit.height));
  // Sand and soil dry on it in patches, most of them at the outer edge.
  let soil = smoothstep(.58, .85, g.clouds + .22 * at.x / max(broad, .2)) * .5;
  let concrete = vec3f(.3, .29, .27) * grain.shade;
  let sandy = mix(1, grit.shade * mix(.6, 1.04, smoothstep(-.45, .04, grit.height)), .4);
  (*s).base = mix(paint * (.92 + .1 * g.clouds) * mix(1, grain.shade, .8) * sandy, concrete, bare);
  (*s).base = mix(mix((*s).base, (*s).base * vec3f(.52, .45, .36), grime), vec3f(.026), black * .85);
  (*s).base = mix((*s).base, roadMap.dust * .75, soil * saturate(.6 - 1.2 * grit.height));
  (*s).base *= 1 - .22 * shape * smoothstep(.72, 1, rib) - .55 * seam(edge, .008, fp);
  // Grass and soil creep over the outer edge.
  (*s).base = mix((*s).base, vec3f(.07, .06, .035), (1 - smoothstep(0, .12, broad - at.x + (g.clouds - .5) * .16)) * .7);
  (*s).rough = mix(.42, .75, max(max(bare, black * .6), soil));
  return Bed(grain.height * .5, .25 + .3 * (g.clouds - .5), .4 * ridden);
}

// A trap of loose round stones. `at`: metres from the tarmac or its kerb, metres along the lap. `way`: direction of the lap.
fn gravel(s: ptr<function, Surface>, k: Slopes, g: Ground, at: vec2f, way: vec3f) -> Bed {
  let uv = (*s).p.xz;
  let grain = strewn(SCAN_GRAVEL, uv, k.dx, k.dz);
  (*s).base *= grain.shade * (.8 + .4 * g.clouds) * mix(1, g.mottled, .5);
  (*s).n = normalize((*s).n + vec3f(grain.lean.x, 0, grain.lean.y) * .55);
  (*s).rough = blurred(.8, grain.blurred * .3);
  // Raked along the lap: furrows 28 cm apart and 4 cm deep, a rake 2.5 m wide at a time, each pass a little deeper or paler than the next.
  let wander = .5 * (noise(vec2f(at.y * .11, at.x * .2)) - .5);
  let across = at.x + wander;
  let rake = floor(across / 2.5);
  let depth = .55 + .45 * hash(vec2f(rake, 3));
  let phase = across * 22.4 + 2.5 * hash(vec2f(rake, 5));
  let fine = 1 - smoothstep(.05, .16, max(abs(k.du.x), abs(k.dv.x)));
  // Cars that ran wide have ploughed through it: two ruts with a rim of stones, at a slant, where the marshals have not been yet.
  let slant = vec2f(at.x - .16 * at.y, at.y);
  let to = mat2x2f(1, 0, -.16, 1);
  let run = wide(slant / LANE, to * k.du / LANE, to * k.dv / LANE).r * smoothstep(.5, .66, noise(vec2f(at.y * .017, 7)) + .1 * noise(at * .4));
  let rut = smoothstep(.35, .7, run);
  let rim = smoothstep(.12, .3, run) * (1 - rut);
  let raked = depth * fine * (1 - max(rut, .7 * rim));
  let outward = vec3f(-way.z, 0, way.x);
  (*s).n = normalize((*s).n + outward * (cos(phase) * .42 * raked));
  (*s).base *= (1 + .14 * sin(phase) * raked) * (.95 + .1 * hash(vec2f(rake, 9))) * mix(1, .72, rut) * mix(1, 1.12, rim);
  return Bed(grain.height - .5 * rut, .5 * rut, 0);
}

// Water on the ground: it soaks the pores, then stands between the stones, then over them.
// `roof`: the share of the rain that circuit/shelter.ts found kept off, there is only what the cars carry in.
fn soak(s: ptr<function, Surface>, g: Ground, bed: Bed, roof: f32) -> Film {
  let level = (*s).face;
  if (f.wet <= .01) { return Film(0, .02, .2, level); }
  let open = 1 - roof;
  let wet = f.wet * mix(.42, 1, open);
  let rain = f.rain * open;
  // While it rains the tyres press out less than falls, and carry it in under a roof. After it their line is the first to dry.
  let clears = bed.dry * mix(.8, .22, smoothstep(.05, .4, f.rain));
  let depth = .9 * pow(wet, .7) + (bed.low - .32) * 1.5 * smoothstep(0, .4, wet) - clears;
  let damp = smoothstep(-.02, .28, depth + bed.height * -.12);
  // The water line against the height of the stones, in the same measure. Where stones are too small to see, their mean.
  // Falling drops keep the film closed, on high places too: there only the tips stand out.
  let line = max((depth - .5 + .25 * rain) * 1.6, mix(-1, .4, smoothstep(.1, .6, rain)));
  let soft = .07 + min(.5, g.footprint * 22);
  let film = smoothstep(-soft, soft, line - bed.height * (1 - min(1, soft)));
  let pool = smoothstep(.74, .94, depth);
  (*s).base = mix((*s).base, drenched((*s).base), damp);
  // Under water a stone has nearly no mirror of its own: .0035 instead of .04.
  (*s).dielectric = mix((*s).dielectric, mix(.012, .0035, film), damp);
  (*s).n = normalize(mix((*s).n, level, pool));
  var slope = rings((*s).p.xz, g.footprint) * open * (.05 + .13 * pool);
  if (pool > 0 && g.footprint < .1) {
    let uv = (*s).p.xz;
    // So shallow a pool holds longer waves down.
    let wind = vec2f(noise(uv * vec2f(5, 3) + f.time * vec2f(1.1, .7)), noise(uv * vec2f(3.4, 5.7) - f.time * vec2f(.8, 1.2))) - .5;
    slope += wind * .01 * pool * (1 - smoothstep(.02, .1, g.footprint));
  }
  // Between the stones the water climbs up to them. A pool is level. From afar their mean would tear the outlines of what is mirrored.
  let climbs = .42 * (1 - pool) * mix(1, .15, smoothstep(.003, .012, g.footprint));
  let n = normalize(mix(level, (*s).n, climbs) + vec3f(slope.x, 0, slope.y));
  // Rings too small to see still roughen the picture.
  let rough = filmRough(film, pool, rain * smoothstep(.003, .012, g.footprint));
  // Ground that is only damp has no surface that mirrors.
  return Film(max(film * mix(.9, 1, pool), damp * .08), .02, rough, n);
}

@fragment fn tarred(in: Fragment) -> Drawn {
  var s = surfaceOf(in);
  let k = slopes(in, s.n);
  let g = broadly(s.p.xz, k);
  let way = normalize((dpdy(in.p) * k.du.x - dpdx(in.p) * k.dv.x) * sign(k.du.x * k.dv.y - k.dv.x * k.du.y) + vec3f(1e-9, 0, 0));
  let at = in.material.xy;
  var bed: Bed;
  s.metal = 0;
  switch (in.kind) {
    case ASPHALT: { bed = asphalt(&s, k, g, at, in.color.xy); }
    case KERB: { bed = kerb(&s, k, g, at, way, in.color.x, in.color.y); }
    case GRAVEL_BED: { bed = gravel(&s, k, g, at, way); }
    default: { bed = coated(&s, k, g, at); }
  }
  // Seen flat the tips of the stones hide the dark between them.
  s.base *= 1 + .3 * pow(1 - saturate(dot(s.face, s.v)), 4);
  var film = soak(&s, g, bed, in.material.w);
  let share = filmMirror(film, s.v);
  if (share > .002) { film = specked(film, s.p, s.v, g.footprint); }
  let fall = falling(s, film);
  // Tyres polish the tips of the stones. Seen flat under a grey sky a dry road sends back a fifth of its light, twice what mirrored() gives.
  let flat = saturate(dot(s.n, s.v));
  let matt = sky(mirrorRay(s), s.rough) * (mirrored(vec3f(s.dielectric), s.rough, flat) + 2.3 * s.dielectric * exp2(-9.28 * flat));
  let water = waterOf(film, s.face, share);
  // The light in the water comes later (wetOver.wgsl), and no occlusion takes it away.
  let around = (fall.around + matt) * (1 - water.w);
  return Drawn(leaving(around + fall.light, around, vec3f(0)), water);
}
// The land is drawn after the road, which hides a good part of it. Where it hides the road it hides the water too.
@fragment fn grounded(in: Fragment) -> Drawn { return Drawn(solid(in), LAND); }
