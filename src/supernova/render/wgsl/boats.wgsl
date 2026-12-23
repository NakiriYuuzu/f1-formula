// Boats at their berths, from circuit/hulls.ts and circuit/boats.ts. They heave and roll a little in the wash.
struct HullPoint {
  @location(0) p: vec3f, @location(1) n: vec3f, @location(2) colour: vec4f, // what the surface is: 0 paint, .75 a screen, 1 a window, 2 a lamp
  @location(3) place: vec4f, // position, yaw
  @location(4) make: vec4f, // scale, seed, length, 0
}
struct BoatPoint { @builtin(position) clip: vec4f, @location(0) p: vec3f, @location(1) n: vec3f, @location(2) colour: vec4f, @location(3) local: vec3f, @location(4) @interpolate(flat) seed: f32 }
fn afloat(v: HullPoint) -> BoatPoint {
  let phase = f.time * 2.4 / sqrt(v.make.z / 8) + v.make.y * 40;
  let small = 8 / v.make.z;
  let roll = (.012 + .035 * small) * sin(phase * .8) * (1 + f.rain);
  let pitch = .012 * small * sin(phase * .63 + 1);
  let s = vec4f(sin(roll), cos(roll), sin(v.place.w), cos(v.place.w));
  let about = array<vec3f, 2>(v.p * v.make.x, v.n);
  var turned: array<vec3f, 2>;
  for (var i = 0; i < 2; i++) {
    var q = about[i];
    q = vec3f(q.x * s.y - q.y * s.x, q.x * s.x + q.y * s.y, q.z);
    q.y += q.z * pitch;
    turned[i] = vec3f(q.x * s.w + q.z * s.z, q.y, q.z * s.w - q.x * s.z);
  }
  let p = v.place.xyz + turned[0] + vec3f(0, (.02 + .05 * small) * sin(phase), 0);
  return BoatPoint(projectWorld(p), p, turned[1], v.colour, v.p, v.make.y);
}
@vertex fn boat(v: HullPoint) -> BoatPoint { return afloat(v); }
@vertex fn mirroredBoat(v: HullPoint) -> BoatPoint {
  var out = afloat(v);
  out.clip = projectWorld(out.p - f.roadPlane.xyz * (2 * dot(f.roadPlane, vec4f(out.p, 1))));
  return out;
}
// Some have people below deck at night.
fn aglow(in: BoatPoint) -> vec3f {
  let on = f.night * step(.35, fract(in.seed * 7.3));
  if (in.colour.a > 1.5) { return in.colour.rgb * 5 * on; }
  let along = in.local.z / 1.3;
  let pane = smoothstep(.02, .06, abs(fract(along) - .5) * -1 + .5);
  let cabin = .25 + .75 * step(.45, hash(vec2f(floor(along / 3), floor(in.local.y / 2.4) * 7 + in.seed * 91)));
  return vec3f(1, .72, .4) * .42 * on * cabin * pane * step(.9, in.colour.a);
}
@fragment fn boats(in: BoatPoint) -> @location(0) vec4f {
  var s: Surface;
  s.p = in.p;
  s.v = normalize(f.eye - in.p);
  s.n = normalize(in.n);
  if (dot(s.n, s.v) < 0) { s.n = normalize(s.n - s.v * dot(s.n, s.v) * 1.01); }
  s.base = in.colour.rgb * mix(1, .92, noise(in.local.zy * 3));
  // White hulls carry the colour of the water below them.
  s.rough = select(.24, .07, in.colour.a > .5);
  s.dielectric = select(.045, .08, in.colour.a > .5);
  s.pixel = in.clip.xy;
  s.glow = aglow(in);
  return vec4f(shade(s), 1);
}
@fragment fn reflectedBoat(in: BoatPoint) -> @location(0) vec4f {
  if (dot(f.roadPlane, vec4f(in.p, 1)) < 0) { discard; }
  let n = normalize(in.n);
  let light = skylight.sun.rgb * saturate(dot(n, f.sun)) * .31831 + ambient(n);
  return vec4f(mix(in.colour.rgb * light + aglow(in), skylight.horizon.rgb, hazeOver(length(f.eye - in.p))), 1);
}
