// The walls of the town. One instance a wall: ends, bottom and top, and what city/index.ts packs into two words. Everything on it is
// worked out from metres along and up the wall: bays, storeys, windows set into it, rooms behind them, shutters, shops, brick.
struct Style { bay: f32, storey: f32, size: vec2f, sill: f32, reveal: f32, lit: f32, warm: f32 }
struct Wall {
  @location(0) line: vec4f, // x and z of both ends
  @location(1) span: vec2f, // bottom, top
  @location(2) look: vec2u, // colour 5:6:5, seed 11 bits, style; height of the ground floor over the bottom in 5 cm steps + 32768, street light, flags
}
struct WallPoint {
  @builtin(position) clip: vec4f,
  @location(0) p: vec3f,
  @location(1) at: vec2f, // metres along the wall and above the ground floor
  @location(2) @interpolate(flat) plan: vec4f, // outward normal, length, height
  @location(3) @interpolate(flat) look: vec2u,
}
fn wallCorner(id: u32, wall: Wall) -> WallPoint {
  let u = f32((0x16u >> id) & 1); // 0 1 1 0 1 0
  let v = f32((0x34u >> id) & 1); // 0 0 1 0 1 1
  let run = wall.line.zw - wall.line.xy;
  let long = max(length(run), .01);
  let ground = wall.span.x + (f32(wall.look.y & 0xffff) - 32768) * .05;
  let xz = mix(wall.line.xy, wall.line.zw, u);
  let p = vec3f(xz.x, mix(wall.span.x, wall.span.y, v), xz.y);
  return WallPoint(vec4f(0), p, vec2f(u * long, p.y - ground), vec4f(-run.y / long, run.x / long, long, wall.span.y - ground), wall.look);
}
@vertex fn wall(@builtin(vertex_index) id: u32, wall: Wall) -> WallPoint {
  var out = wallCorner(id, wall);
  out.clip = projectWorld(out.p);
  return out;
}
fn wallColour(look: u32) -> vec3f { return pow(vec3f(f32((look >> 11) & 31) / 31, f32((look >> 5) & 63) / 63, f32(look & 31) / 31), vec3f(2.2)); }

fn hue(h: f32) -> vec3f { return saturate(abs(fract(h + vec3f(0, .667, .333)) * 6 - 3) - 1); }
fn lampColour(warm: f32, h: f32) -> vec3f { return mix(vec3f(.86, .95, 1), vec3f(1, .69, .36), saturate(warm + .7 * (h - .5))); }

@vertex fn shadowWall(@builtin(vertex_index) id: u32, wall: Wall) -> @builtin(position) vec4f { return f.lightClip * vec4f(wallCorner(id, wall).p, 1); }

// What a wet road and the paint of the cars show of a wall: its colour, its windows, their light.
fn glance(in: WallPoint) -> vec3f {
  let style = STYLES[in.look.x >> 27];
  let seed = f32((in.look.x >> 16) & 2047);
  let state = in.look.y >> 24;
  let size = vec2f(in.plan.z / max(1, round(in.plan.z / style.bay)), in.plan.w / max(1, round(in.plan.w / style.storey)));
  let cell = floor(in.at / size);
  let q = in.at - (cell + vec2f(.5, 0)) * size;
  let open = f32((state & BLANK) == 0 && in.at.y > 0 && abs(q.x) < style.size.x * .5 && q.y > style.sill && q.y < style.sill + style.size.y);
  let n = vec3f(in.plan.x, 0, in.plan.y);
  let colour = mix(wallColour(in.look.x), vec3f(.03), open);
  let shop = f32((state & SHOPS) > 0 && cell.y == 0);
  return colour * (skylight.sun.rgb * saturate(dot(n, f.sun)) * .31831 + ambient(n)) + skylight.above.rgb * .06 * open
    + lampColour(style.warm, hash(cell * 2.7 + seed)) * f.night * max(open * step(hash(cell + seed), style.lit), .7 * shop);
}
