// Trees and bushes: as meshes near the eye, as pictures farther away, both lit by the same few rules. Leaves are lit as part
// of a crown: how far the sun has to come through it, how much sky a place in it sees, and what shines through a leaf.

// Colours of a plant. green: leaves, a: the share of light that passes through one. wood, a: how far its leaves have turned.
// fall, young: before they drop, and when they have opened. crown: height of its middle, radii across and up, height, all as built.
// frame: middle and half the edge of its pictures, half its width in them.
struct Plant { green: vec4f, wood: vec4f, fall: array<vec4f, 2>, crown: vec4f, frame: vec4f }
struct Forest { ground: vec4f, plants: array<Plant, PLANTS> } // ground: height of 0 and of a step

struct Standing { foot: vec3f, scale: vec3f, turn: vec2f, height: f32, plant: u32, closed: f32, giving: f32, dice: f32, street: f32 } // street: light of street lamps, 0..1
fn standing(tree: vec4u) -> Standing {
  let plant = (tree.w >> 19) & 31;
  let height = f32(tree.w & 255) * HEIGHT_STEP;
  let k = height / forest.plants[plant].crown.w;
  let wide = k * (.5 + .8 / 15 * f32((tree.w >> 15) & 15));
  let angle = f32((tree.w >> 8) & 127) / 128 * 6.28319;
  let giving = f32((tree.z >> 16) & 127) / 127;
  return Standing(vec3f(bitcast<f32>(tree.x), forest.ground.x + forest.ground.y * f32(tree.z & 0xFFFF) - .12, bitcast<f32>(tree.y)),
    vec3f(wide, k, wide), vec2f(cos(angle), sin(angle)), height, plant, f32((tree.z >> 26) & 7) / 7,
    select(giving, -1 - giving, ((tree.z >> 23) & 1) == 1), f32(tree.w >> 24) / 256, f32(tree.z >> 29) / 7);
}
// Rise of the ground for each metre east and south.
fn slopeUnder(tree: vec4u) -> vec2f { return (vec2f(f32((tree.z >> 21) & 31), f32((tree.z >> 16) & 31)) - 16) / 15; }
// 0 where the shadow maps hold the shadow of what stands here, 1 where they do not. As in visibility().
fn beyondMap(p: vec3f) -> f32 { return 1 - within(CASCADES - 1, (f.sunView * vec4f(p, 1)).xyz); }
// How much of the sun reaches a place in the air. One look at the map: light spreads in a crown and hides the edges of shadows.
fn sunAt(p: vec3f) -> f32 {
  let last = CASCADES - 1;
  let q = (f.sunView * vec4f(p, 1)).xyz;
  let known = select(within(last, q), 0., q.z >= 1);
  let land = pastHills(p);
  if (land * known <= 0) { return land; }
  var level = 0u;
  for (var i = 0u; i < last; i++) { level += u32(within(i, q) < 1); }
  let box = f.cascades[level];
  let at = (q.xy - box.xy) / box.z * vec2f(.5, -.5) + .5;
  return land * mix(1, textureSampleCompareLevel(shadowMap, shadowSampler, at, level, q.z - (.02 + .5 * box.w) / f.sunDepth), known);
}
fn turnedBy(p: vec3f, turn: vec2f) -> vec3f { return vec3f(p.x * turn.x + p.z * turn.y, p.y, p.z * turn.x - p.x * turn.y); }
fn turnedBack(p: vec3f, turn: vec2f) -> vec3f { return vec3f(p.x * turn.x - p.z * turn.y, p.y, p.z * turn.x + p.x * turn.y); }

// No two trees of a kind have quite the same green, and in autumn each turns in its own week.
fn leafColour(plant: Plant, dice: f32, at: vec2f) -> vec3f {
  let other = fract(dice * 7.13 + .37);
  let green = plant.green.rgb * (.82 + .36 * other) * mix(vec3f(1.1, 1.02, .9), vec3f(.92, .99, 1.05), fract(dice * 3.71));
  let turned = smoothstep(dice - .22, dice + .16, plant.wood.a * 1.3 - .16);
  return mix(green, mix(plant.fall[0].rgb, plant.fall[1].rgb, other) * (.8 + .4 * fract(dice * 11.3)), turned);
}

// Gusts travel over the land. Trunks bend a little, twigs more.
fn sway(foot: vec3f, height: f32, y: f32) -> vec3f {
  let force = .4 + .6 * f.rain;
  let gust = .6 + .4 * sin(f.time * .9 - foot.x * .031 - foot.z * .023) + .22 * sin(f.time * 2.3 + foot.x * .37 + foot.z * .11);
  let up = saturate(y / max(height, 1));
  return vec3f(.8, 0, .6) * (force * gust * up * up * min(height, 22) * .011);
}

// Metres of the way to the sun that lead through the crown, from a place in it. q, d: place and direction in units of the crown.
fn wayOut(q: vec3f, d: vec3f) -> f32 {
  let a = dot(d, d);
  let b = dot(q, d);
  return max(0, (sqrt(max(0, b * b - a * (dot(q, q) - 1))) - b) / a);
}
struct Fall { sun: f32, sky: f32, out: f32 }
// `q`: the place in units of the crown. `open`: how much sky it sees in its own crown.
fn lightIn(tree: Standing, plant: Plant, q: vec3f, y: f32, open: f32) -> Fall {
  let radii = plant.crown.yzy * tree.scale;
  let out = wayOut(q, turnedBack(f.sun, tree.turn) / radii);
  // Leaves stand denser in a small crown.
  var sun = exp(-out * 2.1 / (radii.x + radii.y));
  // In a closed wood the neighbours take the light from the side.
  let below = max(0, tree.height * .9 - y);
  sun *= mix(1, exp(-below / max(f.sun.y, .2) * .11), tree.closed);
  let sky = open * mix(1, .4 + .6 * smoothstep(.15, 1, y / tree.height), tree.closed * .85);
  return Fall(sun, sky, out);
}
fn lampsOn(p: vec3f, n: vec3f, street: f32) -> vec3f {
  var light = vec3f(0);
  if (f.night > .12) {
    for (var i = 0u; i < LIGHTS; i++) {
      let to = f.lamps[i].xyz - p;
      light += vec3f(.98, .97, .92) * f.lamps[i].w * 485 / (6 + dot(to, to)) * saturate(.35 + .65 * dot(n, normalize(to))) * smoothstep(-.3, .5, normalize(to).y);
    }
    light *= (f.night - .12) / .88 * .31831;
  }
  return light + STREET_LIGHT * (.55 * street * f.night);
}
// Sunlight on leaves, and through them towards an eye that looks into the light.
fn leafLight(base: vec3f, thin: f32, n: vec3f, v: vec3f, toSun: vec3f, sun: vec3f) -> vec3f {
  let facing = dot(n, toSun);
  let against = pow(saturate(-dot(v, toSun)), 4);
  let through = thin * (.45 * saturate(-facing * .8 + .2) + 1.1 * against);
  let h = normalize(v + toSun);
  let shine = (.03 + .1 * f.wet) * pow(saturate(dot(n, h)), 14);
  return sun * .31831 * (base * (1 - .35 * thin) * saturate(.24 + .76 * facing) + base * vec3f(1.4, 1.22, .5) * through + shine);
}

// Which samples of a pixel a surface with holes covers. `giving`: how far it has given way to another level, negative for the
// one that takes over. The new one comes before the old one goes: their leaves are not in the same places, and where each had
// half the samples one saw through both.
fn arrived(giving: f32) -> f32 { return saturate(2 * (-1 - giving)); }
fn covered(alpha: f32, giving: f32, pixel: vec2f, salt: f32) -> u32 {
  let turn = hash(floor(pixel));
  let noise = fract(turn * 7.3 + salt * .618);
  let samples = u32(max(1, SAMPLES));
  var mask = 0u;
  for (var i = 0u; i < samples; i++) {
    let step = f32(i) / f32(samples);
    let here = fract(turn + step);
    let shown = select(arrived(giving) > here, here >= 2 * giving - 1, giving >= 0);
    if (shown && alpha > (fract(noise + step) * .92 + .04)) { mask |= 1u << i; }
  }
  return mask;
}

// ---- Meshes ----
struct PlantVertex {
  @location(0) p: vec3f,
  @location(1) n: vec4f, // a: how much sky it sees
  @location(2) uv: vec2f,
  @location(3) looks: vec4f, // picture, phase, flutter, leaf
  @location(4) tree: vec4u,
}
struct Leaf {
  @builtin(position) clip: vec4f,
  @location(0) p: vec3f,
  @location(1) n: vec3f,
  @location(2) uv: vec2f,
  @location(3) light: vec4f, // of the sky and the lamps; a: share of the sun
  @location(4) @interpolate(flat) base: vec4f, // a: thinness
  @location(5) @interpolate(flat) wood: vec4f, // a: how far it has given way
  @location(6) @interpolate(flat) kind: vec2u, // picture; 1 for leaves
}
fn placed(v: PlantVertex, tree: Standing) -> vec3f {
  let local = turnedBy(v.p * tree.scale, tree.turn);
  let bent = sway(tree.foot, tree.height, local.y);
  let beat = sin(f.time * (3.1 + 2 * v.looks.y) + v.looks.y * 40 + local.x + local.z * 1.3) * v.looks.z * (.03 + .05 * f.rain) * length(bent) * 6;
  return tree.foot + local + bent * (1 + .5 * v.looks.z) + turnedBy(v.n.xyz, tree.turn) * min(beat, .3);
}
@vertex fn plant(v: PlantVertex) -> Leaf {
  let tree = standing(v.tree);
  let plant = forest.plants[tree.plant];
  let p = placed(v, tree);
  let n = normalize(turnedBy(v.n.xyz / tree.scale * tree.scale.y, tree.turn));
  let q = (v.p - vec3f(0, plant.crown.x, 0)) / plant.crown.yzy;
  let fall = lightIn(tree, plant, q, p.y - tree.foot.y, v.n.w * .5 + .5);
  // Look for other shadows from where the light enters the crown.
  let sun = fall.sun * sunAt(p + f.sun * (fall.out + .8));
  let leaf = v.looks.w > .3;
  var base = leafColour(plant, tree.dice, tree.foot.xz);
  if (leaf && v.looks.w < .8) { base = vec3f(.15, .105, .06); }
  return Leaf(projectWorld(p), p, n, v.uv * UV_REACH, vec4f(ambient(n) * fall.sky + lampsOn(p, n, tree.street) * (.4 + .6 * fall.sky), sun),
    vec4f(base, plant.green.a), vec4f(plant.wood.rgb, tree.giving), vec2u(u32(round(v.looks.x * 255)), u32(leaf)));
}
// `water`: none, before a wet road (Drawn in light.wgsl).
struct Shown { @location(0) colour: vec4f, @location(1) water: vec4f, @builtin(sample_mask) mask: u32 }
@fragment fn leaf(in: Leaf) -> Shown {
  let dx = dpdx(in.uv);
  let dy = dpdy(in.uv);
  let px = dpdx(in.p);
  let py = dpdy(in.p);
  let picture = textureSampleGrad(foliage, leafSampler, in.uv, in.kind.x, dx, dy);
  let across = cross(px, py);
  let level = log2(max(length(dx), length(dy)) * 512);
  // Sharp outlines close by, and leaves that grow as they shrink, so that crowns stay as dense from afar.
  let sharp = saturate((picture.a - .45) / max(fwidth(picture.a), .001) + .5);
  // A card seen from its edge would be a streak.
  let size = max(.000001, length(across));
  let v = normalize(f.eye - in.p);
  let edgeways = smoothstep(.23, .32, abs(dot(across / size, v)));
  let alpha = select(1, edgeways * mix(sharp, picture.a * (1 + .07 * max(0, level)), saturate(level + .5)), in.kind.y == 1);
  let mask = covered(alpha, in.wood.a, in.clip.xy, f32(in.kind.x) + floor(in.base.r * 400));
  // Two thirds of a card are holes. `discard` alone would light them all the same.
  if (mask == 0) { discard; return Shown(vec4f(0), vec4f(0), 0); }

  let relief = textureSampleGrad(foliageRelief, leafSampler, in.uv, in.kind.x, dx, dy).rgb;
  let rel = picture.rgb / .214;
  var n = normalize(in.n);
  // The lean of a single leaf, along the edges of its card.
  let right = normalize(px * dy.y - py * dx.y + vec3f(.00001));
  let up = normalize(cross(across / size, right));
  let lean = relief.xy * 2 - 1;
  n = normalize(n + (right * lean.x + up * lean.y) * 1.5);
  var colour: vec3f;
  if (in.kind.y == 1) {
    // Twigs between the leaves keep their own colour.
    let base = rel * in.base.rgb;
    colour = base * in.light.rgb + leafLight(base, in.base.a * relief.b, n, v, f.sun, skylight.sun.rgb * in.light.a);
  } else {
    let base = rel * in.wood.rgb * (1 - .4 * f.wet);
    colour = base * (in.light.rgb + skylight.sun.rgb * in.light.a * saturate(dot(n, f.sun)) * .31831);
  }
  return Shown(vec4f(colour, 0), vec4f(0), mask); // its crown has darkened it already
}

struct Shade { @builtin(position) clip: vec4f, @location(0) uv: vec2f, @location(1) @interpolate(flat) picture: u32 }
@vertex fn plantShadow(v: PlantVertex) -> Shade {
  return Shade(castShadow(placed(v, standing(v.tree))), v.uv * UV_REACH, u32(round(v.looks.x * 255)));
}
@fragment fn leafShadow(in: Shade) {
  if (textureSampleLevel(foliage, tileSampler, in.uv, in.picture, 2).a < .36) { discard; }
}

// ---- Pictures: every plant seen from 64 directions of the upper hemisphere, three of them blended ----
fn towards(cell: vec2f) -> vec3f {
  let e = cell / (VIEWS - 1) * 2 - 1;
  let p = vec2f(e.x + e.y, e.x - e.y) * .5;
  return normalize(vec3f(p.x, 1 - abs(p.x) - abs(p.y), p.y));
}
fn cellOf(d: vec3f) -> vec2f {
  let p = d.xz / (abs(d.x) + abs(d.y) + abs(d.z));
  return (vec2f(p.x + p.y, p.x - p.y) * .5 + .5) * (VIEWS - 1);
}
fn rightOf(d: vec3f) -> vec3f { return normalize(vec3f(d.z, 0, -d.x) + vec3f(.00001, 0, 0)); }

// Everything that is the same all over a picture is packed: tens of thousands of them pass through the tiler.
struct Picture {
  @builtin(position) clip: vec4f,
  @location(0) p: vec3f,
  @location(1) uv01: vec4f,
  @location(2) uv2: vec4f, // z, w: metres up and across, as built
  // First view and step to the third, layer; weights of two views, how far it has given way, how much the eye looks into the
  // sun; green, share of the sun that others leave; where the sun is in the axes the plant was built in.
  @location(3) @interpolate(flat) packed: vec4u,
  @location(4) @interpolate(flat) sky: vec4u, // its light from above with how closed the wood is, from the side with the loss of sun for each height below the top
}
fn picture(tree: vec4u, corner: u32, eye: vec3f) -> Picture {
  let t = standing(tree);
  let plant = forest.plants[t.plant];
  let middle = t.foot + vec3f(0, plant.frame.x * t.scale.y, 0);
  let v = normalize(eye - middle);
  // Pictures are taken of the plant as it was built: undo its turn and its proportions.
  var d = turnedBack(v, t.turn) / t.scale;
  d = normalize(vec3f(d.x, max(d.y, 0), d.z));
  let grid = cellOf(d);
  let first = clamp(floor(grid), vec2f(0), vec2f(VIEWS - 2));
  let part = saturate(grid - first);
  let third = select(vec2f(0, 1), vec2f(1, 0), part.x > part.y);
  let at = vec2f(f32(corner & 1), f32(corner >> 1)) * 2 - 1;
  let q = rightOf(d) * (at.x * plant.frame.z) + cross(d, rightOf(d)) * (at.y * plant.frame.y);
  var uv: array<vec2f, 3>;
  let cells = array<vec2f, 3>(first, first + 1, first + third);
  for (var i = 0; i < 3; i++) {
    let view = towards(cells[i]);
    let on = q - d * (dot(q, view) / max(.2, dot(d, view)));
    let right = rightOf(view);
    uv[i] = vec2f(dot(on, right), -dot(on, cross(view, right))) / plant.frame.y * .5 + .5;
  }
  let p = middle + turnedBy(q * t.scale, t.turn);
  // Mostly the nearest view: a mean of three has neither branches nor hollows.
  let shares = pow(vec3f(1 - max(part.x, part.y), min(part.x, part.y), abs(part.x - part.y)), vec3f(2.5));
  let giving = select(.502 - .498 * (1 + t.giving), .498 * t.giving, t.giving >= 0);
  let beside = ambient(normalize(vec3f(v.x, .15, v.z))) + lampsOn(t.foot + vec3f(0, t.height * .6, 0), v, t.street);
  let above = ambient(vec3f(0, 1, 0));
  return Picture(vec4f(0), p + sway(t.foot, t.height, p.y - t.foot.y), vec4f(uv[0], uv[1]), vec4f(uv[2], plant.frame.x + q.y, at.x * plant.frame.z),
    vec4u(u32(first.x) | (u32(first.y) << 4) | (u32(third.x) << 8) | (t.plant << 16),
      pack4x8unorm(vec4f(shares.xy / (shares.x + shares.y + shares.z), giving, pow(saturate(-dot(v, f.sun)), 4))),
      pack4x8unorm(vec4f(sqrt(leafColour(plant, t.dice, t.foot.xz) * 2), 1)), pack4x8snorm(vec4f(turnedBack(f.sun, t.turn), 0))),
    vec4u(pack2x16float(above.rg), pack2x16float(vec2f(above.b, t.closed)), pack2x16float(beside.rg), pack2x16float(vec2f(beside.b, t.height * .11 / max(f.sun.y, .2)))));
}
struct Seen { n: vec3f, shade: f32, alpha: f32, giving: f32 } // shade: wood below .2, leaves from .25
// `small`: every pixel shows one of the three views, which is enough where a picture is drawn smaller than it is.
// `aside`: looks this far beside the place, in shares of the picture.
fn seenIn(in: Picture, small: bool, aside: vec2f) -> Seen {
  let layer = in.packed.x >> 16;
  let first = vec2f(f32(in.packed.x & 15), f32((in.packed.x >> 4) & 15));
  let step = f32((in.packed.x >> 8) & 1);
  let w = unpack4x8unorm(in.packed.y);
  let dx = dpdx(in.uv01.xy) / VIEWS;
  let dy = dpdy(in.uv01.xy) / VIEWS;
  let edge = vec2f(.012);
  let a = (first + clamp(in.uv01.xy + aside, edge, 1 - edge)) / VIEWS;
  let b = (first + 1 + clamp(in.uv01.zw + aside, edge, 1 - edge)) / VIEWS;
  let c = (first + vec2f(step, 1 - step) + clamp(in.uv2.xy + aside, edge, 1 - edge)) / VIEWS;
  var sum: vec4f;
  if (small) {
    let turn = hash(floor(in.clip.xy) + 7);
    sum = textureSampleGrad(pictures, leafSampler, select(select(c, b, turn < w.x + w.y), a, turn < w.x), layer, dx, dy);
  } else {
    sum = w.x * textureSampleGrad(pictures, leafSampler, a, layer, dx, dy) + w.y * textureSampleGrad(pictures, leafSampler, b, layer, dx, dy)
      + (1 - w.x - w.y) * textureSampleGrad(pictures, leafSampler, c, layer, dx, dy);
  }
  let alpha = max(sum.a, .001);
  let xz = sum.rg / alpha * 2 - 1;
  return Seen(vec3f(xz.x, sqrt(max(0, 1 - dot(xz, xz))), xz.y), sum.b / alpha, sum.a, select(-1 - (w.z - .502) / .498, w.z / .498, w.z < .501));
}
fn greenOf(in: Picture) -> vec4f {
  let c = unpack4x8unorm(in.packed.z);
  return vec4f(c.rgb * c.rgb * .5, c.a);
}
// The light on a place of the picture, as lightIn() and leafLight() have it for a mesh.
fn litPicture(in: Picture, s: Seen) -> vec3f {
  let green = greenOf(in);
  let above = vec4f(unpack2x16float(in.sky.x), unpack2x16float(in.sky.y));
  let beside = vec4f(unpack2x16float(in.sky.z), unpack2x16float(in.sky.w));
  // Seen from above, the crown bulges out of its picture towards the eye.
  let crown = forest.plants[in.packed.x >> 16].crown;
  let tall = (in.uv2.z + crown.z * s.n.y * saturate(normalize(f.eye - in.p).y)) / crown.w;
  let facing = dot(s.n, unpack4x8snorm(in.packed.w).xyz);
  let sun = skylight.sun.rgb * green.a * .31831 * mix(1, exp(-max(0, .9 - tall) * beside.a), above.a);
  let sky = mix(beside.rgb, above.rgb, s.n.y * s.n.y) * mix(1, .4 + .6 * smoothstep(.15, 1, tall), above.a * .85);
  if (s.shade < .22) { return forest.plants[in.packed.x >> 16].wood.rgb * s.shade * 5 * (sky * .55 + sun * .3 * saturate(facing)); }
  let thin = forest.plants[in.packed.x >> 16].green.a;
  // The way of the light through a round crown to a place a little inside, from how it faces the sun: as wayOut().
  let direct = exp(-.63 + facing * (.84 - .42 * facing));
  let lit = (1 - .35 * thin) * saturate(.24 + .76 * facing);
  let through = thin * (.45 * saturate(.2 - .8 * facing) + 1.1 * unpack4x8unorm(in.packed.y).a);
  // The brightness holds how open the crown is to the sky. The sun does not care, and leaves shine in it.
  return green.rgb * max(0, s.shade - .25) * 2.6667 * (sky + 1.2 * direct * sun * (lit + vec3f(1.4, 1.22, .5) * through)) + sun * .012 * lit * lit * s.shade;
}
@vertex fn card(@builtin(vertex_index) corner: u32, @location(4) tree: vec4u) -> Picture {
  var out = picture(tree, corner, f.eye);
  out.clip = projectWorld(out.p);
  let t = standing(tree);
  out.packed.z = (out.packed.z & 0xFFFFFF) | (u32(255 * sunAt(t.foot + vec3f(0, t.height * .8, 0) + f.sun * t.height * .5)) << 24);
  return out;
}
@fragment fn crown(in: Picture) -> Shown {
  // From close by a picture is too coarse for leaves: a pattern of them gives it their outlines and the dark between them.
  let at = vec2f(in.uv2.w, -in.uv2.z) * min(.4, 4.5 / forest.plants[in.packed.x >> 16].crown.w) + vec2f(f32(in.packed.z & 0xFF), f32((in.packed.z >> 8) & 0xFF)) / 7;
  let dx = dpdx(at);
  let dy = dpdy(at);
  let near = saturate(5 - log2(max(length(dx), length(dy)) * 512));
  // Each leaf shows a place some way off, about a texel of the picture: so an outline breaks up into leaves. Needles are finer.
  let lean = textureSampleGrad(foliageRelief, leafSampler, at, LEAVES, dx, dy).rg * 2 - 1;
  var s = seenIn(in, false, lean * (near * (1 + 3.4 * smoothstep(.1, .35, forest.plants[in.packed.x >> 16].green.a)) / PICTURE));
  if (near > 0 && s.shade > .25) {
    let leaves = textureSampleGrad(foliage, leafSampler, at, LEAVES, dx, dy);
    s.alpha += (leaves.a - .7) * .6 * near;
    s.shade = .25 + (s.shade - .25) * mix(1, .4 + .6 * min(2.4, leaves.a * dot(leaves.rgb, LUMA) / .16), near);
  }
  // Where it is drawn larger than it is, its soft edges would spread over many pixels, and the samples in them would show as a grid.
  let texel = log2(max(length(dpdx(in.uv01.xy)), length(dpdy(in.uv01.xy))) * PICTURE);
  let alpha = mix(saturate(s.alpha * 1.7 - .3), saturate((s.alpha - .47) / max(fwidth(s.alpha), .02) + .5), saturate(.5 - texel));
  let mask = covered(alpha, s.giving, in.clip.xy, f32(in.packed.z & 0xFFFF));
  if (mask == 0) { discard; return Shown(vec4f(0), vec4f(0), 0); }
  return Shown(vec4f(litPicture(in, s), 0), vec4f(0), mask);
}

// Far away the hardware spreads the samples, and a picture has more leaves than the screen.
@fragment fn crownSmall(in: Picture) -> Drawn {
  let s = seenIn(in, true, vec2f(0));
  let alpha = saturate(s.alpha * 1.7 - .3) * select(arrived(s.giving), 1, s.giving >= 0);
  if (SAMPLES < 2 && alpha < hash(floor(in.clip.xy))) { discard; }
  return Drawn(vec4f(litPicture(in, s), alpha), vec4f(0));
}

// What still water mirrors of them.
@vertex fn cardMirrored(@builtin(vertex_index) corner: u32, @location(4) tree: vec4u) -> Picture {
  var out = picture(tree, corner, f.eye);
  out.clip = turnedOver(out.p);
  return out;
}
fn plainly(in: Picture, s: Seen) -> vec3f {
  let above = vec3f(unpack2x16float(in.sky.x), unpack2x16float(in.sky.y).x);
  let beside = vec3f(unpack2x16float(in.sky.z), unpack2x16float(in.sky.w).x);
  return greenOf(in).rgb * .8 * (skylight.sun.rgb * saturate(dot(s.n, unpack4x8snorm(in.packed.w).xyz)) * .25 + mix(beside, above, s.n.y * s.n.y) * .8);
}
@fragment fn crownMirrored(in: Picture) -> @location(0) vec4f {
  let s = seenIn(in, true, vec2f(0));
  if (s.alpha < .45) { discard; }
  let above = in.p.y - f.mirrorLevel;
  if (above < .025) { discard; }
  return inMirror(plainly(in, s), in.p, above);
}
// And what car paint does: the map of probe.wgsl.
@vertex fn cardAround(@builtin(vertex_index) corner: u32, @location(4) tree: vec4u) -> Picture {
  var out = picture(tree, corner, f.probe);
  let d = out.p - f.probe;
  out.clip = vec4f(.84 * d.x, -.84 * d.z, .2, max(.01, length(d) + d.y));
  return out;
}
@fragment fn crownAround(in: Picture) -> @location(0) vec4f {
  let s = seenIn(in, true, vec2f(0));
  let away = length(in.p - f.probe);
  if (s.alpha < .45 || in.p.y - f.probe.y < -.16 * away) { discard; }
  let fade = 1 - smoothstep(65, 100, away);
  return vec4f(plainly(in, s) * fade, fade);
}

// What a box of the sun takes whose texels are larger than leaves: the picture of the plant from the sun.
@vertex fn cardShadow(@builtin(vertex_index) corner: u32, @location(4) tree: vec4u) -> Picture {
  var out = picture(tree, corner, standing(tree).foot + f.sun * 1000);
  out.clip = castShadow(out.p);
  return out;
}
@fragment fn crownShadow(in: Picture) { if (seenIn(in, true, vec2f(0)).alpha < .4) { discard; } }

// ---- Shadows of single trees and of the edge of a wood, where the shadow maps do not reach ----
@vertex fn cardCast(@builtin(vertex_index) corner: u32, @location(4) tree: vec4u) -> Picture {
  let t = standing(tree);
  var out = picture(tree, corner, t.foot + normalize(vec3f(f.sun.x, max(f.sun.y, .14), f.sun.z)) * 1000);
  let sun = normalize(vec3f(f.sun.x, max(f.sun.y, .14), f.sun.z));
  let up = normalize(vec3f(-slopeUnder(tree), 1).xzy);
  out.p -= sun * (dot(out.p - t.foot, up) / max(.1, dot(sun, up)));
  // Sunlight is this share of the light on the ground.
  let sunlight = dot(skylight.sun.rgb, LUMA) * max(0, dot(up, f.sun)) * .31831;
  let away = distance(f.eye, t.foot);
  out.packed.z = u32(255 * sunlight / (sunlight + dot(ambient(up), LUMA)) * beyondMap(t.foot) * (1 - smoothstep(.6 * CASTS, CASTS, away)) * (1 - .7 * t.closed)) << 24;
  out.clip = projectWorld(out.p);
  out.clip.z *= 1.012; // on the ground, not in it
  return out;
}
@fragment fn crownCast(in: Picture) -> @location(0) vec4f {
  return vec4f(0, 0, 0, greenOf(in).a * seenIn(in, true, vec2f(0)).alpha);
}

// ---- The ground is dark around a trunk, and damp leaves lie there ----
struct Root { @builtin(position) clip: vec4f, @location(0) at: vec3f }
@vertex fn root(@builtin(vertex_index) corner: u32, @location(4) tree: vec4u) -> Root {
  let t = standing(tree);
  let at = vec2f(f32(corner & 1), f32(corner >> 1)) * 2 - 1;
  let reach = (.55 + .1 * t.height) * 1.1;
  let p = t.foot + vec3f(at.x * reach, .15 + dot(at, slopeUnder(tree)) * reach, at.y * reach);
  var clip = projectWorld(p);
  clip.z *= 1.012;
  return Root(clip, vec3f(at, 1 - smoothstep(.6 * ROOTED, ROOTED, distance(f.eye, t.foot))));
}
@fragment fn rootShade(in: Root) -> @location(0) vec4f {
  let far = length(in.at.xy);
  return vec4f(0, 0, 0, in.at.z * (.62 * exp(-far * far * 7) + .2 * (1 - smoothstep(.2, 1, far))));
}
