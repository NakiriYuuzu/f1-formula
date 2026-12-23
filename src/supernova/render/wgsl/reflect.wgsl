// Reads group 1: the sky in a direction as a surface of this roughness mirrors it.
const SKY = 0; // layers of `surroundings`, see skylight.ts
const AROUND_CAR = 1;
fn sky(ray: vec3f, rough: f32) -> vec3f {
  let p = ray.xz / (abs(ray.x) + abs(ray.y) + abs(ray.z));
  let uv = select((1 - abs(p.yx)) * select(vec2f(-1), vec2f(1), p >= vec2f(0)), p, ray.y >= 0) * .5 + .5;
  return textureSampleLevel(surroundings, tileSampler, uv, SKY, DOME_LEVELS * pow(rough, 1 / 1.4)).rgb;
}
