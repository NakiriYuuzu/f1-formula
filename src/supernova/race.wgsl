struct Frame {
  clip: mat4x4f,
  lightClip: mat4x4f,
  unproject: mat4x4f,
  eyeTime: vec4f,
  sunNight: vec4f,
  sizeWetDt: vec4f,
  countDepthSpeed: vec4f, // number of cars, reversed depth intercept and slope, speed
  lamps: array<vec4f, 8>,
  roadPlane: vec4f,
  viewport: vec4f, // pixel origin, start light count, rain
  probe: vec4f,
  earth: vec4f, // survey centre XZ, inverse map span, race-to-survey scale
}
struct Pose { model: mat4x4f, data: vec4f }
@group(0) @binding(0) var<uniform> f: Frame;
@group(0) @binding(1) var<storage, read> poses: array<Pose>;
@group(0) @binding(2) var shadeMap: texture_depth_2d;
@group(0) @binding(3) var compare: sampler_comparison;
@group(0) @binding(4) var reflection: texture_2d<f32>;
@group(0) @binding(5) var linearSampler: sampler;
@group(0) @binding(8) var satellite: texture_2d<f32>;
@group(0) @binding(9) var tarmac: texture_2d<f32>;
@group(0) @binding(10) var tileSampler: sampler;
@group(0) @binding(11) var oak: texture_2d<f32>;
@group(0) @binding(12) var panorama: texture_2d<f32>;
@group(0) @binding(13) var streets: texture_2d<f32>;
@group(0) @binding(14) var surfaceDetail: texture_2d<f32>;
@group(0) @binding(15) var surroundings: texture_2d<f32>;

struct Vertex {
  @location(0) p: vec3f,
  @location(1) normal: vec3f,
  @location(2) color: vec3f,
  @location(3) material: vec4f, // roughness, metalness, finish, joint
  @location(4) waterMM: f32,
  @builtin(instance_index) instance: u32,
}
struct Fragment {
  @builtin(position) clip: vec4f,
  @location(0) p: vec3f,
  @location(1) normal: vec3f,
  @location(2) color: vec3f,
  @location(3) material: vec4f,
  @location(4) @interpolate(flat) signals: vec4f,
  @location(5) @interpolate(flat) kind: u32,
  @location(6) local: vec3f,
  @location(7) @interpolate(flat) vehicle: u32,
}
fn poseIndex(v: Vertex) -> u32 {
  if (u32(v.material.z) == 25u) { return v.instance; }
  return u32(v.material.w) + 9u * v.instance;
}
fn articulated(v: Vertex, p: vec3f, point: f32) -> vec3f {
  let kind = u32(v.material.z);
  if (kind == 27u) {
    // Steering wheel: turn about its tilted column with the left front upright.
    let chassis = poses[1u + v.instance * 9u].model;
    let steer = asin(clamp(dot(normalize(chassis[0].xyz), normalize(poses[6u + v.instance * 9u].model[2].xyz)), -1, 1));
    let axis = vec3f(0, -sin(.3), cos(.3));
    let d = p - vec3f(0, .6, .5) * point;
    return p - d + d * cos(9 * steer) - cross(axis, d) * sin(9 * steer) + axis * dot(axis, d) * (1 - cos(9 * steer));
  }
  if (kind < 17u || kind > 19u) { return p; }
  let state = poses[1u + v.instance * 9u].data;
  var yz = p.yz;
  if (kind == 17u && state.z > .5) {
    let hinge = vec2f(.955, -2.505) * point;
    let d = yz - hinge;
    yz = hinge + vec2f(.8 * d.x + .6 * d.y, -.6 * d.x + .8 * d.y);
  }
  let repair = poses[8u + v.instance * 9u].data.xy;
  yz += select(vec2f(.11, -.08) * repair.y, vec2f(.16, .33) * repair.x, kind == 18u) * point;
  let damage = select(state.y, state.x, kind == 18u);
  let bend = select(.46, .23, kind == 18u) * damage;
  return vec3f(p.x, yz.x - bend * (p.x + .36 * point), yz.y);
}
struct ShadowPoint { @builtin(position) p: vec4f, @location(0) uv: vec2f, @location(1) @interpolate(flat) kind: u32 }
@vertex fn shadow(v: Vertex) -> ShadowPoint {
  let p = f.lightClip * (poses[poseIndex(v)].model * vec4f(articulated(v, v.p, 1), 1));
  return ShadowPoint(p, v.material.xy, u32(v.material.z));
}
@fragment fn shadowCutout(point: ShadowPoint) {
  if (point.kind == 24u || point.kind == 26u) { discard; }
  if (point.kind == 21u && textureSampleLevel(oak, linearSampler, point.uv, 2).a < .45) { discard; }
}
// Keep millimetre gaps between paint, wings and road markings even kilometres from the origin.
fn projectWorld(world: vec3f) -> vec4f {
  let p = f.clip * vec4f(world - f.eyeTime.xyz, 0);
  return vec4f(p.xy, f.countDepthSpeed.y + f.countDepthSpeed.z * p.w, p.w);
}
fn transform(v: Vertex, mirror: f32) -> Fragment {
  let model = poses[poseIndex(v)].model;
  let p = model * vec4f(articulated(v, v.p, 1), 1);
  let projected = p.xyz - f.roadPlane.xyz * ((1 - mirror) * dot(f.roadPlane, p));
  var signals = vec4f(0);
  var color = v.color;
  let crew = u32(v.material.z) == 25u;
  if (crew) {
    color *= mix(vec3f(1), poses[v.instance].data.rgb, v.material.w);
  } else if (v.material.w > 0) {
    signals = poses[6u + v.instance * 9u].data;
    if (u32(v.material.z) == 16u) { color = poses[7u + v.instance * 9u].data.xyz; }
  }
  var normal = articulated(v, v.normal, 0);
  if (!crew && v.material.w == 1) {
    normal.x /= dot(model[0].xyz, model[0].xyz);
    normal.z /= dot(model[2].xyz, model[2].xyz);
  }
  return Fragment(projectWorld(projected), p.xyz,
    (model * vec4f(normal, 0)).xyz, color, vec4f(v.material.xyz, v.waterMM), signals, u32(v.material.z), v.p, select(u32(v.material.w), 0u, crew));
}
@vertex fn scene(v: Vertex) -> Fragment { return transform(v, 1); }
@vertex fn mirrorScene(v: Vertex) -> Fragment { return transform(v, -1); }

fn hash(p: vec2f) -> f32 {
  var a = fract(p.xyx * vec3f(.1031, .1030, .0973));
  a += dot(a, a.yzx + 33.33);
  return fract((a.x + a.y) * a.z);
}
fn noise(p: vec2f) -> f32 {
  let i = floor(p);
  let t = smoothstep(vec2f(0), vec2f(1), fract(p));
  return mix(mix(hash(i), hash(i + vec2f(1, 0)), t.x),
    mix(hash(i + vec2f(0, 1)), hash(i + 1), t.x), t.y);
}
fn horizon() -> vec3f {
  return mix(mix(vec3f(1.14, .92, .68), vec3f(.61, .70, .80), f.sizeWetDt.z), vec3f(.068, .086, .15), f.sunNight.w);
}
fn sky(ray: vec3f) -> vec3f {
  let wet = f.sizeWetDt.z;
  let night = f.sunNight.w;
  let sun = max(0.0, dot(ray, f.sunNight.xyz));
  let angle = atan2(ray.z, ray.x) - atan2(f.sunNight.z, f.sunNight.x);
  let uv = vec2f(fract(.59 + angle * .159155), 1 - asin(saturate(ray.y)) * .63662);
  let photograph = textureSampleLevel(panorama, linearSampler, uv, 0).rgb;
  let overcast = vec3f(.48, .54, .61) * (.48 + photograph.g);
  let daylight = mix(photograph, overcast, wet);
  let skyColor = mix(daylight, vec3f(.003, .007, .026) + photograph * .023, night);
  let glare = vec3f(1, .75, .43) * (pow(sun, 12) * .48 + pow(sun, 180) + pow(sun, 3400) * 12);
  return skyColor + glare * (1 - wet * .94) * (1 - night);
}
fn film(c: vec3f) -> vec3f {
  let x = max(c, vec3f(0));
  let aces = (x * (2.51 * x + .03)) / (x * (2.43 * x + .59) + .14);
  return pow(saturate(aces), vec3f(1.0 / 2.2));
}
struct Contact { @builtin(position) clip: vec4f, @location(0) local: vec2f }
@vertex fn chassisShadow(@builtin(vertex_index) vertex: u32, @builtin(instance_index) car: u32) -> Contact {
  let body = poses[1u + 9u * car].model;
  let corners = array<vec2f, 6>(vec2f(-1,-1), vec2f(1,-1), vec2f(1,1), vec2f(-1,-1), vec2f(1,1), vec2f(-1,1));
  let p = corners[vertex] * vec2f(1.55, 3.1);
  let point = body * vec4f(p.x, .022, p.y, 1);
  return Contact(projectWorld(point.xyz), p);
}
@fragment fn contactShade(i: Contact) -> @location(0) vec4f {
  let p = abs(i.local);
  let underbody = 1 - smoothstep(.08, .89, length(max(p - vec2f(.62, 1.84), vec2f(0))));
  let tyre = 1 - smoothstep(.12, .51, length((p - vec2f(.82, 1.8)) * vec2f(1.15, .82)));
  let floor = 1 - smoothstep(.27, .92, length(max(p - vec2f(.28, 1.03), vec2f(0))));
  return vec4f(.004, .005, .009, max(underbody * .62 + floor * .24, tyre * .94));
}
@vertex fn fullscreen(@builtin(vertex_index) id: u32) -> @builtin(position) vec4f {
  return vec4f(f32((id << 1u) & 2u) * 2 - 1, f32(id & 2u) * 2 - 1, 0, 1);
}
@fragment fn atmosphere(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let ndc = (pos.xy - f.viewport.xy) / f.sizeWetDt.xy * vec2f(2, -2) + vec2f(-1, 1);
  let w = f.unproject * vec4f(ndc, .998, 1);
  let ray = normalize(w.xyz / w.w - f.eyeTime.xyz);
  return vec4f(film(mix(horizon(), sky(ray), smoothstep(-.035, .095, ray.y))), 1);
}
fn visibility(p: vec3f, n: vec3f) -> f32 {
  let pos = f.lightClip * vec4f(p + n * .035, 1);
  let uv = pos.xy * vec2f(.5, -.5) + .5;
  let fade = smoothstep(.82, .99, max(abs(pos.x), abs(pos.y)));
  let d = pos.z - .00028;
  let r = vec2f(.55 / 2048, .55 / 2048);
  let light = textureSampleCompareLevel(shadeMap, compare, uv + r, d)
    + textureSampleCompareLevel(shadeMap, compare, uv - r, d)
    + textureSampleCompareLevel(shadeMap, compare, uv + vec2f(r.x, -r.y), d)
    + textureSampleCompareLevel(shadeMap, compare, uv + vec2f(-r.x, r.y), d);
  return mix(.25 * light, 1, fade);
}
fn fresnel(f0: vec3f, cosine: f32) -> vec3f { return f0 + (1 - f0) * pow(1 - saturate(cosine), 5); }
fn direct(n: vec3f, v: vec3f, l: vec3f, base: vec3f, f0: vec3f, rough: f32) -> vec3f {
  let h = normalize(v + l);
  let nl = saturate(dot(n, l));
  let nv = max(.001, dot(n, v));
  let nh = saturate(dot(n, h));
  let a = rough * rough;
  let denom = nh * nh * (a * a - 1) + 1;
  let distribution = a * a / max(.00001, 3.14159 * denom * denom);
  let k = .125 * (rough + 1) * (rough + 1);
  let geom = 1 / (4 * mix(nl, 1.0, k) * mix(nv, 1.0, k));
  let fr = fresnel(f0, dot(h, v));
  return nl * ((1 - fr) * base * .31831 + distribution * geom * fr);
}
fn emission(in: Fragment) -> vec3f {
  let kind = in.kind;
  let night = f.sunNight.w;
  if (kind == 5u) { return vec3f(1, .88, .66) * (.15 + night * 6); }
  if (kind == 7u) { return vec3f(1, .09, .002) * pow(in.signals.w, 3); }
  if (kind == 8u) { return vec3f(5, .025, .002) * in.signals.x * step(.38, fract(f.eyeTime.w * 3.2)); }
  if (kind == 10u) { return in.color * 1.5; }
  if (kind == 11u) { return vec3f(9, .015, .001) * step(-in.material.w, f.viewport.z); }
  if (kind == 12u || kind == 13u) { return vec3f(8, 2.1, .01) * select(0., 1., u32(in.signals.z) == kind - 11u); }
  if (kind == 14u) { return in.color * step(.5, in.signals.z); }
  if (kind == 15u) { return in.color * 2.; }
  return vec3f(0);
}
// Stereographic map of the upper hemisphere. Transparent pixels retain the photographic sky.
struct ProbePoint {
  @builtin(position) clip: vec4f,
  @location(0) delta: vec3f,
  @location(1) color: vec3f,
  @location(2) uv: vec2f,
  @location(3) @interpolate(flat) kind: u32,
}
@vertex fn probeScene(v: Vertex) -> ProbePoint {
  let d = v.p - f.probe.xyz;
  let kind = u32(v.material.z);
  let light = .26 + 1.44 * saturate(dot(v.normal, f.sunNight.xyz));
  let color = v.color * mix(light, .105, f.sunNight.w);
  let w = max(.01, length(d) + d.y);
  return ProbePoint(vec4f(.84 * d.x, -.84 * d.z, .2, w), d, color, v.material.xy, kind);
}
@fragment fn probeLight(i: ProbePoint) -> @location(0) vec4f {
  let d = length(i.delta);
  if (i.kind == 2u || i.kind == 3u || i.kind == 4u || i.kind == 20u || i.kind == 24u || i.delta.y < -.16 * d || d > 100) { discard; }
  var c = i.color;
  if (i.kind == 21u) {
    let leaves = textureSampleLevel(oak, linearSampler, i.uv, 3);
    if (leaves.a < .45) { discard; }
    c = leaves.rgb * mix(.85, .08, f.sunNight.w);
  }
  if (i.kind == 22u) {
    let pane = step(.12, fract(i.uv.x)) * step(.24, fract(i.uv.y));
    c = mix(c, vec3f(.054, .087, .13) + vec3f(.88, .6, .34) * f.sunNight.w * step(.76, hash(floor(i.uv))), pane);
  }
  if (i.kind == 5u) { c = vec3f(1, .92, .81) * (.6 + 5 * f.sunNight.w); }
  let fade = 1 - smoothstep(65, 100, d);
  return vec4f(c * fade, fade);
}
fn carReflection(ray: vec3f, skyLight: vec3f, rough: f32) -> vec3f {
  let uv = .5 + .42 * ray.xz / max(.76, 1 + ray.y);
  let spread = vec2f(.001 + .012 * rough, 0);
  let sceneLight = .25 * (textureSampleLevel(surroundings, linearSampler, uv + spread, 0)
    + textureSampleLevel(surroundings, linearSampler, uv - spread, 0)
    + textureSampleLevel(surroundings, linearSampler, uv + spread.yx, 0)
    + textureSampleLevel(surroundings, linearSampler, uv - spread.yx, 0));
  return mix(skyLight, sceneLight.rgb + (1 - sceneLight.a) * skyLight, smoothstep(-.16, -.04, ray.y));
}
@fragment fn reflected(in: Fragment) -> @location(0) vec4f {
  if (dot(f.roadPlane, vec4f(in.p, 1)) < .025 || in.material.w > 0) { discard; }
  if (in.kind == 24u) { discard; }
  if (in.kind == 21u && textureSampleLevel(oak, linearSampler, in.material.xy, 2).a < .45) { discard; }
  let diffuse = .28 + .92 * saturate(dot(in.normal, f.sunNight.xyz));
  let light = diffuse * mix(1.0, .45, f.sunNight.w);
  return vec4f(in.color * light + emission(in), 1);
}
@fragment fn surface(in: Fragment) -> @location(0) vec4f {
  let kind = in.kind;
  var coverage = 1.0;
  let night = f.sunNight.w;
  let view = f.eyeTime.xyz - in.p;
  let dist = length(view);
  let v = view / max(dist, .0001);
  var n = normalize(in.normal + vec3f(0, 1e-7, 0));
  if (dot(n, v) < 0) { n = -n; }
  var base = in.color;
  var rough = clamp(in.material.x, .09, .97);
  let metal = select(in.material.y, 0.0, kind == 2u || kind == 21u || kind == 22u || kind == 26u);
  let ground = kind == 2u || kind == 4u;
  var wet = 0.0;
  var ripple = vec2f(0);
  var windows = vec3f(0);
  var water = 0.0;
  let dx = dpdx(in.p.xz);
  let dz = dpdy(in.p.xz);
  if (kind == 20u && f.earth.z > 0) {
    let offset = (in.p.xz * f.earth.w - f.earth.xy) * f.earth.z;
    let photo = textureSampleLevel(satellite, linearSampler, offset + .5, 0).rgb;
    let fade = 1 - smoothstep(.45, .5, max(abs(offset.x), abs(offset.y)));
    base = mix(base, photo * 1.23, fade * .91);
    let land = textureSampleLevel(streets, linearSampler, offset + .5, 0).r;
    let road = 1 - smoothstep(.12, .28, abs(land - .5));
    water = smoothstep(.65, .93, land) * fade;
    base = mix(base, vec3f(.102, .105, .112), road * fade);
    base = mix(base, vec3f(.013, .082, .091), water);
    let waves = noise(in.p.xz * vec2f(.28, .76) + f.eyeTime.w * .18);
    n = normalize(mix(n, vec3f((waves - .5) * .14, 1, (waves - .5) * .09), water));
    rough = mix(rough, .19, water);
  }
  let wallUV = vec2f(dot(in.p.xz, vec2f(n.z, -n.x)), in.p.y);
  let du = dpdx(in.material.xy);
  let dv = dpdy(in.material.xy);
  let wallDx = dpdx(wallUV);
  let wallDy = dpdy(wallUV);
  if (kind == 24u) {
    let diagonal = abs(fract(vec2f(wallUV.x + wallUV.y, wallUV.x - wallUV.y) * 6.5) - .5);
    let footprint = 6.5 * (length(wallDx) + length(wallDy));
    let aa = max(.007, footprint * .5);
    coverage = (1 - smoothstep(.022 - aa, .022 + aa, min(diagonal.x, diagonal.y)))
      * (1 - smoothstep(.17, .65, footprint));
    if (coverage < .1) { discard; }
  }
  if (kind == 26u) {
    let uv = in.material.xy;
    let seed = hash(vec2f(floor(uv.x * .5), base.r));
    let p = vec2f(fract(uv.x * .5) * 2 - .5, uv.y);
    let head = length((p - vec2f((seed - .5) * .15, .15)) * vec2f(.6, 1.));
    let shoulders = length(vec2f(p.x * .54, max(0., .43 - p.y))) - .214;
    let edge = min(head - .122, shoulders);
    let px = clamp((length(du) + length(dv)) * .16, .013, .23);
    coverage = 1 - smoothstep(-px, px, edge);
    if (coverage < .1) { discard; }
    let skin = mix(vec3f(.125, .068, .041), vec3f(.74, .49, .345), seed);
    let cap = mix(vec3f(.026, .018, .012), base, step(.57, seed));
    base = mix(base, mix(skin, cap, 1 - smoothstep(.09, .135, p.y)), 1 - smoothstep(.098, .13, head));
    base *= (.5 + .34 * seed) * (1 - .6 * smoothstep(.56, .92, p.y));
    rough = .88;
  }
  if (kind == 23u || kind == 22u) {
    let concrete = textureSampleGrad(surfaceDetail, tileSampler, wallUV / 4.5, wallDx / 4.5, wallDy / 4.5).b;
    base *= clamp(1 + (concrete - .51) * 5, .43, 1.43);
    if (kind == 23u) {
      let joint = abs(fract(wallUV.x / 3.2) - .5);
      base *= mix(.39, 1., smoothstep(.002, .009, joint));
    }
  }
  if (kind == 22u) {
    let tile = in.material.xy;
    let edge = abs(fract(tile) - .5);
    let office = step(base.r, base.b);
    let span = mix(vec2f(.315, .325), vec2f(.47, .405), office);
    let lod = smoothstep(.09, .42, max(length(du), length(dv)));
    let pane = 1 - smoothstep(-.014, .014, max(edge.x - span.x, edge.y - span.y));
    let glass = mix(pane, mix(.41, .75, office), lod);
    let variation = hash(floor(tile) + floor(base.rb * 15));
    let frame = (1 - smoothstep(.008, .022, edge.x)) * (1 - lod);
    let blind = step(fract(tile.y), variation * .7) * step(.64, variation) * (1 - office);
    let reflection = sky(reflect(-v, n)) * (.08 + .13 * variation);
    let interior = mix(vec3f(.016, .027, .035) + reflection, vec3f(.28, .245, .21), blind * .68);
    let overhang = mix(.6 + .4 * smoothstep(0, .18, fract(tile.y)), 1., lod);
    base = mix(base, mix(interior, vec3f(.022), frame), glass) * overhang;
    rough = mix(.79, .26, glass);
    windows = vec3f(1.0, .72, .39) * night * glass * step(.76, variation) * .82 * (1 - frame);
  }
  if (kind == 21u) {
    let leaves = textureSampleGrad(oak, linearSampler, in.material.xy, du, dv);
    coverage = smoothstep(.13, .73, leaves.a);
    if (coverage < .1) { discard; }
    let canopy = 1 - smoothstep(.14, .83, in.material.y);
    let varied = noise(in.p.xz * .057);
    base = leaves.rgb * mix(vec3f(.9, .83, .82), vec3f(2.1, .6, .32), step(.25, base.r));
    base *= (.32 + .5 * canopy + .28 * varied) * mix(vec3f(.61, .79, .93), vec3f(1.1, 1, .72), varied);
    n = normalize(vec3f(n.x * .44, .7 + canopy, n.z * .44));
    rough = .92;
  }
  if (ground || kind == 3u || kind == 20u) {
    let uv = in.p.xz;
    let coarse = noise(uv * .81);
    let micro = noise(uv * 76.0);
    let footprint = max(length(dx), length(dz));
    let grain = (micro - .5) * (1 - smoothstep(.003, .013, footprint));
    base *= .89 + .22 * coarse + .6 * grain;
    if (kind == 3u) {
      let turf = textureSampleGrad(surfaceDetail, tileSampler, uv / 3.4, dx / 3.4, dz / 3.4).b;
      let stripe = .91 + .09 * sin(dot(uv, vec2f(.74, .42)));
      let dryness = noise(uv * .14);
      base = mix(base * vec3f(1.09, .81, .94), vec3f(.21, .147, .059), .27 * dryness);
      base *= stripe * (.84 + .26 * dryness) * clamp(.96 + (turf - .51) * 6., .41, 1.57);
    }
    var racing = 0.;
    if (kind == 2u) {
      let aggregate = textureSampleGrad(tarmac, tileSampler, uv / 18, dx / 18, dz / 18).rgb;
      let wear = textureSampleGrad(tarmac, tileSampler, uv.yx / 53, dx.yx / 53, dz.yx / 53).g;
      base *= clamp(aggregate.g * 4.6 + wear * 2.4, .28, 1.62);
      let bumps = textureSampleGrad(surfaceDetail, tileSampler, uv / 18, dx / 18, dz / 18).rg - vec2f(.534);
      n = normalize(n + vec3f(bumps.x, 0, -bumps.y) * (1.7 - f.sizeWetDt.z));
      rough = clamp(.58 + aggregate.g, .56, .93);
      if (in.material.y >= 1) {
        // Offsets follow the local racing line through each bend, not a world-axis stripe.
        let lateral = in.material.x;
        let s = in.material.y;
        let lane = abs(lateral + (noise(vec2f(s * .035, 2.)) - .5) * .47);
        let rub = 1 - smoothstep(.03, .66, abs(lane - .78));
        let streaks = noise(vec2f(lateral * 13., s * .11));
        let resolve = 1 - smoothstep(.024, .15, max(abs(du.x), abs(dv.x)));
        racing = (1 - smoothstep(.72, 2.52, lane)) * (.29 + .16 * coarse) + rub * (.24 + .3 * (streaks - .5) * resolve);
        let specks = smoothstep(.69, .88, micro) * smoothstep(1.65, 3.6, lane) * (1 - smoothstep(.006, .034, footprint));
        base *= 1 - racing * .46 - specks * .69;
        rough -= racing * .19;
      }
    }
    if (ground) {
      let pool = smoothstep(.31, .72, noise(uv * .32) * .74 + .26 * coarse);
      wet = f.sizeWetDt.z * saturate(in.material.w * .62 + .12) * (.67 + .33 * pool) * (1 - .34 * racing);
      let streak = noise(uv * vec2f(18, 3));
      ripple = vec2f(streak - .5, noise(uv * 11.0) - .5) * (1 - smoothstep(.018, .08, footprint));
      n = normalize(n + vec3f(ripple.x, 0, ripple.y) * .04);
      base *= 1 - wet * .51;
      rough = mix(rough, .145 + .10 * coarse, wet);
    }
  }
  if (kind == 6u) {
    let shoulder = smoothstep(.308, .355, length(in.local.yz));
    let wear = noise(vec2f(in.local.x * 185., 0.)) - .5;
    let band = smoothstep(.32, .341, length(in.local.yz));
    base *= .78 + shoulder * (.43 + wear * .54) + .16 * band;
    rough = mix(.69, .48 + .15 * wear - .14 * f.sizeWetDt.z, shoulder);
  }
  let f0 = mix(vec3f(select(.04, .078, kind == 1u)), base, metal);
  let diffuse = base * (1 - metal);
  let visibilitySun = visibility(in.p, n);
  let sunStrength = mix(vec3f(4.2, 3.38, 2.62), vec3f(1.5, 1.58, 1.72), f.sizeWetDt.z);
  let hemi = mix(vec3f(.17, .15, .135), vec3f(.57, .67, .76), .5 + .5 * n.y);
  var light = diffuse * hemi * mix(.70, .245, night);
  light += direct(n, v, f.sunNight.xyz, diffuse, f0, rough) * mix(sunStrength, vec3f(.37, .45, .66), night) * visibilitySun;
  if (night > .5) {
    for (var i = 0u; i < 8u; i++) {
      let delta = f.lamps[i].xyz - in.p;
      let power = f.lamps[i].w * 485 / (6 + dot(delta, delta));
      let l = normalize(delta);
      light += direct(n, v, l, diffuse, f0, rough) * vec3f(.91, .94, 1.0) * power * smoothstep(.1, .66, l.y);
    }
  }
  let reflectedRay = reflect(-v, n);
  var env = mix(vec3f(.05, .052, .057), sky(reflectedRay), smoothstep(-.19, .06, reflectedRay.y));
  if (wet > .02) {
    let uv = (in.clip.xy - f.viewport.xy) / f.sizeWetDt.xy + ripple * vec2f(.003, .023);
    let image = textureSampleLevel(reflection, linearSampler, uv, 0);
    let local = 1 - smoothstep(.15, 1.4, abs(dot(f.roadPlane, vec4f(in.p, 1))));
    env = mix(env, image.rgb, image.a * wet * local);
  }
  let coat = kind == 1u || kind == 9u || (kind >= 17u && kind <= 19u);
  if (in.vehicle > 0u && (coat || metal > .2 || kind == 6u)) {
    let local = carReflection(reflectedRay, env, rough);
    let near = 1 - smoothstep(10, 57, length(in.p - f.probe.xyz));
    env = mix(env, local, near);
    if (coat) {
      let nv = saturate(dot(n, v));
      let varnish = .055 + .6 * pow(1 - nv, 5);
      light = mix(light, env, varnish * (1 - .5 * rough));
      light += base * (.17 + .12 * max(n.y, 0.)) * mix(vec3f(.91, .96, 1), vec3f(.36, .4, .52), night);
    }
  }
  light += env * fresnel(f0, dot(n, v)) * (1 - rough) * (1 - rough);
  light += emission(in) + windows;
  light += env * water * .13;
  let mist = 1 - exp(-dist * mix(.00068, .0042, max(f.sizeWetDt.z, f.viewport.w)));
  if (in.signals.y > .5) { return vec4f(mix(film(light), vec3f(.4, .84, 1), .55), .45); }
  return vec4f(mix(film(light), film(horizon()), mist), coverage);
}
