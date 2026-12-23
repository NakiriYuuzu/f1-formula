// The land from the barriers to the horizon: levels of detail, kinds of land, fields, local roads. Its maps come from
// circuit/landMaps.ts. Reads the uniform `land`.
struct GroundPoint { @builtin(position) clip: vec4f, @location(0) p: vec3f }

fn nodeAt(level: u32, node: vec2i) -> vec3f {
  let xz = land.origin.xy + vec2f(node) * land.levels[level].z;
  return vec3f(xz.x, heightOf(level, node), xz.y);
}
// Towards the end of its range every second node slides onto its neighbour of the next level: no cracks, no popping.
fn groundPoint(id: u32, piece: vec3f) -> vec3f {
  let level = u32(piece.z);
  let node = vec2i(piece.xy) + vec2i(i32(id % 17u), i32(id / 17u));
  let p = nodeAt(level, node);
  let range = land.levels[level].w;
  let slide = saturate((distance(p, f.eye) / range - land.origin.z) / (.99 - land.origin.z));
  if (slide == 0 || level == LEVELS - 1u) { return p; }
  return mix(p, nodeAt(level + 1u, node >> vec2u(1u)), slide);
}
@vertex fn ground(@builtin(vertex_index) id: u32, @location(0) piece: vec3f) -> GroundPoint {
  let p = groundPoint(id, piece);
  return GroundPoint(projectWorld(p), p);
}

// What still water mirrors of it, as mirrorScene and reflected do for the meshes.
struct MirroredPoint { @builtin(position) clip: vec4f, @location(0) p: vec3f, @location(1) above: f32 }
@vertex fn mirroredGround(@builtin(vertex_index) id: u32, @location(0) piece: vec3f) -> MirroredPoint {
  let p = groundPoint(id, piece);
  return MirroredPoint(turnedOver(p), p, p.y - f.mirrorLevel);
}
@fragment fn reflectedGround(in: MirroredPoint) -> @location(0) vec4f {
  if (in.above < .025) { discard; }
  let near = abs((in.p.xz - land.rings[0].xy) * land.rings[0].z - .498);
  let lie = lieOf(select(1u, 0u, max(near.x, near.y) < .49), in.p.xz, vec2f(0), dpdx(in.p.xz), dpdy(in.p.xz));
  // Other water may lie higher than the one that mirrors.
  if (lie.shore < -1) { discard; }
  let kinds = array<f32, 8>(lie.low.x, lie.low.y, lie.low.z, lie.low.w, lie.high.x, lie.high.y, lie.high.z, lie.high.w);
  var total = vec3f(0);
  var sum = 0.;
  for (var i = 0u; i < 8; i++) { total += kinds[i] * land.colours[i].rgb; sum += kinds[i]; }
  let light = skylight.sun.rgb * saturate(dot(lie.n, f.sun)) * .31831 + ambient(lie.n) * lie.open;
  return inMirror(total / max(sum, .01) * lie.tint * .7 * light, in.p, in.above);
}

fn upright(lean: vec2f) -> vec3f {
  let v = lean * 2 - 1;
  let xz = sign(v) * v * v;
  return vec3f(xz.x, sqrt(max(.01, 1 - dot(xz, xz))), xz.y);
}
// forest, grass, crop, built; bare, water, rock, snow; metres from the shore; light of street lamps
struct Lie { n: vec3f, open: f32, tint: vec3f, low: vec4f, high: vec4f, shore: f32, lamps: f32 }
fn lieOf(ring: u32, at: vec2f, ragged: vec2f, dx: vec2f, dy: vec2f) -> Lie {
  let place = land.rings[ring];
  let scale = place.z;
  let uv = (at - place.xy) * scale;
  let relief = textureSampleGrad(relief, mapSampler, uv, ring, dx * scale, dy * scale);
  let rough = uv + ragged * scale;
  // What grows passes into its neighbour over two nodes, in clumps. Shores and rocks end where they end.
  var low: vec4f;
  if (max(length(dx), length(dy)) * scale * f32(textureDimensions(cover).x) < 2) { low = textureSampleLevel(cover, mapSampler, rough, ring * 2, 1); }
  else { low = textureSampleGrad(cover, mapSampler, rough, ring * 2, dx * scale, dy * scale); }
  let tinted = textureSampleGrad(tint, mapSampler, uv + .4 * ragged * scale, ring, dx * scale, dy * scale);
  return Lie(upright(relief.rg), relief.a, tinted.rgb * TINT,
    low, textureSampleGrad(cover, mapSampler, rough, ring * 2 + 1, dx * scale, dy * scale), (relief.b * 2 - 1.004) * SHORE_REACH[ring], tinted.a);
}
fn mixLies(a: Lie, b: Lie, t: f32) -> Lie {
  return Lie(normalize(mix(a.n, b.n, t)), mix(a.open, b.open, t), mix(a.tint, b.tint, t), mix(a.low, b.low, t), mix(a.high, b.high, t), mix(a.shore, b.shore, t), mix(a.lamps, b.lamps, t));
}

// Rows and wheel tracks of one parcel. Parcels are rectangles that lie as the land around them does.
struct Rows { shade: f32, lean: vec2f }
fn cropRows(at: vec2f, footprint: f32) -> Rows {
  let district = floor(at / 1900);
  let turn = hash(district) * 1.6;
  let q = vec2f(at.x * cos(turn) + at.y * sin(turn), at.y * cos(turn) - at.x * sin(turn));
  let parcel = floor(q / vec2f(190, 270) + .35 * hash(district + 3));
  let seed = hash(parcel + district * 7);
  let v = select(q.x, q.y, seed > .5);
  let fine = 1 - smoothstep(.12, .4, footprint);
  let coarse = 1 - smoothstep(1.2, 5., footprint);
  let wheel = abs(abs(fract(v / 21) - .5) * 21 - .9);
  let row = sin(v * 8.4);
  return Rows(1 + .14 * row * fine - .32 * coarse * (1 - smoothstep(.22, .22 + max(.15, footprint), wheel)) + .2 * (seed - .5),
    select(vec2f(cos(turn), sin(turn)), vec2f(-sin(turn), cos(turn)), seed > .5) * cos(v * 8.4) * .22 * fine);
}

// Two noises for little more than one.
fn noises(p: vec2f) -> vec2f {
  let i = floor(p);
  let s = fract(p) * fract(p) * (3 - 2 * fract(p));
  return mix(mix(pair(i), pair(i + vec2f(1, 0)), s.x), mix(pair(i + vec2f(0, 1)), pair(i + 1), s.x), s.y);
}
fn pair(p: vec2f) -> vec2f {
  let h = hash(p);
  return vec2f(h, fract(h * 97.31));
}
// The share of a pixel in stripes this wide that repeat every `period`.
fn stripe(x: f32, half: f32, px: f32, period: f32) -> f32 {
  let off = abs(fract(x / period + .5) - .5) * period;
  return mix(saturate((half - off) / max(px, .001) + .5), 2 * half / period, smoothstep(.4, 1.1, px / period));
}
// What people have laid between their houses, over its mean: yards of old and new tarmac, some with parking bays, and of slabs, in
// plots along the streets, with pavements beside the roads. `road`: metres from the next one.
const PLOT = vec2f(47, 31);
fn yardAt(at: vec2f, road: f32, footprint: f32) -> f32 {
  let q = vec2f(dot(at, land.streets.xy), dot(at, vec2f(-land.streets.y, land.streets.x)));
  let p = q / PLOT;
  let shift = vec2f(p.x + .41 * f32(i32(floor(p.y)) % 5), p.y);
  let plot = floor(shift);
  let place = (shift - plot) * PLOT;
  let kind = hash(plot + 4.7);
  var shade = .5 + .55 * hash(plot + 9.1);
  let slabs = (stripe(q.x, .012, footprint, 1.2) + stripe(q.y, .012, footprint, .8)) * .5;
  if (kind > .74) { shade = 1.45 * (1 - slabs) * (.93 + .14 * hash(floor(q / vec2f(1.2, .8)))); }
  else if (kind < .45) {
    // Two double rows of bays with lanes between them.
    let deep = abs(fract(place.y / 15.5) - .5) * 15.5;
    shade += 2.4 * stripe(place.x, .06, footprint, 2.6) * smoothstep(2.6, 2.9, deep);
  }
  // Kerbs around the plots, and patches where the ground was opened.
  let edge = min(min(place.x, PLOT.x - place.x), min(place.y, PLOT.y - place.y));
  shade = mix(shade, 1.35, saturate((.35 - edge) / max(footprint, .02) + .5) * saturate(.7 / max(footprint, .7)));
  if (footprint < 1.5) { shade *= 1 - .22 * step(.8, hash(floor(q / vec2f(5.3, 3.1)) + 31)) * step(kind, .74); }
  shade = mix(shade, .95, smoothstep(6, 26, footprint));
  let pavement = smoothstep(2.6, 2.4 - footprint, road);
  let kerb = saturate((.16 - abs(road - .1)) / max(footprint, .02) + .5) * saturate(.32 / max(footprint, .32));
  return mix(shade, mix(1.5 * (1 - slabs), 2.1, kerb), pavement);
}

// The crown the eye meets when it looks at a wood from the side: place, and how much light gets down to it.
const CROWNS = 64.;
const CROWN_DEPTH = 9.;
fn crownAt(p: vec3f, v: vec3f, n: vec3f, footprint: f32) -> vec3f {
  let level = max(0, log2(footprint * f32(textureDimensions(tileRelief).x) / CROWNS));
  let step = v.xz / max(dot(v, n), .16) * (CROWN_DEPTH / 12);
  var at = p.xz;
  var above = 0.; // of the eye's ray over the crown below it, one step ago
  for (var i = 0; i < 12; i++) {
    let ray = 1 - f32(i) / 12;
    let gap = ray - textureSampleLevel(tileRelief, tileSampler, at / CROWNS, TILE_CANOPY, level).b;
    if (gap < 0) { return vec3f(at + step * (gap / (gap - above - .0001)), .6 + .7 * ray); }
    above = gap;
    at -= step;
  }
  return vec3f(at, .6);
}

@fragment fn terrain(in: GroundPoint) -> Drawn {
  let p = in.p;
  let at = p.xz;
  let dx = dpdx(at);
  let dy = dpdy(at);
  let wallDx = dpdx(p.y);
  let wallDy = dpdy(p.y);
  let footprint = max(length(dx), length(dy));
  let view = f.eye - p;
  let away = length(view);
  let v = view / away;

  // Borders between kinds of land run ragged: the maps have one node every 10 or 80 m.
  let wide = noises(at / 21);
  let fine = noises(at / 5.7);
  let ragged = (wide - .5) * 15 + (fine - .5) * 6;
  let near = (at - land.rings[0].xy) * land.rings[0].z - .498;
  let inner = 1 - smoothstep(.43, .49, max(abs(near.x), abs(near.y)));
  var lie: Lie;
  if (inner < 1) { lie = lieOf(1, at, ragged * 5, dx, dy); }
  if (inner > 0) {
    let close = lieOf(0, at, ragged, dx, dy);
    if (inner < 1) { lie = mixLies(lie, close, inner); } else { lie = close; }
  }
  // Deep under water nobody sees more than a pale bed.
  if (lie.shore < -9) { return Drawn(vec4f(vec3f(.2, .19, .15) * (skylight.sun.rgb * f.sun.y * .31831 + ambient(vec3f(0, 1, 0))), 1), LAND); }
  // Beside the lap: a finer slope, and how far the barrier and the next local road are.
  let besideUv = (at - land.beside.xy) * land.beside.zw;
  var aside = 255.;
  var road = 8.;
  if (all(besideUv > vec2f(.004)) && all(besideUv < vec2f(.992))) {
    let here = textureSampleGrad(beside, mapSampler, besideUv, dx * land.beside.zw, dy * land.beside.zw);
    lie.n = upright(here.rg);
    aside = here.b * here.b * 255;
    road = here.a * 16 - 8;
    // Nobody paves an embankment, and nothing grows on a steep one.
    let bank = lie.low.w * smoothstep(.95, .86, lie.n.y);
    let cliff = smoothstep(.74, .58, lie.n.y) * (1 - smoothstep(CANOPY_FROM - 20, CANOPY_FROM, aside));
    lie.low += vec4f(0, bank * land.tiles.w, 0, -bank);
    lie.high.z += bank * (1 - land.tiles.w);
    lie.low *= 1 - cliff;
    lie.high = vec4f(lie.high.x * (1 - cliff), lie.high.y, mix(lie.high.z, 1, cliff), lie.high.w);
  } else if (inner > .5) {
    road = textureSampleGrad(localRoads, mapSampler, (near + .498) * land.roads.x + land.roads.y, dx * land.rings[0].z * land.roads.x, dy * land.rings[0].z * land.roads.x).r * 16 - 8;
  }

  // What grows on the ground beside the track is mown, unless it is a town, a beach or rock.
  var mown = 0.;
  if (aside < 11) { mown = (1 - smoothstep(4, 11, aside + 5 * noise(at / 9))) * saturate(1 - 1.6 * lie.low.w - 1.6 * lie.high.y - lie.high.z - .8 * lie.high.x); }
  let closed = lie.low.x * smoothstep(CANOPY_FROM, CANOPY_TO, aside); // raised ground of a wood
  let crowned = smoothstep(.5 * TREES_END, .9 * TREES_END, away); // the trees grow fewer, and this shows their crowns instead
  var kinds = array<f32, 9>(lie.low.x * (1 - mown), lie.low.y * (1 - mown), lie.low.z * (1 - mown), lie.low.w, lie.high.x * (1 - mown), lie.high.y, lie.high.z, lie.high.w, mown);
  var tilesOf = array<u32, 9>(TILE_FLOOR, u32(land.tiles.y), TILE_SOIL, TILE_PAVED, u32(land.tiles.z), TILE_SAND, TILE_ROCK, TILE_SAND, u32(land.tiles.x));
  var n = lie.n;
  // A marsh has pools.
  var water = lie.high.y;
  if (water > .1 && water < .9) { water = smoothstep(.42, .58, water + .6 * (noise(at / 9) - .5)); }

  // The two kinds that show most here, the higher grain of the two winning.
  var first = 0u;
  var second = 1u;
  if (kinds[1] > kinds[0]) { first = 1; second = 0; }
  for (var i = 2u; i < 9; i++) {
    if (kinds[i] > kinds[first]) { second = first; first = i; } else if (kinds[i] > kinds[second]) { second = i; }
  }
  let detail = nearTile(footprint) * (1 - closed) * (1 - smoothstep(.4, .8, water));
  // Each kind keeps to patches of its own close by, and from far they blend.
  let share = kinds[second] / max(kinds[first] + kinds[second], .001);
  // Grass wears off at the edge of a yard, slowly.
  let width = mix(select(.1, .4, first == 3 || second == 3), .5, smoothstep(.6, 6, footprint));
  var patchy = share - .5;
  if (share > .03) { patchy += (.5 * noise(at / 19) + .8 * noise(at / 6.3) + .5 * noise(at / 1.7) - .9) * 2 * share; }
  var lean = vec2f(0);
  var tint = vec3f(1);
  var mixed = smoothstep(-width, width, patchy);
  if (detail > 0) {
    // Rock stands on edge: project it from the side that faces it.
    var uv = at;
    var du = dx;
    var dv = dy;
    if (n.y < select(.66, .86, first == 6 || (second == 6 && kinds[6] > .3))) {
      let side = abs(n.x) > abs(n.z);
      uv = vec2f(select(p.x, p.z, side), -p.y);
      du = vec2f(select(dx.x, dx.y, side), -wallDx);
      dv = vec2f(select(dy.x, dy.y, side), -wallDy);
    }
    var tile = tileAt(tilesOf[first], uv / TILE_SIZE, du / TILE_SIZE, dv / TILE_SIZE);
    if (mixed > .02) {
      let other = tileAt(tilesOf[second], uv / TILE_SIZE, du / TILE_SIZE, dv / TILE_SIZE);
      mixed = mix(mixed, smoothstep(-width, width, patchy + .35 * (other.height - tile.height)), detail);
      tile = mixTiles(tile, other, mixed);
    }
    tint = mix(vec3f(1), tile.tint, detail * .85);
    lean = tile.lean * detail;
  }
  var laid = land.colours[3].rgb;
  if (kinds[3] > .05) { laid *= yardAt(at, road, footprint); }
  var total = kinds[3] * (laid - land.colours[3].rgb);
  var sum = 0.;
  for (var i = 0u; i < 9; i++) { total += kinds[i] * land.colours[i].rgb; sum += kinds[i]; }
  let blurred = max(smoothstep(2, 9, footprint), closed);
  if (mown > 0) { lie.tint = mix(lie.tint, sward(aside, dot(at, vec2f(.8, .6)), at, vec2f(0), v, 0, footprint), mown); }
  var colour = mix(mix(select(land.colours[first].rgb, laid, first == 3), select(land.colours[second].rgb, laid, second == 3), mixed), total / max(sum, .01), blurred) * lie.tint * tint;
  // Meadows are lush in one place and dry in the next.
  let meadow = (lie.low.y + .4 * lie.low.z) * (1 - mown);
  if (meadow > .05 && footprint < 30) {
    var lush = .15 + .4 * mix(wide.x, .5, smoothstep(6, 20, footprint)) + .3 * mix(fine.y, .5, smoothstep(1.5, 5, footprint));
    if (footprint < 2) { lush += .3 * (noise(at / 2.6 + 5) - .5) * (1 - smoothstep(.5, 2, footprint)); }
    colour *= mix(vec3f(1), mix(vec3f(1.22, 1.1, .92), vec3f(.76, .87, .84), smoothstep(.3, .7, lush)), meadow);
  }
  let broad = nearBroad(footprint) * (1 - closed) * (1 - water);
  // Nobody mows here: grass stands in tussocks, in the dunes as high as a knee, with sand between them.
  let wild = meadow * select(.4, 1., u32(land.tiles.z) == TILE_SAND);
  if (broad > 0) {
    let tile = broadTile(tilesOf[first], at, dx, dy);
    colour *= mix(vec3f(1), tile.tint, .6 * broad);
    lean += tile.lean * mix(.35, .8, wild) * broad;
  }
  if (wild > .05 && footprint < 6) {
    let small = 1 - smoothstep(.35, 1.4, footprint);
    let tuft = (noise(at / 1.3 + 11) - .5) * small + 1.1 * (noise(at / 4.1 + 5) - .5) * (1 - smoothstep(1.5, 6, footprint));
    colour *= mix(vec3f(1), mix(vec3f(.62, .7, .66), vec3f(1.42, 1.32, 1.22), smoothstep(-.34, .4, tuft)), wild);
    let blown = smoothstep(.71, .78, .62 * wide.y + .3 * fine.x + .3 * (.5 - lie.open) + .16 * tuft + .1) * select(0., .85, wild > .4);
    colour = mix(colour, land.colours[4].rgb * lie.tint * (.85 + .3 * fine.y), blown);
  }
  if (lie.low.z > .1 && inner > 0) {
    let rows = cropRows(at, footprint);
    colour *= mix(1, rows.shade, lie.low.z * (1 - mown));
    lean += rows.lean * lie.low.z * (1 - mown);
  }
  // Little light comes down between trunks, most of it in flecks.
  let shaded = lie.low.x * (1 - mown) * (1 - crowned);
  if (shaded > .02) {
    var flecks = .3;
    if (footprint < 1.5) { flecks = mix(smoothstep(.45, .8, .6 * noise(at / 2.1) + .4 * noise(at / .7)), .3, smoothstep(.3, 1.5, footprint)); }
    colour *= mix(1, .22 + .5 * flecks, shaded);
  }
  if (closed * crowned > .02) {
    let k = closed * crowned * (1 - smoothstep(6, 24, footprint));
    let crown = crownAt(p, v, lie.n, min(length(dx), length(dy)));
    let crowns = tileAt(TILE_CANOPY, crown.xy / CROWNS, dx / CROWNS, dy / CROWNS);
    colour *= mix(vec3f(1), crowns.tint * crown.z, k);
    lean = mix(lean, crowns.lean * 1.15, k);
  }
  n = normalize(n + vec3f(lean.x, 0, lean.y));

  var rough = mix(.96, .8, lie.low.w);
  // Local roads: tarmac with a worn edge.
  var paved = 0.;
  if (road < 2 + footprint) {
    let free = (1 - closed) * (1 - water) * inner;
    let edge = .15 + .6 * footprint;
    paved = (1 - smoothstep(-edge, edge, road + .5 * (noise(at / 1.3) - .5))) * free;
    let kerbside = (1 - smoothstep(.2, 1.8 + footprint, road)) * free;
    colour = mix(colour, vec3f(.15, .137, .115), kerbside * .45 * (1 - lie.low.w));
    let grey = vec3f(.068, .07, .073) * (.85 + .3 * noise(at / 7) + .12 * noise(at * 9) * (1 - smoothstep(.02, .1, footprint)));
    colour = mix(colour, grey, paved);
    n = normalize(mix(n, lie.n, paved * .85));
    rough = mix(rough, .84, paved);
  }

  // Water stands on what is level and bare. Between blades of grass nobody sees it.
  if (f.wet > 0) {
    let bare = saturate(paved + lie.low.w + lie.low.z + lie.high.x);
    let pool = bare * smoothstep(.52, .75, noise(at / 3.1) * .7 + .3 * noise(at / 11)) * smoothstep(.985, .999, lie.n.y) * (1 - closed);
    colour = mix(colour, drenched(colour) * mix(vec3f(.95, 1.02, .9), vec3f(1), bare), f.wet);
    rough = mix(rough, mix(mix(.8, .62, bare), .12, pool * (.15 + .6 * paved)), f.wet * (1 - closed));
  }
  colour *= mix(.5, 1, lie.open);
  if (lie.shore < 4) {
    // Waves keep the shore wet a little way up. The bed is sand and silt, whatever grows beside it.
    let up = lie.shore + 1.4 * (noise(at / 2.3) - .5);
    let bed = (1 - closed) * smoothstep(.2, -1.2, up);
    colour = mix(colour * mix(.55, 1, smoothstep(.2, 1.7, up)), land.colours[4].rgb * mix(.5, .35, smoothstep(0, -3, up)) * (.7 + .6 * noise(at / 1.9)), bed);
    rough = mix(rough, .5, (1 - closed) * smoothstep(1.2, .1, up));
    n = normalize(mix(n, lie.n, .7 * bed));
  }

  var s: Surface;
  s.p = p;
  s.v = v;
  if (water > .02) {
    let near = 1 - smoothstep(.2, 3., footprint);
    let a = noise(at * vec2f(.31, .74) + f.time * vec2f(.21, .33)) - .5;
    let b = noise(at * vec2f(1.9, 1.3) - f.time * vec2f(.5, .37)) - .5;
    n = normalize(mix(n, vec3f((.07 * a + .05 * b) * near, 1, (.05 * a - .05 * b) * near), water));
    colour = mix(colour, vec3f(.026, .029, .019), water);
    rough = mix(rough, mix(.24, .1, near), water);
  }
  let facing = dot(n, v);
  if (facing < 0) { n = normalize(n - v * facing); }
  s.n = n;
  s.face = lie.n;
  s.base = colour;
  s.rough = rough;
  s.dielectric = mix(.022, .04, max(max(paved, water), .5 * f.wet));
  s.water = water * .6;
  // Streets are dark by day and still the brightest thing at night: the lamps stand along them.
  s.glow = mix(colour, vec3f(.1), .25) * STREET_LIGHT * (lie.lamps * f.night);
  return Drawn(lit(s), LAND);
}
