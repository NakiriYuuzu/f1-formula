// Reads group 1: the sky in a direction as a surface of this roughness mirrors it.
const SKY = 0; // layers of `surroundings`, see skylight.ts
const AROUND_CAR = 1;
fn sky(ray: vec3f, rough: f32) -> vec3f {
  let p = ray.xz / (abs(ray.x) + abs(ray.y) + abs(ray.z));
  let uv = select((1 - abs(p.yx)) * select(vec2f(-1), vec2f(1), p >= vec2f(0)), p, ray.y >= 0) * .5 + .5;
  return textureSampleLevel(surroundings, tileSampler, uv, SKY, DOME_LEVELS * pow(rough, 1 / 1.4)).rgb;
}
// So many times brighter than a picture can show it is the lens of a floodlight.
const LENS_TRUTH = 6.;
// The lamps that light a place stand in its water by lensInWater() (lamps.wgsl), which knows their size and never flickers. The others come
// from the pictures that the road mirrors. How strongly to show there a lens that is so many metres from the road it is mirrored in?
fn lensBeyond(metres: f32) -> f32 { return mix(.35, LENS_TRUTH, smoothstep(16, 53, metres)); }
