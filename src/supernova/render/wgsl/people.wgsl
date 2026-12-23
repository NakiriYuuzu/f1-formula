// People: one mesh of dressed bodies bent by dual quaternions, see src/supernova/people. The vertices are read from a buffer, so that
// each knows the vertex it slides to when the next coarser level takes over.
struct Vert { place: u32, more: u32, heavy: u32, normal: u32, uv: u32, bones: u32, weights: u32, next: u32 }
struct Body {
  model: mat4x4f,
  colours: array<vec4f, 6>, // COLOURS in wardrobe.ts; fourths: build, pattern, seed, visor, sort of outfit, shade of the hair
  bones: u32, // its first bone, in vec4s
  cell: u32, // its picture, for the pictures of the crowd; of a look: which row of pictures
  scale: f32,
  covered: u32, // of a look: what the fourth share of a picture shows. 0 hair, 1 cap, 2 umbrella
}
struct Seat { p: vec3f, bits: u32 } // yaw 16 bits, look 8, when it rains 8
struct Crowd { reach: f32, wet: f32, looks: u32, spare: f32 } // nearer than `reach` (m) the seats are drawn as bodies
struct Shape {
  @builtin(position) clip: vec4f,
  @location(0) p: vec3f,
  @location(1) n: vec3f,
  @location(2) rest: vec3f,
  @location(3) uv: vec4f, // place in the picture, open to the sky, folds of a bent joint
  @location(4) @interpolate(flat) ids: vec3u, // body, material, picture
  @location(5) above: f32,
}
struct Corner { p: vec3f, n: vec3f, rest: vec3f, uv: vec2f, open: f32, fold: f32, material: u32, sheet: u32 }

fn octahedral(e: vec2f) -> vec3f {
  let z = 1 - abs(e.x) - abs(e.y);
  let t = max(-z, 0.);
  return normalize(vec3f(e.x - select(-t, t, e.x >= 0), e.y - select(-t, t, e.y >= 0), z));
}
fn spun(r: vec4f, v: vec3f) -> vec3f { return v + 2 * cross(r.xyz, cross(r.xyz, v) + r.w * v); }
fn moved(r: vec4f, d: vec4f, v: vec3f) -> vec3f { return spun(r, v) + 2 * (r.w * d.xyz - d.w * r.xyz + cross(r.xyz, d.xyz)); }
// Elbows and knees: the bones before and after, where they meet at rest, and the way along the limb. HINGES comes from layers/people.ts.
fn bent(id: u32, body: u32) -> Corner {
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
  out.p = moved(r, d, out.rest + heavy);
  out.n = spun(r, octahedral(unpack2x16snorm(v.normal)));
  let crease = v.bones >> 24u;
  if (crease > 0) {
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
  var at = bent(id, body);
  if (slide > 0) {
    let next = verts[id].next;
    let to = bent(select(next & 0xffffu, next >> 16u, (who >> 24u) == 1u), body);
    // Everything goes along: what is painted by place stays where it is.
    at.p = mix(at.p, to.p, slide);
    at.rest = mix(at.rest, to.rest, slide);
    at.uv = mix(at.uv, to.uv, slide);
    at.fold = mix(at.fold, to.fold, slide);
    at.n = mix(at.n, to.n, slide);
    at.open = mix(at.open, to.open, slide);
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
  return out;
}
@vertex fn person(@builtin(vertex_index) id: u32, @builtin(instance_index) instance: u32) -> Shape {
  var out = shapeOf(id, instance);
  out.clip = projectWorld(out.p);
  return out;
}
@vertex fn personShadow(@builtin(vertex_index) id: u32, @builtin(instance_index) instance: u32) -> @builtin(position) vec4f {
  let who = who[instance];
  return castShadow((bodies[who & 0xffffu].model * vec4f(bent(id, who & 0xffffu).p, 1)).xyz);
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
  let l = 1 / sqrt(max(max(dot(u, u), dot(v, v)), 1e-20));
  return normalize(n + (u * t.x + v * t.y) * l);
}
fn line(x: f32, half: f32, soft: f32) -> f32 { return 1 - smoothstep(half - soft, half + soft, abs(x)); }
// Metres down the arm from the shoulder.
fn downArm(rest: vec3f) -> f32 { return (abs(rest.x) - .185) * .7071 + (1.425 - rest.y) * .7071; }

fn wearing(in: Shape, k: Slope, texel: vec3f, fold: vec2f) -> Surface {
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
  s.rough = .86;
  s.dielectric = .035;
  var sheen = .55;
  var soak = .5; // how much darker it is when wet
  var open = in.uv.z;
  let sheeted = in.ids.z != 15u;
  if (sheeted && in.ids.z != 5u && in.ids.z != 6u) {
    n = stamped(n, k, (texel.xy * 2 - 1.004) * 1.25);
    open *= clamp(texel.z * 2, .4, 1.25);
  }
  if (in.uv.w > .01 && in.ids.y != M_SKIN) { n = raised(n, k, fold.x, fold.y); }
  let arm = abs(r.x) > .205 && r.y < 1.44;
  let side = abs(r.x);
  let down = downArm(r);
  switch (in.ids.y) {
    case M_SKIN: {
      let tone = (*body).colours[4].rgb;
      let own = select(vec3f(1), pow(texel, vec3f(2.2)) * 2, sheeted);
      // A dark skin has less contrast between its parts.
      s.base = tone * mix(vec3f(1), own, .55 + .45 * saturate(tone.g * 2));
      s.rough = .52;
      sheen = .15;
      soak = .15;
    }
    case M_EYE: {
      let d = length(in.uv.xy - .5) * 2;
      let iris = mix(vec3f(.06, .035, .02), vec3f(.12, .16, .2), step(.8, seed));
      s.base = mix(mix(vec3f(.012), iris, smoothstep(.16, .2, d)), vec3f(.62, .58, .55), smoothstep(.44, .52, d));
      s.rough = .12;
      sheen = 0;
      soak = 0;
    }
    case M_HAIR: { s.base = (*body).colours[5].rgb; s.rough = .5; sheen = .35; soak = .3; }
    case M_SUIT, M_COLLAR, M_HOOD: {
      s.base = suit;
      if (in.ids.y == M_HOOD) { s.base = select(vec3f(.62), vec3f(.05), sort == 0u && pattern > .45); }
      if (in.ids.y == M_COLLAR) { s.base = select(second, suit * .8, sort == 2u); }
      if (in.ids.y == M_SUIT && sort <= 1u) {
        // Yoke and panels in the second colour, piping between them, a zip under a flap.
        let yoke = 1.36 + .05 * side - select(0., .03, r.z < 0);
        let torso = !arm && r.y > .985;
        // Over the shoulder the line runs on round the top of the sleeve.
        let above = mix(r.y - yoke, .075 - down, smoothstep(.185, .235, side));
        var other = smoothstep(-soft, soft, above) * step(.98, r.y);
        var edge = line(above, .004, soft) * step(.98, r.y);
        if (pattern < .5) {
          let flank = .148 - .06 * smoothstep(1.02, 1.3, r.y) * smoothstep(1.4, 1.2, r.y);
          if (torso) { other = max(other, smoothstep(flank - soft, flank + soft, side) * step(r.y, yoke)); edge = max(edge, line(side - flank, .003, soft) * step(r.y, yoke)); }
        }
        let stripe = line(abs(r.z + .005) - .012, .0065, soft) * f32(r.y < .93 && side > .1);
        s.base = mix(s.base, second, other);
        s.base = mix(s.base, trim, max(edge, max(stripe, line(down - .2, .022, soft) * f32(arm) * step(.35, pattern))));
        let zip = line(r.x, .009, soft) * f32(torso && r.z > 0 && r.y < 1.46);
        s.base = mix(s.base, s.base * .55, zip * (.5 + .5 * line(r.x, .002, soft)));
        open *= 1 - .25 * line(r.y - .965, .002, soft);
        // Pads sewn on the knees, quilted in rows.
        let q = abs(vec2f(side - .098, r.y - .495)) - vec2f(.04, .066);
        let knee = length(max(q, vec2f(0))) + min(max(q.x, q.y), 0) - .024;
        let pad = smoothstep(soft, -soft, knee) * f32(sort == 0u && r.z > 0 && r.y < .62);
        s.base = mix(s.base, vec3f(.024), pad);
        s.rough = mix(s.rough, .6, pad);
        open *= 1 - .4 * max(line(knee, .003, soft) * f32(sort == 0u && r.z > 0), pad * line(fract(r.y * 40) - .5, .07, soft * 40));
      }
      if (in.ids.y == M_SUIT && sort == 2u) {
        // Bands of glass beads in the cloth: chest and belly, over the shoulders, sleeves and shins.
        var band = 0.;
        if (arm) { band = line(down - .36, .025, soft); }
        else if (r.y > .98) { band = max(max(line(r.y - 1.09, .025, soft), line(r.y - 1.235, .025, soft)), line(side - .105, .025, soft) * step(1.235, r.y)); }
        else { band = max(line(r.y - .27, .025, soft), line(r.y - .4, .025, soft)); }
        s.base = mix(s.base, trim, band);
        s.rough = mix(s.rough, .55, band);
        open *= 1 - .3 * line(r.x, .003, soft) * f32(r.z > 0 && r.y > .97);
      }
    }
    case M_SHIRT: {
      s.base = suit;
      if (sort == 3u) {
        // Team shirt: sides and collar in another colour, a button strip.
        let flank = smoothstep(.135 - soft, .135 + soft, side) * smoothstep(1.3 + soft, 1.3 - soft, r.y) * f32(!arm);
        s.base = mix(s.base, trim, max(line(down - .2, .01, soft) * f32(arm), flank * .85));
        open *= 1 - .35 * line(r.x, .012, soft) * f32(r.z > 0 && r.y > 1.33);
      } else if (sort == 4u) {
        // What is printed on shirts: a block on the chest, hoops, or nothing.
        let print = f32(r.z > .02 && !arm) * line(r.x, .085 + .03 * fract(seed * 7), soft) * line(r.y - 1.3, .03 + .05 * fract(seed * 13), soft);
        if (pattern < .42) { s.base = mix(s.base, trim, print * step(.35, fract(r.x * 41 + floor(r.y * 34) * .37 + seed))); }
        else if (pattern < .52) { s.base = mix(s.base, trim, smoothstep(-.1, .1, sin(r.y * 90)) * f32(!arm)); }
      }
    }
    case M_JACKET: { s.base = suit * .9; s.rough = .7; sheen = .35; soak = .3; }
    case M_TROUSERS, M_JEANS: { s.base = second; if (in.ids.y == M_JEANS && sort == 4u) { s.base = mix(s.base, s.base * 1.5 + .02, smoothstep(.75, .55, r.y) * smoothstep(.35, .5, r.y) * .4); } }
    // A mechanic's is of the cloth of the overalls, a driver's holds the driver in the car.
    case M_BELT: { s.base = select(suit * .6 + .006, trim, sort == 1u); s.rough = .7; }
    case M_GLOVE: {
      s.base = mix(vec3f(.022), second, .35 * f32(sort <= 1u));
      s.base = mix(s.base, trim, line(down - .528, .012, soft) * f32(sort <= 1u));
      s.rough = .72;
    }
    case M_BOOT: { s.base = vec3f(.02); s.rough = mix(.5, .8, step(r.y, .022)); sheen = .1; soak = .2; }
    case M_SHOE: { s.base = mix(mix(vec3f(.5), mix(vec3f(.03), vec3f(.13, .12, .115), fract(seed * 11)), step(.3, fract(seed * 31.7))), vec3f(.48), step(r.y, .02) * step(.5, fract(seed * 5))); s.rough = .7; sheen = .1; }
    case M_SHELL: {
      // A painted shell: a band over the crown and a line around the visor.
      s.base = shell;
      let crown = line(r.x, .034 + .03 * pattern, soft) * step(1.735, r.y);
      s.base = mix(s.base, second, max(crown, f32(pattern > .6) * smoothstep(1.625 + soft, 1.625 - soft, r.y)));
      s.base = mix(s.base, trim, max(line(r.x, .044 + .03 * pattern, soft) * step(1.735, r.y) * (1 - crown), line(r.y - 1.752, .004, soft)));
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
    case M_PONCHO: { s.base = suit; s.rough = .26; s.dielectric = .05; sheen = .1; soak = 0; }
    case M_UMBRELLA: { s.base = mix(trim, second, step(.5, fract((atan2(r.y - .972, r.x + .602) / 6.2832 + .5) * 4)) * step(.6, pattern)); s.rough = .5; soak = .1; }
    case M_BAG: { s.base = second * .7 + .01; s.rough = .75; }
    case M_LEAD, M_FOAM: { s.base = vec3f(.02); s.rough = .75; sheen = .1; }
    default: { s.base = vec3f(.5, 0, .5); }
  }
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
fn dressed(in: Shape) -> Surface {
  let k = Slope(dpdx(in.p), dpdy(in.p), dpdx(in.uv.xy), dpdy(in.uv.xy));
  let texel = textureSample(sheets, linearSampler, vec2f(in.uv.x, 1 - in.uv.y), min(in.ids.z, 7u)).rgb;
  // Ridges across the limb, 16 to 26 mm apart, as high as the joint is bent. Over the kneecap and the elbow the cloth is taut.
  let q = in.rest * vec3f(1, 1, 1.3);
  let leg = in.rest.y < .93 && abs(in.rest.x) < .25;
  let along = select(downArm(in.rest), in.rest.y, leg);
  let loose = select(smoothstep(-.05, .02, in.rest.z), smoothstep(.07, -.02, in.rest.z), leg);
  var ridge = 0.;
  if (in.uv.w * loose > .004) { ridge = sin(along * 300 + 5 * noise(q.xy * 34 + q.z * 21) + 2.4 * sin(q.x * 40 + q.z * 31)) * in.uv.w * loose * .0052; }
  return wearing(in, k, texel, vec2f(dpdx(ridge), dpdy(ridge)));
}
@fragment fn people(in: Shape) -> @location(0) vec4f { return lit(dressed(in)); }
@fragment fn mirroredPeople(in: Shape) -> @location(0) vec4f {
  if (in.above < .01) { discard; }
  let s = dressed(in);
  return mirroredLight(in.p, s.n, s.base, vec3f(0), in.above);
}

// ---------- where feet and knees touch the ground ----------
struct Touch { @builtin(position) clip: vec4f, @location(0) local: vec2f, @location(1) @interpolate(flat) at: vec4f, @location(2) @interpolate(flat) way: vec2f }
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
  let p = corners[vertex % 6u] * CONTACTS[part].half * 2.1;
  let xz = at.xz + ahead * p.y + vec2f(ahead.y, -ahead.x) * p.x;
  let strength = .82 * (1 - smoothstep(.015, .16, high));
  var out: Touch;
  out.clip = select(vec4f(2, 2, 2, 1), projectWorld(vec3f(xz.x, ground + .012, xz.y)), strength > .01);
  out.local = p / CONTACTS[part].half;
  out.at = vec4f(at.x, ground, at.z, strength);
  out.way = ahead;
  return out;
}
fn underFoot(d: f32, strength: f32) -> f32 { return 1 - strength * pow(1 - smoothstep(.35, 2.05, d), 1.6); }
@fragment fn touchShade(in: Touch) -> @location(0) vec4f { return vec4f(0, 0, 0, 1 - underFoot(length(in.local), in.at.w)); }

// Where there is ambient occlusion the contact belongs to that. Reads the half depth of the occlusion stage.
@fragment fn touchOcclusion(in: Touch) -> @location(0) vec4f {
  let place = f.eye + fromEye(floor(in.clip.xy) * 2 + .5, textureLoad(halfDepth, vec2i(in.clip.xy), 0).r);
  let d = length(in.local);
  return vec4f(mix(underFoot(d, in.at.w), 1, smoothstep(.03, .09, abs(place.y - in.at.y))));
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
  let texel = textureSample(sheets, linearSampler, vec2f(in.uv.x, 1 - in.uv.y), min(in.ids.z, 7u)).rgb;
  var n = normalize(in.n);
  if (n.z < 0) { n = -n; }
  var share = vec4f(0);
  switch (in.ids.y) {
    case M_SUIT, M_SHIRT, M_JACKET, M_PONCHO, M_COLLAR: { share.x = 1; }
    case M_TROUSERS, M_JEANS, M_BAG: { share.y = 1; }
    case M_SKIN: { share.z = 1; }
    case M_HAIR, M_CAP, M_UMBRELLA: { share.w = 1; }
    default: {}
  }
  var open = in.uv.z;
  if (in.ids.z < 5u) { open *= clamp(texel.z * 2, .4, 1.2); }
  return Sides(vec4f(n.xy * .5 + .5, open, 1), share);
}
struct Fan {
  @builtin(position) clip: vec4f,
  @location(0) p: vec3f,
  @location(1) uv: vec2f,
  @location(2) @interpolate(flat) look: u32,
  @location(3) @interpolate(flat) right: vec3f,
  @location(4) @interpolate(flat) up: vec3f,
  @location(5) @interpolate(flat) fade: f32,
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
  let level = max(length(to.xz), .02);
  // Which side of the person shows: 0 the front, a quarter turn further its left.
  let turned = atan2(to.x, to.z) - yaw;
  let column = u32(round(turned / 6.28318531 * SIDES) + 2 * SIDES) % u32(SIDES);
  let height = atan2(to.y, level);
  let tier = select(select(0u, 1u, height > .05), 2u, height > .55);
  let right = vec3f(to.z, 0, -to.x) / level;
  let up = cross(to, right);
  let q = corners[vertex];
  var out: Fan;
  // Those who jump and wave do not stand still.
  let lively = f32(row >= LIVELY_FROM && row < LIVELY_TO);
  let hop = lively * .05 * abs(sin(f.time * 4.1 + chance * 40));
  out.p = middle + (right * q.x * WINDOW.x + up * q.y * WINDOW.y) * size + vec3f(0, hop, 0) + to * .16;
  out.uv = (vec2f(f32(column + tier * u32(SIDES)), f32(row)) + vec2f(.5 + .5 * q.x, .5 - .5 * q.y)) / vec2f(f32(COLUMNS), f32(ROWS));
  out.look = look;
  out.right = right;
  out.up = up;
  // A body takes over inside the reach: the picture comes in over it just before.
  out.fade = smoothstep(crowd.reach * .9, crowd.reach * .985, far);
  if (out.fade <= 0) { out.p = f.eye; }
  return out;
}
@vertex fn fan(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Fan {
  var out = seated(vertex, instance);
  out.clip = select(projectWorld(out.p), vec4f(2, 2, 2, 1), out.fade <= 0);
  return out;
}
@vertex fn fanMirrored(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Fan {
  var out = seated(vertex, instance);
  let road = mirrorHeight(out.p.xz);
  out.clip = projectWorld(vec3f(out.p.x, 2 * road - out.p.y, out.p.z));
  out.above = out.p.y - road;
  return out;
}
fn cheering(in: Fan, coverage: ptr<function, f32>) -> Surface {
  let normal = textureSample(pictures, linearSampler, in.uv, 0);
  let share = textureSample(pictures, linearSampler, in.uv, 1) / max(normal.a, .02);
  let q = normal.xyz / max(normal.a, .02);
  *coverage = normal.a;
  let look = &bodies[in.look];
  let body = share.x + share.y + share.z + share.w;
  let top = select(select((*look).colours[5].rgb, (*look).colours[3].rgb, (*look).covered == 1u), (*look).colours[2].rgb, (*look).covered == 2u);
  var s: Surface;
  s.p = in.p;
  s.v = normalize(f.eye - in.p);
  let e = q.xy * 2 - 1;
  s.n = normalize(in.right * e.x + in.up * e.y + cross(in.right, in.up) * sqrt(max(.04, 1 - dot(e, e))));
  s.face = s.n;
  s.base = (*look).colours[0].rgb * share.x + (*look).colours[1].rgb * share.y + (*look).colours[4].rgb * share.z + top * share.w + .025 * saturate(1 - body);
  // Below the shoulders of the row in front it is darker: they sit knee to back.
  s.base *= mix(.3, 1., pow(saturate(q.z), 1.2)) * (1 - .45 * f.wet * f32((*look).covered != 2u) * .5);
  s.rough = .85;
  s.dielectric = .035;
  return s;
}
@fragment fn watching(in: Fan) -> @location(0) vec4f {
  var coverage: f32;
  let s = cheering(in, &coverage);
  // As sharp as the pixel, however small the picture is.
  let alpha = saturate((coverage - .42) / max(fwidth(coverage), .08) + .5) * in.fade;
  if (alpha < select(.5, .1, SAMPLES > 1)) { discard; }
  return vec4f(shade(s), alpha);
}
@fragment fn mirroredFan(in: Fan) -> @location(0) vec4f {
  var coverage: f32;
  let s = cheering(in, &coverage);
  if (coverage < .5 || in.above < .05) { discard; }
  return mirroredLight(in.p, s.n, s.base, vec3f(0), in.above);
}
