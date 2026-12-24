// What tyres leave on the ground: rubber, turned-up earth, furrows in gravel, dirt carried onto the road and the dry line they
// press out of standing water. Every mark is one stretch between two moments of a wheel (effects/recorder.ts).
struct Mark {
  p: vec3f, strength: f32,
  q: vec3f, strengthAfter: f32,
  side: vec2f, sideAfter: vec2f,
  along: f32, long: f32, kind: f32, born: f32,
}
const RUBBER = 0u;
const SOIL_TRACK = 1u;
const FURROW = 2u;
const DIRT = 3u;
const WET_TRACK = 4u;
const SCAR = 5u; // on a barrier: its sides point away from it, as long as it is high
const LIFT = .006; // metres above the road

struct Trail {
  @builtin(position) clip: vec4f,
  @location(0) p: vec3f,
  @location(1) at: vec2f, // -1..1 across, metres along
  @location(2) strength: f32,
  @location(3) @interpolate(flat) kind: u32,
  @location(4) @interpolate(flat) across: vec3f,
}
@vertex fn trail(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Trail {
  let m = marks[instance];
  let second = (vertex & 2u) == 2u;
  let edge = f32(vertex & 1u) * 2 - 1;
  var out: Trail;
  let age = f.time - m.born;
  let kind = u32(m.kind);
  // Water closes over a track again; the rest stays for the race.
  let kept = select(smoothstep(fx.worn - 45, fx.worn, m.born), 1 - smoothstep(.12, 1, age / WET_LIFE), kind == WET_TRACK);
  let centre = select(m.p, m.q, second);
  let distance = length(centre - f.eye);
  if (m.long == 0 || age < 0 || kept <= 0 || distance > fx.marks) { out.clip = vec4f(2, 2, 2, 1); return out; }
  var side = select(m.side, m.sideAfter, second);
  if (kind == SOIL_TRACK || kind == FURROW || kind == RUBBER) { side *= 1.25; }
  // Far away a mark is drawn a pixel wide at least, and the paler.
  let half = length(side);
  let widened = max(1., .0009 * distance / half);
  let across = vec3f(side.x, 0, side.y) * widened;
  out.p = centre + across * edge + vec3f(0, LIFT, 0);
  if (kind == SCAR) { out.p = centre + vec3f(0, edge * half, 0) + across / half * .012; }
  out.clip = projectWorld(out.p);
  // Drawn as if a little nearer: the road is a mesh of its own and not exactly where the wheel felt it.
  out.clip.z *= 1.006 + .03 / max(out.clip.w, .5);
  out.at = vec2f(edge, m.along + select(0., m.long, second));
  // A track in the wet has no hard beginning.
  let begins = select(1., 0., kind == WET_TRACK && m.along == 0 && !second);
  out.strength = select(m.strength, m.strengthAfter, second) * begins * kept / widened * (1 - smoothstep(.7, 1, distance / fx.marks));
  out.kind = kind;
  out.across = normalize(across);
  return out;
}

// `water`: how much of the water under it a mark hides, see waterOf() in wet.wgsl.
struct Worn { @location(0) light: vec4f, @location(1) water: vec4f }
@fragment fn worn(in: Trail) -> Worn {
  let x = in.at.x;
  let dx = dpdx(in.p.xz);
  let dz = dpdy(in.p.xz);
  let far = smoothstep(18, 70, length(in.p - f.eye));
  let grain = mix(noise(in.p.xz * 34), .5, far);
  let patchy = noise(in.p.xz * vec2f(2.1, 2.3));
  let streaks = mix(noise(vec2f(x * 9, in.at.y * 1.3)), .5, far * .7);
  var s: Surface;
  s.p = in.p;
  s.v = normalize(f.eye - in.p);
  s.n = vec3f(0, 1, 0);
  s.face = s.n;
  s.dielectric = .04;
  s.rough = .85;
  var cover = 0.;
  switch (in.kind) {
    case RUBBER: {
      // A bundle of lines that frays at the sides, and only on the tips of the asphalt where the slide was light.
      let lines = mix(.55 * noise(vec2f(x * 5 + 2.7, in.at.y * .22)) + .45 * noise(vec2f(x * 16, in.at.y * .5)), .5, far * .7);
      let edge = 1 - smoothstep(.3, 1, abs(x) + .7 * (lines - .5));
      // The stones that the eye sees through this place. Those right below it would be a second picture beside the first, like cloth.
      s.p += (in.p - f.eye) * LIFT / max(f.eye.y - in.p.y, .1);
      let height = saturate(.5 + 1.2 * stones(&s, dx, dz, .5));
      s.p = in.p;
      s.base = vec3f(.0205, .0205, .0215);
      s.rough = mix(s.rough, .55, .7);
      cover = edge * (.35 + .65 * smoothstep(.2, .7, lines)) * smoothstep(.75 - in.strength, 1.35 - in.strength, .35 + .65 * height + .2 * in.strength) * .82 * smoothstep(.04, .8, in.strength);
      // Water on it mirrors as it does beside it.
      cover *= 1 - .5 * smoothstep(.2, .7, f.wet);
    }
    case SOIL_TRACK, FURROW: {
      let ragged = abs(x) + .38 * (noise(vec2f(in.at.y * 5, x * 3 + 7)) - .5) + .2 * (grain - .5);
      cover = (1 - smoothstep(.72, .95, ragged)) * in.strength;
      // A trough with a thrown-up lip on both sides.
      let slope = select(.55, .95, in.kind == FURROW) * (smoothstep(.35, .75, abs(x)) - 1.6 * smoothstep(.75, 1, abs(x))) * sign(x) * cover * (1 - .6 * far);
      s.n = normalize(vec3f(0, 1, 0) - in.across * slope + vec3f(grain - .5, 0, patchy - .5) * .5 * (1 - far));
      s.base = select(fx.soil, vec3f(.4, .31, .2), in.kind == FURROW) * (.55 + .5 * grain) * (1 - .35 * f.wet);
      cover *= select(.9, .8, in.kind == FURROW);
      s.rough = 1;
    }
    case DIRT: {
      let edge = 1 - smoothstep(.7, 1, abs(x) + .3 * (streaks - .5));
      cover = edge * in.strength * smoothstep(.42, .9, .25 + .4 * grain + .5 * patchy * in.strength) * .85;
      s.base = fx.soil * 1.15;
      s.rough = 1;
    }
    case SCAR: {
      // Paint and carbon rubbed off along the wall, and the bare concrete under it.
      // The side bounces on it: smears of uneven height that start and end, with single scratches running out of them.
      let height = x + .55 * (noise(vec2f(in.at.y * .35, 5)) - .5) + .2 * (noise(vec2f(in.at.y * 1.7, 11)) - .5);
      let touch = smoothstep(.28, .62, noise(vec2f(in.at.y * .55, 2)) * .65 + .35 * noise(vec2f(in.at.y * 2.6, 17)));
      let smear = (1 - smoothstep(.15, .75, abs(height + .15))) * touch * (.35 + .65 * noise(vec2f(height * 7, in.at.y * .9))) * (.55 + .45 * grain);
      let scratch = smoothstep(.74, .8, noise(vec2f(height * 23, in.at.y * .22 + 3))) * smoothstep(.35, .6, noise(vec2f(in.at.y * .8, floor(height * 9) * 7.3)));
      cover = (1 - smoothstep(.7, 1, abs(x))) * in.strength * min(1, 1.15 * smear + .6 * scratch);
      s.n = in.across;
      s.base = mix(vec3f(.03, .029, .028), vec3f(.36, .35, .33), smoothstep(.6, .7, noise(vec2f(height * 13, in.at.y * .6 + 9))) * (1 - .7 * smear));
      s.rough = .9;
    }
    default: {}
  }
  if (cover < .004) { discard; }
  // Rubber lies under the water.
  return Worn(vec4f(shade(s) * cover, cover), vec4f(0, 0, 0, select(cover, 0, in.kind == RUBBER)));
}
// A track in the wet: the damp road without its mirror. The stones are those that shine through. Behind a field of cars a dozen lie over one
// another, so it has the quick light of a matt surface on level ground.
@fragment fn pressed(in: Trail) -> Worn {
  let streaks = mix(noise(vec2f(in.at.x * 9, in.at.y * 1.3)), .5, smoothstep(18, 70, length(in.p - f.eye)) * .7);
  let cover = (1 - smoothstep(.4, 1, abs(in.at.x) + .3 * (streaks - .5))) * in.strength * .5;
  if (cover < .004) { discard; }
  const UP = vec3f(0, 1, 0);
  const ROUGH = .85;
  let v = normalize(f.eye - in.p);
  let share = mirrored(vec3f(.02), ROUGH, saturate(v.y));
  let base = drenched(vec3f(roadMap.tar)) * (1 - share);
  var light = ambient(UP);
  if (FLOODLIT && f.night > LAMPS_ON) { light += floodlitGround(in.p) * (f.night - LAMPS_ON) / (1 - LAMPS_ON); }
  let sun = skylight.sun.rgb * (.31831 * max(f.sun.y, 0));
  if (dot(sun, LUMA) > .02 * dot(light, LUMA)) { light += sun * visibility(in.p, UP); }
  return Worn(vec4f((base * light + sky(reflect(-v, UP) + UP * (.7 * ROUGH * ROUGH), ROUGH) * share) * cover, cover), vec4f(0, 0, 0, cover));
}