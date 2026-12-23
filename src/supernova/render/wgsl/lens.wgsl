// What bends the view between the scene and the eye: hot air behind the exhausts, and drops on the lens or the visor. Drawn small;
// composite.wgsl looks through it. Blue: the share of the light that comes through drops. Red and green: how far off from here that
// light comes from (share of the picture), times blue. Alpha: how much darker they are. Where alpha is negative there is hot air:
// the whole picture comes from as far off as red and green say.
struct Plume { p: vec3f, radius: f32, strength: f32, seed: f32, spare: vec2f }

struct Shimmer {
  @builtin(position) clip: vec4f,
  @location(0) at: vec2f,
  @location(1) @interpolate(flat) look: vec4f, // strength on the screen, depth, seed
}
@vertex fn shimmer(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Shimmer {
  let plume = plumes[instance];
  let at = vec2f(f32(vertex & 1u), f32(vertex >> 1u)) * 2 - 1;
  let front = normalize(f.eye - plume.p);
  let across = normalize(cross(vec3f(0, 1, 0), front));
  let clip = projectWorld(plume.p + (across * at.x + cross(front, across) * at.y) * plume.radius);
  var out: Shimmer;
  out.clip = clip;
  out.at = at;
  out.look = vec4f(plume.strength * .021 / max(clip.w, 1), clip.w, plume.seed, plume.radius);
  return out;
}
@fragment fn hotAir(in: Shimmer) -> @location(0) vec4f {
  let depth = textureLoad(sceneDepth, vec2i(in.clip.xy / fx.lens * f.size), 0);
  // What stands in front of the plume is seen as it is.
  if (f.near / max(depth, 1e-7) < in.look.y - .1) { discard; }
  let p = in.at * in.look.w * 7 + in.look.z * 37;
  let flow = vec2f(noise(p + vec2f(0, -f.time * 9)), noise(p.yx + vec2f(f.time * 8, 13))) - .5;
  let finer = vec2f(noise(p * 2.3 + vec2f(5, -f.time * 17)), noise(p.yx * 2.3 + vec2f(f.time * 15, 3))) - .5;
  let soft = pow(saturate(1 - dot(in.at, in.at)), 1.5);
  return vec4f((flow + .5 * finer) * soft * in.look.x * vec2f(f.size.y / f.size.x, 1) * 2, 0, -.1 * smoothstep(0, .1, soft));
}

// Drops on the glass, see effects/glass.ts. The camera is focused far away: each point of the glass spreads into a disc as wide as the
// opening of the lens, and what a drop covers of that disc is the share of the light that comes through it. The rays of the disc meet
// the drop in many places, and each place bends them another way: they come from a wide piece of the scene and leave no picture of it,
// only its light. composite.wgsl reads it from a very blurred picture. Beside rays traced through drops of .5 to 1.5 mm at a visor the
// mean error is 1 to 8 grey levels.
struct Drop { at: vec2f, radius: f32, landed: f32, way: vec2f, spare: vec2f }
struct Bead {
  @builtin(position) clip: vec4f,
  @location(0) at: vec2f, // mm from the middle of the drop, along the way it runs and across
  @location(1) @interpolate(flat) look: vec4f, // that way, and the drop's radii along and across it
  @location(2) @interpolate(flat) landed: f32,
}
@vertex fn bead(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Bead {
  let drop = drops[instance];
  let long = length(drop.way);
  let way = select(vec2f(0, 1), drop.way / max(long, 1e-6), long > 1e-4);
  let radii = drop.radius * vec2f(1 + long, 1 / sqrt(1 + long));
  let at = (vec2f(f32(vertex & 1u), f32(vertex >> 1u)) * 2 - 1) * (radii + .5 * fx.glass.y);
  let p = (drop.at + way * at.x + vec2f(way.y, -way.x) * at.y) / fx.glass.x;
  return Bead(vec4f(p.x * f.size.y / f.size.x, p.y, 0, 1), at, vec4f(way, radii), drop.landed);
}
@fragment fn wetGlass(in: Bead) -> @location(0) vec4f {
  let radii = in.look.zw;
  let opening = .5 * fx.glass.y;
  let q = in.at / radii;
  let r = length(q);
  let size = sqrt(radii.x * radii.y);
  let away = r * size;
  let share = min(1, size * size / (opening * opening)) * (1 - smoothstep(abs(size - opening), size + opening, away)) * in.landed;
  if (share <= 0) { discard; }
  // The middle of what the disc sees of the drop, fitted to those rays. A drop bends light by up to 40 degrees at its edge, towards its
  // middle: its light comes from upside down.
  let inside = size * size / (size * size + 2 * opening * opening);
  let far = r * inside;
  let seen = q * inside / sqrt(sqrt(1 + far * far * far * far));
  let bend = -seen * (.22 + .4 * dot(seen, seen));
  let uv = vec2f(in.look.x * bend.x + in.look.y * bend.y, in.look.y * bend.x - in.look.x * bend.y) * vec2f(f.size.y / f.size.x, -1);
  // At its rim light goes astray.
  let rim = smoothstep(.72, 1.05, r) * smoothstep(1.6, .4, opening / size);
  return vec4f(uv * share, share, .3 * rim * share);
}
