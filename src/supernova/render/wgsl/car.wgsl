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
  var color = mix(vec3f(.085, .1, .045), ROAD_GREY * (1 - .5 * f.wet), smoothstep(-blur, blur, edge));
  color = mix(color, vec3f(.62, .61, .57), saturate((.09 - abs(edge - .23)) / blur + .5) * min(1, .18 / blur));
  // Close to the car its own body hides the sky from the road.
  let open = mix(.25, 1, smoothstep(.1, 1.6, far));
  let light = skylight.sun.rgb * (max(f.sun.y, 0) * .31831 * sunOnGround(q)) + (ambient(vec3f(0, 1, 0)) + LAMP_COLOUR * (onRoad * LAMP_LIGHT * .31831 * lampsLit())) * open;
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
  light = light * (1 - around.a * near) + around.rgb * near;
  // The map shows the pits too coarsely for a row of lamps, and without their light.
  if (FLOODLIT) { light = max(light, pitMirror(ray, rough) * lampsLit()); }
  return light;
}

// How much of what a place on the front wing mirrors is the car itself: its nose, its front tyre, the flaps behind, the endplate and
// the body, in simple shapes. `p` and `ray` in the coordinates of the car, `soft`: how far the edge of a shape blurs (m).
fn ownCar(p: vec3f, ray: vec3f, soft: f32) -> f32 {
  let x = abs(p.x);
  let out = ray.x * sign(p.x);
  let back = max(-ray.z, .001);
  // The nose, a cone 1.5 m long.
  let axis = vec3f(0, .1386, -.9903);
  let w = p - vec3f(0, .24, 3);
  let b = dot(ray, axis);
  let e = dot(axis, w);
  let t = max(0, (b * e - dot(ray, w)) / max(1 - b * b, .01));
  let along = clamp(e + b * t, 0, 1.6);
  var free = saturate((length(w + ray * t - axis * along) - .045 - .085 * along) / soft + .5);
  // The tyre, from its side.
  let to = vec2f(.36, 1.8) - p.yz;
  let flat = max(length(ray.yz), .01);
  let near = dot(to, ray.yz) / flat;
  let off = abs(to.x * ray.z - to.y * ray.y) / flat;
  let side = x + out * (near - sqrt(max(0, .13 - off * off))) / flat;
  free *= 1 - f32(near > 0) * saturate((.36 - off) / soft + .5) * saturate((min(side - .64, 1 - side)) / soft + .5);
  // The flaps, for what lies ahead of them.
  let k = max(0, p.z - 2.35) / back;
  let crest = .35 - .115 * smoothstep(.5, .92, x + out * k);
  free *= 1 - saturate((crest - p.y - ray.y * k) / soft + .5) * smoothstep(.05, .2, p.z - 2.35) * f32(ray.z < 0);
  // Under the nose of a flap lies the end of the element ahead.
  free *= 1 - smoothstep(.02, .2, -ray.y) * smoothstep(.2, .215, p.y) * f32(x < .94);
  // The endplate.
  let q = p + ray * (max(0, .955 - x) / max(out, .001));
  free *= 1 - f32(out > 0) * saturate(min(min(.53 - q.y, q.z - 2.3), 2.91 - .62 * q.y - q.z) / soft + .5);
  // Pods, cockpit and airbox.
  let r = p + ray * ((p.z - .6) / back);
  free *= 1 - f32(ray.z < 0) * saturate(max(min(.3 - abs(r.x), .95 - r.y), min(.7 - abs(r.x), .62 - r.y)) / soft + .5);
  return 1 - free;
}

// Which way the coordinates of the part run in the world, taken before any branch.
struct Slant { px: vec3f, py: vec3f, lx: vec3f, ly: vec3f }
// What a pipeline draws, see partOf() in layers/cars.ts. One that knows its finish beforehand is a third shorter than one that
// has to choose, and every register and instruction of a shader costs, used or not.
const PAINTED = 1u;
const WOVEN = 2u;
const EDGED = 4u; // painted wings, bare along their edges
const TYRES = 8u;
const WHEELS = 16u;
const OTHER = 32u; // metal, glass, lights, helmet, numbers
const WHOLE = 63u;
// What a place on the car is made of. `relief`: slope of its small shapes in the coordinates of the part, metres up for each
// metre. On the body only water has one, and it leaves the paint under it as it is.
struct Finish { s: Surface, film: Film, relief: vec3f }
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

// `share`: of the pixel, the rest is painted.
fn carbonFibre(o: ptr<function, Finish>, in: Fragment, slant: Slant, footprint: f32, share: f32) {
  let n = (*o).s.n;
  // Light only comes back from the fibres: nothing under the resin is matt.
  (*o).s.base = mix((*o).s.base, vec3f(.003, .003, .0033), share);
  (*o).s.metal = 0;
  (*o).s.dielectric = .065;
  (*o).s.rough = .39;
  // Satin lacquer: what the paint shop left bare is rubbed down, not polished.
  (*o).film = varnish(1, .5 * in.material.x, n);
  if (!FINE) { return; }
  // Bundles of 2.8 mm, laid along the axes that the part follows most. They fade while one still covers three pixels: smaller ones
  // would flicker, and the highlight of the resin over them is as wide as all of theirs together.
  let seen = 1 - smoothstep(.0004, .0009, footprint);
  let seam = select(9., abs(abs(in.local.x) - .8), in.kind == FRONT_WING);
  (*o).s.dielectric *= 1 - .5 * stroke(seam, .0012, footprint);
  if (seen <= 0) { return; }
  let face = abs(cross(slant.lx, slant.ly));
  let first = face.x > max(face.y, face.z);
  let second = !first && face.y > face.z;
  let place = select(select(in.local.xy, in.local.xz, second), in.local.zy, first);
  // One cloth covers a part. Only the ends of the front wing have one of their own, laid at an angle.
  let turn = select(vec2f(1, 0), vec2f(.7071, .7071), in.kind == FRONT_WING && abs(in.local.x) > .8);
  let cloth = vec2f(dot(place, turn), dot(place, vec2f(-turn.y, turn.x)));
  // The axes of the part in the world. From derivatives of places a kilometre from the origin they would be grainy.
  let ahead = vec3f(in.car.y, 0, in.car.z);
  let left = vec3f(ahead.z, 0, -ahead.x);
  let warp = select(left, ahead, first) * turn.x + select(vec3f(0, 1, 0), ahead, second) * turn.y;
  let fibre = normalize(warp - n * dot(warp, n) + vec3f(1e-12, 0, 0));
  let side = cross(n, fibre);
  let weave = twill(cloth / .0028);
  let thread = select(fibre, side, weave.w > .5);
  let beside = cross(n, thread);
  // Only this near do the threads shine in streaks of their own.
  (*o).s.fibre = fibre * seen;
  (*o).s.lay = mix(.5, 1 - weave.w, seen);
  // A bundle is crowned across itself and dives under its neighbours at both ends.
  (*o).s.n = normalize(n + (beside * weave.x * .26 + thread * weave.y * .24) * seen);
  (*o).s.dielectric *= mix(1, weave.z * 1.12, seen);
}
fn paint(o: ptr<function, Finish>, in: Fragment, footprint: f32, flaky: bool) {
  let flakes = in.material.y;
  // Pigment under varnish has no surface of its own to mirror anything. Only the flakes in it do.
  (*o).s.dielectric = .004;
  (*o).s.rough = mix(.5, .36, flakes);
  if (flaky && flakes > .3) {
    let seen = (1 - smoothstep(.0005, .0016, footprint)) * flakes;
    if (seen > 0) {
      let cell = floor(in.local * 1700);
      let turn = vec3f(hash(cell.xy + cell.z), hash(cell.yz + cell.x * 1.7), hash(cell.zx + cell.y * 2.3)) - .5;
      (*o).s.n = normalize((*o).s.n + turn * .5 * seen);
    }
  }
  (*o).film = varnish(1, clamp(in.material.x, .045, .5), (*o).s.face);
}
// The halo: a titanium tube in black tape, and over it from outside a satin fairing in five pieces.
fn halo(o: ptr<function, Finish>, l: vec3f, footprint: f32) {
  let up = (*o).s.n.y;
  let side = abs(l.x);
  let along = atan2(l.x, l.z + .05) * .4;
  // The edge of the fairing runs low along the inside, 27 mm from the middle of the tube. The pillar has none.
  let edge = select((up + .28) * .027, .02, side < .03 && l.y < .85);
  let cut = select(min(abs(side - .062) * 1.1, abs(side - .222) * 2.45), 9., edge < 0);
  let seam = max(stroke(edge, .0011, footprint), stroke(cut, .0011, footprint));
  let taped = saturate(.5 - edge / footprint);
  let lap = (fract((along + up * .011) / .034) - .5) * .034;
  let fold = stroke(lap, .0012, footprint) * taped * (1 - smoothstep(.0012, .003, footprint));
  (*o).s.base = mix((*o).s.base, vec3f(.011) * (1 + .9 * fold), taped);
  (*o).s.rough = mix((*o).s.rough, .8, taped);
  (*o).s.dielectric = mix((*o).s.dielectric, .03, taped);
  (*o).film.share *= 1 - .92 * taped;
  let head = saturate((.0032 - length(vec2f(abs(cut - .009), edge - .009))) / footprint + .5) * (1 - taped) * f32(side > .03);
  (*o).s.base = mix((*o).s.base, vec3f(.3), head) * (1 - .85 * seam);
  (*o).s.metal = mix((*o).s.metal, 1, head);
  (*o).s.rough = mix((*o).s.rough, .4, head);
  (*o).film.share *= 1 - max(seam, head);
}
// How far a place lies from the edge of the cockpit's opening: 1 on it, more outside. As opening() in car/body.ts.
fn mouth(l: vec3f) -> f32 {
  let ahead = (l.z - .275) / .445;
  let q = abs(vec2f(l.x / (.212 * (1 - .13 * max(0, ahead))), ahead));
  return pow(q.x, 2.7) + pow(q.y, 2.7);
}
// Inside it: the head rest is foam in black leather with a seam along its top, the lining bare cloth under resin.
fn trim(o: ptr<function, Finish>, in: Fragment, footprint: f32) {
  let l = in.local;
  // By how rough body.ts says they are.
  if (in.material.x < .76) { return; }
  let near = 1 - smoothstep(.0006, .0016, footprint);
  if (in.material.x > .8) {
    let weave = twill(vec2f(l.z, l.y + l.x) / .0042);
    (*o).s.base = vec3f(.004) * (1 + .7 * (weave.z - .8 + .5 * weave.w) * near);
    (*o).film = varnish(.7, .4, (*o).s.n);
    return;
  }
  let grain = noise(vec2f(l.x + l.y, l.z) * 900) - .5;
  let edge = ((*o).s.n.y - .72) * .055;
  let line = stroke(edge, .0016, footprint);
  let stitch = max(stroke(edge - .0042, .0009, footprint), stroke(edge + .0042, .0009, footprint)) * mix(.55, step(.42, fract((l.z - l.x * .4) / .0052)), 1 - smoothstep(.001, .003, footprint));
  (*o).s.base = vec3f(.0125, .0123, .0122) * (1 + .5 * grain * near) * (1 - .85 * line) + .1 * stitch;
  (*o).s.rough = .62;
  (*o).relief += vec3f(1, .6, 0) * grain * .22 * near;
}
// Joints of the bodywork: a gap of 1.3 mm with a lighter edge, and countersunk heads 14 mm beside it. The same places on every car.
fn joints(o: ptr<function, Finish>, in: Fragment, footprint: f32) {
  let l = in.local;
  let side = abs(l.x);
  let pod = side > .375 && l.z < .45;
  // Rings round the body: both ends of the nose, the engine cover, the pods.
  let rings = select(select(select(vec2f(.79, 1.42), vec2f(2.36, 9), l.z > 1.9), vec2f(-.62, -1.72), l.z < .45), vec2f(-.34, .36), pod);
  if (side < .34 && l.z > .1 && l.z < 1.08 && l.y > select(.69, .757, l.z < .45)) { halo(o, l, footprint); return; }
  if (side > .46 && l.y > .69 && l.z > .6) {
    // Back half of a mirror's housing, held by one screw on top.
    let seam = stroke(l.z - .7075, .0012, footprint);
    let head = saturate((.0036 - length(l.xz * vec2f(sign(l.x), 1) - vec2f(.573, .7))) / footprint + .5) * f32(l.y > .74);
    (*o).s.base = mix((*o).s.base, vec3f(.36), head) * (1 - .9 * seam);
    (*o).s.metal = mix((*o).s.metal, 1, head);
    (*o).film.share *= 1 - max(seam, head);
    return;
  }
  let ahead = l.z - select(rings.x, rings.y, abs(l.z - rings.y) < abs(l.z - rings.x));
  var gap = abs(ahead);
  // Hatches on top: chassis, foot of the nose, each pod.
  if (l.z < .9 && l.z > -.25 && l.y > .6 && side < .34) {
    // Screws hold the rim of the cockpit, 17 mm outside its edge.
    let ahead = (l.z - .275) / .445;
    let ring = mouth(l);
    if (ring < 1.6) {
      let at = round(atan2(sign(ahead) * pow(abs(ahead), 1.35), pow(side / (.212 * (1 - .13 * max(0, ahead))), 1.35)) * 4.4563) / 4.4563;
      let place = vec2f((.212 + .017) * (1 - .13 * max(0, sin(at))) * pow(max(cos(at), 0), .74), .275 + (.445 + .017) * sign(at) * pow(abs(sin(at)), .74));
      let far = length(vec2f(side, l.z) - place);
      let head = saturate((.0034 - far) / footprint + .5);
      (*o).s.base = mix((*o).s.base, vec3f(.36, .36, .37), head) * (1 - .8 * stroke(far - .0037, .001, footprint));
      (*o).s.metal = mix((*o).s.metal, 1, head);
      (*o).s.rough = mix((*o).s.rough, .38, head);
      (*o).film.share *= 1 - head;
    }
  }
  if (l.z > .8 && l.z < .93 && l.y > .6) {
    // Where marshals find the switches: E puts the fire out, N lets the car roll.
    let q = vec2f(-l.x * sign(l.x) + .118, l.z - .868) * vec2f(sign(l.x), 1);
    let far = length(q);
    if (far < .025) {
      let first = l.x > 0;
      let letter = saturate((.75 - stroked(select(23u, 14u, first), vec2f(q.x, q.y) / .0036 + vec2f(2, 3))) * .0036 / footprint + .5);
      let disc = saturate((.02 - far) / footprint + .5);
      let hue = vec3f(.5, .02, .015);
      (*o).s.base = mix((*o).s.base, mix(mix(hue, vec3f(.62), saturate((.0172 - far) / footprint + .5)), hue, letter), disc);
      (*o).s.metal *= 1 - disc;
    }
  }
  let hatch = select(select(vec4f(0, 1.1, .07, .13), vec4f(0, 1.96, .052, .1), l.z > 1.5), vec4f(.56, .02, .07, .15), pod);
  let off = vec2f(side - hatch.x, l.z - hatch.y);
  let q = abs(off) - hatch.zw + .02;
  let lid = length(max(q, vec2f(0))) + min(max(q.x, q.y), 0) - .02;
  let on = l.y > select(.4, .3, l.z > 1.5) && (pod || l.z > .85);
  if (on) { gap = min(gap, abs(lid)); }
  if (gap > .021) { return; }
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
// Paint on a wing element ends short of its edges, tips and roots: what is left is bare carbon. 1 where it is. The mesh tells how far
// inside its painted field a place lies, see pack() in mesh.ts. Parts that have none are painted all over.
fn bareEdge(in: Fragment, footprint: f32) -> f32 {
  return select(0., saturate((.5 - in.material.w) * .2 / footprint + .5), in.material.w > 0);
}
// The stones that the cars ahead throw up: what faces them loses flakes of paint, down to the primer, with a lighter rim.
// The front wing is bolted to its nose and its endplates: a joint beside each, and a row of countersunk screws along it. Rubber from the
// cars ahead sticks to what faces up.
fn wingJoints(o: ptr<function, Finish>, l: vec3f, footprint: f32) {
  if ((*o).s.n.y < .3) { return; }
  let side = abs(l.x);
  let seam = max(stroke(side - .862, .0011, footprint), stroke(side - .2 - .35 * (3.1 - l.z) * f32(l.z > 2.94), .0011, footprint) * f32(l.z > 2.86));
  let hole = vec2f(side - .85, (fract(l.z / .052) - .5) * .052);
  let head = saturate((.0031 - length(hole)) / footprint + .5);
  let dark = saturate((.0042 - length(hole)) / footprint + .5) - head;
  (*o).s.base = mix((*o).s.base, vec3f(.22), head * .8) * (1 - .9 * max(seam, dark));
  (*o).film.share *= 1 - max(max(seam, dark), .6 * head);
  (*o).s.dielectric *= 1 - .8 * max(seam, dark);
  let q = vec2f(l.x, l.z) / .021;
  let cell = floor(q);
  if (hash(cell + 5.1) < .12) {
    let at = fract(q) - vec2f(.3 + .4 * hash(cell + 1.3), .3 + .4 * hash(cell + 8.9));
    let long = vec2f(at.x, at.y * mix(.3, 1, hash(cell + 2.2)));
    let stuck = saturate((.0004 + .0021 * hash(cell + 3.3) - length(long) * .021) / footprint + .5);
    (*o).s.base = mix((*o).s.base, vec3f(.021, .02, .019), stuck);
    (*o).film.share *= 1 - .95 * stuck;
    (*o).s.rough = mix((*o).s.rough, .85, stuck);
  }
}
fn chips(o: ptr<function, Finish>, l: vec3f, stint: f32, footprint: f32) {
  let front = smoothstep(1.5, 2.6, l.z) + f32(l.y > .84 && l.z > .3) + f32(abs(l.x) > .46 && l.z > .54 && l.z < .62);
  if (front <= 0) { return; }
  let q = vec2f(l.x + l.y * .7, l.z + l.y * .3) / .034;
  let cell = floor(q);
  if (hash(cell + 3.7) > .1 * front * stint) { return; }
  let at = fract(q) - vec2f(.35 + .3 * hash(cell), .35 + .3 * hash(cell + 17.3));
  let own = hash(cell + 41.7);
  let ragged = 1 + .5 * sin(at.x * 37 + own * 60) * sin(at.y * 41 + own * 90);
  let size = (.0016 + .0042 * own) * ragged;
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
  let front = in.vehicle < 4;
  let across = l.x + select(-1., 1., left) * select(.025, .0275, front);
  let half = select(.2025, .1525, front);
  let speed = abs(in.car.w);
  // What turns with the wheel blurs into rings.
  let turns = speed * SHUTTER_OPEN / 2.262;
  let still = 1 - smoothstep(.01, .05, turns);
  let around = atan2(l.y, l.z) / 6.2832;
  let tread = smoothstep(.342, .348, radius);
  let near = (1 - smoothstep(.0015, .006, footprint)) * still;
  // Laps on this set, how worn it is, and what it picked up: tyreState() in pose.ts.
  let laps = floor(in.car.y / 256) / 8;
  let worn = floor(in.car.y) % 256 / 255;
  let fresh = (1 - smoothstep(0, .25, laps)) * (1 - smoothstep(0, .01, worn));
  let kind = in.car.z;
  // The side: black, with rings from the mould, and between the two arcs of the coloured band the size of the tyre in the same colour.
  var base = vec3f(.0095, .0097, .0102);
  var rough = .58;
  var dent = 0.;
  if (FINE && tread < 1 && footprint < .004) {
    dent = (stroke(radius - .2705, .002, footprint) - stroke(radius - .2755, .002, footprint) + stroke(radius - .331, .0024, footprint) - stroke(radius - .3375, .0024, footprint)) * .4;
    // A pale label by the rim, a strip of black and white bars.
    let tag = saturate((.0085 - abs(radius - .2825)) / footprint + .5) * saturate((.0075 - abs(around - .02)) * 1.8 / footprint + .5);
    let bars = mix(.55, step(.45, hash(vec2f(floor(around * 1500), 3))), 1 - smoothstep(.0004, .0012, footprint));
    base = mix(base, vec3f(.3 * bars + .01), tag * near);
  }
  let outside = l.x * select(-1., 1., left) > 0;
  if (outside && tread < 1) {
    var band = saturate((.0115 - abs(radius - .3015)) / footprint + .5) * smeared(around + .056, 2, .2276, turns + footprint / 1.9);
    if (FINE && footprint < .008) {
      let along = (fract((around - .0578) * 2) - .5) * .5;
      let ink = .31 * f32(abs(radius - .3015) < .0135) * smeared(around - .2398, 2, .136, turns + footprint / 1.9);
      let place = vec2f(along * 1.894 * select(-1., 1., left), radius - .3015) / .0042;
      let sharp = still * f32(abs(along) < .072 && abs(radius - .3015) < .018);
      var letter = 0.;
      if (sharp > 0) {
        var size = REAR_SIZE;
        if (front) { size = FRONT_SIZE; }
        letter = saturate((.68 - written(size, place)) * .0042 / footprint + .5);
      }
      band += mix(ink, letter, still);
    }
    base = mix(base, in.signals.rgb * .85, saturate(band));
    rough = mix(rough, .6, saturate(band));
  }
  // The tread: new it has the sheen of the mould, after the first corners it is ground matt and grey.
  var ground = mix(vec3f(.0295, .03, .031), vec3f(.017, .0172, .018), fresh);
  var matt = mix(.92, .5, fresh);
  let used = tread * (1 - fresh);
  let edge = smoothstep(half * .72, half, abs(across));
  // Dust lies thickest on the shoulders, which do not touch the road on a straight.
  var dusty = 0.;
  if (tread > 0) {
    ground *= 1 + .12 * edge * worn;
    if (FINE && used > 0) {
      // Every stone it ran over left a mark along the way it rolls. They run together into rings, and those one sees at any speed.
      let broad = noise(vec2f(across * 41, 3.7)) - .5;
      let fine = (noise(vec2f(across * 260, 9.1)) - .5) * (1 - smoothstep(.0015, .005, footprint));
      dusty = used * saturate(.1 + .5 * edge + .55 * broad + .35 * fine);
      ground *= 1 + used * (.5 * broad + .45 * fine);
    }
    if (FINE && near > 0) {
      ground *= 1 + .1 * sin(across * 1900) * sin(across * 773) * (1 - smoothstep(.0008, .002, footprint));
      // Flecks drawn out along the way it runs, holes that show the wear, ridges of torn rubber on a tired tyre.
      let round = vec3f(0, l.z, -l.y) / radius;
      let grain = noise(vec2f(across * 300, around * 210)) - .5;
      let coarse = noise(vec2f(across * 95, around * 260)) - .5;
      let hole = vec2f(fract(across / (half * .25) + .5) - .5, fract(around * 35) - .5) * vec2f(half * .25, .0646);
      let torn = smoothstep(.3, .8, worn) * smoothstep(.05, .3, coarse) * (.4 + .6 * edge);
      ground *= 1 + near * ((.55 * grain + .5 * coarse) * (1 - fresh) - .8 * saturate((.0025 - length(hole)) / footprint + .5) * f32(kind < .5) - .3 * torn);
      (*o).relief += round * torn * grain * 3 * near;
    }
    let slow = still * used * (1 - smoothstep(.002, .006, footprint));
    if (FINE && slow > 0) {
      // Crumbs of rubber that it picked up off the line, most of them on the shoulders: blacker than the tread and shiny, half a
      // centimetre and more. Grit sticks between them.
      let road = vec2f(across, around * 2.262);
      let q = road / vec2f(.0165, .0174);
      let cell = floor(q);
      let own = vec3f(hash(cell), hash(cell + 17.3), hash(cell + 41.7));
      let at = (fract(q) - .35 - .3 * own.xy) * vec2f(.0165, .0174);
      let size = (.0014 + .0052 * own.z * own.z * own.z) * (.75 + .6 * noise(road * 420));
      let far = length(at * vec2f(1, .7)) / size;
      let crumb = saturate((1 - far) * size / footprint + .5) * f32(fract(own.x * 37 + own.y * 11) < .22 + .5 * edge) * slow;
      ground *= 1 - .4 * crumb;
      matt -= .3 * crumb;
      (*o).relief += (vec3f(-at.x, 0, 0) - vec3f(0, l.z, -l.y) / radius * at.y) / size * min(1, far * far) * 1.3 * crumb;
      let grit = hash(floor(road / .0058) + 5.1);
      let speck = saturate((.0006 + .0011 * fract(grit * 91) - length((fract(road / .0058) - .5) * .0058)) / footprint + .5) * f32(grit < .035);
      ground = mix(ground, vec3f(.3, .29, .27), speck * slow);
    }
    ground = mix(ground, vec3f(.062, .058, .052), .55 * dusty);
    if (kind > .5) {
      // A groove shows by its shadow, not by its colour.
      var shadow = select(.05, .1, kind > 1.5);
      let seen = still * (1 - smoothstep(.004, .012, footprint));
      if (FINE && seen > 0) {
        let cut = groove(across, around * 2.262, half, kind > 1.5);
        shadow = mix(shadow, .5 * cut.x, seen);
        (*o).relief += vec3f(cut.y, vec2f(l.z, -l.y) / radius * cut.z) * .9 * seen;
      }
      ground *= 1 - shadow;
    }
  }
  (*o).relief += vec3f(0, l.yz) / radius * dent;
  (*o).s.base = mix(base, ground, tread);
  (*o).s.rough = mix(rough, matt, tread);
  // The pits of a ground tread swallow half of what it would mirror.
  (*o).s.dielectric = mix(.045, .02, used);
  // Water on it: a film that the road wipes off again and again. A dry tread has the sheen of worn rubber: nothing from above, the sky at
  // a grazing angle.
  let water = .8 * smoothstep(.1, .6, f.wet);
  (*o).film = Film(max(water, .75 * used * (1 - dusty)), .02, mix(mix(.52, .2, water), .34, tread * water), (*o).s.face);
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
    if (!FINE) { return; }
    // Eight small holes and the valve.
    let hole = saturate((.0055 - abs(radius - .181)) / footprint + .5) * smeared(around + .0043, 8, .0086, turns + footprint / 1.14)
      + saturate((.0145 - abs(radius - .167)) / footprint + .5) * smeared(around + .23, 1, .0276, turns + footprint / 1.05);
    (*o).s.base *= 1 - hole;
    (*o).film.share *= 1 - .95 * hole;
  } else if (FINE && radius < .0465 && radius > .026) {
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
    var streaks = .5;
    if (FINE && low + behind + plates > 0) { streaks = noise(vec2f(l.z * 1.7 + l.x * 2, l.y * 38 + l.x * 23)); }
    settled = low * (.25 + .75 * streaks) + behind * .4 * streaks + plates * (.3 + .5 * streaks) + .06;
  } else {
    // Wheels: dust of the brakes in every corner, thrown outwards in streaks. They have been on the car before, and nobody polishes them.
    let radius = length(l.yz);
    let turns = abs(in.car.w) * SHUTTER_OPEN / 2.262;
    var streaks = .5;
    if (FINE && turns < .05) { streaks = mix(noise(vec2f(atan2(l.y, l.z) * 23, radius * 14)), .5, smoothstep(.01, .05, turns)); }
    settled = .3 + 1.1 * smoothstep(.17, .199, radius) * smoothstep(.236, .215, radius) + .7 * smoothstep(.125, .095, radius) + .8 * (streaks - .3) * smoothstep(.08, .16, radius);
  }
  let age = select(max(stint, .55), stint, in.vehicle == 1);
  let share = saturate(settled * age * (1 - .7 * f.wet)) * .85;
  let dust = select(vec3f(.03, .027, .0245), vec3f(.105, .09, .072), in.vehicle == 1);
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
fn beads(o: ptr<function, Finish>, in: Fragment, slant: Slant, footprint: f32) {
  let l = in.local;
  let wet = saturate(f.wet * 1.5);
  // A film of water fills the pores of a matt lacquer, and lies on what has no lacquer wherever that faces the rain.
  (*o).film.rough = mix((*o).film.rough, min((*o).film.rough, .11), wet * .6);
  if ((*o).film.share == 0) { (*o).film = Film(wet * .85 * smoothstep(-.1, .5, (*o).s.n.y), .02, .2, (*o).s.n); }
  // Laid out over the ground, and up what stands on it, whichever way it leans: else drops drew out into scratches where the two undid each other.
  let faces = cross(slant.lx, slant.ly);
  var rise = select(vec2f(.73), vec2f(-.73), faces.xz * faces.y > vec2f(0));
  // What faces the driver is a plane of its own.
  if (abs(faces.z) > .8 * length(faces) && (in.kind != PAINT || abs(l.x) > .46)) { rise = vec2f(0, sign(rise.y)); }
  let q = l.xz + l.y * rise;
  let fast = smoothstep(8, 40, abs(in.car.w));
  var drop = vec3f(0);
  let seen = 1 - smoothstep(.0012, .0034, footprint);
  if (FINE && seen > 0) {
    // A place holds either one large drop, which has taken in its neighbours, or a dozen small ones.
    let large = vec2f(.0184, .0192);
    let single = hash(floor(q / large) + 9.1) < mix(.5, .2, fast);
    let size = select(large / vec2f(4, 3), large, single);
    let clear = select(1 - smoothstep(.0005, .0013, footprint), seen, single);
    if (clear > 0) { drop = standing(q / size, size, wet * select(.85, 1., single)) * clear; }
    // What runs: one rivulet to 34 mm, winding, broken into runs that creep back along the car. On the thin parts around the driver,
    // which lie across the wind, there is no way for one to run.
    let around = (l.y > select(.69, .757, l.z < .45) && l.z > .1) || in.kind != PAINT;
    let lane = q.x / .034 + .25 * sin(q.y * 7 + 3 * sin(q.x * 11 + q.y * 3));
    let own = hash(vec2f(floor(lane), 5.));
    let beside = (fract(lane) - .5) * .034;
    let wide = .0011 + .0012 * own;
    if (abs(beside) < wide && !around) {
      let past = q.y * 5 + f.time * (.6 + .75 * own) + own * 40;
      let run = smoothstep(.15, .45, sin(past) * sin(past * .43 + 1)) * fast * wet;
      drop = vec3f(-beside / wide * 1.1, 0, 1) * run * seen;
    }
  }
  (*o).relief = vec3f(1, rise.x, 0) * drop.x + vec3f(0, rise.y, 1) * drop.y;
  // A drop is a lens: the paint in it is dark on one side and lit on the other, and the lacquer under it is smooth.
  (*o).s.base *= 1 + .5 * drop.x * f32(drop.z > 0) - .12 * drop.z;
  (*o).film.rough = mix((*o).film.rough, .05, drop.z);
  // Those too small to see still blur what the car mirrors.
  (*o).film.rough = max((*o).film.rough, .13 * wet * smoothstep(.0005, .003, footprint));
}
// A place on the steering wheel as its driver sees it: to the right of its middle, above it, and away from him. STEERING in contract.ts.
fn onWheel(l: vec3f) -> vec3f {
  let d = l - vec3f(0, .625, .61);
  return vec3f(-d.x, d.y * .9553 + d.z * .2955, d.z * .9553 - d.y * .2955);
}
// Its face: carbon under a clear coat with what is printed on it, and grips of black suede with a seam.
fn steeringFace(o: ptr<function, Finish>, in: Fragment, footprint: f32) {
  (*o).s.metal = in.material.y;
  if (!FINE || footprint > .003) { return; }
  let at = onWheel(in.local);
  if (abs(in.material.y - .12) < .005) {
    (*o).s.base = vec3f(.0035);
    (*o).s.metal = 0;
    let seen = 1 - smoothstep(.0006, .0012, footprint);
    let weave = twill(at.xy / .0021);
    (*o).s.base *= 1 + 1.6 * (weave.z - .8 + .5 * weave.w) * seen;
    (*o).film = varnish(.8, .32, (*o).s.n);
    if (at.z < -.0105) {
      let ink = saturate((.00034 - printed(at.xy)) / footprint + .5);
      (*o).s.base = mix((*o).s.base, vec3f(.62), ink);
      (*o).film.share *= 1 - .7 * ink;
    }
  } else if (in.material.x > .7 && abs(at.x) > .085) {
    let nap = noise(in.local.yx * 1500 + in.local.z * 900) - .5;
    let seam = abs(at.x) - .1335 + .16 * abs(at.y + .005) * abs(at.y + .005) * 20;
    let stitch = stroke(seam, .0009, footprint) * step(.35, fract(at.y / .0042));
    (*o).s.base = (*o).s.base * (1 + .8 * nap * (1 - smoothstep(.0005, .0014, footprint))) * (1 - .6 * stroke(seam, .0026, footprint)) + .16 * stitch;
    (*o).s.rough = .95;
  }
}
// The display on the steering wheel and the row of shift lights over it. Light in thousands of cd/m2.
fn display(in: Fragment, footprint: f32) -> vec3f {
  let at = onWheel(in.local).xy;
  let revs = in.car.y;
  if (at.y > .04) {
    // Fifteen, from the outside green over red to blue, and all of them blink when it is time.
    let k = clamp(floor((at.x + .05) / .1 * 15), 0, 14);
    let spot = length(vec2f(at.x + .05 - (k + .5) * .1 / 15, at.y - .0475));
    let time = saturate((revs - 9.6) / 2.1) * 15;
    let on = select(f32(k < time), step(.5, fract(f.time * 9)), time >= 14.9);
    let lamp = select(select(vec3f(.05, .2, 1.6), vec3f(2.2, .03, .02), k < 10), vec3f(.05, 1.2, .1), k < 5);
    return lamp * on * (saturate((.0024 - spot) / footprint + .5) * 6 + .5 * saturate(1 - spot / .0045));
  }
  let q = at - vec2f(0, .01);
  let side = sign(q.x);
  let outer = abs(q.x) > .0132;
  let energy = f.dash.x;
  let known = f.dash.y < 90;
  let white = vec3f(.9);
  // Which field is it? Each holds one line of signs: their middle, metres to a unit, colour, and what lies behind them.
  var text = Phrase(vec2u(63, 0), 1);
  var middle = vec2f(0, .0005);
  var unit = .0043;
  var ink = vec3f(1, .8, .08);
  var ground = vec3f(.004, .005, .007);
  if (q.y < -.0195) {
    // Along the foot the charge of the battery.
    let bar = f32(abs(q.y + .0229) < .0021 && abs(q.x) < .0445);
    return ground + bar * select(vec3f(.05), select(vec3f(.05, .75, .16), vec3f(.75, .1, .9), f.dashLit.y > .5), (q.x + .0445) / .089 < energy);
  }
  if (!outer) {
    if (q.y > .0165) {
      // The flap of the rear wing is open.
      middle.y = .0212;
      unit = .0008;
      text = DRS;
      ink = mix(vec3f(.13), vec3f(.01), f.dashLit.x);
      ground = mix(ground, vec3f(.05, .9, .2), f.dashLit.x * f32(abs(q.x) < .0105 && abs(q.y - .0212) < .0035));
    } else if (in.car.z > 0) { text = number(u32(in.car.z)); } else { text.signs.x = select(SIGN_N, SIGN_R, in.car.z < 0); }
  } else if (q.y > .0155) {
    middle = vec2f(.0302 * side, .0207);
    unit = .00062;
    ink = vec3f(.42, .5, .6);
    text = KMH;
    if (side > 0) { text = DELTA; if (!known) { text = LAP; } }
  } else if (q.y > -.0035) {
    middle = vec2f(.0302 * side, .0062);
    ink = white;
    if (side < 0) {
      unit = .0019;
      text = number(u32(abs(in.car.w) * 3.6));
    } else if (known) {
      // Seconds behind the best lap, in hundredths.
      unit = .00118;
      let late = u32(min(abs(f.dash.y), 9.99) * 100);
      text = Phrase(vec2u(select(SIGN_MINUS, SIGN_PLUS, f.dash.y >= 0) | ((late / 100) << 6) | (SIGN_POINT << 12) | ((late / 10 % 10) << 18) | ((late % 10) << 24), 0), 5);
      ink = select(vec3f(.08, .95, .25), vec3f(1, .16, .08), f.dash.y >= 0);
    } else {
      unit = .00096;
      let tenths = u32(clamp(f.dash.w, 0, 599) * 10);
      text = Phrase(vec2u((tenths / 600) | (SIGN_COLON << 6) | ((tenths / 100 % 6) << 12) | ((tenths / 10 % 10) << 18) | (SIGN_POINT << 24), tenths % 10), 6);
    }
  } else if (side < 0) {
    // Four tyres, by how hot they are: blue, green, red.
    let cell = vec2f(q.x + .0302, q.y + .0115);
    let place = vec2f(.0083, .0038) * sign(cell);
    let heat = f.treads[select(0, 1, cell.x > 0) + select(2, 0, cell.y > 0)];
    middle = vec2f(-.0302, -.0115) + place;
    unit = .00088;
    text = number(u32(max(heat, 0)));
    let box = all(abs(cell - place) < vec2f(.0078, .0034));
    ground = mix(ground, mix(mix(vec3f(.05, .25, 1), vec3f(.05, .7, .15), smoothstep(65, 85, heat)), vec3f(1, .1, .04), smoothstep(108, 125, heat)), f32(box));
    ground *= select(1, .6, box);
    ink = select(vec3f(0), vec3f(1), box);
  } else {
    middle = vec2f(.0302, -.0115);
    unit = .0017;
    ink = vec3f(.2, .85, .95);
    if (energy >= 0) { text = number(u32(round(energy * 100))); } else { text = Phrase(vec2u(SIGN_MINUS | (SIGN_MINUS << 6), 0), 2); }
  }
  let rule = stroke(abs(q.x) - .0132, .0004, footprint) + stroke(q.y + .0193, .0004, footprint) + (stroke(q.y + .0035, .0004, footprint)) * f32(outer);
  return mix(ground, ink, saturate((.66 - written(text, (q - middle) / unit)) * unit / footprint + .5)) + .1 * rule;
}
// The lenses of the rear lights: how much of one lies here, and its light with a bright core. Fifteen round ones of 25 mm make up
// the panel in the middle, a row of short bars each strip on an endplate. From afar one sees their mean, which is 1.
fn lenses(l: vec3f, footprint: f32) -> vec2f {
  if (!FINE) { return vec2f(.5, 1); }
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

fn finishOf(in: Fragment, slant: Slant, footprint: f32, parts: u32) -> Finish {
  let only = parts & WHOLE;
  let body = (parts & (PAINTED | WOVEN | EDGED | OTHER)) > 0;
  let turning = (parts & WHEELS) > 0 && in.vehicle >= 2 && in.vehicle <= 5;
  var o: Finish;
  o.s = surfaceOf(in);
  o.film = Film(0, .045, .1, o.s.n);
  // The cover of a wheel goes the way of its metal: one call of wheelFace() makes the shader a tenth shorter than two.
  var kind = select(in.kind, 0u, turning && in.kind == CARBON);
  if (only == PAINTED || only == WOVEN || only == EDGED) { kind = PAINT; }
  if (only == TYRES) { kind = RUBBER; }
  // How long the car has been out: dust and chips.
  let stint = 1 - exp(-(90 + f.time) / 1500);
  switch (kind) {
    case PAINT, CARBON, FLAP, FRONT_WING, REAR_WING: {
      if (turning) {
        paint(&o, in, footprint, false);
      } else if (body) {
        // The wings have kinds of their own to move by. Bare carbon has a metalness of .12 in geometry.ts, no paint has.
        var bare = 0.;
        if (only == WOVEN) { bare = 1; } else if ((parts & EDGED) > 0) { bare = select(bareEdge(in, footprint), 1, abs(in.material.y - .12) < .005); }
        if (bare < 1) {
          paint(&o, in, footprint, FINE);
          // The safety car is painted as well, but built otherwise.
          if (FINE && footprint < .007 && in.signals.y >= 0) {
            if ((parts & PAINTED) > 0 && kind == PAINT && in.vehicle == 1) { joints(&o, in, footprint); }
            chips(&o, in.local, stint, footprint);
          }
        }
        if (bare > 0) { carbonFibre(&o, in, slant, footprint, bare); }
        if (FINE && (parts & (WOVEN | EDGED)) > 0 && in.kind == FRONT_WING && in.material.y < .9 && footprint < .006) { wingJoints(&o, in.local, footprint); }
      }
    }
    case RUBBER: { if ((parts & TYRES) > 0) { rubber(&o, in, footprint); } }
    case GLASS: {
      o.s.metal = 0;
      o.s.base *= .3;
      o.film = varnish(1, .045, o.s.n);
    }
    case RAIN_LIGHT: {
      if ((parts & OTHER) > 0) {
        // Dark between the lenses, all of it behind one clear cover.
        o.s.base = mix(vec3f(.012), o.s.base, lenses(in.local, footprint).x);
        o.film = varnish(1, .06, o.s.n);
      }
    }
    case DISPLAY: {
      // etched against reflections
      o.s.base = vec3f(.004);
      o.film = varnish(.25, .3, o.s.n);
    }
    case VISOR: {
      if ((parts & OTHER) > 0) {
        // Thin layers of metal give each angle its colour.
        let angle = saturate(dot(o.s.n, o.s.v));
        o.s.base = in.color * (.5 + .5 * cos(6.2832 * (vec3f(1, .83, .67) * (.35 + .75 * angle) + vec3f(.1, .22, .36))));
        o.s.metal = 1;
        o.s.rough = .12;
        o.film = varnish(1, .045, o.s.n);
      }
    }
    case STEERING: { if ((parts & OTHER) > 0) { steeringFace(&o, in, footprint); } }
    case 0: {
      if (turning) { wheelFace(&o, in, footprint); }
      if ((parts & OTHER) > 0 && FINE && in.vehicle == 1 && footprint < .004 && in.local.y > .35 && in.local.z > -.2 && in.local.z < .75 && abs(in.local.x) < .27) { trim(&o, in, footprint); }
      if ((parts & OTHER) > 0 && in.vehicle == 1 && in.local.z < -2.19 && length(in.local.xy - vec2f(0, .503)) < .08) { tailpipe(&o, in); }
    }
    default: {}
  }
  if (kind != RUBBER && kind != GLASS && kind != VISOR && kind != BRAKE && kind != DISPLAY) { soil(&o, in, stint); }
  if (body && in.vehicle == 1) {
    if (FINE && f.wet > 0) { beads(&o, in, slant, footprint); }
    // So does the lower plane of the rear wing under its flap.
    let hidden = max(nestled(in.local), .8 * f32(in.kind == REAR_WING && in.local.y < .86));
    o.film.share *= 1 - .7 * hidden;
    o.film.rough = mix(o.film.rough, .6, hidden);
    o.s.rough = mix(o.s.rough, .85, hidden);
  }
  if (FINE && any(o.relief != vec3f(0))) {
    o.film.n = tilted(o.film.n, slant, o.relief);
    if (in.vehicle != 1) { o.s.n = o.film.n; }
  }
  o.s.face = o.film.n;
  return o;
}

// What the glass of a mirror shows its driver, see behind.ts: alpha is 1 / distance. What his own wheels throw up stands close behind him.
fn seenBehind(in: Fragment, relief: vec3f) -> vec3f {
  let right = in.local.x < 0;
  let at = vec2f(.5, .5) - (in.local.xy - vec2f(select(MIRROR.x, -MIRROR.x, right), MIRROR.y)) / MIRROR.zw;
  let place = at + relief.xy * vec2f(.05, .2);
  let step = .7 / vec2f(textureDimensions(behind));
  let layer = 2 * u32(f.slot) + u32(right);
  let light = .25 * (textureSampleLevel(behind, linearSampler, place + step * vec2f(1, .4), layer, 0) + textureSampleLevel(behind, linearSampler, place + step * vec2f(-.4, 1), layer, 0)
    + textureSampleLevel(behind, linearSampler, place - step * vec2f(1, .4), layer, 0) + textureSampleLevel(behind, linearSampler, place - step * vec2f(-.4, 1), layer, 0));
  let spray = f.wet * smoothstep(12, 60, abs(in.car.w)) * smoothstep(3., 45., 1 / max(light.a, .005));
  let grey = skylight.horizon.rgb * .8 + .12 * f.night;
  // Glass as behind the visor: it takes a little of the light.
  return mix(light.rgb, grey, .94 * spray) * .82;
}
fn carLight(in: Fragment, parts: u32) -> vec4f {
  let slant = Slant(dpdx(in.p), dpdy(in.p), dpdx(in.local), dpdy(in.local));
  let footprint = max(length(slant.px), length(slant.py));
  // Where the bodywork turns within a pixel it mirrors a wider part of the world: a highlight there may not flicker (Tokuyoshi, Kaplanyan 2019).
  let n = normalize(in.normal);
  let bend = min(.5 * (dot(dpdx(n), dpdx(n)) + dot(dpdy(n), dpdy(n))), .18);
  var o = finishOf(in, slant, footprint, parts);
  let rough = vec2f(o.s.rough, o.film.rough);
  let wide = sqrt(sqrt(rough * rough * rough * rough + bend));
  o.s.rough = wide.x;
  o.film.rough = wide.y;
  let s = o.s;
  let film = o.film;
  let road = in.car.x;
  var fall = falling(s, film);
  // The road under a car lies in its shadow: little comes back up from there. Least of all to a tyre, by the place it stands on.
  let tyre = (parts & TYRES) > 0 && ((parts & WHOLE) == TYRES || in.kind == RUBBER);
  let open = mix(select(.35, .1, tyre), 1, smoothstep(-.9, .5, s.n.y)) * mix(1, smoothstep(-.12, .42, s.p.y - road), f32(tyre) * .8);
  // Its surroundings are looked up once: in the lacquer, or in bare metal. On what is dull or lies under lacquer nobody can tell
  // them from the mean light of that side.
  let coated = film.share > 0;
  let ray = reflect(-s.v, s.n);
  // A front wing mirrors much of its own car.
  var own = 0.;
  if ((parts & (WOVEN | EDGED)) > 0 && in.kind == FRONT_WING) {
    let ahead = in.car.yz;
    let to = reflect(-s.v, film.n);
    own = ownCar(in.local, vec3f(to.x * ahead.y - to.z * ahead.x, to.y, dot(to.xz, ahead)), .03 + film.rough * film.rough);
  }
  var env = ambient(ray) * mix(.3, 1, smoothstep(-.6, .5, ray.y)) * select(1, open, tyre);
  var over = vec3f(0);
  if (own < 1 && (coated || s.rough * (1 - s.metal) < .36)) {
    let seen = about(s.p, select(ray, reflect(-s.v, film.n), coated), select(s.rough, film.rough, coated), road);
    if (coated) { over = seen; } else { env = seen; }
  }
  if (own > 0) {
    // Most of it is black, in the shade or not.
    let dark = .035 * (ambient(vec3f(0, 1, 0)) + skylight.sun.rgb * (.16 * max(f.sun.y, 0)));
    over = mix(over, dark, own);
    env = mix(env, dark, own);
  }
  fall.around *= open;
  let under = env * fall.share;
  let clear = film.share * mirrored(vec3f(film.f0), film.rough, saturate(dot(film.n, s.v))).x;
  over *= clear;
  // What gives off light comes last, see solid() in surface.wgsl.
  var glow = vec3f(0);
  if ((parts & (WHEELS | OTHER)) > 0) { glow = emission(in); }
  if ((parts & OTHER) > 0) {
    if (in.kind == RAIN_LIGHT) { glow *= lenses(in.local, footprint).y; }
    // The display dims itself at night.
    if (FINE && in.kind == DISPLAY && footprint < .004) { glow = display(in, footprint) * f.candela * mix(8., .14, f.night); }
  }
  var all = (fall.around + under) * (1 - clear) + fall.light + over + glow;
  if ((parts & OTHER) > 0 && f.behind > 0 && in.kind == 0 && in.vehicle == 1 && in.material.y > .99 && abs(in.local.x) > .46 && distance(in.p, f.eye) < 1.1) { all = seenBehind(in, o.relief); }
  var leaves = leaving(all, fall.around, under * dullness(s.rough) + over * dullness(film.rough));
  // Half the picture's pixels are too few to see how dark a slot of the front wing is. ownCar() knows, so none of it is taken away again
  // from bare carbon. By degrees: dust wears down what it mirrors, and with a limit pixels would jump as the race goes on.
  if ((parts & (WOVEN | EDGED)) > 0 && in.kind == FRONT_WING) { leaves.a *= 1 - smoothstep(.008, .02, s.dielectric); }
  if ((parts & OTHER) > 0 && in.kind == RAIN_LIGHT && in.signals.x > 0) { leaves.a = LAMP_ALPHA; }
  return leaves;
}
@fragment fn carPaint(in: Fragment) -> @location(0) vec4f { return carLight(in, PAINTED); }
@fragment fn carCarbon(in: Fragment) -> @location(0) vec4f { return carLight(in, WOVEN); }
@fragment fn carWing(in: Fragment) -> @location(0) vec4f { return carLight(in, EDGED); }
@fragment fn carTyre(in: Fragment) -> @location(0) vec4f { return carLight(in, TYRES); }
@fragment fn carWheel(in: Fragment) -> @location(0) vec4f { return carLight(in, WHEELS); }
@fragment fn carBody(in: Fragment) -> @location(0) vec4f { return carLight(in, OTHER); }
// The pillar of the halo, seen by its own driver. Each of his eyes has it in another place and sees what it hides from the other. A picture
// comes from one eye, so here what is behind it shows. Out of focus for eyes that look far ahead, it fades towards its edges.
const PILLAR = .35;
@fragment fn pillar(in: Fragment) -> @location(0) vec4f {
  let share = PILLAR * unhidden(in.clip) * smoothstep(0, .2, dot(normalize(in.normal), normalize(f.eye - in.p)));
  return vec4f(carLight(in, PAINTED).rgb * share, share);
}
