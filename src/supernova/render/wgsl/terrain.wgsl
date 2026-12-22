// The land from the barriers to the horizon: levels of detail, kinds of land, fields, local roads. Its maps come from
// circuit/landMaps.ts. Reads the uniform `land`.
struct GroundPoint { @builtin(position) clip: vec4f, @location(0) p: vec3f }

// Nodes are counted from the north-west corner of the horizon in steps of their level, so that a node of one level is at
// half the count in the next.
fn heightOf(level: u32, node: vec2i) -> f32 {
  let at = node - vec2i(land.levels[level].xy);
  if (level < 2u) { return land.heights.x + land.heights.y * f32(textureLoad(besideHeights, at, level).r); }
  let ring = (level - 2u) / 3u;
  let raw = f32(textureLoad(ringHeights, at, ring, (level - 2u) % 3u).r);
  return select(land.heights.z + land.heights.w * raw, land.heights.x + land.heights.y * raw, ring == 0u);
}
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

fn upright(lean: vec2f) -> vec3f {
  let v = lean * 2 - 1;
  let xz = sign(v) * v * v;
  return vec3f(xz.x, sqrt(max(.01, 1 - dot(xz, xz))), xz.y);
}
struct Lie { n: vec3f, open: f32, tint: vec3f, low: vec4f, high: vec4f } // forest, grass, crop, built; bare, water, rock, snow
fn lieOf(ring: u32, at: vec2f, ragged: vec2f, dx: vec2f, dy: vec2f) -> Lie {
  let place = land.rings[ring];
  let scale = place.z;
  let uv = (at - place.xy) * scale;
  let relief = textureSampleGrad(relief, mapSampler, uv, ring, dx * scale, dy * scale);
  let rough = uv + ragged * scale;
  return Lie(upright(relief.rg), relief.a, textureSampleGrad(tint, mapSampler, uv + .4 * ragged * scale, ring, dx * scale, dy * scale).rgb * TINT,
    textureSampleGrad(cover, mapSampler, rough, ring * 2, dx * scale, dy * scale), textureSampleGrad(cover, mapSampler, rough, ring * 2 + 1, dx * scale, dy * scale));
}
fn mixLies(a: Lie, b: Lie, t: f32) -> Lie {
  return Lie(normalize(mix(a.n, b.n, t)), mix(a.open, b.open, t), mix(a.tint, b.tint, t), mix(a.low, b.low, t), mix(a.high, b.high, t));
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

@fragment fn terrain(in: GroundPoint) -> @location(0) vec4f {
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
  let ragged = (vec2f(noise(at / 21), noise(at / 21 + 37)) - .5) * 15 + (vec2f(noise(at / 5.7), noise(at / 5.7 + 71)) - .5) * 6;
  let near = (at - land.rings[0].xy) * land.rings[0].z - .498;
  let inner = 1 - smoothstep(.43, .49, max(abs(near.x), abs(near.y)));
  var lie: Lie;
  if (inner < 1) { lie = lieOf(1, at, ragged * 5, dx, dy); }
  if (inner > 0) {
    let close = lieOf(0, at, ragged, dx, dy);
    if (inner < 1) { lie = mixLies(lie, close, inner); } else { lie = close; }
  }
  // Beside the lap: a finer slope, and how far the barrier and the next local road are.
  let besideUv = (at - land.beside.xy) * land.beside.zw;
  var aside = 255.;
  var road = 8.;
  if (all(besideUv > vec2f(.004)) && all(besideUv < vec2f(.992))) {
    let here = textureSampleGrad(beside, mapSampler, besideUv, dx * land.beside.zw, dy * land.beside.zw);
    lie.n = upright(here.rg);
    aside = here.b * here.b * 255;
    road = here.a * 16 - 8;
  } else if (inner > .5) {
    road = textureSampleGrad(roads, mapSampler, (near + .498) * land.roads.x + land.roads.y, dx * land.rings[0].z * land.roads.x, dy * land.rings[0].z * land.roads.x).r * 16 - 8;
  }

  // What grows on the ground beside the track is mown, unless it is a town, a beach or rock.
  let mown = (1 - smoothstep(4, 11, aside + 5 * noise(at / 9))) * saturate(1 - 1.6 * lie.low.w - 1.6 * lie.high.y - lie.high.z - .8 * lie.high.x);
  let closed = lie.low.x * smoothstep(CANOPY_FROM, CANOPY_TO, aside); // the canopy of a wood
  var kinds = array<f32, 9>(lie.low.x * (1 - mown), lie.low.y * (1 - mown), lie.low.z * (1 - mown), lie.low.w, lie.high.x * (1 - mown), lie.high.y, lie.high.z, lie.high.w, mown);
  var tilesOf = array<u32, 9>(TILE_FLOOR, u32(land.tiles.y), TILE_SOIL, TILE_PAVED, u32(land.tiles.z), TILE_SAND, TILE_ROCK, TILE_SAND, u32(land.tiles.x));
  var n = lie.n;
  let water = lie.high.y;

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
  let width = mix(.1, .5, smoothstep(.6, 6, footprint));
  let patchy = share - .5 + (.7 * (noise(at / 6.3) - .5) + .4 * (noise(at / 1.7) - .5)) * (1 - 2 * abs(share - .5)) * step(.03, share);
  var lean = vec2f(0);
  var tint = vec3f(1);
  var mixed = smoothstep(-width, width, patchy);
  if (detail > 0) {
    // Rock stands on edge: project it from the side that faces it.
    var uv = at;
    var du = dx;
    var dv = dy;
    if ((first == 6 || (second == 6 && kinds[6] > .3)) && n.y < .86) {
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
  var total = vec3f(0);
  var sum = 0.;
  for (var i = 0u; i < 9; i++) { total += kinds[i] * land.colours[i].rgb; sum += kinds[i]; }
  let blurred = max(smoothstep(2, 9, footprint), closed);
  let varied = mix(lie.tint, vec3f(.9 + .2 * noise(at / 14)), mown);
  var colour = mix(mix(land.colours[first].rgb, land.colours[second].rgb, mixed), total / max(sum, .01), blurred) * varied * tint;
  let broad = nearBroad(footprint) * (1 - closed) * (1 - water);
  if (broad > 0) {
    let tile = broadTile(tilesOf[first], at, dx, dy);
    colour *= mix(vec3f(1), tile.tint, .6 * broad);
    lean += tile.lean * .35 * broad;
  }
  if (lie.low.z > .1 && inner > 0) {
    let rows = cropRows(at, footprint);
    colour *= mix(1, rows.shade, lie.low.z * (1 - mown));
    lean += rows.lean * lie.low.z * (1 - mown);
  }
  // Mowers go round the track.
  colour *= 1 + .1 * mown * sin(aside * 1.7) * (1 - smoothstep(.4, 2, footprint));
  if (closed > .05) {
    let k = closed * (1 - smoothstep(6, 24, footprint));
    let crowns = tileAt(TILE_CANOPY, at / 64, dx / 64, dy / 64);
    colour *= mix(vec3f(1), crowns.tint, k);
    lean = mix(lean, crowns.lean * 1.15, k);
  }
  n = normalize(n + vec3f(lean.x, 0, lean.y));

  var rough = mix(.96, .8, lie.low.w);
  // Local roads: tarmac with a worn edge.
  let paved = (1 - smoothstep(-.35 - footprint, .35 + footprint, road + .5 * (noise(at / 1.3) - .5))) * (1 - closed) * (1 - water) * inner;
  let kerbside = (1 - smoothstep(.2, 1.8 + footprint, road)) * (1 - closed) * (1 - water) * inner;
  colour = mix(colour, vec3f(.15, .137, .115), kerbside * .45 * (1 - lie.low.w));
  let grey = vec3f(.068, .07, .073) * (.85 + .3 * noise(at / 7) + .12 * noise(at * 9) * (1 - smoothstep(.02, .1, footprint)));
  colour = mix(colour, grey, paved);
  n = normalize(mix(n, vec3f(lie.n.x, lie.n.y, lie.n.z), paved * .85));
  rough = mix(rough, .84, paved);

  // Snow and wetness lie on what is level.
  let pool = smoothstep(.52, .75, noise(at / 3.1) * .7 + .3 * noise(at / 11)) * smoothstep(.985, .999, lie.n.y) * (1 - closed);
  let soaked = f.wet * (.55 + .45 * pool);
  colour *= 1 - .45 * soaked;
  rough = mix(rough, mix(.62, .12, pool * (.35 + .65 * max(paved, mown * .3))), f.wet * (1 - closed));
  colour *= mix(.5, 1, lie.open);

  var s: Surface;
  s.p = p;
  s.v = v;
  s.pixel = in.clip.xy;
  if (water > .02) {
    let near = 1 - smoothstep(.2, 3., footprint);
    let a = noise(at * vec2f(.31, .74) + f.time * vec2f(.21, .33)) - .5;
    let b = noise(at * vec2f(1.9, 1.3) - f.time * vec2f(.5, .37)) - .5;
    n = normalize(mix(n, vec3f((.07 * a + .05 * b) * near, 1, (.05 * a - .05 * b) * near), water));
    colour = mix(colour, vec3f(.01, .028, .032), water);
    rough = mix(rough, mix(.24, .1, near), water);
  }
  let facing = dot(n, v);
  if (facing < 0) { n = normalize(n - v * facing); }
  s.n = n;
  s.base = colour;
  s.rough = rough;
  s.dielectric = mix(.022, .04, max(max(paved, water), f.wet));
  s.water = water * .6;
  return vec4f(shade(s), 1);
}
