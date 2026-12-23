// The photographed ground of public/supernova/ground.webp: how one square of it varies, around 1, with its slope and height.
struct Tile { tint: vec3f, lean: vec2f, height: f32 }
const TILE_MEAN = .214;
const TILE_SIZE = 2.7;
const BROAD_SIZE = 17.3;
fn tileAt(layer: u32, uv: vec2f, dx: vec2f, dy: vec2f) -> Tile {
  let relief = textureSampleGrad(tileRelief, tileSampler, uv, layer, dx, dy).rgb;
  return Tile(textureSampleGrad(tiles, tileSampler, uv, layer, dx, dy).rgb / TILE_MEAN, (relief.rg * 2 - 1) * vec2f(1, -1), relief.b);
}
fn mixTiles(a: Tile, b: Tile, t: f32) -> Tile { return Tile(mix(a.tint, b.tint, t), mix(a.lean, b.lean, t), mix(a.height, b.height, t)); }
fn turned(v: vec2f) -> vec2f { return vec2f(v.x * .8 - v.y * .6, v.x * .6 + v.y * .8) / BROAD_SIZE; }
// The same ground again, much larger: what is left of it from far, and against repetition close by.
fn broadTile(layer: u32, at: vec2f, dx: vec2f, dy: vec2f) -> Tile {
  let tile = tileAt(layer, turned(at), turned(dx), turned(dy));
  return Tile(vec3f(clamp(dot(tile.tint, LUMA), .5, 1.7)), tile.lean, tile.height);
}
// Where cars run wide the earth shows. `beside`: metres from the tarmac, `along`: metres along the lap, `cut`: how many do, see cutEdges() in circuit/verge.ts.
fn wornAt(beside: f32, along: f32, at: vec2f, cut: f32) -> f32 {
  let patches = noise(vec2f(along * .13, beside * .5)) + .5 * noise(at * 1.3);
  let far = .4 + .9 * noise(vec2f(along * .031, 5)) + 1.9 * cut;
  return (1 - smoothstep(.05, far, beside)) * smoothstep(.55 - .5 * cut, 1.05 - .55 * cut, patches);
}
// What mowers, sun and thin soil make of one sort of grass: a factor on its colour. `way`: the direction of the lap, 0 where nobody
// knows it. `v`: to the eye. `wall`: 1 at the foot of the barrier.
const MOWER = 2.3; // m
const STRAW = vec3f(2.8, 1.72, 2.1);
fn sward(beside: f32, along: f32, at: vec2f, way: vec2f, v: vec3f, wall: f32, footprint: f32) -> vec3f {
  // Every pass lays the blades ahead of the mower. Seen along them they shine, against them one looks between them into the dark.
  let across = beside / MOWER + .1 * (noise(at / 6) - .5);
  let fine = 1 - smoothstep(.35, .9, footprint / MOWER);
  let laid = clamp(sin(across * 3.14159) * 3.5, -1, 1) * fine * (1 - wall);
  let sheen = laid * (.03 + .11 * dot(v.xz, way));
  // Thin soil dries out first: in streaks along the lap, most of them near it, and in patches.
  let dry = smoothstep(.5, .8, .46 * noise(vec2f(along * .043, beside * .5)) + .4 * noise(at / 19 + 3) + .14 * noise(at / 2.7) + .13 * exp(-beside * .5) + .1 * wall);
  return mix(vec3f(1), STRAW * (.8 + .2 * noise(at * 1.9)), .62 * dry) * (1 + sheen) * (.88 + .24 * noise(at / 14)) * mix(1, .74, wall);
}
fn nearTile(footprint: f32) -> f32 { return 1 - smoothstep(.12, .7, footprint); }
fn nearBroad(footprint: f32) -> f32 { return 1 - smoothstep(1., 5., footprint); }
