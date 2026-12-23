// Linear light to the canvas: ambient occlusion, blur, sharpening, glow, exposure, white balance, tone curve. The only place that knows
// display colour.

// The share of the light of a pixel that comes from all around, see car() and lit().
fn around(alpha: f32) -> f32 { return select(min(alpha, 1), saturate(-alpha - .5) * step(-1.6, alpha), alpha < 0); }

// Ambient occlusion at a pixel of the scene, from the pixels of half size on the same surface.
fn opennessAt(at: vec2f, depth: f32) -> f32 {
  if (depth <= 0) { return 1.; }
  // Pixel i of half size stands for pixel 2i.
  let place = (at + .5) * .5 - .5;
  let corner = (floor(place) + 1) / vec2f(textureDimensions(halfDepth));
  let t = fract(place);
  let close = abs(textureGather(0, halfDepth, nearest, corner) - depth) / depth;
  let weight = vec4f((1 - t.x) * t.y, t.x * t.y, t.x * (1 - t.y), (1 - t.x) * (1 - t.y)) / (.02 + close) + .0001;
  return dot(textureGather(0, openness, nearest, corner), weight) / dot(weight, vec4f(1));
}
// How much is left of the light of a pixel beside a car. On its outline the alpha of the car, below -.5, has run into that of the road
// behind: a quarter of road would count for nothing, and bright dashes would line the slots of a wing and the feet of the tyres.
// `road`: alpha of the brightest neighbour that is no car. `car`: light of the car beside it, by that of the pixel.
fn opennessAtOutline(at: vec2f, depth: f32, alpha: f32, road: f32, car: f32) -> f32 {
  var share = around(alpha);
  var place = depth;
  if (alpha < 0 || abs(textureLoad(sceneDepth, vec2i(at), SAMPLES - 1) - depth) > .02 * depth) {
    // What does not come from the car is light of the road.
    share = around(road) * (1 - saturate((road - alpha) / (road + 1.5) * car));
    let near = textureGather(0, halfDepth, nearest, (floor(at * .5 - .25) + 1) / vec2f(textureDimensions(halfDepth)));
    place = min(min(near.x, near.y), min(near.z, near.w));
  }
  return 1 - share * (1 - opennessAt(at, place));
}
// The curve of a television camera: that of BT.709 up to its knee, from where it bends towards white at 2.2 times the light of a
// white line in the sun. On a screen it makes the picture a fifth steeper than the scene, which is what photographs of races show:
// road in the sun at sRGB 65 to 107, a shadow a twelfth of it, white paint at 220 to 236, and hardly anything clipped.
const KNEE = .76;
fn film(c: vec3f) -> vec3f {
  let x = max(c, vec3f(0));
  let v = select(1.099 * pow(x, vec3f(.45)) - .099, 4.5 * x, x < vec3f(.018));
  let left = 1 - saturate((v - KNEE) / (3 * (1 - KNEE)));
  return min(v, vec3f(KNEE)) + (1 - KNEE) * (1 - left * left * left);
}
@fragment fn composite(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  // The scene may be smaller than its place on the canvas.
  let straight = (pos.xy - f.rect.xy) / f.rect.zw;
  // Drops on the lens and hot air, see lens.wgsl. The glow is a blurred picture of the scene.
  let bent = textureSampleLevel(lens, linearSampler, straight, 0);
  let uv = straight + bent.xy * saturate(-50 * bent.w);
  let texel = 1 / f.size;
  let blurred = textureSampleLevel(bloom, linearSampler, uv, 0).rgb;
  let glow = blurred * f.glow;
  // The corners of a lens get a little less light.
  let corner = straight - .5;
  let exposed = exposure[u32(f.slot)];
  let gain = f.balance * exposed * (1 - .16 * dot(corner, corner));
  // Rain on the glass and in the air before it throws a twentieth of the mean light, see exposure.wgsl, over the whole picture.
  let veil = .055 * f.rain * f.key / (exposed * exposed);
  let here = textureSampleLevel(scene, linearSampler, uv, 0);
  let depth = textureLoad(sceneDepth, vec2i(uv * f.size), 0);
  var keep = 1 - f.glow;
  // Alpha is the share of the light that comes from all around, see lit().
  if (OCCLUSION) { keep *= 1 - around(here.a) * (1 - opennessAt(uv * f.size, depth)); }
  let through = min(bent.z, 1.);
  // Drops, and between them a thin veil, send light here from all over a wide piece of the scene.
  var beyond = blurred;
  if (through > .1) {
    let off = select(vec2f(0), bent.xy / bent.z, bent.w >= 0);
    beyond = mix(blurred, textureSampleLevel(soft, linearSampler, straight + off, 0).rgb, saturate(10 * through - 1));
  }
  let over = mix(glow, beyond, through);
  keep *= 1 - through;
  var light = here.rgb;
  var open = 0.;
  if (BLUR_TAPS > 0) {
    let blur = smear(uv, depth);
    open = smoothstep(1, 3, max(length(blur.xy), blur.z)) * (1 - isCar(here.a));
  }
  if (open > 0) {
    let moved = textureSampleLevel(smeared, linearSampler, uv, 0);
    light = mix(light, moved.rgb / max(moved.a, .01), open * step(.01, moved.a));
  } else if (f.sharpen > 0 && through < .9) {
    // Contrast-adaptive (AMD CAS): strong in flat detail, off at hard edges, so that nothing rings. In the square root of light,
    // which is near what the curve makes of it.
    let north = textureSampleLevel(scene, linearSampler, uv - vec2f(0, texel.y), 0);
    let south = textureSampleLevel(scene, linearSampler, uv + vec2f(0, texel.y), 0);
    let east = textureSampleLevel(scene, linearSampler, uv + vec2f(texel.x, 0), 0);
    let west = textureSampleLevel(scene, linearSampler, uv - vec2f(texel.x, 0), 0);
    if (OCCLUSION && here.a > -.499 && min(min(north.a, south.a), min(east.a, west.a)) < -.499) {
      let alphas = vec4f(north.a, south.a, east.a, west.a);
      let lights = vec4f(dot(north.rgb, LUMA), dot(south.rgb, LUMA), dot(east.rgb, LUMA), dot(west.rgb, LUMA));
      let cars = select(vec4f(1e4), lights, alphas < vec4f(-.499));
      keep = (1 - f.glow) * opennessAtOutline(uv * f.size, depth, here.a, max(max(max(alphas.x, alphas.y), max(alphas.z, alphas.w)), here.a),
        min(min(cars.x, cars.y), min(cars.z, cars.w)) / max(dot(here.rgb, LUMA), 1e-4));
    }
    let bright = .7 * gain * keep;
    let c = sqrt(bright * light);
    let n = sqrt(bright * north.rgb);
    let s = sqrt(bright * south.rgb);
    let e = sqrt(bright * east.rgb);
    let w = sqrt(bright * west.rgb);
    let low = min(c, min(min(n, s), min(e, w)));
    let high = max(c, max(max(n, s), max(e, w)));
    let weight = -.2 * f.sharpen * sqrt(saturate(min(low, 1 - high) / max(high, vec3f(.0001))));
    let sharp = max(vec3f(0), (c + weight * (n + s + e + w)) / (1 + 4 * weight));
    light = sharp * sharp / bright;
  }
  let shown = film(gain * (keep * light + over + veil) * (1 - max(bent.w, 0)));
  // Half a level of noise hides the steps in skies and night gradients.
  return vec4f(shown + (hash(pos.xy) - .5) / 255, 1);
}
