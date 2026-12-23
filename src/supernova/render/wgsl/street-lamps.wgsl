// Street lamps: posts near the lap, and the light of every lamp as a point that never gets smaller than a pixel.
struct Post { @location(0) p: vec3f, @location(1) n: vec4f, @location(2) paint: vec4f, @location(3) lamp: vec4f }
fn turnOf(code: f32) -> f32 { return floor((code % 10000) / 100) / 64 * 6.28319; }
@vertex fn post(v: Post) -> SolidPoint {
  let height = v.lamp.w % 100;
  let turn = turnOf(v.lamp.w);
  let c = cos(turn);
  let s = sin(turn);
  // The post is modelled 1 high with its arm of 1 at the top, towards x.
  let reach = .16 * height;
  let at = vec3f(v.p.x * select(1., reach, v.p.x > .2), select(v.p.y * height, height + (v.p.y - 1) * 10, v.p.y > .95), v.p.z);
  let p = vec3f(v.lamp.x + at.x * c - at.z * s, v.lamp.y - height + at.y, v.lamp.z + at.x * s + at.z * c);
  let n = vec3f(v.n.x * c - v.n.z * s, v.n.y, v.n.x * s + v.n.z * c);
  return SolidPoint(projectWorld(p), p, n, v.paint.rgb * v.paint.rgb, u32(v.paint.a * 255 + .5));
}
struct Glow { @builtin(position) clip: vec4f, @location(0) q: vec2f, @location(1) @interpolate(flat) light: vec3f }
@vertex fn lampGlow(@builtin(vertex_index) id: u32, @location(0) lamp: vec4f) -> Glow {
  let height = lamp.w % 100;
  let turn = turnOf(lamp.w);
  let out = vec2f(cos(turn), sin(turn)) * .16 * height * .92;
  let p = vec3f(lamp.x + out.x, lamp.y, lamp.z + out.y);
  let away = distance(p, f.eye);
  var clip = projectWorld(p);
  // A halo of a third of a metre, at least 1.3 pixels wide: what it gains in size it loses in light.
  let pixel = 2 / f.size.y / length(vec3f(f.clip[0].y, f.clip[1].y, f.clip[2].y)) * away;
  let size = max(.5, 1.3 * pixel);
  let q = vec2f(f32((0x16u >> id) & 1), f32((0x34u >> id) & 1)) * 2 - 1;
  let up = length(vec3f(f.clip[0].y, f.clip[1].y, f.clip[2].y));
  let right = length(vec3f(f.clip[0].x, f.clip[1].x, f.clip[2].x));
  clip += vec4f(q.x * size * right, q.y * size * up, 0, 0);
  let warm = select(vec3f(1, .56, .2), vec3f(1, .86, .66), lamp.w >= 10000);
  let share = min(1, 7 * (.5 / size) * (.5 / size));
  return Glow(clip, q, warm * f.night * 9 * max(share, .035 * smoothstep(16000, 2000, away)) * (1 - hazeOver(away)));
}
@fragment fn glow(in: Glow) -> @location(0) vec4f {
  let d = length(in.q);
  let core = saturate(1 - d);
  return vec4f(in.light * core * core * (1 + 3 * step(d, .3)), 0);
}
