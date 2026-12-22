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
// Where cars run wide the earth shows. `beside`: metres from the tarmac, `along`: metres along the lap.
fn wornAt(beside: f32, along: f32, at: vec2f) -> f32 {
  let patches = noise(vec2f(along * .13, beside * .5)) + .5 * noise(at * 1.3);
  return (1 - smoothstep(.05, .5 + 1.5 * noise(vec2f(along * .031, 5)), beside)) * smoothstep(.45, .95, patches);
}
fn nearTile(footprint: f32) -> f32 { return 1 - smoothstep(.12, .7, footprint); }
fn nearBroad(footprint: f32) -> f32 { return 1 - smoothstep(1., 5., footprint); }
