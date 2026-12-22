// Finishes with holes: leaves, wire mesh, people. Coverage becomes MSAA samples.
fn meshFence(k: Slopes) -> f32 {
  let diagonal = abs(fract(vec2f(k.wall.x + k.wall.y, k.wall.x - k.wall.y) * 6.5) - .5);
  let footprint = 6.5 * (length(k.wallDx) + length(k.wallDy));
  let aa = max(.007, footprint * .5);
  return (1 - smoothstep(.022 - aa, .022 + aa, min(diagonal.x, diagonal.y))) * (1 - smoothstep(.17, .65, footprint));
}
fn spectator(s: ptr<function, Surface>, k: Slopes, uv: vec2f) -> f32 {
  let shirt = (*s).base;
  let seed = hash(vec2f(floor(uv.x * .5), shirt.r));
  let p = vec2f(fract(uv.x * .5) * 2 - .5, uv.y);
  let head = length((p - vec2f((seed - .5) * .15, .15)) * vec2f(.6, 1.));
  let shoulders = length(vec2f(p.x * .54, max(0., .43 - p.y))) - .214;
  let px = clamp((length(k.du) + length(k.dv)) * .16, .013, .23);
  let skin = mix(vec3f(.125, .068, .041), vec3f(.74, .49, .345), seed);
  let cap = mix(vec3f(.026, .018, .012), shirt, step(.57, seed));
  let base = mix(shirt, mix(skin, cap, 1 - smoothstep(.09, .135, p.y)), 1 - smoothstep(.098, .13, head));
  (*s).base = base * ((.5 + .34 * seed) * (1 - .6 * smoothstep(.56, .92, p.y)));
  (*s).rough = .88;
  (*s).metal = 0;
  return 1 - smoothstep(-px, px, min(head - .122, shoulders));
}
fn leaves(s: ptr<function, Surface>, k: Slopes, uv: vec2f) -> f32 {
  let card = textureSampleGrad(oak, linearSampler, uv, k.du, k.dv);
  let canopy = 1 - smoothstep(.14, .83, uv.y);
  let varied = noise((*s).p.xz * .057);
  let base = card.rgb * mix(vec3f(.9, .83, .82), vec3f(2.1, .6, .32), step(.25, (*s).base.r));
  (*s).base = base * (.32 + .5 * canopy + .28 * varied) * mix(vec3f(.61, .79, .93), vec3f(1.1, 1, .72), varied);
  // A tree is three cards that cross each other. Look for shadows where the ray to the sun leaves its crown, a cylinder, so
  // that they fall on the ground and on other trees and not in triangles on the tree itself.
  let size = (abs(k.wallDx.y) + abs(k.wallDy.y)) / max(abs(k.du.y) + abs(k.dv.y), 1e-7);
  let side = (uv.x - .5) * sign(dot(vec2f(k.wallDx.x, k.wallDy.x), vec2f(k.du.x, k.dv.x))) * dot(vec2f((*s).n.z, -(*s).n.x), f.sun.xz);
  let level = max(dot(f.sun.xz, f.sun.xz), .0001);
  let edge = sqrt(max(0, side * side + level * (.25 - (uv.x - .5) * (uv.x - .5)))) - side;
  (*s).lift = size * min(edge / level, uv.y / f.sun.y) + 1.5 * card.g;
  (*s).face = f.sun;
  (*s).n = normalize(vec3f((*s).n.x * .44, .7 + canopy, (*s).n.z * .44));
  (*s).rough = .92;
  (*s).metal = 0;
  return smoothstep(.13, .73, card.a);
}
@fragment fn cutout(in: Fragment) -> @location(0) vec4f {
  var s = surfaceOf(in);
  let k = slopes(in, s.n);
  var coverage = 1.;
  switch (in.kind) {
    case LEAVES: { coverage = leaves(&s, k, in.material.xy); }
    case MESH_FENCE: { coverage = meshFence(k); }
    case SPECTATOR: { coverage = spectator(&s, k, in.material.xy); }
    default: {}
  }
  // Without MSAA a pixel is all or nothing.
  if (coverage < select(.5, .1, SAMPLES > 1)) { discard; }
  return vec4f(shade(s), coverage);
}
@fragment fn ghost(in: Fragment) -> @location(0) vec4f {
  let color = mix(solid(in).rgb, vec3f(.13, .62, 1.1), .6);
  // Without MSAA alpha does nothing: leave every other pixel to what is behind.
  if (SAMPLES == 1 && ((u32(in.clip.x) + u32(in.clip.y)) & 1) == 1) { discard; }
  return vec4f(color, .45);
}
