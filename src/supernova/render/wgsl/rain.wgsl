// Rain in the air. The drops fill a box that goes along with the eye; where they are follows from the race time.
const BOX = vec3f(18, 10, 18);
const FALL = 8.6; // m/s
const SHUTTER = .011; // s

struct Fall {
  @builtin(position) clip: vec4f,
  @location(0) at: vec2f,
  @location(1) @interpolate(flat) light: vec4f,
}
fn scatter(n: u32) -> vec3f {
  var h = vec3u(n, n ^ 0x5bd1e995u, n + 0x27d4eb2fu) * vec3u(0x85ebca6bu, 0xc2b2ae35u, 0x9e3779b1u);
  h = (h ^ (h >> vec3u(15))) * 0x2c1b3c6du;
  return vec3f((h ^ (h >> vec3u(12))) >> vec3u(8)) / 16777216;
}
@vertex fn raindrop(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Fall {
  let own = scatter(instance);
  // fx.fallen: how far all drops have moved against the eye, modulo the box.
  let ahead = vec3f(f.clip[0].w, f.clip[1].w, f.clip[2].w);
  let offset = (fract(own + fx.fallen / BOX - ahead * .32) - .5 + ahead * .32) * BOX;
  let size = .0011 + .0013 * fract(own.x * 91.7);
  let way = (vec3f(fx.wind.x, -FALL * (.85 + .3 * fract(own.z * 57.3)), fx.wind.y) - fx.motion) * SHUTTER;
  let distance = length(offset);
  let toEye = -offset / max(distance, .01);
  let long = max(length(way), 1e-4);
  let side = cross(way / long, toEye);
  let pixel = distance / (.5 * f.size.y * length(vec3f(f.clip[0].y, f.clip[1].y, f.clip[2].y)));
  let width = max(size, .8 * pixel);
  let end = f32(vertex >> 1u);
  let p = f.eye + offset - way * end + side / max(length(side), .1) * (f32(vertex & 1u) * 2 - 1) * width;
  var out: Fall;
  out.clip = projectWorld(p);
  if (distance < .5 || out.clip.w < f.near) { out.clip = vec4f(2, 2, 2, 1); return out; }
  // Spread over its way, a drop hides little of what is behind it.
  let cover = min(.5, 1.5 * size / width * (.3 + .7 * min(1, .12 / long))) * (1 - smoothstep(5, 9, distance)) * smoothstep(.5, 1.2, distance);
  out.light = vec4f(throughDrop(f.eye + offset, toEye) * cover, cover);
  out.at = vec2f(f32(vertex & 1u), end) * 2 - 1;
  return out;
}
@fragment fn wetLine(in: Fall) -> @location(0) vec4f { return in.light * (1 - in.at.x * in.at.x) * (1 - in.at.y * in.at.y) * 1.4; }
