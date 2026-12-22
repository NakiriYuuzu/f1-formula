// Water thrown up by the tyres, simulated on the GPU, and the rain in front of the lens.
struct Drop { pLife: vec4f, velocityAlpha: vec4f }

// One workgroup per wheel. A dry or airborne tyre cannot create a new drop.
@compute @workgroup_size(64) fn advect(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let wheel = i / 64u;
  let carBase = 1u + (wheel / 4u) * 9u;
  let contact = poses[carBase + 1u + wheel % 4u];
  let car = poses[carBase];
  let dt = f.dt;
  var drop = particles[i];
  if (drop.pLife.w > 0) {
    let speed = drop.velocityAlpha.xyz * exp(-dt * 2.4) - vec3f(0, dt * 5.8, 0);
    drop.velocityAlpha = vec4f(speed, drop.velocityAlpha.w);
    drop.pLife += vec4f(speed, -1) * dt;
  } else {
    let seed = vec2f(f32(i), floor(f.time * 120));
    let intensity = contact.data.x;
    if (intensity > 0 && contact.data.w > 0 && hash(seed) < dt * 7 * intensity) {
      let a = hash(seed + 12);
      let b = hash(seed - 8);
      let p = contact.model[3].xyz - vec3f(0, .27, 0) - car.model[2].xyz * (.22 + .48 * a);
      let velocity = car.model[2].xyz * car.data.w * (.08 + .28 * b) + car.model[0].xyz * ((a - .5) * 4);
      drop.pLife = vec4f(p, .46);
      drop.velocityAlpha = vec4f(velocity + vec3f(0, 1.35 + b * 4, 0), .19 * intensity);
    }
  }
  particles[i] = drop;
}
struct Sprite { @builtin(position) p: vec4f, @location(0) uv: vec2f, @location(1) alpha: f32 }
const QUAD = array<vec2f, 6>(vec2f(-1,-1), vec2f(1,-1), vec2f(1,1), vec2f(-1,-1), vec2f(1,1), vec2f(-1,1));
@vertex fn billboard(@builtin(vertex_index) id: u32, @builtin(instance_index) i: u32) -> Sprite {
  let uv = QUAD[id];
  let d = sprites[i];
  let life = saturate(d.pLife.w / .46);
  var p = projectWorld(d.pLife.xyz);
  let scale = (.68 - .53 * life) * step(.001, life);
  p += vec4f(uv * vec2f(f.size.y / f.size.x, 1) * scale, 0, 0);
  return Sprite(p, uv, d.velocityAlpha.w * life * smoothstep(.3, 2.1, p.w));
}
// Rain follows replay time, even before the road holds enough water for tyre spray.
@vertex fn streak(@builtin(vertex_index) id: u32, @builtin(instance_index) i: u32) -> Sprite {
  let uv = QUAD[id];
  let seed = vec2f(f32(i), 37.0);
  let phase = hash(seed);
  let t = f.time * (.65 + phase * .8);
  let center = fract(vec2f(hash(seed + 2), hash(seed + 5)) + vec2f(.035, -1) * t) * 2 - 1;
  let streak = vec2f(uv.x - uv.y * .7, uv.y * (5 + 13 * phase)) / f.size;
  return Sprite(vec4f(center + streak, .5, 1), uv, .07 + .13 * phase);
}
@fragment fn mist(in: Sprite) -> @location(0) vec4f {
  let alpha = in.alpha * (1 - smoothstep(.02, 1, dot(in.uv, in.uv)));
  // Droplets scatter the sky, at night the floodlights.
  return vec4f((ambient(vec3f(0, 1, 0)) * .85 + vec3f(.2, .21, .23) * f.night) * alpha, alpha);
}
