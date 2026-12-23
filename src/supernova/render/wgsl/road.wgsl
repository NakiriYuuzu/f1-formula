// The lap itself: asphalt, kerbs, painted lines, and the water on them.

// Rubber that a lap record has left on the line, and how far this place is from it.
struct Lane { band: f32, tracks: f32 }
struct Ground { coarse: f32, footprint: f32 }

fn seam(distance: f32, half: f32, footprint: f32) -> f32 {
  let wide = max(half, footprint * .6);
  return (1 - smoothstep(wide * .5, wide, abs(distance))) * half / wide;
}
fn grit(xz: vec2f, k: Slopes, metres: f32) -> vec4f { return textureSampleGrad(gritty, tileSampler, xz / metres, k.dx / metres, k.dz / metres); }

// Stones in bitumen, by the millimetre. Returns the height of the stones, 0..1.
fn stones(s: ptr<function, Surface>, k: Slopes, polished: f32) -> f32 {
  let uv = (*s).p.xz;
  let near = grit(uv, k, 1.31);
  var far = vec4f(.5);
  if (FINE) { far = grit(vec2f(uv.y - uv.x * .3, uv.x + uv.y * .3), k, 4.7); }
  let lean = (near.xy - .5) * 1.2 + (far.xy - .5) * .7;
  (*s).n = normalize((*s).n + vec3f(lean.x, 0, lean.y) * (1 - .6 * polished));
  (*s).base *= clamp((near.z * 2) * (.62 + .76 * far.z), .3, 2.2);
  return near.w;
}

// `lap`: metres from the racing line and along the lap + 1. `road`: metres from the middle, half the width, share of braking here.
fn asphalt(s: ptr<function, Surface>, k: Slopes, g: Ground, lap: vec2f, road: vec3f) -> Lane {
  let uv = (*s).p.xz;
  let photo = textureSampleGrad(tarmac, tileSampler, uv.yx / 41, k.dx.yx / 41, k.dz.yx / 41).g;
  var tone = (.8 + photo * 1.9) * (.9 + .2 * g.coarse) * (.92 + .16 * noise(uv * .031));
  var lane = Lane(0, 0);
  (*s).rough = .86;
  (*s).metal = 0;
  if (lap.y < 1) {
    // Beside the lap: laid in one go, seldom driven on.
    (*s).base = mix(vec3f(dot((*s).base, LUMA)), (*s).base, .35);
    (*s).base *= tone;
    _ = stones(s, k, 0);
    return lane;
  }
  let along = lap.y - 1;
  let fp = g.footprint;
  // Laid by pavers side by side, in stretches of a night's work.
  let stretch = along / 87;
  let nights = floor(stretch);
  let wander = (noise(vec2f(along * .021, 7.)) - .5) * .5;
  // Three strips, so two joints along the lap.
  let row = (road.x + wander * .3) / max(road.y, 1) * 1.5 + 1.5;
  tone *= .93 + .14 * hash(vec2f(nights, 3.)) + (hash(vec2f(floor(row), nights)) - .5) * .07;
  let joint = (row - clamp(round(row), 1, 2)) * road.y / 1.5;
  var dark = (seam(joint, .02, fp) * .5 + seam((stretch - round(stretch)) * 87, .03, fp) * .55) * smoothstep(.15, .7, noise(vec2f(along * .37, road.x * .5)));
  // Mended places: cut out square, newer and darker, with a sealed edge.
  let cell = floor(along / 31);
  let chance = hash(vec2f(cell, 11.));
  if (chance > .62) {
    let size = vec2f(.7 + 1.1 * hash(vec2f(cell, 5.)), 1.4 + 4.4 * hash(vec2f(cell, 8.)));
    let off = vec2f(road.x - (hash(vec2f(cell, 2.)) * 2 - 1) * (road.y - size.x - .5), along - (cell + .5) * 31 - (hash(vec2f(cell, 6.)) - .5) * 18);
    let edge = max(abs(off.x) - size.x, abs(off.y) - size.y);
    tone *= mix(1, .74 + .16 * hash(vec2f(cell, 9.)), smoothstep(fp, -fp, edge));
    dark = max(dark, seam(edge, .035, fp) * .6);
  }
  // Tyres lay down rubber where they run: two tracks and what the wide cars smear between them, most of it where they brake.
  let off = abs(lap.x + (noise(vec2f(along * .035, 2.)) - .5) * .47);
  let work = road.z;
  let streaks = mix(.5, noise(vec2f(lap.x * 17, along * .09)), 1 - smoothstep(.024, .12, max(abs(k.du.x), abs(k.dv.x))));
  let broad = noise(vec2f(lap.x * 2.6, along * .013 + 40));
  lane.band = 1 - smoothstep(1., 2.7, off);
  lane.tracks = 1 - smoothstep(.12, .62, abs(off - .8));
  let laid = saturate(lane.band * (.2 + .3 * work + .2 * broad) + lane.tracks * (.16 + .3 * work) * (.45 + 1.1 * streaks));
  let height = stones(s, k, laid);
  let cover = saturate(laid * (.8 + .5 * height));
  (*s).base = mix((*s).base * tone, vec3f(.021, .021, .0225), cover * .88) * (1 - dark);
  // Off the line nobody sweeps: dust, and near the eye the crumbs of rubber that tyres throw.
  let dusty = smoothstep(2.2, 4.4, off);
  let crumbs = smoothstep(.77, .93, noise(uv * 43)) * smoothstep(.45, .7, g.coarse) * dusty * (1 - smoothstep(.004, .016, fp));
  (*s).base = mix((*s).base * (1 + .1 * dusty), vec3f(.02), crumbs * .85);
  (*s).rough = mix(.87, .5, cover) - .1 * dark;
  (*s).dielectric = mix(.04, .05, cover);
  return lane;
}

// Paint on stones: worn through on their tips, greyed by tyres.
fn coated(s: ptr<function, Surface>, k: Slopes, g: Ground, worn: f32) {
  let uv = (*s).p.xz;
  let color = (*s).base;
  (*s).base = vec3f(.085);
  let height = stones(s, k, .55);
  let bare = smoothstep(.62, .3, height * .8 + .08 + (1.05 - worn * 1.2) * .5 - (g.coarse - .5) * .5 - (noise(uv * 5.3) - .5) * .35) * .8;
  let grey = .66 + .16 * noise(uv * 1.7);
  (*s).base = mix(color * grey, (*s).base, bare);
  (*s).rough = mix(.5, .85, bare);
  (*s).metal = 0;
}

// `at`: metres from the tarmac, metres along the lap + 1. `way`: direction of the lap. `wide`: width of the kerb.
fn kerb(s: ptr<function, Surface>, k: Slopes, g: Ground, at: vec2f, way: vec3f, wide: f32) {
  let fp = g.footprint;
  let along = at.y - 1;
  let uv = (*s).p.xz;
  if (at.y >= 1) {
    // Cast in blocks of 1.2 m, red and white in turn, with a joint between two of them.
    let block = along / 1.2;
    let edge = (abs(fract(block) - .5) - .5) * 1.2;
    let blur = min(max(length(vec2f(k.du.y, k.dv.y)), .004), .6);
    let other = select(1., 0., (i32(floor(block)) & 1) == 0);
    let red = mix(other, 1 - other, .5 * smoothstep(-blur, 0, edge));
    (*s).base = mix(vec3f(.7, .69, .65), vec3f(.52, .022, .03), red);
    // Ribs across the kerb, 25 mm high on the outer half: a slow rise and a steep fall each 0.3 m.
    let rib = fract(along / .3);
    let shape = smoothstep(.16, .4, at.x / max(wide, .2)) * (1 - smoothstep(.02, .11, fp));
    (*s).n = normalize((*s).n + way * (mix(-.12, .6, smoothstep(.8, .9, rib)) * shape));
    (*s).base *= 1 - .3 * shape * smoothstep(.72, 1, rib) - .5 * seam(edge, .01, fp);
  }
  let paint = (*s).base;
  let grain = grit(uv, k, .83);
  let concrete = vec3f(.3, .29, .27) * (.6 + .8 * grain.z);
  // Cars ride the inner half: the paint goes first there, and rubber comes instead.
  let ridden = 1 - smoothstep(.1, .75, at.x / max(wide, .2));
  // It chips at the edges of the blocks and wears thin in between.
  let chips = noise(uv * 3.1) * .34 + noise(uv * 13.) * .3 + noise(uv * 47.) * .16 * (1 - smoothstep(.006, .02, fp)) + grain.w * .2 + ridden * .1;
  let wear = smoothstep(.6, .67 + fp * 3, chips);
  (*s).base = mix(paint * (.74 + .16 * g.coarse + .2 * grain.z), concrete, wear * .8);
  let scuffs = noise(vec2f(at.x * 24, along * .33));
  let black = select(0., saturate((.25 + .75 * ridden) * smoothstep(.44, .85, scuffs) * (.35 + g.coarse)), at.y >= 1);
  (*s).base = mix((*s).base, vec3f(.03), black * .8);
  // Grass and soil creep over the outer edge.
  (*s).base = mix((*s).base, vec3f(.07, .06, .035), smoothstep(.12, 0., wide - at.x + (g.coarse - .5) * .1) * f32(at.y >= 1) * .7);
  (*s).n = normalize((*s).n + vec3f(grain.x - .5, 0, grain.y - .5) * .5);
  (*s).rough = mix(.46, .8, max(wear, black * .5));
  (*s).metal = 0;
}

// Rings of rain drops on standing water, as slopes.
fn rings(xz: vec2f, footprint: f32) -> vec2f {
  var sum = vec2f(0);
  if (f.rain <= .02 || footprint > .012) { return sum; }
  for (var i = 0; i < 2; i++) {
    let q = xz * (6.1 + 3.7 * f32(i)) + f32(i) * 5.3;
    let cell = floor(q);
    let clock = f.time * (1.3 + .4 * hash(cell + 3.1)) + hash(cell) * 7;
    let turn = floor(clock);
    let off = fract(q) - .25 - .5 * vec2f(hash(cell + turn * 1.7), hash(cell - turn * 2.3));
    let far = length(off);
    let age = fract(clock);
    let wave = sin(saturate(1 - abs(far - age * .5) * 11) * 3.1416);
    sum += off / max(far, .01) * wave * (1 - age);
  }
  return sum * f.rain * (1 - smoothstep(.004, .012, footprint));
}

// Water on the ground: it darkens the stones, then fills the gaps between them, then stands. `dry`: how well the tyres clear this place.
fn soak(s: ptr<function, Surface>, g: Ground, dry: f32, hollow: f32) -> Film {
  let level = (*s).face;
  if (f.wet <= .01) { return Film(0, .02, .2, level); }
  let uv = (*s).p.xz;
  let bowl = noise(uv * .23) * .62 + noise(uv * .71 + 9) * .38 + hollow;
  // While it rains the tyres press out less than falls. After it their line is the first to dry.
  let clears = dry * mix(.55, .16, smoothstep(.05, .4, f.rain));
  let depth = f.wet * 1.12 + (bowl - .5) * .7 * smoothstep(0., .4, f.wet) - clears;
  let damp = smoothstep(-.02, .3, depth);
  let film = smoothstep(.16, .62, depth);
  let pool = smoothstep(.93, 1.12, depth + .1 * f.rain);
  (*s).base *= mix(1, .42, damp);
  (*s).rough = mix((*s).rough, .55, damp * .6);
  (*s).n = normalize(mix((*s).n, level, pool));
  let wind = vec2f(noise(uv * vec2f(5, 3) + f.time * vec2f(1.1, .7)), noise(uv * vec2f(3.4, 5.7) - f.time * vec2f(.8, 1.2))) - .5;
  let slope = (wind * .034 * pool + rings(uv, g.footprint) * (.05 + .13 * pool)) * (1 - smoothstep(.02, .1, g.footprint));
  // Between the stones the water follows them. A pool is level.
  let n = normalize(mix(level, (*s).n, .3 * (1 - pool)) + vec3f(slope.x, 0, slope.y));
  // Rings too small to see still roughen the picture.
  let rough = mix(mix(.42, .29, film), .07, pool) + .13 * f.rain * smoothstep(.003, .012, g.footprint);
  return Film(film * mix(.62, 1, pool), .02, rough, n);
}

@fragment fn tarred(in: Fragment) -> @location(0) vec4f {
  var s = surfaceOf(in);
  let k = slopes(in, s.n);
  let g = Ground(noise(s.p.xz * .81), max(length(k.dx), length(k.dz)));
  let way = normalize((dpdy(in.p) * k.du.x - dpdx(in.p) * k.dv.x) * sign(k.du.x * k.dv.y - k.dv.x * k.du.y) + vec3f(1e-9, 0, 0));
  var dry = 0.;
  var hollow = 0.;
  let at = in.material.xy;
  switch (in.kind) {
    case ASPHALT: {
      if (at.y >= 1) { s.base = vec3f(.088, .089, .092); }
      let lane = asphalt(&s, k, g, at, in.color);
      dry = max(lane.band * .8, lane.tracks);
      // Water runs to the edges.
      if (at.y >= 1) { hollow = .16 * smoothstep(1.6, .2, in.color.y - abs(in.color.x)); }
    }
    case KERB: {
      kerb(&s, k, g, at, way, in.color.x);
      hollow = -.12;
    }
    default: {
      // Lines go where the racing line crosses them: there cars slide over them and leave rubber.
      let crossed = select(.35, 1 - smoothstep(1.2, 3.4, abs(at.x)), at.y >= 1);
      coated(&s, k, g, .2 + .42 * crossed);
      s.base = mix(s.base, vec3f(.03), crossed * .35 * noise(vec2f(at.y * .21, at.x * 9)));
      hollow = -.06;
    }
  }
  let film = soak(&s, g, dry, hollow);
  let fall = falling(s, film);
  let nv = saturate(dot(s.n, s.v));
  let matt = sky(reflect(-s.v, s.n), s.rough) * mirrored(vec3f(s.dielectric), s.rough, nv);
  let clear = film.share * schlick(film.f0, saturate(dot(film.n, s.v))) * (1 - .5 * film.rough);
  var over = vec3f(0);
  if (clear > .002) { over = wetMirror(s.p, s.v, in.clip.xy, film.n, s.face, film.rough) * clear; }
  return leaving((fall.around + matt) * (1 - clear) + fall.light + over, fall.around, matt);
}
