// What roofs and everything else that is no wall looks like, see solids.wgsl.
@fragment fn made(in: SolidPoint) -> @location(0) vec4f {
  let p = in.p;
  let dx = dpdx(p);
  let dy = dpdy(p);
  let footprint = max(length(dx), length(dy));
  let view = f.eye - p;
  let v = view / length(view);
  var n = normalize(in.n);
  if (dot(n, v) < 0) { n = -n; }
  var s: Surface;
  s.p = p;
  s.v = v;
  s.pixel = in.clip.xy;
  s.base = in.colour;
  s.rough = .85;
  s.dielectric = .04;
  // Down the slope, and across it.
  let steep = length(n.xz);
  let down = select(vec2f(1, 0), n.xz / max(steep, .0001), steep > .01);
  let at = vec2f(dot(p.xz, vec2f(-down.y, down.x)), dot(p.xz, down) * n.y - p.y * steep);
  let coarse = noise(p.xz * .31) * .6 + .4 * noise(p.xz * 1.1 + 7);
  var lean = vec2f(0); // across, down
  switch (in.kind) {
    case CLAY: {
      let size = vec2f(.21, .34);
      let row = floor(at.y / size.y);
      let q = vec2f(at.x / size.x, at.y / size.y);
      let seen = 1 - smoothstep(.22, .8, footprint / size.x);
      let rows = 1 - smoothstep(.3, .9, footprint / size.y);
      let one = hash(vec2f(floor(q.x), row));
      s.base *= mix(1, .72 + .5 * one, seen) * (.78 + .44 * coarse) * (1 - .4 * rows * smoothstep(.86, .98, fract(q.y)));
      s.base = mix(s.base, vec3f(.16, .15, .11), .35 * smoothstep(.62, .85, noise(p.xz * .7 + 31)));
      lean = vec2f(.75 * cos(q.x * 6.283) * seen, -.16 * rows);
    }
    case SLATE, SHINGLE: {
      let size = select(vec2f(.3, .14), vec2f(.26, .24), in.kind == SLATE);
      let row = floor(at.y / size.y);
      let q = vec2f(at.x / size.x + .5 * (row % 2), at.y / size.y);
      let seen = 1 - smoothstep(.25, .8, footprint / size.y);
      let one = hash(vec2f(floor(q.x), row));
      let joint = max(smoothstep(.93, .99, fract(q.y)), smoothstep(.95, .99, fract(q.x)));
      s.base *= mix(1, .74 + .5 * one, seen) * (.8 + .4 * coarse) * (1 - .5 * joint * seen);
      lean = vec2f((one - .5) * .1, -.1) * seen;
      s.rough = select(.95, .52 + .2 * one, in.kind == SLATE);
    }
    case SHEET, CLADDING: {
      let pitch = select(.24, .52, in.kind == SHEET);
      let u = at.x / pitch;
      let seen = 1 - smoothstep(.12, .45, length(vec2f(dot(dx.xz, vec2f(-down.y, down.x)), dot(dy.xz, vec2f(-down.y, down.x)))) / pitch);
      let seam = smoothstep(.42, .48, abs(fract(u) - .5));
      // Laid in lanes that have not all weathered alike.
      let lane = floor(vec2f(at.x / 1.04, at.y / 9.5));
      s.base *= (.76 + .34 * coarse) * (.86 + .2 * hash(lane)) * (1 - .22 * seam * seen);
      s.base = mix(s.base, vec3f(.13, .07, .035), .3 * smoothstep(.7, .95, noise(vec2f(at.x * .8, at.y * .12))));
      lean.x = select(.6 * sin(u * 6.283), 1.1 * seam * sign(fract(u) - .5), in.kind == SHEET) * seen;
      s.rough = .5;
      s.metal = .25;
    }
    case ROOFING: {
      // Membrane in lanes, patched, with dirt where water stands.
      let lane = abs(fract(p.x * .5) - .5);
      let seen = 1 - smoothstep(.03, .2, footprint);
      let stain = smoothstep(.45, .8, noise(p.xz * .19 + 3) * .7 + .3 * noise(p.xz * .9));
      s.base *= (.8 + .4 * coarse) * (1 - .3 * stain) * (1 - .16 * seen * smoothstep(.485, .495, lane));
      s.base *= 1 + .25 * (noise(p.xz * 23) - .5) * seen;
      s.rough = mix(.95, .3, f.wet * stain);
    }
    case CONCRETE, MASONRY, PLAIN: {
      let face = vec2f(at.x, p.y);
      s.base *= .82 + .2 * coarse + .16 * noise(vec2f(face.x * 1.3, face.y * .16 + 3));
      if (in.kind == MASONRY && steep > .7) { s.base *= courses(face, vec2f(.225, .075), .006, vec2f(footprint), 1).shade; }
    }
    case CANVAS: { s.base *= mix(1, select(.35, 1., fract(at.x * 1.6) > .5), 1 - smoothstep(.2, .6, footprint)); }
    case STEEL: { s.rough = .42; s.metal = .55; }
    case PANE: {
      let ray = reflect(-v, n);
      let share = .12 + .88 * pow(1 - saturate(dot(n, v)), 5);
      s.base *= .16;
      s.dielectric = 0;
      s.glow = mirroredTown(ray, 12, 1) * share;
      s.rough = .2;
    }
    case SEATS: {
      let seat = abs(fract(at.x / .52) - .5);
      s.base *= mix(1 - .75 * smoothstep(.4, .45, seat), .85, smoothstep(.12, .4, footprint)) * (.85 + .3 * hash(floor(at / vec2f(.52, .4))));
      s.rough = .5;
    }
    case LED: {
      // Screens all round: fields of colour that drift into each other, with nothing written on them.
      let drift = f.time * .04;
      let bend = vec2f(noise(n.xz * 1.9 + drift), noise(n.zy * 2.3 - drift));
      let wave = .5 + .5 * sin(n.y * 7 + 9 * bend.x + 5 * bend.y + f.time * .25);
      let veil = noise(n.xz * 3.1 + 2.2 * bend) * noise(n.yx * 2.7 - 1.7 * bend.yx + 5);
      let thread = pow(1 - abs(2 * fract(wave * 1.5 + bend.y) - 1), 9);
      let picture = mix(vec3f(.015, .03, .2), vec3f(.02, .42, .75), wave * wave) + vec3f(1.1, .08, .55) * smoothstep(.2, .55, veil) + vec3f(1.3, .75, .35) * thread * .7;
      s.base = vec3f(.02);
      s.rough = .4;
      s.glow = picture * mix(.35, 1.15, f.night);
    }
    case FLAME: {
      // Glass by day. After dark the whole tower burns, in one colour after the other.
      let u = atan2(n.x, n.z);
      let storey = 1 - mark(fract(p.y / 3.9) - .5, .36, footprint / 3.9, 1);
      let share = .2 + .8 * pow(1 - saturate(dot(n, v)), 5);
      let tongue = noise(vec2f(u * 3, p.y * .045 - f.time * .5)) * .65 + .35 * noise(vec2f(u * 9, p.y * .12 - f.time * .9));
      let fire = mix(vec3f(1.6, .16, .02), vec3f(1.7, .85, .12), smoothstep(.35, .75, tongue));
      s.glow = mirroredTown(reflect(-v, n), 40, 3) * vec3f(.75, .9, 1) * share * (1 - .5 * storey) * mix(1, .4, f.night) + fire * f.night * (.25 + 1.2 * tongue * tongue) * (1 - .3 * storey);
      s.base *= .2 + .3 * storey;
      s.dielectric = 0;
      s.rough = .2;
    }
    case NEON: { s.glow = in.colour * (.1 + 3.2 * f.night); }
    case LAMP: { s.glow = in.colour * f.night * 7 * smoothstep(-.2, .5, sin(f.time * 2.6 + p.x)); }
    default: {}
  }
  if (lean.x != 0 || lean.y != 0) {
    let across = vec3f(-down.y, 0, down.x);
    n = normalize(n + across * lean.x + vec3f(down.x * n.y, -steep, down.y * n.y) * lean.y);
  }
  let facing = dot(n, v);
  if (facing < 0) { n = normalize(n - v * facing); }
  s.n = n;
  s.base *= 1 - .35 * f.wet;
  s.rough = mix(s.rough, .35, f.wet * .6);
  // Seen from below, a roof is lit by asphalt and concrete rather than by the grass of the horizon.
  if (n.y < -.3) { s.base *= mix(vec3f(1.12, .92, 1.25), vec3f(1), f.night); }
  // Roofs of a town at night lie in its glow.
  s.glow += s.base * f.night * vec3f(.045, .034, .024);
  return vec4f(shade(s), 1);
}
