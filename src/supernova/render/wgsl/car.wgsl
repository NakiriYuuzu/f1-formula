// The cars: paint under a clear coat, carbon fibre, rubber, bare metal, glass. What they mirror comes from about().

// Is the ground at this place in the sun? One look at the second box, for things seen in a reflection.
fn sunOnGround(p: vec3f) -> f32 {
  let box = f.cascades[1];
  if (box.z <= 0) { return 1.; }
  let q = (f.sunView * vec4f(p, 1)).xyz;
  let at = (q.xy - box.xy) / box.z * vec2f(.5, -.5) + .5;
  return select(1., textureSampleCompareLevel(shadowMap, shadowSampler, at, 1, q.z - .1 / f.sunDepth), all(abs(at - .5) < vec2f(.49)));
}
// The road and its verge as they look from the side of a car, where a ray meets them. `road`: height of the road there.
fn groundAt(p: vec3f, ray: vec3f, road: f32, spread: f32) -> vec3f {
  let far = min(max(p.y - road, .02) / max(-ray.y, .01), 45);
  let q = vec3f(p.x + ray.x * far, road, p.z + ray.z * far);
  let edge = roadAt(q.xz).y;
  let blur = .06 + far * spread;
  var color = mix(vec3f(.085, .1, .045), vec3f(.08, .081, .083) * (1 - .5 * f.wet), smoothstep(-blur, blur, edge));
  color = mix(color, vec3f(.62, .61, .57), saturate((.09 - abs(edge - .23)) / blur + .5) * min(1, .18 / blur));
  // Close to the car its own body hides the sky from the road.
  let open = mix(.25, 1, smoothstep(.1, 1.6, far));
  let light = skylight.sun.rgb * (max(f.sun.y, 0) * .31831 * sunOnGround(q)) + (ambient(vec3f(0, 1, 0)) + .5 * f.night) * open;
  return mix(color * light, skylight.horizon.rgb, hazeOver(far));
}
// What a surface of this roughness mirrors in a direction: scenery and cars around the followed car, the sky, and the ground.
fn about(p: vec3f, ray: vec3f, rough: f32, road: f32) -> vec3f {
  let spread = rough * rough;
  let level = log2(max(1, 80. / 256 * f32(textureDimensions(surroundings).x) * spread));
  let around = textureSampleLevel(surroundings, linearSampler, .5 + .42 * ray.xz / max(.5, 1 + ray.y), AROUND_CAR, level);
  let near = (1 - smoothstep(10, 57, length(p - f.probe))) * smoothstep(-.16, -.09, ray.y);
  let width = .012 + .7 * spread;
  let above = smoothstep(-width, width, ray.y);
  var light = vec3f(0);
  if (above > 0) { light = sky(ray, rough) * above; }
  if (above < 1) { light += groundAt(p, ray, road, spread) * (1 - above); }
  return light * (1 - around.a * near) + around.rgb * near;
}

// Which way the coordinates of the part run in the world, taken before any branch.
struct Slant { px: vec3f, py: vec3f, lx: vec3f, ly: vec3f }

// Two by two twill of flat bundles of fibre: each goes over two and under two, one step further than its neighbour. `cloth`:
// place in bundles. Returns the slope of the bundle across and along itself, its shade, and 1 where it runs along the second axis.
fn twill(cloth: vec2f) -> vec4f {
  let cell = vec2i(floor(cloth));
  let over = ((cell.x + cell.y) & 3) < 2;
  // Each float is two cells long. Which half of it is this?
  let half = f32(((cell.x + cell.y) & 1));
  let q = fract(cloth);
  let along = (select(q.x, q.y, over) + half) * .5 - .5;
  let across = select(q.y, q.x, over) - .5;
  let strands = noise(vec2f(across * 14, select(f32(cell.y), f32(cell.x), over) * 7.3));
  return vec4f(across, along, (.85 + .3 * strands) * (1 - .45 * smoothstep(.36, .5, abs(across))) * (1 - .25 * smoothstep(.4, .5, abs(along))), f32(over));
}

struct Finish { s: Surface, film: Film }
fn varnish(share: f32, rough: f32, n: vec3f) -> Film { return Film(share, .045, rough, n); }

fn carbonFibre(o: ptr<function, Finish>, in: Fragment, slant: Slant, footprint: f32) {
  // Bundles of 3 mm, laid along the axes that the part follows most.
  let face = abs(cross(slant.lx, slant.ly));
  let first = face.x > max(face.y, face.z);
  let second = !first && face.y > face.z;
  let cloth = select(select(in.local.xy, in.local.xz, second), in.local.zy, first);
  let cx = select(select(slant.lx.xy, slant.lx.xz, second), slant.lx.zy, first);
  let cy = select(select(slant.ly.xy, slant.ly.xz, second), slant.ly.zy, first);
  let seen = 1 - smoothstep(.0008, .002, footprint);
  let n = (*o).s.n;
  (*o).s.base = vec3f(.017, .0175, .019);
  (*o).s.metal = 0;
  (*o).s.dielectric = .013;
  (*o).s.rough = .5;
  var coat = n;
  if (FINE && seen > 0) {
    let weave = twill(cloth / .003);
    let det = cx.x * cy.y - cx.y * cy.x;
    let u = (slant.px * cy.y - slant.py * cx.y) * sign(det);
    let w = (slant.py * cx.x - slant.px * cy.x) * sign(det);
    let fibre = normalize(select(u, w, weave.w > .5) + vec3f(1e-9, 0, 0));
    let side = cross(n, fibre);
    // A thread shines across itself: its highlight lies in the plane that holds the thread and the normal that faces the eye.
    let facing = normalize((*o).s.v - fibre * dot((*o).s.v, fibre) + n * .2);
    (*o).s.n = normalize(n + (facing * .35 + side * weave.x * .22 + fibre * weave.y * .18) * seen);
    (*o).s.dielectric *= mix(1, weave.z * 1.1, seen);
    (*o).s.base *= mix(1, weave.z, seen);
    coat = normalize(n + (side * weave.x * .02 + fibre * weave.y * .03) * seen);
  }
  // What the paint shop left bare is rubbed down, not polished.
  (*o).film = varnish(.75, clamp(in.material.x - .35, .16, .5), coat);
}
fn paint(o: ptr<function, Finish>, in: Fragment, footprint: f32) {
  let flakes = in.material.y;
  // Pigment under varnish has no surface of its own to mirror anything. Only the flakes in it do.
  (*o).s.dielectric = .004;
  (*o).s.rough = mix(.62, .4, flakes);
  if (FINE && flakes > .05) {
    let seen = (1 - smoothstep(.0005, .0016, footprint)) * flakes;
    if (seen > 0) {
      let cell = floor(in.local * 1700);
      let turn = vec3f(hash(cell.xy + cell.z), hash(cell.yz + cell.x * 1.7), hash(cell.zx + cell.y * 2.3)) - .5;
      (*o).s.n = normalize((*o).s.n + turn * .5 * seen);
    }
  }
  (*o).film = varnish(1, clamp(in.material.x * .3, .045, .3), (*o).s.n);
  (*o).film.n = (*o).s.face;
}
// The groove of a rain tyre at this place, 0..1. `x` across the tread in metres, `around` the wheel in turns.
fn groove(x: f32, around: f32, wet: bool) -> f32 {
  let step = select(44., 30., wet);
  let lean = abs(x) * select(5.2, 6.5, wet);
  let bar = abs(fract(around * step - lean) - .5);
  let rib = min(abs(abs(x) - select(.052, .06, wet)), select(9., abs(x), wet));
  let wide = select(.0032, .006, wet);
  return max(smoothstep(.36, .43, bar) * smoothstep(.012, .02, abs(x)), 1 - smoothstep(wide, wide * 1.7, rib));
}
fn rubber(o: ptr<function, Finish>, in: Fragment, footprint: f32) {
  let radius = length(in.local.yz);
  // From the middle of the tread, which stands inboard of the hub: TYRES in contract.ts. The wheels on the left have even numbers.
  let across = in.local.x + select(-1., 1., (in.vehicle & 1) == 0) * select(.025, .0275, in.vehicle < 4);
  let speed = abs(in.car.w);
  // What turns with the wheel blurs into rings.
  let still = 1 - smoothstep(2, 9, speed);
  let around = atan2(in.local.y, in.local.z) / 6.2832;
  let tread = smoothstep(.347, .356, radius);
  let near = 1 - smoothstep(.0015, .006, footprint);
  let rings = noise(vec2f(across * 420, 3.)) - .5;
  let grain = mix(.5, noise(vec2f(across * 260, around * 900)), still * near);
  var base = vec3f(.0135, .0138, .0145);
  var rough = .66;
  // Side: moulded rings, and a serrated band by the rim.
  let ring = sin(radius * 900) * (1 - smoothstep(.0008, .0025, footprint));
  var bump = ring * .07 * (smoothstep(.312, .318, radius) - smoothstep(.334, .338, radius));
  // Tread: ground matt and grey by the road, picked up rubber at its edges.
  let worn = tread * (.75 + .5 * grain + .5 * rings * near);
  base = mix(base, vec3f(.025, .0252, .026), worn);
  rough = mix(rough, .8 - .12 * grain, tread);
  let kind = in.car.z;
  if (kind > .5) {
    let cut = groove(across, around, kind > 1.5) * tread * (1 - smoothstep(.004, .02, footprint));
    base *= 1 - .8 * mix(select(.24, .34, kind > 1.5) * tread, cut, still);
  }
  (*o).s.base = base;
  (*o).s.rough = rough;
  (*o).s.dielectric = .034;
  (*o).s.n = normalize((*o).s.n + vec3f(0, bump, 0) + (grain - .5) * .12 * tread * still);
  // Water on it.
  (*o).film = Film(.75 * smoothstep(.1, .6, f.wet), .02, mix(.22, .4, tread), (*o).s.face);
}
// Dust, brake dust and bits of rubber settle in the lap: on what lies low, behind the wheels and on edges that meet the air.
fn soil(o: ptr<function, Finish>, in: Fragment) {
  let l = in.local;
  let laps = 1 - exp(-(90 + f.time) / 1500);
  var settled = 0.;
  if (in.vehicle == 1) {
    let low = 1 - smoothstep(.06, .52, l.y);
    let behind = smoothstep(1.5, 1.1, l.z) * smoothstep(.2, .7, l.z) + smoothstep(-1.5, -2.2, l.z) * .7;
    // Long streaks that the air draws out.
    let streaks = noise(vec2f(l.z * 1.7 + l.x * 2, l.y * 38 + l.x * 23));
    let specks = smoothstep(.72, .95, noise(l.zy * 61 + l.x * 47)) * .8;
    settled = low * (.25 + .75 * streaks) + behind * (.2 * streaks + specks * .5) + specks * .16;
  } else {
    // Wheels: dark dust in every corner.
    let still = 1 - smoothstep(3, 12, abs(in.car.w));
    settled = .35 + .5 * mix(.5 * noise(vec2f(length(l.yz) * 60, 7.)) + .25, noise(vec2f(length(l.yz) * 60, atan2(l.y, l.z) * 3)), still);
  }
  let share = saturate(settled * laps * (1 - .7 * f.wet)) * .85;
  let dust = select(vec3f(.024, .022, .021), vec3f(.07, .06, .048), in.vehicle == 1);
  (*o).s.base = mix((*o).s.base, dust, share);
  (*o).s.metal *= 1 - share;
  (*o).s.rough = mix((*o).s.rough, .85, share);
  (*o).film.share *= 1 - share;
  (*o).film.rough = mix((*o).film.rough, .4, saturate(share * 1.6));
}
// Drops that stand on the varnish while it rains. The air tears them into streaks.
fn beads(o: ptr<function, Finish>, in: Fragment, footprint: f32) {
  let seen = saturate(f.wet * 1.5) * (1 - smoothstep(.0009, .0026, footprint));
  if (seen <= 0) { return; }
  let q = vec2f(in.local.x + in.local.y * .73, in.local.z + in.local.y * .41) / vec2f(.0085, .011);
  let cell = floor(q);
  let at = fract(q) - vec2f(.3 + .4 * hash(cell), .3 + .4 * hash(cell + 17.3));
  let size = .08 + .22 * pow(hash(cell + 41.7), 2);
  let inside = 1 - smoothstep(size * .75, size, length(at));
  let lean = at / size * inside * seen * .42;
  (*o).film.n = normalize((*o).film.n + vec3f(lean.x, 0, lean.y));
  (*o).film.rough = mix((*o).film.rough, .05, inside * seen);
}
// The lenses of the rear lights: how much of one lies here, and its light with a bright core. Fifteen round ones of 25 mm make up
// the panel in the middle, a row of short bars each strip on an endplate. From afar one sees their mean, which is 1.
fn lenses(l: vec3f, footprint: f32) -> vec2f {
  let pitch = vec2f(.032, .0265);
  let at = vec2f(l.x, l.y - .36);
  let round = length(at - clamp(floor(at / pitch + .5), vec2f(-1, -2), vec2f(1, 2)) * pitch);
  let r = select(abs(fract(l.y / .025) - .5) * .034, round, abs(l.x) < .1) / .0125;
  let soft = .1 + 80 * footprint;
  let lens = 1 - smoothstep(1 - soft, 1 + soft, r);
  let core = saturate(1 - r);
  return mix(vec2f(lens, lens * (1.2 + 4.8 * core * core)), vec2f(.5, 1), smoothstep(.003, .01, footprint));
}
// The floor and the parts by the axles lie between wheels, pods and wings. Those are what they mirror, not the sky or a lamp.
fn nestled(l: vec3f) -> f32 {
  return smoothstep(.5, .16, l.y) * smoothstep(1.05, .5, l.z) * smoothstep(1.05, .7, abs(l.x));
}

fn carLight(in: Fragment) -> vec4f {
  let slant = Slant(dpdx(in.p), dpdy(in.p), dpdx(in.local), dpdy(in.local));
  let footprint = max(length(slant.px), length(slant.py));
  var o: Finish;
  o.s = surfaceOf(in);
  o.film = Film(0, .045, .1, o.s.n);
  let kind = in.kind;
  switch (kind) {
    case PAINT, CARBON, FLAP, FRONT_WING, REAR_WING: {
      // The wings have kinds of their own to move by. Bare carbon has a metalness of .12 in geometry.ts, no paint has.
      if (abs(in.material.y - .12) < .005) { carbonFibre(&o, in, slant, footprint); } else { paint(&o, in, footprint); }
    }
    case RUBBER: { rubber(&o, in, footprint); }
    case GLASS: {
      o.s.metal = 0;
      o.s.base *= .3;
      o.film = varnish(1, .045, o.s.n);
    }
    case RAIN_LIGHT: {
      // Dark between the lenses, all of it behind one clear cover.
      o.s.base = mix(vec3f(.012), o.s.base, lenses(in.local, footprint).x);
      o.film = varnish(1, .06, o.s.n);
    }
    case VISOR: {
      // Thin layers of metal give each angle its colour.
      let angle = saturate(dot(o.s.n, o.s.v));
      o.s.base = in.color * (.5 + .5 * cos(6.2832 * (vec3f(1, .83, .67) * (.35 + .75 * angle) + vec3f(.1, .22, .36))));
      o.s.metal = 1;
      o.s.rough = .12;
      o.film = varnish(1, .045, o.s.n);
    }
    default: {}
  }
  if (kind != RUBBER && kind != GLASS && kind != VISOR && kind != BRAKE) { soil(&o, in); }
  if (FINE) { beads(&o, in, footprint); }
  if (in.vehicle == 1) {
    // So does the lower plane of the rear wing under its flap.
    let hidden = max(nestled(in.local), .8 * f32(kind == REAR_WING && in.local.y < .86));
    o.film.share *= 1 - .7 * hidden;
    o.film.rough = mix(o.film.rough, .6, hidden);
    o.s.rough = mix(o.s.rough, .85, hidden);
  }
  let s = o.s;
  let film = o.film;
  let road = in.car.x;
  var fall = falling(s, film);
  // The road under a car lies in its shadow: little comes back up from there.
  fall.around *= mix(.35, 1, smoothstep(-.9, .5, s.n.y));
  let f0 = mix(vec3f(s.dielectric), s.base, s.metal);
  let ray = reflect(-s.v, s.n);
  // On a dull surface nobody can tell the surroundings from the mean light of that side.
  var env = vec3f(0);
  if (s.rough * (1 - s.metal) > .36) { env = ambient(ray) * mix(.3, 1, smoothstep(-.6, .5, ray.y)); } else { env = about(s.p, ray, s.rough, road); }
  let under = env * mirrored(f0, s.rough, saturate(dot(s.n, s.v)));
  let clear = film.share * schlick(film.f0, saturate(dot(film.n, s.v))) * (1 - .4 * film.rough);
  var over = vec3f(0);
  if (clear > .004) { over = about(s.p, reflect(-s.v, film.n), film.rough, road) * clear; }
  let all = (fall.around + under) * (1 - clear) + fall.light + over + emission(in) * select(1, lenses(in.local, footprint).y, kind == RAIN_LIGHT);
  return leaving(all, fall.around, under * dullness(s.rough) + over * dullness(film.rough));
}
// Alpha is the share of its light that comes from all around, and below zero, by half more: cars stay sharp where the picture is
// blurred, see composite.wgsl.
@fragment fn car(in: Fragment) -> @location(0) vec4f {
  let light = carLight(in);
  return vec4f(light.rgb, -.5 - light.a);
}
