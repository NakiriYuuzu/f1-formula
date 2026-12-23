// The spray as the wet road mirrors it: a part of its puffs, each standing for more, turned over at the height of the road below
// like everything in mirror.wgsl. The mirror is blurred, so one light for a whole puff will do.
struct Mirrored {
  @builtin(position) clip: vec4f,
  @location(0) at: vec2f,
  @location(1) @interpolate(flat) light: vec4f, // and in w: optical depth
  @location(2) @interpolate(flat) sprite: vec2f, // which, and its mip level
}
@vertex fn puffMirrored(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Mirrored {
  let at = vec2f(f32(vertex & 1u), f32(vertex >> 1u)) * 2 - 1;
  let p = puffOf(order[instance]);
  let age = f.time - p.born;
  let radius = radiusOf(p, age);
  var out: Mirrored;
  out.clip = HIDDEN;
  if (age < 0) { return out; }
  var c = placeOf(p, age, radius);
  let distance = length(f.eye - c);
  c.y = 2 * mirrorHeight(c.xz) - c.y;
  let toEye = f.eye - c;
  let front = normalize(toEye);
  let across = normalize(cross(vec3f(0, 1, 0), front) + vec3f(1e-5, 0, 0));
  let egg = eggOf(p, age, radius, streamOf(p, age) * vec3f(1, -1, 1), front, across);
  let centre = projectWorld(c);
  let depth = depthOf(p, age, egg.half.x * egg.half.y, distance, true) / fx.mirrored * smoothstep(1, 4, distance) * mix(1, fx.clear.y, givesWay(centre.w) * step(centre.w, fx.clear.x));
  if (depth < .02 || centre.w < radius) { return out; }
  let corner = projectWorld(c + (egg.right * at.x * egg.half.x + egg.above * at.y * egg.half.y) * .93);
  out.clip = vec4f(corner.xy, f.near * corner.w / centre.w, corner.w);
  out.at = at * .93;
  let side = normalize(vec3f(front.x, 0, front.z));
  let light = ambient(vec3f(0, 1, 0)) * .3 + ambient(vec3f(0, -1, 0)) * .1 + (ambient(side) + ambient(-side)) * .25 + skylight.sun.rgb * .15 + f.night * .3;
  out.light = vec4f(mix(colourless(light) * WATER, skylight.horizon.rgb, hazeOver(distance)), depth);
  out.sprite = vec2f(4 + floor(fract(p.seed * 17.3) * 4), spriteLevel(radius, centre.w, .5 * f.size.y * MIRROR_SCALE));
  return out;
}
@fragment fn billowMirrored(in: Mirrored) -> @location(0) vec4f {
  let alpha = 1 - exp(-in.light.w * textureSampleLevel(nearSprites, linearSampler, in.at * vec2f(.5, -.5) + .5, u32(in.sprite.x), in.sprite.y).a);
  return vec4f(in.light.rgb * alpha, alpha);
}
