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
// Three beams of galvanised steel above each other, each with two ribs, on posts every 2 m. `colour`: of the zinc or of the paint on it.
fn guardRail(s: ptr<function, Surface>, place: Place, colour: vec3f) {
  let beam = (place.at.y - .15) / .325;
  let fp = place.footprint;
  // The ribs are 160 mm apart. Long before they are as narrow as a pixel they have to be their mean: a normal that swings from one
  // pixel to the next is a zebra, and flickers.
  let ribs = 1 - smoothstep(.018, .05, fp.y);
  let near = 1 - smoothstep(.006, .03, fp.x);
  let turn = sin(12.566 * beam);
  let wave = .5 - .5 * cos(12.566 * beam);
  (*s).n = normalize((*s).n - vec3f(0, 1, 0) * clamp(turn * 1.5, -1, 1) * .36 * ribs);
  let along = place.at.x;
  let painted = step(.08, max(max(colour.r, colour.g), colour.b) - min(min(colour.r, colour.g), colour.b)) + step(.6, colour.g);
  let sheet = hash(vec2f(floor(along / 4) + floor(beam) * 7, 4.));
  let spangle = (noise(place.at * vec2f(31, 37)) - .5) * near;
  // Zinc goes dull in patches, and rust comes where cars and mowers have been at it.
  let dull = noise(vec2f(along * .7, place.at.y * 2.3));
  let bare = colour * (.84 + .16 * sheet + .14 * dull + .12 * spangle);
  let rust = smoothstep(.74, .96, noise(vec2f(along * 1.7, place.at.y * 8))) * .22 * near;
  // In the hollow between its ribs and at its rims little of the sky is seen. Then the slit to the next beam.
  let hollow = mix(.88, .76 + .24 * wave, ribs);
  let slit = wire(fract(beam + .5) - .5, .045, max(fp.y / .325, .0001)) * step(.2, beam) * step(beam, 2.8);
  // The end of each sheet lies over the next one, with bolts through both.
  let end = fract(along / 4) * 4;
  let bolt = (1 - smoothstep(.012, .017 + fp.x, length(vec2f(min(abs(end - .1), abs(end - .22)), (abs(fract(beam) - .5) - .25) * .325)))) * near;
  let lap = (1 - smoothstep(.0, .012 + fp.x, end)) * min(1, .014 / max(fp.x, .0001));
  let post = step(abs(fract(along / 2) - .5), .028) * near;
  let under = beam < 0;
  (*s).base = select(mix(bare, vec3f(.2, .11, .06), rust) * hollow * (1 - .8 * slit) * (1 - .45 * lap) * (1 - .4 * bolt),
    mix(vec3f(.03, .032, .022), colour * .3, post), under);
  (*s).metal = select(.22 * (1 - min(painted, 1)), 0, under);
  (*s).rough = select(.56 - .12 * dull + .2 * spangle, .95, under);
  if (!under) { scuffed(s, place.at); }
}
// Conveyor belt before the tyres, sheet after sheet, bolted to the stacks behind it.
fn belt(s: ptr<function, Surface>, place: Place, colour: vec3f) {
  let along = place.at.x;
  let fp = place.footprint;
  let end = fract(along / 9.3) * 9.3;
  let near = 1 - smoothstep(.01, .05, fp.x);
  let bolt = (1 - smoothstep(.02, .026 + fp.x, length(vec2f((fract(along / .62) - .5) * .62, abs(abs(place.at.y - .5) - .32))))) * near;
  // It sags between the stacks that hold it.
  let sag = sin(along / .62 * 6.2832) * near;
  (*s).n = normalize((*s).n + cross(vec3f(0, 1, 0), (*s).n) * sag * .1);
  (*s).base = colour * (.8 + .3 * noise(vec2f(along * .5, place.at.y * 3))) * (1 - .6 * (1 - smoothstep(.0, .02 + fp.x, end)) * min(1, .03 / max(fp.x, .0001)));
  (*s).base = mix((*s).base, vec3f(.3), bolt * .6);
  (*s).rough = .7;
  (*s).metal = 0;
  scuffed(s, place.at);
}
// A printed board. `uv` on the sheet of circuit/signs.ts: distance to the letters, and how much of a texel they cover.
fn hoarding(s: ptr<function, Surface>, k: Slopes, uv: vec2f, colour: vec3f) {
  let size = vec2f(textureDimensions(signs));
  let at = textureSampleGrad(signs, tileSampler, uv, k.du, k.dv).rg;
  // Nearer than one texel a pixel the edges come from the distance, farther off from the means.
  let texels = max(length(k.du * size), length(k.dv * size));
  let ink = mix(saturate(.5 + (at.r - .5) * 16 / max(texels, .25)), at.g, smoothstep(.6, 1.2, texels));
  let light = dot(colour, LUMA);
  (*s).base = mix(colour, select(vec3f(.78), vec3f(.02, .022, .03), light > .3), ink);
  let height = 1 - fract(uv.y * size.y / 64);
  // Dust from below. Nobody leaves a torn board hanging for a race.
  (*s).base = mix((*s).base, vec3f(.075, .066, .05), .45 * exp(-height * 7) * noise(vec2f(k.wall.x * 1.3, height * 4)));
  (*s).rough = .42;
  (*s).metal = 0;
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
// The air stage has no depth test. What share of the pixel is not hidden?
fn unhidden(clip: vec4f) -> f32 {
  var seen = 0.;
  for (var i = 0; i < SAMPLES; i++) { seen += step(textureLoad(sceneDepth, vec2i(clip.xy), i), clip.z) / f32(SAMPLES); }
  return seen;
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
  let seen = unhidden(in.clip);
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
