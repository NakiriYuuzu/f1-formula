// What stands beside the lap: concrete walls, steel rails, stacked tyres, wire fences. Their meshes say where along the lap a
// place is and how high above the road + 1. Where a mesh does not, that is below 1 and the wall itself has to do.
struct Place { at: vec2f, dx: vec2f, dy: vec2f, footprint: vec2f }
fn placeOn(in: Fragment, k: Slopes) -> Place {
  let known = in.material.y >= 1;
  let dx = select(k.wallDx, k.du, known);
  let dy = select(k.wallDy, k.dv, known);
  return Place(select(k.wall, in.material.xy - vec2f(0, 1), known), dx, dy, abs(dx) + abs(dy));
}
// Dirt from the road and the marks of cars.
fn scuffed(s: ptr<function, Surface>, at: vec2f) {
  let hit = smoothstep(.58, .8, noise(vec2f(at.x * .09, 3.))) * smoothstep(.5, .8, noise(vec2f(at.x * .8, at.y * 26))) * smoothstep(1, .55, at.y);
  let low = exp(-max(at.y, 0) * 5) * (.3 + .4 * noise(at * vec2f(1.3, 4)));
  let drips = smoothstep(.55, .9, noise(vec2f(at.x * 7, at.y * .35))) * .2;
  (*s).base = mix(mix((*s).base * (1 - drips), vec3f(.075, .066, .05), low), vec3f(.02), hit * .7);
}
fn barrier(s: ptr<function, Surface>, k: Slopes, place: Place) {
  concrete(s, k, 2.6);
  // Blocks of 4 m, chamfered where they meet.
  let joint = (abs(fract(place.at.x / 4) - .5) - .5) * -4;
  let blur = place.footprint.x;
  (*s).base *= 1 - .65 * (1 - smoothstep(.006, .012 + blur, joint)) * min(1, .02 / max(blur, .001));
  scuffed(s, place.at);
  (*s).rough = .88;
  (*s).metal = 0;
}
// Three beams of steel sheet above each other, each with two ribs, on posts every 2 m.
fn guardRail(s: ptr<function, Surface>, place: Place) {
  let beam = (place.at.y - .15) / .325;
  let t = fract(beam);
  let fp = place.footprint.y / .325;
  let near = 1 - smoothstep(.12, .45, fp);
  // Height of the ribs, 0..1, and how it changes upwards.
  let wave = (1 - cos(12.566 * min(t / .95, 1))) * .5;
  let slope = sin(12.566 * min(t / .95, 1)) * 1.5;
  let up = vec3f(0, 1, 0);
  (*s).n = normalize((*s).n - up * slope * near);
  let along = place.at.x;
  let spangle = noise(place.at * vec2f(31, 37)) - .5;
  let sheets = floor(along / 4 + .02) + floor(beam) * 7;
  var steel = vec3f(.47, .48, .49) * (.86 + .2 * hash(vec2f(sheets, 4.)) + .16 * spangle * (1 - smoothstep(.01, .05, place.footprint.x)));
  steel = mix(steel, vec3f(.23, .13, .07), smoothstep(.72, .95, noise(vec2f(along * 2.1, place.at.y * 9)) ) * .4);
  let crease = mix(1., .5 + .5 * wave, near) * (1 - .8 * smoothstep(.95 - fp, .97, t) * near);
  // The end of each sheet lies over the next one, with bolts through both.
  let end = (fract(along / 4) - .5) * 4 + 2;
  let bolts = 1 - smoothstep(.011, .016 + place.footprint.x, length(vec2f(min(abs(end - .1), abs(end - .2)), (abs(t / .95 - .5) - .0) * .325)));
  let lap = 1 - smoothstep(.004, .012 + place.footprint.x, end);
  let gap = beam < 0 ;
  let post = step(abs(fract(along / 2) - .5), .025);
  (*s).base = select(steel * crease * (1 - .5 * lap) * (1 - .55 * bolts), mix(vec3f(.018), steel * .25, post), gap);
  (*s).metal = select(.75, 0, gap);
  (*s).rough = .5 + .16 * spangle;
  if (!gap) { scuffed(s, place.at); }
}
// Columns of tyres, 0.21 m each. Their mesh is a smooth half cylinder.
fn tyreWall(s: ptr<function, Surface>, place: Place, color: vec3f) {
  let t = fract(place.at.y / .21) - .5;
  let near = 1 - smoothstep(.25, .9, place.footprint.y / .21);
  let row = floor(place.at.y / .21);
  let seed = hash(vec2f(row, floor(place.at.x / .62)));
  (*s).n = normalize((*s).n + vec3f(0, 1, 0) * (t * abs(t) * 7 * near));
  let tread = smoothstep(.28, .1, abs(t)) * (.5 + .5 * sin(place.at.x * 190 + 9 * abs(t) * sign(sin(place.at.x * 19)))) * (1 - smoothstep(.006, .02, place.footprint.x));
  (*s).base = color * (.7 + .5 * seed) * mix(1, .25, smoothstep(.36, .5, abs(t)) * near) * (1 - .45 * tread);
  (*s).rough = .74;
  (*s).metal = 0;
  scuffed(s, place.at);
}

// Share of a pixel that a wire covers. All in wires' distances: `off` from its middle, its width, the size of the pixel.
fn wire(off: f32, width: f32, footprint: f32) -> f32 {
  let half = .5 * footprint;
  let part = saturate((min(off + half, width * .5) - max(off - half, -width * .5)) / footprint);
  return mix(part, width, smoothstep(.45, 1., footprint));
}
// Diamonds of 70 mm of 4 mm wire. A picture of thin wires is mostly what is behind them, so they are blended over it, not cut out.
// They write no depth, by which the haze could know how near they are. So they are drawn after it, with their own.
@fragment fn fence(in: Fragment) -> @location(0) vec4f {
  var s = surfaceOf(in);
  let k = slopes(in, s.n);
  let place = placeOn(in, k);
  let both = vec2f(place.at.x + place.at.y, place.at.x - place.at.y) / .099;
  let size = max(abs(vec2f(place.dx.x + place.dx.y, place.dx.x - place.dx.y)) + abs(vec2f(place.dy.x + place.dy.y, place.dy.x - place.dy.y)), vec2f(1e-5)) / .099;
  let off = fract(both) - .5;
  let share = vec2f(wire(off.x, .057, size.x), wire(off.y, .057, size.y));
  var cover = 1 - (1 - share.x) * (1 - share.y);
  if (cover < .004) { discard; }
  // The air stage has no depth test. What share of the pixel is not hidden?
  var seen = 0.;
  for (var i = 0; i < SAMPLES; i++) { seen += step(textureLoad(sceneDepth, vec2i(in.clip.xy), i), in.clip.z) / f32(SAMPLES); }
  if (seen == 0) { discard; }
  cover *= seen;
  // Round wires: which side of one is this?
  let bend = clamp(off / .0285, vec2f(-1), vec2f(1)) * (1 - smoothstep(vec2f(.03), vec2f(.12), size));
  s.n = normalize(s.n + vec3f(0, 1, 0) * (bend.x * share.x - bend.y * share.y) * 1.2);
  s.base = vec3f(.33, .34, .35);
  s.rough = .5;
  s.metal = .6;
  return vec4f(mix(lit(s).rgb, skylight.horizon.rgb, hazeOver(length(f.eye - s.p))) * cover, cover);
}
