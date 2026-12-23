// People: one mesh of dressed bodies bent by dual quaternions, see src/supernova/people. The vertices are read from a buffer, so that
// each knows the vertex it slides to when the next coarser level takes over.
struct Vert { place: u32, more: u32, heavy: u32, normal: u32, uv: u32, bones: u32, weights: u32, next: u32 }
struct Body {
  model: mat4x4f,
  colours: array<vec4f, 6>, // COLOURS in wardrobe.ts; fourths: build, pattern, seed, visor, sort of outfit, cell of letters
  bones: u32, // its first bone, in vec4s
  cell: u32, // its picture, for the pictures of the crowd; of a look: which row of pictures
  scale: f32,
  covered: u32, // of a look: what the fourth share of a picture shows. 0 hair, 1 cap, 2 umbrella
}
struct Seat { p: vec3f, bits: u32 } // yaw 16 bits, look 8, when it rains 8
struct Crowd { reach: f32, wet: f32, looks: u32, spare: f32, colour: vec3f, share: f32 } // nearer than `reach` (m) the seats are drawn as bodies; what most support here, and how many of the flags show it
struct Shape {
  @builtin(position) clip: vec4f,
  @location(0) p: vec3f,
  @location(1) n: vec3f,
  @location(2) rest: vec3f,
  @location(3) uv: vec4f, // place in the picture, open to the sky, folds of a bent joint
  @location(4) @interpolate(flat) ids: vec3u, // body, material, picture
  @location(5) above: f32,
  @location(6) folds: vec4f, // how much of each pose the cloth was draped in
  @location(7) down: vec3f, // cloth: the way down the limb
}
struct Corner { p: vec3f, n: vec3f, rest: vec3f, uv: vec2f, open: f32, fold: f32, material: u32, sheet: u32, folds: vec4f, down: vec3f }

fn octahedral(e: vec2f) -> vec3f {
  let z = 1 - abs(e.x) - abs(e.y);
  let t = max(-z, 0.);
  return normalize(vec3f(e.x - select(-t, t, e.x >= 0), e.y - select(-t, t, e.y >= 0), z));
}
fn spun(r: vec4f, v: vec3f) -> vec3f { return v + 2 * cross(r.xyz, cross(r.xyz, v) + r.w * v); }
fn moved(r: vec4f, d: vec4f, v: vec3f) -> vec3f { return spun(r, v) + 2 * (r.w * d.xyz - d.w * r.xyz + cross(r.xyz, d.xyz)); }
// Metres down the arm from the shoulder.
fn downArm(rest: vec3f) -> f32 { return (abs(rest.x) - .185) * .7071 + (1.425 - rest.y) * .7071; }
// Which of the draped poses a joint is in that is bent so far, see people/folds.ts.
fn posed(angle: f32, at: vec3f) -> vec4f {
  let a = saturate((angle - at.x) / (at.y - at.x));
  let b = saturate((angle - at.y) / (at.z - at.y));
  return vec4f(1 - a, a - b, b, 0);
}
fn foldsAt(rest: vec3f, first: u32) -> vec4f {
  let x = abs(rest.x);
  let lean = bones[first + BENDS].x;
  // the arm raised, elbow, hip, knee: see people/palette.ts
  let bend = bones[first + BENDS + 1 + u32(rest.x < 0)];
  if (rest.y < 1 && x < .28) {
    return mix(mix(posed(bend.z, KNOT_HIP), posed(lean, KNOT_LEAN), smoothstep(.92, 1., rest.y)), posed(bend.w, KNOT_KNEE), smoothstep(.74, .6, rest.y));
  }
  let c = saturate((bend.x - KNOT_RAISE.z) / (KNOT_RAISE.w - KNOT_RAISE.z));
  let raised = posed(bend.x, KNOT_RAISE.xyz) * vec4f(1, 1, 1 - c, 1) + vec4f(0, 0, 0, c);
  if (x > .164 + .5 * max(0., 1.27 - rest.y)) { return mix(raised, posed(bend.y, KNOT_ELBOW), smoothstep(.06, .2, downArm(rest))); }
  return mix(posed(lean, KNOT_LEAN), raised, smoothstep(.03, .15, x) * smoothstep(1.08, 1.3, rest.y));
}
fn folded(word: u32) -> vec3f { return (vec3f(f32(word & 1023u), f32((word >> 10u) & 1023u), f32((word >> 20u) & 1023u)) / 511.5 - 1) * FOLD; }
// Elbows and knees: the bones before and after, where they meet at rest, and the way along the limb. HINGES comes from layers/people.ts.
fn bent(id: u32, body: u32, level: u32) -> Corner {
  let v = verts[id];
  let first = bodies[body].bones;
  var out: Corner;
  out.material = (v.more >> 16u) & 255u;
  out.sheet = v.more >> 24u;
  out.rest = vec3f(unpack2x16snorm(v.place), unpack2x16snorm(v.more & 0xffffu).x) * GRID_HALF + GRID_MIDDLE;
  out.uv = unpack2x16unorm(v.uv);
  out.open = f32(v.heavy >> 24u) / 255;
  let heavy = unpack4x8snorm(v.heavy).xyz * GRID_HEAVY * bodies[body].colours[0].w;
  let weights = unpack4x8unorm(v.weights);
  let pivot = bones[first + 2 * (v.bones & 63u)];
  var r = pivot * weights.x;
  var d = bones[first + 2 * (v.bones & 63u) + 1] * weights.x;
  for (var i = 1u; i < 4u; i++) {
    if (weights[i] == 0) { break; }
    let at = first + 2 * ((v.bones >> (6 * i)) & 63u);
    let w = select(weights[i], -weights[i], dot(bones[at], pivot) < 0);
    r += bones[at] * w;
    d += bones[at + 1] * w;
  }
  let l = 1 / length(r);
  r *= l;
  d *= l;
  var shift = heavy;
  if (out.material == M_SKIN && out.rest.y > 1.57 && out.rest.z > .05) {
    // Some smile, some do not: the corners of the mouth and the cheeks over them.
    let mood = fract(bodies[body].colours[2].w * 43.7) * 1.2 - select(.2, .05, u32(bodies[body].colours[4].w) == 4u);
    let mouth = vec2f(abs(out.rest.x) - .025, out.rest.y - 1.606) / vec2f(.011, .009);
    let cheek = vec2f(abs(out.rest.x) - .041, out.rest.y - 1.632) / vec2f(.015, .014);
    shift += mood * exp(-dot(mouth, mouth)) * vec3f(.0025 * sign(out.rest.x), .0055, -.002) + max(mood, 0) * exp(-dot(cheek, cheek)) * vec3f(0, .0015, .0025);
  }
  if (id < CLOTH_VERTICES && out.sheet == S_FOLD_STANDING) {
    out.folds = foldsAt(out.rest, first);
    let at = verts[VERTICES + id];
    shift += folded(at.place) * out.folds.x + folded(at.more) * out.folds.y + folded(at.heavy) * out.folds.z + folded(at.normal) * out.folds.w;
    out.down = spun(r, select(vec3f(0, -1, 0), vec3f(sign(out.rest.x) * .7071, -.7071, 0), out.uv.x > SLEEVES));
  }
  out.p = moved(r, d, out.rest + shift);
  out.n = spun(r, octahedral(unpack2x16snorm(v.normal)));
  let crease = v.bones >> 24u;
  if (crease > 0 && level < 2) {
    // The two halves of a bent limb meet in a plane through the joint. What would pass it lies down on it: flesh and cloth press flat.
    let hinge = HINGES[(crease - 1) & 3];
    let a = bones[first + 2 * hinge.upper];
    let b = bones[first + 2 * hinge.lower];
    let joint = moved(b, bones[first + 2 * hinge.lower + 1], hinge.at);
    let before = spun(a, hinge.along);
    let after = spun(b, hinge.along);
    let m = before + after;
    let far = select(1., -1., crease > 4);
    if (dot(m, m) > .0025) {
      let n = normalize(m);
      let over = dot(out.p - joint, n) * far;
      if (over > 0) {
        out.p -= n * over * far;
        out.open *= 1 - .5 * min(1, over / .03);
      }
    }
    // Folds of the cloth gather where the limb bends.
    let along = dot(out.rest - hinge.at, hinge.along);
    out.fold = (1 - dot(before, after)) * .5 * exp(-along * along * 160);
  }
  return out;
}
fn morphed(id: u32, who: u32) -> Corner {
  let body = who & 0xffffu;
  let slide = f32((who >> 16u) & 255u) / 255;
  let level = who >> 24u;
  var at = bent(id, body, level);
  if (slide > 0) {
    let next = verts[id].next;
    let to = bent(select(next & 0xffffu, next >> 16u, level == 1u), body, level);
    // Everything goes along: what is painted by place stays where it is.
    at.p = mix(at.p, to.p, slide);
    at.rest = mix(at.rest, to.rest, slide);
    at.uv = mix(at.uv, to.uv, slide);
    at.fold = mix(at.fold, to.fold, slide);
    at.n = mix(at.n, to.n, slide);
    at.open = mix(at.open, to.open, slide);
    at.folds = mix(at.folds, to.folds, slide);
    at.down = mix(at.down, to.down, slide);
  }
  return at;
}
fn shapeOf(id: u32, instance: u32) -> Shape {
  let who = who[instance];
  let body = who & 0xffffu;
  let at = morphed(id, who);
  var out: Shape;
  out.p = (bodies[body].model * vec4f(at.p, 1)).xyz;
  out.n = (bodies[body].model * vec4f(at.n, 0)).xyz;
  out.rest = at.rest;
  out.uv = vec4f(at.uv, at.open, at.fold);
  out.ids = vec3u(body, at.material, at.sheet);
  out.folds = at.folds;
  out.down = (bodies[body].model * vec4f(at.down, 0)).xyz;
  return out;
}
@vertex fn person(@builtin(vertex_index) id: u32, @builtin(instance_index) instance: u32) -> Shape {
  var out = shapeOf(id, instance);
  out.clip = projectWorld(out.p);
  return out;
}
@vertex fn personShadow(@builtin(vertex_index) id: u32, @builtin(instance_index) instance: u32) -> @builtin(position) vec4f {
  let who = who[instance];
  return castShadow((bodies[who & 0xffffu].model * vec4f(bent(id, who & 0xffffu, who >> 24u).p, 1)).xyz);
}
@vertex fn personMirrored(@builtin(vertex_index) id: u32, @builtin(instance_index) instance: u32) -> Shape {
  var out = shapeOf(id, instance);
  let road = mirrorHeight(out.p.xz);
  out.clip = projectWorld(vec3f(out.p.x, 2 * road - out.p.y, out.p.z));
  out.above = out.p.y - road;
  return out;
}

// ---------- what the clothes are made of ----------
// Bumps from a height (m) or from a picture of normals, without tangents: from how place and picture change across the pixel.
struct Slope { px: vec3f, py: vec3f, ux: vec2f, uy: vec2f }
fn raised(n: vec3f, k: Slope, hx: f32, hy: f32) -> vec3f {
  let a = cross(k.py, n);
  let b = cross(n, k.px);
  let det = dot(k.px, a);
  return normalize(abs(det) * n - sign(det) * (hx * a + hy * b));
}
fn stamped(n: vec3f, k: Slope, t: vec2f) -> vec3f {
  let a = cross(k.py, n);
  let b = cross(n, k.px);
  let u = a * k.ux.x + b * k.uy.x;
  let v = a * k.ux.y + b * k.uy.y;
  // Green points up in the picture, whose rows run down.
  let l = sign(dot(k.px, a)) / sqrt(max(max(dot(u, u), dot(v, v)), 1e-20));
  return normalize(n + (u * t.x - v * t.y) * l);
}
// The edge of what is drawn on cloth, as wide as the pixel: 0 below nought, 1 above.
fn ramp(x: f32, soft: f32) -> f32 { return saturate(x * .5 / soft + .5); }
fn line(x: f32, half: f32, soft: f32) -> f32 { return ramp(half - abs(x), soft); }
// What is sewn or printed on, 0 to 1. `at`: across and down the mark, 0 to 1 each. `part`: 0 the letters of the team, 1 the number of the car. Two times as wide as high.
fn mark(at: vec2f, dx: vec2f, dy: vec2f, cell: f32, part: f32) -> f32 {
  if (cell < 1 || any(abs(at - .5) > vec2f(.5))) { return 0.; }
  let own = u32(cell) - 1;
  let place = (vec2f(f32(own % CELLS), f32(own / CELLS)) + vec2f(at.x, (at.y + part) * .5)) / f32(CELLS);
  let k = vec2f(1, .5) / f32(CELLS);
  return textureSampleGrad(sheets, linearSampler, place, LETTERS, dx * k, dy * k).r;
}
// The colour that shows on this cloth.
fn inkOn(cloth: vec3f, trim: vec3f) -> vec3f {
  let light = dot(cloth, vec3f(.2126, .7152, .0722));
  let own = dot(trim, vec3f(.2126, .7152, .0722));
  return select(select(vec3f(.03), vec3f(.7), light < .22), trim, abs(own - light) > .28);
}
// The team on the back, the chest, the sleeves and a thigh, the number of the car under it.
fn printed(r: vec3f, dx: vec3f, dy: vec3f, cell: f32, arm: bool, down: f32) -> f32 {
  if (cell < 1) { return 0.; }
  let s = sign(r.x);
  if (arm) {
    if ((abs(r.x) - .185) + (r.y - 1.425) < 0) { return 0.; }
    let along = vec3f(s * .7071, -.7071, 0);
    return mark(vec2f(.5 - s * (r.z + .015) / .1, (down - .115) / .05), vec2f(-s * dx.z / .1, dot(dx, along) / .05), vec2f(-s * dy.z / .1, dot(dy, along) / .05), cell, 0);
  }
  if (r.z < 0) {
    let size = vec2f(.25, .11);
    let at = vec2f(.5 - r.x / size.x, (1.32 - r.y) / size.y);
    let below = f32(at.y > 1.08);
    return mark(at - vec2f(0, 1.08) * below, dx.xy * vec2f(-1, -1) / size, dy.xy * vec2f(-1, -1) / size, cell, below);
  }
  if (r.y > 1.1) { return mark(vec2f(.5 + (r.x - .085) / .085, (1.375 - r.y) / .0375), dx.xy * vec2f(1, -1) / vec2f(.085, .0375), dy.xy * vec2f(1, -1) / vec2f(.085, .0375), cell, 0); }
  return mark(vec2f(.5 + (r.x - .1) / .09, (.735 - r.y) / .04), dx.xy * vec2f(1, -1) / vec2f(.09, .04), dy.xy * vec2f(1, -1) / vec2f(.09, .04), cell, 0);
}
// Skin: the picture says how the parts of a face differ. Cheeks, nose, ears and lips are redder, the jaw of a man bluer and darker where he shaves.
fn skinned(r: vec3f, texel: vec3f, sheeted: bool, tone: vec3f, seed: f32, sort: u32, sunward: f32) -> vec3f {
  var own = select(vec3f(1), pow(texel, vec3f(2.2)) * 2, sheeted);
  // Its blotches are those of one person: keep the light and dark, not the red.
  let grey = dot(own, vec3f(.3, .5, .2));
  own = mix(vec3f(grey), own, .6);
  // A dark skin has less contrast between its parts.
  var base = tone * mix(vec3f(1), clamp(own, vec3f(.25), vec3f(1.25)), .5 + .4 * saturate(tone.g * 2));
  let side = abs(r.x);
  if (r.y > 1.55) {
    let warm = exp(-dot(vec2f(side - .042, r.y - 1.647) / vec2f(.02, .018), vec2f(side - .042, r.y - 1.647) / vec2f(.02, .018))) * f32(r.z > .03) * .7
      + smoothstep(.02, .008, side) * smoothstep(.095, .11, r.z) * line(r.y - 1.655, .014, .008) * .8 + smoothstep(.068, .076, side) * line(r.y - 1.668, .03, .01) * .9;
    base *= mix(vec3f(1), vec3f(1.03, .92, .9), min(warm, 1.));
    let jaw = smoothstep(1.634, 1.618, r.y) * smoothstep(1.565, 1.588, r.y) * smoothstep(.0, .04, r.z) * step(.45, fract(seed * 17.3));
    base *= mix(vec3f(1), vec3f(.68, .7, .76), jaw * .8 * fract(seed * 23.1));
  }
  // Light goes in and comes out red: the edge of the shade is warm, and shade on skin is redder than on cloth.
  let day = saturate(1 - f.night * 1.5);
  base *= mix(vec3f(1), vec3f(1.08, .95, .88), exp(-pow((sunward - .08) / .2, 2)) * day);
  return base * mix(vec3f(1), vec3f(.97, .85, .79), smoothstep(.05, -.25, sunward) * day);
}
// Every fourth spectator wears sunglasses, and some of the marshals and engineers.
fn glasses(r: vec3f, seed: f32, sort: u32) -> bool {
  if (r.z < .055 || r.y < 1.65 || r.y > 1.71 || fract(seed * 29.7) > select(.18, .34, sort == 4u) * (1 - f.wet) * (1 - f.night)) { return false; }
  let q = (vec2f(abs(r.x) - .0315, r.y - 1.6815) / vec2f(.0255, .0185));
  let e = q * q;
  return dot(e * e, vec2f(1)) < 1 || (abs(r.y - 1.689) < .003 && abs(r.x) < .07);
}
fn crinkle(r: vec3f) -> f32 { return .007 * noise(vec2f(r.x * 26 + r.z * 19, r.y * 21 - r.z * 13)) + .0028 * noise(vec2f(r.x * 71 - r.z * 53, r.y * 64 + r.z * 37)); }
// Shoes: a light sole and a stripe.
fn laced(r: vec3f, seed: f32, soft: f32, upper: vec3f, trim: vec3f, boots: bool) -> vec3f {
  let pale = step(select(.5, .3, boots), fract(seed * 5.1));
  var base = select(upper, mix(vec3f(.024), max(upper, vec3f(.024)), .5 * step(.5, fract(seed * 7.7))), boots);
  let middle = abs(abs(r.x) - .102 - .1 * max(0., r.z) * .2);
  if (boots) { base = mix(base, trim, f32(r.z > -.03 && r.z < .05) * line(r.y - .062 - .35 * (r.z - .01), .0045, soft) * step(.03, middle)); }
  // The sole: foam above, rubber below.
  return mix(base, mix(vec3f(.03), mix(vec3f(.62), trim, .25 * step(.7, fract(seed * 3.3))), smoothstep(.006 - soft, .006 + soft, r.y)), smoothstep(.026 + soft, .026 - soft, r.y) * pale);
}
fn wearing(in: Shape, front: bool, k: Slope, texel: vec3f, fold: vec2f, dx: vec3f, dy: vec3f) -> Surface {
  let body = &bodies[in.ids.x];
  let suit = (*body).colours[0].rgb;
  let second = (*body).colours[1].rgb;
  let trim = (*body).colours[2].rgb;
  let shell = (*body).colours[3].rgb;
  let sort = u32((*body).colours[4].w);
  let pattern = (*body).colours[1].w;
  let seed = (*body).colours[2].w;
  let r = in.rest;
  let px = max(length(k.px), length(k.py));
  let soft = clamp(px * .7, .0006, .02);
  var s: Surface;
  let view = f.eye - in.p;
  s.p = in.p;
  s.v = view / max(length(view), .0001);
  var n = normalize(in.n + vec3f(0, 1e-7, 0));
  if (dot(n, s.v) < -.05) { n = -n; }
  s.face = n;
  s.rough = .9;
  s.dielectric = .026;
  var sheen = .55;
  var soak = .5; // how much darker it is when wet
  var open = in.uv.z;
  let sheeted = in.ids.z != 15u;
  let cloth = in.ids.z == S_FOLD_STANDING;
  if (cloth) {
    // The frame of tools/people/weave.ts: across the limb and down it.
    let across = normalize(cross(n, in.down));
    n = normalize(across * texel.x + cross(across, n) * texel.y + n * sqrt(max(.01, 1 - dot(texel.xy, texel.xy))));
    open *= texel.z;
  } else if (sheeted && in.ids.z != S_FACE && in.ids.z != S_LADY_FACE) {
    n = stamped(n, k, (texel.xy * 2 - 1.004) * 1.25);
    open *= clamp(texel.z * 2, .4, 1.25);
  }
  if (in.uv.w > .01 && in.ids.y != M_SKIN && !cloth) { n = raised(n, k, fold.x, fold.y); }
  let arm = select((abs(r.x) > .205) && (r.y < 1.44), (in.uv.x > SLEEVES), cloth);
  let side = abs(r.x);
  let down = downArm(r);
  switch (in.ids.y) {
    case M_SKIN: {
      s.base = skinned(r, texel, sheeted, (*body).colours[4].rgb, seed, sort, dot(n, f.sun));
      // Forehead, nose and lips shine a little.
      let face = f32(r.y > 1.56 && r.z > .04);
      s.rough = mix(.54, .4, face * max(smoothstep(.03, .01, side) * smoothstep(.09, .1, r.z), smoothstep(1.725, 1.74, r.y)));
      sheen = .12;
      soak = .15;
      // Light goes through the lids and the wings of the nose: eye sockets are not as dark as folds of cloth.
      open = mix(1., open, .6);
      if (r.y > 1.655 && side < .076) {
        // Short hair where the haircut begins, so that its edge is not cut out of paper.
        let above = max(r.y - 1.746, min(r.y - 1.668, (.079 - r.z) * .8));
        let root = smoothstep(-.012, .004, above) * mix(.5, noise(vec2f(r.x + r.z, r.y * .6) * 700), smoothstep(.0022, .0008, px));
        s.base = mix(s.base, (*body).colours[5].rgb * .8, saturate(root * 1.3));
        // The shadow map lets some sun in under the thin peak of a cap: look for its shade from further back.
        if ((*body).covered == 1) { s.lift = -.06 * smoothstep(1.64, 1.68, r.y); }
      }
      if (glasses(r, seed, sort)) { s.base = vec3f(.012); s.rough = .12; s.dielectric = .06; sheen = 0; }
    }
    case M_EYE: {
      let d = length(in.uv.xy - .5) * 2;
      let iris = mix(vec3f(.06, .035, .02), vec3f(.12, .16, .2), step(.8, seed));
      s.base = mix(mix(vec3f(.012), iris, smoothstep(.16, .2, d)), vec3f(.62, .58, .55), smoothstep(.44, .52, d));
      if (glasses(r, seed, sort)) { s.base = vec3f(.012); }
      s.rough = .12;
      sheen = 0;
      soak = 0;
    }
    case M_HAIR: {
      // Strands: light and dark ones side by side, each with its own lie.
      let strand = texel.z * 2 - 1;
      s.base = (*body).colours[5].rgb * (.62 + .9 * saturate(.5 + strand * 1.3));
      n = normalize(n + vec3f(0, .35, 0) * strand);
      s.rough = .62;
      sheen = .22;
      soak = .3;
    }
    case M_SUIT, M_COLLAR, M_HOOD: {
      s.base = suit;
      if (in.ids.y == M_HOOD) { s.base = select(vec3f(.62), vec3f(.05), sort == 0u && pattern > .45); }
      if (in.ids.y == M_COLLAR) {
        // Its flap closes from the left over the front: an edge, and a seam beside it.
        s.base = select(second, suit * .8, sort == 2u);
        let shut = r.x + .034;
        open *= 1 - .55 * line(shut, .0011, soft) * f32(r.z > 0);
        s.base = mix(s.base, trim * .7, line(shut - .006, .0008, soft) * f32(r.z > 0 && sort < 2u) * smoothstep(.003, .001, px));
      }
      if (in.ids.y == M_SUIT) {
        var knit = 0.; // the cuffs, and what stretches under the arms and at the small of the back
        var belted = 0.;
        var other = 0.; // yoke and panels in the second colour
        var edge = 0.; // piping between them, stripes
        var pad = 0.;
        let team = sort <= 1u;
        if (arm) {
          knit = ramp(down - .514, soft);
          other = ramp(.07 - down, soft);
          edge = max(line(.07 - down, .003, soft), line(down - .2, .022, soft) * step(.35, pattern));
        } else if (r.y > .98) {
          belted = line(r.y - 1, .021, soft);
          let ahead = r.z + .01 + .025 * smoothstep(1.3, 1.45, r.y);
          let seam = abs(ahead);
          knit = max(line(seam, .034, soft) * line(r.y - 1.2075, .0775, soft), f32(r.z < -.04) * line(r.x, .135, soft) * line(r.y - 1.072, .04, soft));
          if (team) {
            let over = r.y - mix(1.335, 1.36 + .02 * smoothstep(0., .15, side), smoothstep(.03, -.03, ahead));
            let strap = f32(r.y > 1.38) * ramp(min(.021 - abs(r.z + .03), min(side - .088, .178 - side)), soft);
            other = max(ramp(over, soft), strap);
            if (pattern < .5) { other = max(other, line(seam, .036, soft)); }
            edge = line(over, .003, soft) * (1 - strap);
          }
        } else {
          belted = line(r.y - 1, .021, soft);
          knit = ramp(.128 - r.y, soft);
          if (team) {
            edge = line(abs(r.z + .005) - .012, .0065, soft) * f32(r.y < .97 && r.y > .15 && side > .1);
            // Pads quilted in rows on the knees of those who kneel.
            if (sort == 0u && r.z > 0 && r.y < .7) { pad = smoothstep(-.02, .02, 1 - length(vec2f((side - .098) / .066, (r.y - .495) / .094))); }
          }
        }
        if (team) {
          s.base = mix(mix(mix(s.base, second, other), trim, edge), vec3f(.03), pad);
          s.rough = mix(s.rough, .62, pad);
          s.base = mix(s.base, mix(s.base * .55, second, .3), knit);
          if (!arm && r.z > 0 && r.y > .87) { s.base = mix(s.base, trim * .7, line(abs(r.x - .005) - .0185, .0011, soft) * .6); }
        } else {
          // Bands of glass beads in the cloth: chest and belly, over the shoulders, sleeves and shins.
          var band = 0.;
          if (arm) { band = line(down - .36, .025, soft); }
          else if (r.y > .98) { band = max(max(line(r.y - 1.09, .025, soft), line(r.y - 1.235, .025, soft)), line(side - .105, .025, soft) * step(1.235, r.y)); }
          else { band = max(line(r.y - .27, .025, soft), line(r.y - .4, .025, soft)); }
          s.base = mix(s.base * mix(1., .6, knit), trim, band);
          s.rough = mix(s.rough, .55, band);
        }
        s.base = mix(s.base, select(suit * .5 + .008, trim * .5, sort == 1u), belted);
        s.base = mix(s.base, inkOn(s.base, trim), printed(r, dx, dy, (*body).colours[5].w, arm, down));
        // The threads, from as near as the driver sees his own arms.
        let near = smoothstep(.0007, .0003, px);
        if (near > 0) {
          let q = in.uv.xy * CLOTH_SIZE * 6.2832 / .0012;
          open *= 1 - near * (.22 * (.5 + .5 * sin(q.x + q.y * .5) * sin(q.y)) + .3 * noise(in.uv.xy * CLOTH_SIZE * vec2f(120, 70)));
        }
      }
      // Black cloth is a dark grey: dust, and light that comes back out of it.
      s.base = max(s.base, vec3f(.026, .026, .027));
    }
    case M_SHIRT: {
      s.base = suit;
      if (sort == 3u) {
        // Team shirt: sides and collar in another colour, a button strip.
        let flank = smoothstep(.135 - soft, .135 + soft, side) * smoothstep(1.3 + soft, 1.3 - soft, r.y) * f32(!arm);
        s.base = mix(s.base, trim, max(line(down - .2, .01, soft) * f32(arm), flank * .85));
        let strip = f32(r.z > 0 && r.y > 1.34);
        open *= 1 - .4 * strip * max(line(abs(r.x) - .0125, .001, soft), line(length(vec2f(r.x, (fract(r.y / .035) - .5) * .035)), .0042, soft));
        s.base = mix(s.base, inkOn(s.base, trim), printed(r, dx, dy, (*body).colours[5].w, arm, down));
      } else if (sort == 4u) {
        // What is printed on shirts: a disc, a block or two bars on the chest, hoops, or nothing.
        let front = f32(r.z > .02 && !arm);
        let size = .045 + .035 * fract(seed * 13);
        let shape = fract(seed * 7);
        var print = line(length(vec2f(r.x, r.y - 1.29)), size, soft);
        if (shape > .3) { print = line(r.x, .05 + size * .6, soft) * line(r.y - 1.3, size * .5, soft); }
        if (shape > .65) { print = line(abs(r.y - 1.3) - .022, .009, soft) * line(r.x, .05 + size * .6, soft); }
        if (pattern < .42) { s.base = mix(s.base, trim, print * front * .9); }
        else if (pattern < .52) { s.base = mix(s.base, trim, smoothstep(-.1, .1, sin(r.y * 90)) * f32(!arm)); }
      }
    }
    case M_JACKET: { s.base = suit * .9; s.rough = .7; sheen = .35; soak = .3; }
    case M_TROUSERS, M_JEANS: { s.base = second; if (in.ids.y == M_JEANS && sort == 4u) { s.base = mix(s.base, s.base * 1.5 + .02, smoothstep(.75, .55, r.y) * smoothstep(.35, .5, r.y) * .4); } }
    // A mechanic's is of the cloth of the overalls, a driver's holds the driver in the car.
    case M_BELT: { s.base = select(suit * .6 + .006, trim, sort == 1u); s.rough = .7; }
    case M_GLOVE: {
      // uv.x: 0 the back of the hand, 1 the palm, the seams run along .5. Knuckles lie .63 m down the arm.
      let across = in.uv.x;
      let wide = clamp(length(vec2f(k.ux.x, k.uy.x)), .004, .3);
      let back = smoothstep(.5 + wide, .5 - wide, across);
      let worn = f32(sort <= 1u);
      let racing = f32(sort == 1u);
      let dark = select(max(suit * .55, vec3f(.024)), vec3f(mix(.03, .3, step(.6, fract(seed * 3.3)))), sort == 2u);
      s.base = mix(vec3f(.03), dark, back);
      // Coloured panel over the back of the hand, between the wrist and the knuckles.
      let panel = back * smoothstep(.3 + wide, .3 - wide, across) * smoothstep(.572 + .014 * racing - soft, .572 + .014 * racing + soft, down) * smoothstep(.636 + soft, .636 - soft, down);
      s.base = mix(s.base, trim, panel * worn * mix(.75, 1., racing));
      // Padded knuckles and joints, a grip of rubber dots on the palm.
      let joints = line(down - .645, .006, soft) + line(down - .684, .005, soft) + line(down - .708, .004, soft);
      open *= 1 - .3 * back * (1 - saturate(joints)) * smoothstep(.63, .64, down) * worn;
      s.rough = mix(.72, .86, back);
      // Suede and knit close up, and the creases where the wrist bends.
      let grain = noise(r.xy * 1500 + r.z * 1100);
      let crease = down + .0035 * noise(vec2f(r.z * 90, across * 7));
      open *= 1 - .45 * saturate(line(crease - .551, .0009, soft) + line(crease - .5575, .0011, soft) + line(crease - .5645, .0008, soft)) * smoothstep(.0022, .0011, px);
      s.base *= 1 + .22 * (grain - .5) * smoothstep(.0009, .0004, px);
      // Thick thread on the seams, a strap around the wrist, a hem at the cuff.
      let near = smoothstep(.0022, .0011, px);
      let thread = line(across - .5, .045, wide) * smoothstep(.56 + .045 * racing, .575 + .045 * racing, down) + line(down - .5725, .0011, soft) * back * (1 - racing);
      s.base = mix(s.base, mix(vec3f(.58, .54, .43), trim, .35 * (1 - racing)), saturate(thread) * near * worn * mix(.45, 1., racing));
      let strap = line(down - .525, .006, soft);
      s.base = mix(s.base, vec3f(.045), strap * worn);
      let hem = select(.517, .4835, sort == 1u);
      s.base = mix(s.base, trim, line(down - hem, .0045, soft) * worn);
      open *= 1 - .35 * (line(abs(down - .525) - .007, .0009, soft) + line(down - hem - .006, .001, soft));
      // Inside the cuff it is dark.
      s.base = select(vec3f(.006), max(s.base, vec3f(.02)), front);
      sheen = .4;
    }
    case M_BOOT: { s.base = laced(r, seed, soft, select(suit, vec3f(.02), sort == 2u), select(trim, vec3f(.1), sort == 2u), true); s.rough = select(.62, .8, r.y < .026); sheen = .2; soak = .2; }
    case M_SHOE: { s.base = laced(r, seed, soft, mix(vec3f(.5), mix(vec3f(.03), vec3f(.13, .12, .115), fract(seed * 11)), step(.3, fract(seed * 31.7))), trim, false); s.rough = .72; sheen = .2; }
    case M_KNIT: {
      // Bars of two colours and rows of stitches.
      let along = atan2(r.x, r.z - .02) * .11 + select(0., r.y, r.y < 1.46);
      s.base = mix(trim, mix(vec3f(.62), second, step(.72, fract(seed * 3.7))), smoothstep(-.05, .05, sin(along * 95)) * step(.25, fract(seed * 9.1)));
      open *= .72 + .28 * sin(along * 1500) * smoothstep(.0012, .0005, px);
      s.rough = .95;
      sheen = .8;
    }
    case M_FLAG: {
      // One colour, or three bars upright or level.
      let bar = 3 * select(in.uv.x, in.uv.y, fract(seed * 11.9) < .4);
      s.base = mix(trim, select(vec3f(.62), select(trim, trim.brg, seed > .5), bar > 2), step(1., bar) * step(.35, fract(seed * 5.3)));
      sheen = .2;
    }
    case M_SCREEN: { s.base = vec3f(.012); s.rough = .1; s.glow = vec3f(.05, .07, .09); sheen = 0; soak = 0; }
    case M_SHELL: {
      // A painted shell: a band over the crown and a line around the visor.
      s.base = shell;
      let crown = line(r.x, .034 + .03 * pattern, soft) * step(1.735, r.y);
      s.base = mix(s.base, second, max(crown, f32(pattern > .6) * smoothstep(1.625 + soft, 1.625 - soft, r.y)));
      s.base = mix(s.base, trim, max(line(r.x, .044 + .03 * pattern, soft) * step(1.735, r.y) * (1 - crown), line(r.y - 1.752, .004, soft)));
      // The letters over the ear and the number on the crown behind.
      let hand = sign(r.x);
      s.base = mix(s.base, inkOn(s.base, trim), mark(vec2f(.5 - hand * (r.z + .055) / .1, (1.752 - r.y) / .046), vec2f(-hand * dx.z, -dx.y) / vec2f(.1, .046), vec2f(-hand * dy.z, -dy.y) / vec2f(.1, .046), (*body).colours[5].w, 0.) * f32(side > .05));
      s.rough = .24;
      s.dielectric = .05;
      sheen = 0;
      soak = 0;
    }
    case M_VISOR: {
      // Tinted, with a coat that mirrors in one colour: clear smoke, blue or gold.
      let coat = (*body).colours[3].w;
      s.base = select(select(vec3f(.012), vec3f(.055, .105, .18), coat > .45), vec3f(.24, .155, .065), coat > .72);
      s.metal = f32(coat > .45);
      s.rough = .08;
      s.dielectric = .06;
      sheen = 0;
      soak = 0;
    }
    case M_GASKET: { s.base = vec3f(.018); s.rough = .6; sheen = 0; soak = 0; }
    case M_CAP: { s.base = shell; open *= 1 - .25 * line(fract(atan2(r.x, r.z + .012) * .9549 + .25) - .5, .02, .02); }
    case M_PLASTIC: { s.base = vec3f(.03); s.rough = .38; s.dielectric = .045; sheen = 0; soak = 0; }
    case M_METAL: { s.base = vec3f(.5); s.metal = .9; s.rough = .35; sheen = 0; soak = 0; }
    case M_PONCHO: {
      // Thin plastic: creased all over, and where it lies on the shoulders and the arms the clothes show through.
      let here = crinkle(r);
      n = raised(n, k, (crinkle(r + dx) - here) * smoothstep(.02, .004, px), (crinkle(r + dy) - here) * smoothstep(.02, .004, px));
      s.base = mix(suit, suit * .3 + second * .15, .62 * smoothstep(.15, .75, n.y));
      s.rough = .26;
      s.dielectric = .05;
      sheen = .1;
      soak = 0;
    }
    case M_UMBRELLA: {
      // Eight panels, a seam and a rib under each edge.
      let turn = atan2(r.y - .972, r.x + .602) / 6.2832 + .5;
      s.base = mix(trim, second, step(.5, fract(turn * 4)) * step(.6, pattern)) * (1 - .5 * smoothstep(.455, .485, abs(fract(turn * 8) - .5)));
      s.rough = .5;
      soak = .1;
    }
    case M_BAG: { s.base = second * .7 + .01; s.rough = .75; }
    case M_LEAD, M_FOAM: { s.base = vec3f(.02); s.rough = .75; sheen = .1; }
    default: { s.base = vec3f(.5, 0, .5); }
  }
  // In a stand they sit knee to back: little light comes down between them.
  if (sort == 4u) { open *= mix(.16, 1., smoothstep(.1, 1.05, in.p.y - (*body).model[3].y)); }
  // Rain: cloth soaks from the shoulders down, skin and shells get a film of water.
  let rained = f.wet * (.35 + .65 * smoothstep(-.4, .5, n.y)) * smoothstep(0., .5, in.uv.z);
  s.base *= 1 - soak * rained * .75;
  s.rough = mix(s.rough, max(.22, s.rough * .62), rained * f32(soak > 0));
  if (dot(n, s.v) < 0) { n = normalize(n - s.v * dot(n, s.v) * 1.02); }
  s.n = n;
  // The fuzz of cloth catches light at the edge.
  let edge = pow(1 - saturate(dot(n, s.v)), 3);
  s.base = min(s.base * (1 + sheen * edge * 1.2) + sheen * .045 * edge, vec3f(.92));
  // In folds and between limbs light bounces from cloth to cloth, so what is hidden there takes on its colour.
  s.base *= mix(vec3f(.22), vec3f(1), pow(saturate(open), 1.15)) + s.base * .18 * (1 - open);
  return s;
}
fn dressed(in: Shape, front: bool) -> Surface {
  let k = Slope(dpdx(in.p), dpdy(in.p), dpdx(in.uv.xy), dpdy(in.uv.xy));
  let dx = dpdx(in.rest);
  let dy = dpdy(in.rest);
  let cloth = in.ids.z == S_FOLD_STANDING;
  // Draped cloth mixes the pictures of the two poses nearest to its own. The share of a third is taken off both, so that nothing jumps when they change places.
  var one = 0u;
  var two = 1u;
  if (cloth) {
    if (in.folds.y > in.folds.x) { one = 1u; two = 0u; }
    for (var i = 2u; i < 4u; i++) { if (in.folds[i] > in.folds[one]) { two = one; one = i; } else if (in.folds[i] > in.folds[two]) { two = i; } }
  }
  // The pieces of weave.ts lie the other way up in their pictures than the clothes and skins of MakeHuman.
  let at = vec2f(in.uv.x, select(in.uv.y, 1 - in.uv.y, cloth));
  let first = min(in.ids.z, S_LAST);
  let size = f32(textureDimensions(sheets).x);
  let level = .5 * log2(max(max(dot(k.ux, k.ux), dot(k.uy, k.uy)) * size * size, 1e-9));
  var texel = vec3f(.5);
  if (in.ids.z != 15u) { texel = textureSampleLevel(sheets, linearSampler, at, first + one, level).rgb; }
  if (cloth) {
    let least = (1 - in.folds[one] - in.folds[two]) * .5;
    var share = max(vec2f(in.folds[one], in.folds[two]) - least, vec2f(0));
    share /= share.x + share.y;
    if (share.y < .02) { share = vec2f(1, 0); }
    var other = vec3f(.5);
    if (share.y > 0) { other = textureSampleLevel(sheets, linearSampler, at, first + two, level).rgb; }
    // Two sets of folds laid over each other are flatter than either.
    let lift = min(1.35, 1 / length(share));
    texel = vec3f(((texel.xy * share.x + other.xy * share.y) * 255 - 128) / 127 * lift, texel.z * share.x + other.z * share.y);
  }
  // Ridges across the limb, 16 to 26 mm apart, as high as the joint is bent. Over the kneecap and the elbow the cloth is taut.
  let q = in.rest * vec3f(1, 1, 1.3);
  let leg = in.rest.y < .93 && abs(in.rest.x) < .25;
  let along = select(downArm(in.rest), in.rest.y, leg);
  let loose = select(smoothstep(-.05, .02, in.rest.z), smoothstep(.07, -.02, in.rest.z), leg);
  var ridge = 0.;
  if (!cloth && in.uv.w * loose > .004) { ridge = sin(along * 300 + 5 * noise(q.xy * 34 + q.z * 21) + 2.4 * sin(q.x * 40 + q.z * 31)) * in.uv.w * loose * .0052; }
  return wearing(in, front, k, texel, vec2f(dpdx(ridge), dpdy(ridge)), dx, dy);
}
// Of a black sky dull cloth and skin mirror nothing one could see, nor is the moon's shadow seen under floodlights. From BLACK on the sky is as dark as daylight.ts makes it.
const BLACK = .965;
fn byNight(s: Surface) -> vec4f {
  let around = s.base * ambient(s.n);
  let moon = s.base * skylight.sun.rgb * (.31831 * saturate(dot(s.n, f.sun)));
  let lamps = floodlight(s, Film(0, 0, 1, s.n), select(s.n, s.face, any(s.face != vec3f(0))), s.base, vec3f(s.dielectric));
  return leaving(around + moon + lamps + s.glow, around, vec3f(0));
}
@fragment fn people(in: Shape, @builtin(front_facing) front: bool) -> @location(0) vec4f {
  let s = dressed(in, front);
  var light: vec4f;
  if (FLOODLIT && f.night > BLACK && s.rough > .35 && s.metal == 0) { light = byNight(s); } else { light = lit(s); }
  // A driver goes along with his car: a negative alpha keeps him out of the blur of the shutter, as in car.wgsl.
  return vec4f(light.rgb, select(light.a, -.5 - light.a, bodies[in.ids.x].colours[4].w == 1));
}
@fragment fn mirroredPeople(in: Shape) -> @location(0) vec4f {
  if (in.above < .01) { discard; }
  let s = dressed(in, true);
  return mirroredLight(in.p, s.n, s.base, vec3f(0), in.above);
}

// ---------- where feet and knees touch the ground ----------
struct Touch { @builtin(position) clip: vec4f, @location(0) local: vec2f, @location(1) @interpolate(flat) at: vec4f, @location(2) @interpolate(flat) half: vec2f }
@vertex fn touching(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Touch {
  let corners = array<vec2f, 6>(vec2f(-1,-1), vec2f(1,-1), vec2f(1,1), vec2f(-1,-1), vec2f(1,1), vec2f(-1,1));
  let body = bodies[who[instance] & 0xffffu];
  let part = vertex / 6u;
  let bone = body.bones + 2 * CONTACTS[part].bone;
  let r = bones[bone];
  // under the ball of the foot or the kneecap, however it is turned
  let at = (body.model * vec4f(moved(r, bones[bone + 1], CONTACTS[part].at), 1)).xyz;
  let ground = body.model[3].y;
  let high = at.y - ground - CONTACTS[part].height;
  var ahead = (body.model * vec4f(spun(r, vec3f(0, 0, 1)), 0)).xz;
  ahead = ahead / max(length(ahead), .001);
  let p = corners[vertex % 6u] * (CONTACTS[part].half + .3);
  let xz = at.xz + ahead * p.y + vec2f(ahead.y, -ahead.x) * p.x;
  let strength = 1 - smoothstep(.015, .16, high);
  var out: Touch;
  out.clip = select(vec4f(2, 2, 2, 1), projectWorld(vec3f(xz.x, ground + .012, xz.y)), strength > .01);
  out.local = p;
  out.at = vec4f(at.x, ground, at.z, strength);
  out.half = CONTACTS[part].half;
  return out;
}
// The share of the light that gets there: little beside the sole, and the legs above take some from a step around.
fn underFoot(in: Touch) -> f32 {
  let d = length(max(abs(in.local) - in.half * .6, vec2f(0)));
  return 1 - in.at.w * (.62 * (1 - smoothstep(.01, .11, d)) + .26 * (1 - smoothstep(.02, .33, d)));
}
@fragment fn touchShade(in: Touch) -> @location(0) vec4f { return vec4f(0, 0, 0, .6 * (1 - underFoot(in))); }
// Occlusion takes nothing from direct light. Right at the sole that does not get in either.
@fragment fn touchSole(in: Touch) -> @location(0) vec4f {
  let d = length(max(abs(in.local) - in.half * .6, vec2f(0)));
  return vec4f(0, 0, 0, .55 * in.at.w * (1 - smoothstep(.004, .06, d)));
}

// Where there is ambient occlusion the contact belongs to that. Reads the half depth of the occlusion stage.
@fragment fn touchOcclusion(in: Touch) -> @location(0) vec4f {
  let place = f.eye + fromEye(floor(in.clip.xy) * 2 + .5, textureLoad(halfDepth, vec2i(in.clip.xy), 0).r);
  return vec4f(mix(underFoot(in), 1, smoothstep(.03, .09, abs(place.y - in.at.y))));
}

// ---------- pictures of the crowd ----------
// Each pose of CAST seen from 8 sides and 3 heights, without light: normal, openness, coverage; then what is suit, second colour, skin or head.
struct Sides { @location(0) normal: vec4f, @location(1) share: vec4f }
@vertex fn posing(@builtin(vertex_index) id: u32, @builtin(instance_index) instance: u32) -> Shape {
  var out = shapeOf(id, instance);
  let cell = bodies[out.ids.x].cell;
  let q = out.p.xy / WINDOW;
  let at = (vec2f(f32(cell % COLUMNS), f32(cell / COLUMNS)) + vec2f(.5 + .5 * q.x, .5 - .5 * q.y)) / vec2f(f32(COLUMNS), f32(ROWS));
  out.clip = vec4f(at.x * 2 - 1, 1 - at.y * 2, .5 + .3 * out.p.z, 1);
  return out;
}
@fragment fn pictured(in: Shape) -> Sides {
  if (any(abs(in.p.xy) > WINDOW * .985)) { discard; }
  let texel = textureSample(sheets, linearSampler, in.uv.xy, min(in.ids.z, S_LAST)).rgb;
  var n = normalize(in.n);
  if (n.z < 0) { n = -n; }
  var share = vec4f(0);
  switch (in.ids.y) {
    case M_SUIT, M_SHIRT, M_JACKET, M_PONCHO, M_COLLAR, M_FLAG: { share.x = 1; }
    case M_TROUSERS, M_JEANS, M_BAG, M_KNIT: { share.y = 1; }
    case M_SKIN: { share.z = 1; }
    case M_HAIR, M_CAP, M_UMBRELLA: { share.w = 1; }
    default: {}
  }
  var open = in.uv.z;
  if (in.ids.z <= S_HAIR) { open *= clamp(texel.z * 2, .4, 1.2); }
  return Sides(vec4f(n.xy * .5 + .5, open, 1), share);
}
struct Fan {
  @builtin(position) clip: vec4f,
  @location(0) p: vec3f,
  @location(1) uv: vec4f, // place in the picture; metres from the middle of the person
  @location(2) @interpolate(flat) look: u32,
  @location(3) @interpolate(flat) right: vec3f,
  @location(4) @interpolate(flat) up: vec3f,
  @location(5) @interpolate(flat) faded: f32,
  @location(6) above: f32,
}
fn seated(vertex: u32, instance: u32) -> Fan {
  let corners = array<vec2f, 6>(vec2f(-1,-1), vec2f(1,-1), vec2f(1,1), vec2f(-1,-1), vec2f(1,1), vec2f(-1,1));
  let seat = seats[instance];
  let chance = f32(seat.bits >> 24u) / 255;
  let look = ((seat.bits >> 16u) & 255u) + select(0u, crowd.looks, chance < crowd.wet);
  let row = bodies[look].cell;
  let size = bodies[look].scale;
  let yaw = f32(seat.bits & 0xffffu) / 65535 * 6.28318531;
  let middle = seat.p + vec3f(0, WINDOW_MIDDLE * size, 0);
  let view = f.eye - middle;
  let far = length(view);
  let to = view / far;
  var out: Fan;
  // A body takes over inside the reach, as people.ts decides it: a little earlier for some than for others.
  // All that is left of the picture then is the dark under the bench, behind the legs.
  if (far < crowd.reach * (.82 + .18 * chance)) {
    let ahead = vec3f(sin(yaw), 0, cos(yaw));
    let q = corners[vertex];
    out.p = seat.p + ahead * .305 + vec3f(ahead.z, 0, -ahead.x) * q.x * .245 + vec3f(0, .2 + .2 * q.y, 0);
    out.faded = -1;
    out.look = look;
    out.clip = select(vec4f(2, 2, 2, 1), projectWorld(out.p), dot(f.eye - out.p, ahead) > 0);
    return out;
  }
  let level = max(length(to.xz), .02);
  // Which side of the person shows: 0 the front, a quarter turn further its left.
  let turned = atan2(to.x, to.z) - yaw;
  let column = u32(round(turned / 6.28318531 * SIDES) + 2 * SIDES) % u32(SIDES);
  let height = atan2(to.y, level);
  let tier = select(select(0u, 1u, height > .05), 2u, height > .55);
  let right = vec3f(to.z, 0, -to.x) / level;
  let up = cross(to, right);
  // Only the part of the picture that somebody fills.
  let box = BOXES[row * 3 + tier];
  let q = vec2f(corners[vertex].x * box.x, select(box.y, box.z, corners[vertex].y > 0));
  // Those who jump and wave do not stand still.
  let lively = f32(row >= LIVELY_FROM && row < LIVELY_TO);
  let hop = lively * .05 * abs(sin(f.time * 4.1 + chance * 40));
  out.p = middle + (right * q.x + up * q.y) * size + vec3f(0, hop, 0) + to * .16;
  out.uv = vec4f((vec2f(f32(column + tier * u32(SIDES)), f32(row)) + vec2f(.5 + .5 * q.x / WINDOW.x, .5 - .5 * q.y / WINDOW.y)) / vec2f(f32(COLUMNS), f32(ROWS)), q);
  out.faded = .72 + .5 * fract(chance * 7.31);
  out.look = look;
  out.right = right;
  out.up = up;
  out.clip = projectWorld(out.p);
  return out;
}
@vertex fn fan(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Fan { return seated(vertex, instance); }
@vertex fn fanMirrored(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Fan {
  var out = seated(vertex, instance);
  if (out.faded < 0) { out.clip = vec4f(2, 2, 2, 1); return out; }
  let road = mirrorHeight(out.p.xz);
  out.clip = projectWorld(vec3f(out.p.x, 2 * road - out.p.y, out.p.z));
  out.above = out.p.y - road;
  return out;
}
fn cheering(in: Fan, coverage: ptr<function, f32>) -> Surface {
  let normal = textureSample(pictures, linearSampler, in.uv.xy, 0);
  let share = textureSample(pictures, linearSampler, in.uv.xy, 1) / max(normal.a, .02);
  let q = normal.xyz / max(normal.a, .02);
  // Between the legs and under the bench it is dark, whatever is behind.
  let below = smoothstep(-.52, -.6, in.uv.w) * smoothstep(.245, .225, abs(in.uv.z));
  *coverage = max(normal.a, below);
  let look = &bodies[in.look];
  let body = share.x + share.y + share.z + share.w;
  let top = select(select((*look).colours[5].rgb, (*look).colours[3].rgb, (*look).covered == 1u), (*look).colours[2].rgb, (*look).covered == 2u);
  var s: Surface;
  s.p = in.p;
  s.v = normalize(f.eye - in.p);
  let e = q.xy * 2 - 1;
  s.n = normalize(in.right * e.x + in.up * e.y + cross(in.right, in.up) * sqrt(max(.04, 1 - dot(e, e))));
  s.face = s.n;
  s.base = (*look).colours[0].rgb * in.faded * share.x + (*look).colours[1].rgb * share.y + (*look).colours[4].rgb * share.z + top * share.w + .025 * saturate(1 - body);
  // Below the shoulders of the row in front it is darker: they sit knee to back.
  s.base *= mix(.3, 1., pow(saturate(q.z), 1.2)) * mix(.16, 1., smoothstep(-.96, -.01, in.uv.w)) * (1 - .45 * f.wet * f32((*look).covered != 2u) * .5);
  s.base = mix(vec3f(.006), s.base, smoothstep(.3, .6, normal.a));
  s.rough = .85;
  s.dielectric = .035;
  return s;
}
@fragment fn watching(in: Fan) -> @location(0) vec4f {
  var coverage: f32;
  let s = cheering(in, &coverage);
  // As sharp as the pixel, however small the picture is.
  let alpha = saturate((coverage - .42) / max(fwidth(coverage), .08) + .5);
  if (in.faded < 0) { return vec4f(ambient(vec3f(0, 1, 0)) * .006, 1); }
  if (alpha < select(.5, .1, SAMPLES > 1)) { discard; }
  return vec4f(shade(s), alpha);
}
@fragment fn mirroredFan(in: Fan) -> @location(0) vec4f {
  var coverage: f32;
  let s = cheering(in, &coverage);
  if (coverage < .5 || in.above < .05) { discard; }
  return mirroredLight(in.p, s.n, s.base, vec3f(0), in.above);
}

// ---------- flags over the stands ----------
struct Banner { @builtin(position) clip: vec4f, @location(0) p: vec3f, @location(1) n: vec3f, @location(2) uv: vec2f, @location(3) @interpolate(flat) look: u32, @location(4) @interpolate(flat) chance: f32 }
@vertex fn flying(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Banner {
  let corners = array<vec2f, 6>(vec2f(0,0), vec2f(1,0), vec2f(1,1), vec2f(0,0), vec2f(1,1), vec2f(0,1));
  let seat = seats[instance];
  let chance = f32(seat.bits >> 24u) / 255;
  let yaw = f32(seat.bits & 0xffffu) / 65535 * 6.28318531;
  let q = corners[vertex % 6];
  let field = vertex / 6;
  let cloth = field < 30;
  // Swung to and fro over the heads, the cloth behind the pole.
  let pace = 1.5 + .9 * fract(chance * 5.7);
  let phase = f.time * pace + chance * 40;
  let lean = .42 * sin(phase);
  let trail = -cos(phase);
  let way = vec3f(cos(yaw), 0, -sin(yaw));
  let ahead = vec3f(sin(yaw), 0, cos(yaw));
  let pole = normalize(way * sin(lean) + vec3f(0, cos(lean), 0) + ahead * .12);
  let foot = seat.p + ahead * .22 + vec3f(0, 1.02, 0);
  let size = vec2f(1.15 + .75 * fract(chance * 3.1), .8 + .45 * fract(chance * 9.7));
  let long = 1.35 + size.y;
  var out: Banner;
  if (cloth) {
    let at = (vec2f(f32(field % 10), f32(field / 10)) + q) / vec2f(10, 3);
    let run = way * trail * .9 + ahead * (.35 + .3 * sin(phase * .5));
    let outer = normalize(run + vec3f(0, -.25 - .3 * (1 - abs(trail)), 0));
    let across = normalize(cross(outer, pole));
    let wave = at.x * 7.5 - f.time * 8.5 + at.y * 1.3 + chance * 9;
    let deep = .1 * at.x;
    out.p = foot + pole * (long - at.y * size.y) + outer * at.x * size.x * .96 + across * deep * sin(wave) - vec3f(0, .22 * at.x * at.x * size.y, 0);
    out.n = normalize(across - outer * (.1 * sin(wave) + deep * 7.5 * cos(wave)) / size.x);
    out.uv = at;
  } else {
    let side = normalize(cross(pole, f.eye - foot));
    out.p = foot + pole * (q.y * long - .25) + side * (q.x - .5) * .024;
    out.n = normalize(f.eye - foot);
    out.uv = vec2f(-1);
  }
  out.look = (seat.bits >> 16u) & 255u;
  out.chance = chance;
  out.clip = projectWorld(out.p);
  return out;
}
@fragment fn flown(in: Banner) -> @location(0) vec4f {
  let look = &bodies[in.look];
  var s: Surface;
  s.p = in.p;
  s.v = normalize(f.eye - in.p);
  s.n = normalize(in.n);
  if (dot(s.n, s.v) < 0) { s.n = -s.n; }
  s.face = s.n;
  s.rough = .8;
  s.dielectric = .035;
  let first = max(select((*look).colours[2].rgb * 1.3, crowd.colour, in.chance < crowd.share), vec3f(.03, .035, .06));
  // Plain, in two halves or in three bars.
  let sort = fract(in.chance * 11.3);
  let bar = select(in.uv.y, in.uv.x, fract(in.chance * 17.1) < .5) * 3;
  s.base = first;
  if (sort > .4) { s.base = select(first, select(vec3f(.66), (*look).colours[1].rgb * 1.4, bar > 2 && sort > .7), bar > 1); }
  s.base *= .8 + .2 * smoothstep(0., .02, min(in.uv.y, 1 - in.uv.y));
  if (in.uv.x < 0) { s.base = vec3f(.2); s.rough = .5; }
  // Thin cloth: the sun comes through from behind.
  s.glow = s.base * .1 * skylight.sun.rgb * saturate(-dot(s.n, f.sun));
  return lit(s);
}
