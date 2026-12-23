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
// What a place on the car is made of. `relief`: slope of its small shapes in the coordinates of the part, metres up for each
// metre. `drops`: the same for the water on top of it. `toward`: normal by which it mirrors the light from all around.
struct Finish { s: Surface, film: Film, relief: vec3f, drops: vec3f, toward: vec3f }
fn varnish(share: f32, rough: f32, n: vec3f) -> Film { return Film(share, .045, rough, n); }

// A normal over small shapes, from their slope in the coordinates of the part (Mikkelsen 2010).
fn tilted(n: vec3f, slant: Slant, slope: vec3f) -> vec3f {
  let a = cross(slant.py, n);
  let b = cross(n, slant.px);
  let area = dot(slant.px, a);
  return normalize(abs(area) * n - sign(area) * (dot(slope, slant.lx) * a + dot(slope, slant.ly) * b));
}
// How much of a pixel a line covers that is this wide, seen at this distance from its middle.
fn stroke(distance: f32, wide: f32, footprint: f32) -> f32 {
  return saturate((.5 * (wide + footprint) - abs(distance)) / footprint) * min(1, wide / footprint);
}
// What the shutter leaves of a mark that goes round with a wheel. `turns`: how far it turns meanwhile. `count` marks of `arc` turns each,
// `at` turns from the first. Metres become turns by the radius.
fn smeared(at: f32, count: f32, arc: f32, turns: f32) -> f32 {
  let window = max(turns, 1e-5);
  let begin = (at - .5 * window) * count;
  let end = (at + .5 * window) * count;
  let share = arc * count;
  return ((floor(end) - floor(begin)) * share + min(fract(end), share) - min(fract(begin), share)) / (window * count);
}
// How long the shutter of the camera stays open (s), as for the rain.
const SHUTTER_OPEN = .011;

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
  return vec4f(across, along, (1 - .5 * smoothstep(.36, .5, abs(across))) * (1 - .3 * smoothstep(.4, .5, abs(along))), f32(over));
}

fn carbonFibre(o: ptr<function, Finish>, in: Fragment, slant: Slant, footprint: f32) {
  let n = (*o).s.n;
  // Light only comes back from the fibres: nothing under the resin is matt.
  (*o).s.base = vec3f(.003, .003, .0033);
  (*o).s.metal = 0;
  (*o).s.dielectric = .065;
  (*o).s.rough = .39;
  // Satin lacquer: what the paint shop left bare is rubbed down, not polished.
  (*o).film = varnish(1, .5 * in.material.x, n);
  if (!FINE) { return; }
  // Bundles of 2.8 mm, laid along the axes that the part follows most.
  let face = abs(cross(slant.lx, slant.ly));
  let first = face.x > max(face.y, face.z);
  let second = !first && face.y > face.z;
  let place = select(select(in.local.xy, in.local.xz, second), in.local.zy, first);
  let cx = select(select(slant.lx.xy, slant.lx.xz, second), slant.lx.zy, first);
  let cy = select(select(slant.ly.xy, slant.ly.xz, second), slant.ly.zy, first);
  // The cloth is laid in patches, each turned its own way, that lap over each other at a seam.
  let sheet = place / vec2f(.24, .31) + vec2f(.37, .61);
  let piece = floor(sheet);
  let pick = hash(piece + select(select(0., 7., second), 13., first));
  let turn = select(select(vec2f(1, 0), vec2f(.7071, .7071), pick > .8), vec2f(.9063, .4226), pick > .93);
  let cloth = vec2f(dot(place, turn), dot(place, vec2f(-turn.y, turn.x)));
  let det = cx.x * cy.y - cx.y * cy.x;
  let u = (slant.px * cy.y - slant.py * cx.y) * sign(det);
  let w = (slant.py * cx.x - slant.px * cy.x) * sign(det);
  let warp = u * turn.x + w * turn.y;
  let fibre = normalize(warp - n * dot(warp, n) + vec3f(1e-12, 0, 0));
  let side = cross(n, fibre);
  // Every patch shines a little differently.
  (*o).s.dielectric *= .85 + .3 * hash(piece + 3.1);
  let rim = (.5 - abs(fract(sheet) - .5)) * vec2f(.24, .31);
  let seam = stroke(min(rim.x, rim.y), .0012, footprint);
  (*o).s.dielectric *= 1 - .5 * seam;
  let seen = 1 - smoothstep(.0008, .0022, footprint);
  if (seen > 0) {
    let weave = twill(cloth / .0028);
    let thread = select(fibre, side, weave.w > .5);
    let beside = cross(n, thread);
    // Only this near do the threads shine in streaks of their own. Farther off nobody can tell them from one round highlight.
    (*o).s.fibre = fibre * seen;
    (*o).s.lay = mix(.5, 1 - weave.w, seen);
    // A bundle is crowned across itself and dives under its neighbours at both ends.
    (*o).s.n = normalize(n + (beside * weave.x * .22 + thread * weave.y * .2) * seen);
    (*o).s.dielectric *= mix(1, weave.z * 1.12, seen);
    // A thread mirrors across itself: what it shows lies in the plane that holds the normal and stands across the thread.
    (*o).toward = normalize(n + (normalize((*o).s.v - thread * dot((*o).s.v, thread) + n * .2) - n) * .5 * seen);
    (*o).film.n = normalize(n + (beside * weave.x * .02 + thread * weave.y * .03) * seen);
  }
}
fn paint(o: ptr<function, Finish>, in: Fragment, footprint: f32) {
  let flakes = in.material.y;
  // Pigment under varnish has no surface of its own to mirror anything. Only the flakes in it do.
  (*o).s.dielectric = .004;
  (*o).s.rough = mix(.5, .36, flakes);
  if (FINE && flakes > .3) {
    let seen = (1 - smoothstep(.0005, .0016, footprint)) * flakes;
    if (seen > 0) {
      let cell = floor(in.local * 1700);
      let turn = vec3f(hash(cell.xy + cell.z), hash(cell.yz + cell.x * 1.7), hash(cell.zx + cell.y * 2.3)) - .5;
      (*o).s.n = normalize((*o).s.n + turn * .5 * seen);
    }
  }
  (*o).film = varnish(1, clamp(in.material.x, .045, .5), (*o).s.face);
}
// Joints of the bodywork: a gap of 1.3 mm with a lighter edge, and countersunk heads 14 mm beside it. The same places on every car.
fn joints(o: ptr<function, Finish>, in: Fragment, footprint: f32) {
  let l = in.local;
  let side = abs(l.x);
  let pod = side > .375 && l.z < .45;
  // Rings round the body: both ends of the nose, the engine cover, the pods.
  let rings = select(select(select(vec2f(.79, 1.42), vec2f(2.36, 9), l.z > 1.9), vec2f(-.62, -1.72), l.z < .45), vec2f(-.34, .36), pod);
  if (l.y > .66 && l.z > .45) { return; } // halo
  let ahead = l.z - select(rings.x, rings.y, abs(l.z - rings.y) < abs(l.z - rings.x));
  var gap = abs(ahead);
  // Hatches on top: chassis, foot of the nose, each pod.
  let hatch = select(select(vec4f(0, 1.1, .07, .13), vec4f(0, 1.96, .052, .1), l.z > 1.5), vec4f(.56, .02, .07, .15), pod);
  let off = vec2f(side - hatch.x, l.z - hatch.y);
  let q = abs(off) - hatch.zw + .02;
  let lid = length(max(q, vec2f(0))) + min(max(q.x, q.y), 0) - .02;
  let on = l.y > select(.4, .3, l.z > 1.5) && (pod || l.z > .85);
  if (on) { gap = min(gap, abs(lid)); }
  let line = stroke(gap, .0013, footprint);
  let edge = stroke(gap - .0016, .0012, footprint);
  (*o).s.base = mix((*o).s.base, vec3f(.004), line * .9) + edge * .05;
  (*o).film.share *= 1 - .8 * line;
  if (footprint > .0035) { return; }
  // Heads every 160 mm round a ring, at the corners and middles of a hatch.
  let round = atan2(select(l.x, side - .56, pod), l.y - .36) * .25;
  let step = (fract(round / .16) - .5) * .16;
  let nook = hatch.zw - .013;
  let at = off - clamp(floor(off / nook + .5), vec2f(-1), vec2f(1)) * nook;
  let far = min(length(vec2f(step, ahead + .014)), select(9., length(at), on && max(abs(off.x / nook.x), abs(off.y / nook.y)) > .5));
  let head = saturate((.0055 - far) / footprint + .5);
  (*o).s.base = mix((*o).s.base, vec3f(.36, .36, .37), head) * (1 - .8 * stroke(far - .0058, .001, footprint));
  (*o).s.metal = mix((*o).s.metal, 1, head);
  (*o).s.rough = mix((*o).s.rough, .38, head);
  (*o).film.share *= 1 - head;
}
// Paint on a wing element ends short of its edges, tips and roots: what is left is bare carbon. 1 where it is.
fn bareEdge(in: Fragment, footprint: f32) -> f32 {
  let l = in.local;
  let x = abs(l.x);
  if (in.kind == FRONT_WING) {
    // Shares of the whole chord: the two painted elements are .565 to .795 and .785 to 1, see SPLIT in car/aero.ts. The endplate stands beside them.
    if (x > .952) { return 0.; }
    let nose = 3.12 - .362 * x;
    let chord = nose - (2.3 + .3 * exp(-4.5 * x));
    let at = (nose - l.z) / chord;
    let near = min(min(abs(at - .565), abs(at - .79)), abs(at - 1)) * chord;
    return saturate((.034 - min(near, min(.95 - x, x - .1))) / footprint + .5);
  }
  if (in.kind == FLAP) { return saturate((.018 - min(min(-2.2 - l.z, l.z + 2.352), .46 - x)) / footprint + .5); }
  return 0.;
}
// The stones that the cars ahead throw up: what faces them loses flakes of paint, down to the primer, with a lighter rim.
fn chips(o: ptr<function, Finish>, l: vec3f, stint: f32, footprint: f32) {
  let front = smoothstep(1.5, 2.6, l.z) + f32(l.y > .84 && l.z > .3) + f32(abs(l.x) > .46 && l.z > .54 && l.z < .62);
  if (front <= 0) { return; }
  let q = vec2f(l.x + l.y * .7, l.z + l.y * .3) / .034;
  let cell = floor(q);
  if (hash(cell + 3.7) > .1 * front * stint) { return; }
  let at = fract(q) - vec2f(.35 + .3 * hash(cell), .35 + .3 * hash(cell + 17.3));
  let ragged = 1 + .5 * sin(atan2(at.y, at.x) * 3 + hash(cell + 5.1) * 6.3) * sin(atan2(at.y, at.x) * 5 + 1);
  let size = (.0016 + .0042 * hash(cell + 41.7)) * ragged;
  let far = length(at) * .034;
  let soft = max(footprint, .0003);
  let hole = saturate((size - far) / soft + .5);
  let rim = saturate((size + .0009 - far) / soft + .5) - hole;
  (*o).s.base = mix((*o).s.base, vec3f(.055, .052, .05), hole) + rim * .12;
  (*o).s.metal *= 1 - hole;
  (*o).film.share *= 1 - hole;
}

// Groove of a rain tyre: how far a place lies inside one (0..1), and the slope of its wall across the tread and along it. `across`: metres
// from the middle, `along`: metres round the wheel. Drawn after the show tyres in .audit/film/cardetail/treads.svg.
fn groove(across: f32, along: f32, half: f32, wet: bool) -> vec3f {
  let deep = half - abs(across);
  let hand = sign(across);
  // 36 grooves a turn on each shoulder, those of the left between those of the right.
  let pitch = 2.262 / 36;
  let wide = select(.0025, .0043, wet);
  var line: f32; // how far along the tread the groove has run
  var lean: f32;
  var on: f32;
  var rib = 9.;
  let y = along / pitch + select(.5, 0., hand > 0);
  if (wet) {
    // Straight bars to a groove all round, zigzag diagonals deep there to the middle.
    let quarter = half * .5;
    rib = abs(deep - quarter);
    let beyond = max(0, deep - quarter - .004);
    let zig = beyond / .021;
    line = beyond * 1.02 + .0085 * abs(fract(zig + .5) - .5) * 2;
    lean = select(0., 1.02 + .81 * select(-1., 1., fract(zig + .5) > .5), beyond > 0);
    on = 1;
  } else {
    // Straight over the outer third, then a long diagonal. Every second one ends early.
    let bend = half * .42;
    let beyond = max(0, deep - bend);
    line = deep * .05 + beyond * 1.6;
    lean = .05 + select(0., 1.6, beyond > 0);
    let odd = fract(floor(y - line / pitch + .5) * .5) > .25;
    on = f32(deep < half * select(.92, .63, odd));
  }
  let to = y - line / pitch;
  let off = (to - floor(to + .5)) * pitch / sqrt(1 + lean * lean);
  let bar = abs(off) + (1 - on);
  let d = min(bar, rib);
  let inside = 1 - smoothstep(wide * .75, wide * 1.15, d);
  let wall = smoothstep(wide * .5, wide * .95, d) * (1 - smoothstep(wide * .95, wide * 1.35, d));
  // The wall rises away deep the middle of the groove.
  let way = select(vec2f(lean * hand, 1) * sign(off) / sqrt(1 + lean * lean), vec2f(-hand * sign(deep - half * .5), 0), rib < bar);
  return vec3f(inside, way * wall);
}
fn rubber(o: ptr<function, Finish>, in: Fragment, footprint: f32) {
  let l = in.local;
  let radius = length(l.yz);
  // From the middle of the tread, which stands inboard of the hub: TYRES in contract.ts. The wheels on the left have even numbers.
  let left = (in.vehicle & 1) == 0;
  let across = l.x + select(-1., 1., left) * select(.025, .0275, in.vehicle < 4);
  let half = select(.2025, .1525, in.vehicle < 4);
  let speed = abs(in.car.w);
  // What turns with the wheel blurs into rings.
  let turns = speed * SHUTTER_OPEN / 2.262;
  let still = 1 - smoothstep(.01, .05, turns);
  let around = atan2(l.y, l.z) / 6.2832;
  let round = vec3f(0, l.z, -l.y) / radius;
  let tread = smoothstep(.342, .348, radius);
  let near = (1 - smoothstep(.0015, .006, footprint)) * still;
  // Laps on this set, how worn it is, and what it picked up: tyreState() in pose.ts.
  let laps = floor(in.car.y / 256) / 8;
  let worn = floor(in.car.y) % 256 / 255;
  let fresh = 1 - smoothstep(.1, 1.3, laps);
  let kind = in.car.z;
  // The side: black, with two fine rings from the mould and the coloured band.
  var base = vec3f(.0095, .0097, .0102);
  var rough = .8;
  var dent = 0.;
  if (tread < 1 && footprint < .004) {
    let crease = exp(-pow((radius - .2525) / .0011, 2)) - exp(-pow((radius - .3375) / .0011, 2));
    dent = crease * .5 * (1 - smoothstep(.001, .004, footprint));
    // A pale label by the rim, all the writing there is.
    let tag = saturate((.012 - abs(radius - .272)) / footprint + .5) * saturate((.0062 - abs(around - .3)) * 1.7 / footprint + .5);
    base = mix(base, vec3f(.16), tag * near);
  }
  let outside = l.x * select(-1., 1., left) > 0;
  if (outside) {
    let band = saturate((.0115 - abs(radius - .3015)) / footprint + .5) * smeared(around + .056, 2, .2276, turns + footprint / 1.9);
    base = mix(base, in.signals.rgb * .85, band);
    rough = mix(rough, .6, band);
  }
  // The tread: new it has the sheen of the mould, after a lap or two it is ground matt and grey.
  let rings = noise(vec2f(across * 420, 3.)) - .5;
  var ground = mix(vec3f(.0295, .03, .031), vec3f(.017, .0172, .018), fresh);
  var matt = mix(.84, .5, fresh);
  let edge = smoothstep(half * .72, half, abs(across));
  if (tread > 0) {
    ground *= 1 + .22 * rings * (1 - smoothstep(.0015, .006, footprint)) + .12 * edge * worn;
    if (near > 0) {
      // Flecks drawn out along the way it runs, holes that show the wear, ridges of torn rubber on a tired tyre.
      let grain = noise(vec2f(across * 300, around * 210)) - .5;
      let coarse = noise(vec2f(across * 41, around * 97)) - .5;
      let hole = vec2f(fract(across / (half * .25) + .5) - .5, fract(around * 35) - .5) * vec2f(half * .25, .0646);
      let torn = smoothstep(.35, .8, worn) * smoothstep(.5, .75, noise(vec2f(across * 95, around * 620)) + .25 * coarse);
      let crumbs = smoothstep(.3, .7, worn) * edge * smoothstep(.72, .8, noise(vec2f(across * 150, around * 340)));
      ground *= 1 + near * ((.55 * grain + .5 * coarse) * (1 - fresh) - .8 * saturate((.0025 - length(hole)) / footprint + .5) * f32(kind < .5) - .3 * torn - .4 * crumbs);
      (*o).relief += round * (torn * coarse * 2 + crumbs * grain * 3) * near;
    }
    if (kind > .5) {
      let cut = groove(across, around * 2.262, half, kind > 1.5);
      let seen = still * (1 - smoothstep(.004, .012, footprint));
      // It shows by its shadow, not by its colour.
      ground *= 1 - mix(select(.05, .1, kind > 1.5), .5 * cut.x, seen);
      (*o).relief += (vec3f(1, 0, 0) * cut.y + round * cut.z) * .9 * seen;
    }
  }
  (*o).relief += vec3f(0, l.yz) / radius * dent;
  (*o).s.base = mix(base, ground, tread);
  (*o).s.rough = mix(rough, matt, tread);
  (*o).s.dielectric = .045;
  // Water on it: a film that the road wipes off again and again.
  (*o).film = Film(.8 * smoothstep(.1, .6, f.wet), .02, mix(.2, .34, tread), (*o).s.face);
}
// The face of a wheel. Its cover is one closed disc, satin black: no weave shows on it at any distance that matters.
fn wheelFace(o: ptr<function, Finish>, in: Fragment, footprint: f32) {
  let l = in.local;
  let radius = length(l.yz);
  let around = atan2(l.y, l.z) / 6.2832;
  let turns = abs(in.car.w) * SHUTTER_OPEN / 2.262;
  if (in.kind == CARBON) {
    (*o).s.base = vec3f(.0065);
    (*o).s.metal = 0;
    (*o).s.dielectric = .004;
    (*o).s.rough = .6;
    (*o).film = varnish(1, .36, (*o).s.n);
    // Eight small holes and the valve.
    let hole = saturate((.0055 - abs(radius - .181)) / footprint + .5) * smeared(around + .0043, 8, .0086, turns + footprint / 1.14)
      + saturate((.0145 - abs(radius - .167)) / footprint + .5) * smeared(around + .23, 1, .0276, turns + footprint / 1.05);
    (*o).s.base *= 1 - hole;
    (*o).film.share *= 1 - .95 * hole;
  } else if (radius < .0465 && radius > .026) {
    // The nut has twelve teeth, bright at their edges.
    let still = 1 - smoothstep(.01, .05, turns);
    let tooth = fract(around * 12) - .5;
    let gap = smoothstep(.2, .26, abs(tooth)) * smoothstep(.034, .037, radius);
    (*o).s.base *= 1 - .75 * mix(.4, gap, still);
    (*o).relief += vec3f(0, l.z, -l.y) / radius * sign(tooth) * still * (smoothstep(.14, .2, abs(tooth)) - smoothstep(.26, .32, abs(tooth)));
  }
}
// The tailpipe: straw, then violet, then blue-grey the nearer to the engine, and dull with soot.
fn tailpipe(o: ptr<function, Finish>, in: Fragment) {
  let hot = saturate((in.local.z + 2.336) / .15);
  (*o).s.base = mix(mix(vec3f(.36, .27, .15), vec3f(.2, .12, .16), smoothstep(.1, .5, hot)), vec3f(.12, .15, .2), smoothstep(.45, .9, hot));
  (*o).s.rough = .45;
}
// Dust, brake dust and bits of rubber settle in the lap: on what lies low, behind the wheels and on edges that meet the air.
fn soil(o: ptr<function, Finish>, in: Fragment, stint: f32) {
  let l = in.local;
  var settled = 0.;
  if (in.vehicle == 1) {
    let low = 1 - smoothstep(.06, .52, l.y);
    let behind = smoothstep(1.5, 1.1, l.z) * smoothstep(.2, .7, l.z) + smoothstep(-1.5, -2.2, l.z) * .7;
    // The endplates stand in what the wheels throw.
    let plates = smoothstep(.93, .955, abs(l.x)) + .8 * smoothstep(-1.9, -2.1, l.z) * smoothstep(.42, .46, abs(l.x));
    // Long streaks that the air draws out.
    let streaks = noise(vec2f(l.z * 1.7 + l.x * 2, l.y * 38 + l.x * 23));
    let specks = smoothstep(.72, .95, noise(l.zy * 61 + l.x * 47)) * .8;
    settled = low * (.25 + .75 * streaks) + behind * (.2 * streaks + specks * .5) + plates * (.3 + .5 * streaks) + specks * .16;
  } else {
    // Wheels: dark dust in every corner.
    let still = 1 - smoothstep(3, 12, abs(in.car.w));
    settled = .35 + .5 * mix(.5 * noise(vec2f(length(l.yz) * 60, 7.)) + .25, noise(vec2f(length(l.yz) * 60, atan2(l.y, l.z) * 3)), still);
  }
  let share = saturate(settled * stint * (1 - .7 * f.wet)) * .85;
  let dust = select(vec3f(.024, .022, .021), vec3f(.105, .09, .072), in.vehicle == 1);
  (*o).s.base = mix((*o).s.base, dust, share);
  (*o).s.metal *= 1 - share;
  (*o).s.dielectric *= 1 - share;
  (*o).s.rough = mix((*o).s.rough, .85, share);
  (*o).film.share *= 1 - share;
  (*o).film.rough = mix((*o).film.rough, .4, saturate(share * 1.6));
}
// One size of drops on a skin: slope and share. `q`: place in cells of `size` metres. They are half as long again as wide, and most are small.
fn standing(q: vec2f, size: vec2f, odds: f32) -> vec3f {
  let cell = floor(q);
  let own = vec3f(hash(cell), hash(cell + 17.3), hash(cell + 41.7));
  let at = (fract(q) - .28 - .44 * own.xy) * size;
  let r = size.x * (.09 + .19 * own.z * own.z);
  let d = at * vec2f(1, .62) / r;
  let far = dot(d, d);
  if (far >= 1 || fract(own.x * 37 + own.y * 11) > odds) { return vec3f(0); }
  // Flat on top and steep at the rim.
  return vec3f(-d * far * 1.5 - d * .25, 1);
}
// Water on what the rain reaches. Above some 20 m/s the air takes the larger drops along: they run off in streaks and leave small ones behind.
fn beads(o: ptr<function, Finish>, in: Fragment, footprint: f32) {
  let l = in.local;
  let wet = saturate(f.wet * 1.5);
  // A film of water fills the pores of a matt lacquer.
  (*o).film.rough = mix((*o).film.rough, min((*o).film.rough, .11), wet * .6);
  let q = vec2f(l.x + l.y * .73, l.z + l.y * .41);
  let fast = smoothstep(8, 40, abs(in.car.w));
  var drop = vec3f(0);
  let seen = 1 - smoothstep(.0012, .0034, footprint);
  if (seen > 0) {
    drop = standing(q / vec2f(.016, .021), vec2f(.016, .021), wet * mix(.8, .35, fast)) * seen;
    let fine = 1 - smoothstep(.0005, .0013, footprint);
    if (fine > 0 && drop.z == 0) { drop = standing(q / vec2f(.0046, .0064) + 7, vec2f(.0046, .0064), wet * .85) * fine; }
    // What runs: one rivulet to 34 mm, winding, broken into runs that creep back along the car.
    let lane = q.x / .034 + (noise(vec2f(q.x * 9, q.y * 5)) - .5) * .5;
    let own = hash(vec2f(floor(lane), 5.));
    let run = smoothstep(.52, .62, noise(vec2f(floor(lane) * 7.3 + own, q.y * 1.7 + f.time * (.2 + .25 * own)))) * fast * wet;
    let beside = (fract(lane) - .5) * .034;
    let wide = .0011 + .0012 * own;
    if (abs(beside) < wide) { drop = vec3f(-beside / wide * 1.1, 0, 1) * run * seen; }
  }
  (*o).drops += vec3f(1, .73, 0) * drop.x + vec3f(0, .41, 1) * drop.y;
  // A drop is a lens: the paint in it is dark on one side and lit on the other, and the lacquer under it is smooth.
  (*o).s.base *= 1 + .5 * drop.x * f32(drop.z > 0) - .12 * drop.z;
  (*o).film.rough = mix((*o).film.rough, .05, drop.z);
  // Those too small to see still blur what the car mirrors.
  (*o).film.rough = max((*o).film.rough, .13 * wet * smoothstep(.0005, .003, footprint));
}
// A figure of seven strokes, a unit wide and two high about `q`. Distance to the nearest stroke.
fn figure(n: i32, q: vec2f) -> f32 {
  var lit = 0;
  switch (n) {
    case 0: { lit = 63; } case 1: { lit = 6; } case 2: { lit = 91; } case 3: { lit = 79; } case 4: { lit = 102; }
    case 5: { lit = 109; } case 6: { lit = 125; } case 7: { lit = 7; } case 8: { lit = 127; } case 9: { lit = 111; }
    case 10: { lit = 84; } // n, for neutral
    default: {}
  }
  var d = 9.;
  let side = abs(abs(q.x) - .5);
  let level = max(abs(q.x) - .5, 0);
  if (((lit >> select(select(4u, 5u, q.y > 0), select(2u, 1u, q.y > 0), q.x > 0)) & 1) == 1) { d = length(vec2f(side, max(abs(abs(q.y) - .5) - .5, 0))); }
  if ((lit & 1) == 1) { d = min(d, length(vec2f(level, q.y - 1))); }
  if ((lit & 8) == 8) { d = min(d, length(vec2f(level, q.y + 1))); }
  if ((lit & 64) == 64) { d = min(d, length(vec2f(level, q.y))); }
  return d;
}
// A number of three figures, right-aligned at `at`, `size` metres to a unit.
fn number(value: f32, at: vec2f, size: f32, footprint: f32) -> f32 {
  let q = at / size;
  let place = floor(-q.x / 1.7);
  if (place < 0 || place > 2 || abs(q.y) > 1.3) { return 0; }
  let n = i32(value) / i32(pow(10, place) + .5);
  if (n == 0 && place > 0) { return 0; }
  return saturate((.17 - figure(n % 10, vec2f(q.x + (place + .5) * 1.7, q.y))) * size / footprint + .5);
}
// The display on the steering wheel and the row of shift lights over it. Light in thousands of cd/m2.
fn display(in: Fragment, footprint: f32) -> vec3f {
  let d = in.local - vec3f(0, .6, .5); // STEERING in contract.ts, tilted by .3
  let at = vec2f(-d.x, d.y * .9553 - d.z * .2955);
  let revs = in.car.y;
  if (at.y > .04) {
    // Fifteen, from the outside green over red to blue, and all of them blink when it is time.
    let k = clamp(floor((at.x + .05) / .1 * 15), 0, 14);
    let spot = length(vec2f(at.x + .05 - (k + .5) * .1 / 15, at.y - .0475));
    let time = saturate((revs - 9.6) / 2.1) * 15;
    let on = select(f32(k < time), step(.5, fract(f.time * 9)), time >= 14.9);
    return select(select(vec3f(.05, .2, 1.6), vec3f(2.2, .03, .02), k < 10), vec3f(.05, 1.2, .1), k < 5) * on * saturate((.0024 - spot) / footprint + .5) * 6;
  }
  let q = at - vec2f(0, .01);
  let gear = i32(in.car.z);
  let large = saturate((.17 - figure(select(gear, 10, gear == 0), (q - vec2f(0, .002)) / .0105)) * .0105 / footprint + .5);
  let kmh = number(abs(in.car.w) * 3.6, q - vec2f(-.0145, .008), .0044, footprint);
  let turns = number(revs * 10, q - vec2f(.0415, .008), .0044, footprint);
  // A bar of the revs along the foot, thin rules between the fields.
  let bar = f32(abs(q.y + .0212) < .0026 && abs(q.x) < .043 && (q.x + .043) / .086 < (revs - 4) / 8);
  let rule = stroke(q.y + .0165, .0005, footprint) + (stroke(abs(q.x) - .0125, .0005, footprint)) * f32(q.y > -.0165);
  return vec3f(.004, .005, .007) + vec3f(1, .78, .06) * large + vec3f(.9) * (kmh + turns) + mix(vec3f(.05, .6, .12), vec3f(1, .05, .03), saturate(revs - 10.8)) * bar + .12 * rule;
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

fn finishOf(in: Fragment, slant: Slant, footprint: f32) -> Finish {
  var o: Finish;
  o.s = surfaceOf(in);
  o.film = Film(0, .045, .1, o.s.n);
  o.toward = o.s.n;
  let kind = in.kind;
  // How long the car has been out: dust and chips.
  let stint = 1 - exp(-(90 + f.time) / 1500);
  switch (kind) {
    case PAINT, CARBON, FLAP, FRONT_WING, REAR_WING: {
      if (kind == CARBON && in.vehicle >= 2 && in.vehicle <= 5) { wheelFace(&o, in, footprint); }
      // The wings have kinds of their own to move by. Bare carbon has a metalness of .12 in geometry.ts, no paint has.
      else {
        let bare = select(bareEdge(in, footprint), 1, abs(in.material.y - .12) < .005);
        if (bare < 1) {
          paint(&o, in, footprint);
          // The safety car is painted as well, but built otherwise.
          if (FINE && footprint < .007 && in.signals.y >= 0) {
            if (kind == PAINT && in.vehicle == 1) { joints(&o, in, footprint); }
            chips(&o, in.local, stint, footprint);
          }
        }
        if (bare > .5) { carbonFibre(&o, in, slant, footprint); }
      }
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
    case DISPLAY: {
      o.s.base = vec3f(.004);
      o.film = varnish(1, .12, o.s.n);
      // It dims itself at night.
      if (FINE && footprint < .004) { o.s.glow = display(in, footprint) * f.candela * mix(1.2, .1, f.night); }
    }
    case VISOR: {
      // Thin layers of metal give each angle its colour.
      let angle = saturate(dot(o.s.n, o.s.v));
      o.s.base = in.color * (.5 + .5 * cos(6.2832 * (vec3f(1, .83, .67) * (.35 + .75 * angle) + vec3f(.1, .22, .36))));
      o.s.metal = 1;
      o.s.rough = .12;
      o.film = varnish(1, .045, o.s.n);
    }
    case 0: {
      if (in.vehicle >= 2 && in.vehicle <= 5) { wheelFace(&o, in, footprint); }
      if (in.vehicle == 1 && in.local.z < -2.19 && length(in.local.xy - vec2f(0, .503)) < .08) { tailpipe(&o, in); }
    }
    default: {}
  }
  if (kind != RUBBER && kind != GLASS && kind != VISOR && kind != BRAKE && kind != DISPLAY) { soil(&o, in, stint); }
  if (FINE && f.wet > 0 && in.vehicle == 1) { beads(&o, in, footprint); }
  if (in.vehicle == 1) {
    // So does the lower plane of the rear wing under its flap.
    let hidden = max(nestled(in.local), .8 * f32(kind == REAR_WING && in.local.y < .86));
    o.film.share *= 1 - .7 * hidden;
    o.film.rough = mix(o.film.rough, .6, hidden);
    o.s.rough = mix(o.s.rough, .85, hidden);
  }
  if (any(o.relief != vec3f(0))) {
    o.s.n = tilted(o.s.n, slant, o.relief);
    o.toward = o.s.n;
    o.film.n = tilted(o.film.n, slant, o.relief);
  }
  if (any(o.drops != vec3f(0))) { o.film.n = tilted(o.film.n, slant, o.drops); }
  return o;
}

fn carLight(in: Fragment) -> vec4f {
  let slant = Slant(dpdx(in.p), dpdy(in.p), dpdx(in.local), dpdy(in.local));
  let footprint = max(length(slant.px), length(slant.py));
  // Where the bodywork turns within a pixel it mirrors a wider part of the world: a highlight there may not flicker (Tokuyoshi, Kaplanyan 2019).
  let n = normalize(in.normal);
  let bend = min(.5 * (dot(dpdx(n), dpdx(n)) + dot(dpdy(n), dpdy(n))), .18);
  var o = finishOf(in, slant, footprint);
  o.s.rough = pow(squared(o.s.rough * o.s.rough) + bend, .25);
  o.film.rough = pow(squared(o.film.rough * o.film.rough) + bend, .25);
  let s = o.s;
  let film = o.film;
  let road = in.car.x;
  var fall = falling(s, film);
  // The road under a car lies in its shadow: little comes back up from there. Least of all to a tyre, by the place it stands on.
  let tyre = in.kind == RUBBER;
  let open = mix(select(.35, .1, tyre), 1, smoothstep(-.9, .5, s.n.y)) * mix(1, smoothstep(-.12, .42, s.p.y - road), f32(tyre) * .8);
  let f0 = mix(vec3f(s.dielectric), s.base, s.metal);
  let ray = reflect(-s.v, o.toward);
  // On a dull surface nobody can tell the surroundings from the mean light of that side.
  var env = vec3f(0);
  if (s.rough * (1 - s.metal) > .36) { env = ambient(ray) * mix(.3, 1, smoothstep(-.6, .5, ray.y)) * select(1, open, tyre); } else { env = about(s.p, ray, s.rough, road); }
  let share = mirroredUnder(f0, 1 - film.share, s.rough, saturate(dot(s.n, s.v)));
  fall.around *= open * (1 - share);
  let under = env * share;
  let clear = film.share * mirrored(vec3f(film.f0), film.rough, saturate(dot(film.n, s.v))).x;
  var over = vec3f(0);
  if (clear > .004) { over = about(s.p, reflect(-s.v, film.n), film.rough, road) * clear; }
  let all = (fall.around + under) * (1 - clear) + fall.light + over + s.glow + emission(in) * select(1, lenses(in.local, footprint).y, in.kind == RAIN_LIGHT);
  return leaving(all, fall.around, under * dullness(s.rough) + over * dullness(film.rough));
}
@fragment fn car(in: Fragment) -> @location(0) vec4f { return carLight(in); }
