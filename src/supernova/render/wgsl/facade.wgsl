// What a wall looks like up close, see walls.wgsl.
// The share of a pixel inside |x| < half, for a mark that repeats every `period`.
fn mark(x: f32, half: f32, px: f32, period: f32) -> f32 {
  return mix(saturate((half - abs(x)) / max(px, .0001) + .5), 2 * half / period, smoothstep(.4, 1.1, px / period));
}
// What stands opposite, as far as a window shows it: the sky above roofs that nobody looks at twice.
fn mirroredTown(ray: vec3f, high: f32, seed: f32) -> vec3f {
  let open = sky(ray, .06);
  let around = atan2(ray.x, ray.z) * 9 + seed;
  let roofs = (.05 + .5 * noise(vec2f(around, 1)) * noise(vec2f(around * .31, 7))) * exp(-max(high, 0) / 34) - .02;
  let town = (ambient(vec3f(-ray.x, .3, -ray.z)) + skylight.sun.rgb * .1) * (.16 + .2 * noise(vec2f(around * 3.1, ray.y * 24)));
  return mix(open, town, smoothstep(.012, -.012, ray.y - roofs));
}
// A room behind the pane, by where the look through it ends. `start`: metres from the middle of the bay and above the floor.
fn room(start: vec2f, into: vec3f, bay: vec2f, h: f32) -> vec3f {
  let depth = 3.6 + 2 * h;
  // The look keeps its side when it runs along a wall: what it is divided by has the sign that chose the wall.
  let side = select(vec2f(-1), vec2f(1), into.xy > vec2f(0));
  let wall = vec3f(.5 * side.x * bay.x - start.x, select(0., bay.y - .3, side.y > 0) - start.y, -depth) / vec3f(side * max(abs(into.xy), vec2f(.0001)), into.z);
  let t = min(wall.x, min(wall.y, wall.z));
  let end = vec3f(start, 0) + into * t;
  let far = -end.z / depth;
  var tone = mix(vec3f(.62, .58, .52), vec3f(.5, .55, .6), step(.6, h)) * (.75 + .25 * h);
  if (t == wall.y) { tone = select(vec3f(.28, .2, .14), vec3f(.85, .84, .8), into.y > 0); }
  // Furniture as something dark along the back wall, and a picture on it.
  if (t == wall.z) { tone *= mix(.45, 1, smoothstep(.75, .85, end.y + .5 * step(fract(end.x * .7 + h), .4))); }
  return tone * (1 - .55 * far);
}

struct Brickwork { shade: f32, lean: vec2f }
fn courses(at: vec2f, size: vec2f, joint: f32, px: vec2f, seed: f32) -> Brickwork {
  let row = floor(at.y / size.y);
  let q = vec2f(at.x / size.x + .5 * (row % 2), at.y / size.y);
  let cell = floor(q);
  let edge = (abs(fract(q) - .5) - .5) * size; // below 0 inside, 0 on the joint
  let seen = 1 - smoothstep(.25, .8, max(px.x / size.x, px.y / size.y));
  let mortar = saturate((max(edge.x, edge.y) + joint) / max(max(px.x, px.y), .002));
  return Brickwork(mix(1, (.8 + .4 * hash(cell + seed)) * mix(1, 1.18, mortar), seen), vec2f(0));
}

@fragment fn facade(in: WallPoint) -> @location(0) vec4f {
  let kind = in.look.x >> 27;
  let style = STYLES[kind];
  let seed = f32((in.look.x >> 16) & 2047);
  let state = in.look.y >> 24;
  let street = f32((in.look.y >> 16) & 255) / 255;
  let blank = (state & BLANK) > 0;
  let long = in.plan.z;
  let high = in.plan.w;
  let at = in.at;
  let px = max(vec2f(length(vec2f(dpdx(at.x), dpdy(at.x))), length(vec2f(dpdx(at.y), dpdy(at.y)))), vec2f(.0005));
  let footprint = max(px.x, px.y);
  let n = vec3f(in.plan.x, 0, in.plan.y);
  let along = vec3f(n.z, 0, -n.x);
  let view = f.eye - in.p;
  let away = length(view);
  let v = view / away;
  let look = vec3f(dot(v, along), v.y, max(dot(v, n), .08));
  let h0 = hash(vec2f(seed, 3.7));
  let h1 = hash(vec2f(seed, 11.3));
  let night = f.night;

  // The wall itself.
  var base = wallColour(in.look.x);
  let paintwork = base;
  var rough = .86;
  var metal = 0.;
  var lean = vec2f(0);
  let near = 1 - smoothstep(.02, .12, footprint);
  let weather = noise(vec2f(at.x * .55 + seed, at.y * .07)) * .6 + .4 * noise(at * vec2f(.21, .17) + seed);
  base *= .84 + .3 * weather;
  if (footprint < .12) { base *= 1 + (.12 * noise(at * 6.3 + seed) + .1 * noise(at * 31) - .11) * near; }
  let storeys = max(1, round(high / style.storey));
  let bays = max(1, round(long / style.bay));
  let size = vec2f(long / bays, high / storeys);
  let cell = floor(at / size);
  let q = at - (cell + vec2f(.5, 0)) * size;
  let floorLine = q.y;
  let top = high - at.y;
  let h = hash(cell + seed * .37);
  let far = smoothstep(.35, 1.1, max(px.x / size.x, px.y / size.y));
  var ground = 1.;
  switch (kind) {
    case BRICK: {
      let b = courses(at, vec2f(.225, .075), .006, px, seed);
      base *= b.shade;
    }
    case RUBBLE: {
      let warp = at + .12 * (vec2f(noise(at * 2.3), noise(at * 2.3 + 9)) - .5);
      let b = courses(warp, vec2f(.46, .2), .02, px, seed);
      base *= b.shade;
      rough = .93;
    }
    case STONE: {
      let b = courses(at, vec2f(.95, .42), .006, px, seed);
      base *= mix(1, b.shade, .35);
      // The ground floor is laid in deep courses, every storey ends in a moulding.
      if (at.y < size.y && storeys > 2) { base *= 1 - .34 * mark(fract(at.y / .6) - .5 + .47, .035, px.y / .6, 1); }
      let course = mark(q.y - .12, .12, px.y, size.y);
      base *= 1 + .12 * course - .3 * mark(q.y + .06 - size.y * step(size.y * .5, q.y), .07, px.y, size.y);
    }
    case TIMBER: {
      let board = fract(at.y / .19);
      let seen = 1 - smoothstep(.3, .9, px.y / .19);
      base *= 1 - .38 * seen * smoothstep(.86, .97, board);
      lean.y = -.12 * seen;
    }
    case SHED: {
      // Ribs 200 mm apart. They are gone long before a pixel is as wide as one, or they come back as stripes a metre wide.
      let rib = at.x * 5;
      let seen = 1 - smoothstep(.1, .3, px.x * 5);
      lean.x = .24 * seen * clamp(sin(rib * 6.283) * 1.6, -1, 1);
      base *= 1 - .06 * seen * step(.5, fract(rib + .25));
      // Sheets a man can carry, screwed on over each other, and not all of them have aged alike.
      let sheet = vec2f(at.x, at.y - .7) / vec2f(6, 3.4);
      base *= (.95 + .1 * hash(floor(sheet) + seed)) * (1 - .16 * mark(fract(sheet.x + .5) - .5, .004, px.x / 6, 1) - .2 * mark(fract(sheet.y + .5) - .5, .006, px.y / 3.4, 1));
      rough = .55;
      metal = .08;
      if (h1 < .5) { base = mix(base, mix(vec3f(.05, .09, .16), hue(h0) * .3 + .05, .35), mark(top - .75, .28, px.y, high + 50)); }
      // Gutter with its pipes, and a plinth of concrete.
      let pipe = mark(fract(at.x / 12 + h0) * 12 - 6, .055, px.x, 12);
      base *= (1 - .45 * mark(top - .1, .09, px.y, 99)) * (1 - .3 * mark(top - .24, .06, px.y, 99)) * (1 - .35 * pipe);
      base = mix(base, vec3f(.3, .29, .27) * (.8 + .4 * weather), mark(at.y - .2, .5, px.y, 99));
    }
    case SLAB, RIBBON: {
      base *= 1 - .22 * mark(q.y - .02, .02, px.y, size.y) - .16 * mark(size.x * .5 - abs(q.x), .012, px.x, size.x);
    }
    default: {}
  }
  // Rain runs down from the top, dirt splashes up from the street.
  base *= mix(.72, 1, smoothstep(-.3, 1.1, at.y + .6 * weather)) * (1 - .22 * smoothstep(1.8, 0, top) * noise(vec2f(at.x * 1.7, seed)));
  if ((state & CROWNED) > 0) {
    let cornice = saturate((.75 - top) / px.y + .5);
    base = mix(base, paintwork * 1.12, cornice) * (1 - .45 * saturate((1.15 - top) / px.y + .5) * (1 - cornice) * smoothstep(1.15, .75, top));
    lean.y += .5 * mark(top - .15, .1, px.y, 99) - .5 * mark(top - .62, .1, px.y, 99);
  }

  var glow = vec3f(0);
  var pane = 0.;
  var glass = vec3f(.028, .034, .038);
  var paneRough = .1;
  var f0 = .1;
  var tilt = vec2f(0);
  let sunken = 1 - smoothstep(.05, .28, footprint); // depth is worth drawing
  // From afar whole groups of rooms are lit or dark, or a town at night would turn an even grey.
  let dense = max(0, log2(max(px.x / size.x, px.y / size.y) * 2));
  let level = min(ceil(dense), 2);
  let group = floor(cell / exp2(level)) + 7.3 * level;
  var lit0 = hash(group + seed);
  var bright = hash(group * 1.7 + seed + 5);
  var lampHue = hash(cell * 2.7 + seed);
  // Offices are lit by the floor, in long runs of panes, and few rooms on their own.
  if (kind == GLASS || kind == RIBBON) {
    let run = vec2f(floor(cell.x / 13 + 7 * hash(vec2f(group.y, seed))), group.y);
    lit0 = select(hash(run + seed + 1.9), lit0, bright > .82);
    bright = .3 + .45 * hash(run * 1.7 + seed) + .12 * bright;
    lampHue = hash(run * 2.3 + seed);
  }

  if (!blank && at.y > 0 && style.size.x > 0) {
    let shop = (state & SHOPS) > 0 && cell.y == 0;
    var half = min(style.size.x, size.x - .5) * .5;
    var low = style.sill;
    var tall = min(style.sill + style.size.y, size.y - .3);
    var reveal = style.reveal;
    let door = (state & DOOR) > 0 && cell.y == 0 && cell.x == floor(bays * .5);
    var kept = 1.; // bays without a window
    if (kind == PLASTER || kind == BRICK || kind == RUBBLE || kind == TIMBER || kind == ARABIC) { kept = step(.1, hash(cell * 1.31 + seed)); }
    if (kind == HOTEL && h1 > .35) { half = size.x * .5 - .1; low = .28; tall = size.y - .1; }
    if (kind == GARAGE) { half = size.x * .5 - .3; }
    if (kind == GLASS) { half = size.x * .5 - .035; low = .02; tall = size.y; }
    if (door) { half = .56; low = 0.; tall = min(2.25, size.y - .3); kept = 1.; reveal = .22; }
    if (shop) { half = size.x * .5 - .22; low = .42; tall = size.y - .95; kept = 1.; reveal = .3; }
    let middle = vec2f(0, (low + tall) * .5);
    let hold = vec2f(half, (tall - low) * .5);
    let period = size;
    let opening = mark(q.x, hold.x, px.x, period.x) * mark(q.y - middle.y, hold.y, px.y, period.y) * kept;
    // Look past the edge of the opening at the pane behind it.
    let shift = look.xy / look.z * reveal * sunken;
    let g = q - shift;
    pane = opening * mix(1, saturate((hold.x - abs(g.x)) / px.x + .5) * saturate((hold.y - abs(g.y - middle.y)) / px.y + .5), sunken);
    var edge = opening - pane;
    if (kind == ARABIC && !shop && !door) {
      let arch = length(vec2f(q.x / hold.x, max(0, q.y - (tall - hold.x)) / hold.x));
      let cut = mix(saturate((1 - arch) * hold.x / footprint + .5), .93, far);
      pane *= cut;
      edge *= cut;
    }

    let lights = lampColour(style.warm, lampHue);
    let lit = mix(style.lit * .7, step(lit0, style.lit), clamp(1.1 - .3 * dense, .12, 1)) * (.25 + 2.1 * bright * bright);
    if (kind == GLASS) {
      // Floors hide behind darker panes. No pane lies quite flat, and every one mirrors its own piece of sky.
      let spandrel = 1 - mark(q.y - (style.sill + .5 * style.size.y), .5 * style.size.y, px.y, size.y);
      let coat = pow(paintwork, vec3f(.8));
      glass = mix(coat * .05, coat * .2, spandrel);
      f0 = .2 + .14 * h0;
      tilt = (vec2f(hash(cell + 3.1), hash(cell + 8.3)) - .5) * .018 * (1 - far);
      let fins = 1 - mark(q.x, half, px.x, size.x);
      base = mix(coat * .35, vec3f(.5), .35 * h1);
      rough = .35;
      metal = .5;
      glow += lights * lit * night * .5 * (1 - spandrel) * pane;
      pane *= 1 - .9 * fins * step(.4, h1);
      if (h1 > .72) { base = mix(base, vec3f(.55, .54, .5), .7); }
    } else {
      var bars = 0.;
      var blinds = 0.;
      var cloth = vec3f(.6, .57, .5);
      if (shop) {
        let unit = floor(cell.x / 2 + .5);
        let trade = hash(vec2f(unit + seed, 5));
        bars = 1 - mark(abs(g.x) - hold.x * .5, hold.x * .5 - .04, px.x, period.x * .5);
        let board = mark(q.y - (size.y - .56), .3, px.y, high) * mark(q.x, size.x * .5 - .1, px.x, size.x);
        let sign = select(mix(hue(trade), vec3f(dot(hue(trade), vec3f(.3, .5, .2))), .35) * .4 + .03, vec3f(.5, .48, .45) * step(.2, fract(trade * 17)) + .03, fract(trade * 7) > .45);
        base = mix(base, sign * .7, board);
        glow += sign * board * night * (.5 + 1.4 * fract(trade * 13)) + lights * pane * night * (.8 + .8 * trade);
      } else if (door) {
        bars = 1.;
        base = mix(base, mix(vec3f(.05, .035, .025), hue(h1) * .08 + .02, step(.5, h0)) * (.8 + .4 * step(.5, fract(q.y * 1.4))), pane);
        glow += base * mark(q.y - 2.5, .1, px.y, high) * night * 2;
        pane *= .12;
      } else if (kind == GARAGE) {
        glass = vec3f(.03, .03, .032);
        f0 = 0.;
        // Strip lights under the decks, and roofs of cars over the parapet.
        glow += vec3f(.9, .97, 1) * pane * (.05 + night * (.16 + .9 * mark(g.y - tall + .12, .05, px.y, period.y)));
        let cars = smoothstep(.55, .3, length(vec2f((fract(q.x / 2.8) - .5) * 1.6, (q.y - low) * 1.1))) * step(.3, hash(vec2f(floor(q.x / 2.8) + 9 * cell.x, cell.y + seed)));
        glass = mix(glass, hue(hash(vec2f(floor(q.x / 2.8), cell.y))) * .05 + .05, cars * (1 - far));
      } else {
        // Frames: around the pane, down its middle, across where it is tall.
        let w = .045;
        let split = select(abs(g.x), abs(abs(g.x) - hold.x * .5), hold.x > .95);
        bars = 1 - saturate((min(min(hold.x - abs(g.x), split), hold.y - abs(g.y - middle.y)) - w) / px.x + .5);
        if (kind == STONE || hold.y > 1.05) { bars = max(bars, saturate((w - abs(g.y - (tall - .55))) / px.y + .5)); }
        bars *= 1 - smoothstep(.04, .14, footprint);
        let drawn = hash(cell * 3.3 + seed);
        blinds = mix(select(step(hold.x * (1.25 - drawn), abs(g.x)), step(tall - hold.y * 2 * (drawn - .5), g.y), drawn > .55) * step(drawn, .93), .4, smoothstep(.3, .8, footprint));
        cloth *= .8 + .4 * hash(cell + 77);
      }
      if (footprint < .16 && kind != GARAGE && !door) {
        let inside = room(g, -look, size, h);
        let day = inside * .1;
        glass = mix(mix(glass, day, near), cloth * .55, blinds * .85);
        glow += (mix(inside, cloth, blinds * .8) * lights * lit * select(1.3, .8, shop)) * night * pane;
      } else if (!shop && !door && kind != GARAGE) {
        glass = mix(glass, cloth * .3, blinds * .7);
        glow += lights * lit * night * .55 * pane;
      }
      if (kind == HOTEL && h1 > .35) { f0 = .2; glass = mix(glass, paintwork * .12, .75); tilt = (vec2f(hash(cell + 3.1), hash(cell + 8.3)) - .5) * .012 * (1 - far); }
      if (!door && kind != GARAGE) {
        let frame = select(vec3f(.62, .61, .58), vec3f(.06, .055, .05), h1 > .62 || kind == RIBBON || kind == HOTEL);
        glass = mix(glass, frame, bars);
        paneRough = mix(paneRough, .6, bars);
        f0 *= 1 - bars;
        glow *= 1 - .92 * bars * pane;
      }
    }
    // The sides of the opening: the sill catches light, the lintel none.
    if (edge > 0 && kind != GLASS) {
      let below = step(g.y, middle.y - hold.y);
      let above = step(middle.y + hold.y, g.y);
      base = mix(base, base * mix(mix(.62, 1.15, below), .34, above), edge / max(opening, .01));
    }
    // Sills, surrounds, shutters.
    if (kind == PLASTER || kind == STONE || kind == BRICK || kind == RUBBLE) {
      let sill = mark(q.x, hold.x + .1, px.x, period.x) * mark(q.y - low + .06, .06, px.y, period.y) * kept;
      let under = mark(q.x, hold.x + .1, px.x, period.x) * mark(q.y - low + .2, .08, px.y, period.y) * kept;
      base = mix(base * (1 - .3 * under * (1 - far)), mix(vec3f(.55, .53, .49), paintwork, .4), sill * .8 * f32(!shop && !door));
      if (kind == STONE && !shop) {
        let frame = mark(q.x, hold.x + .2, px.x, period.x) * mark(q.y - middle.y - .06, hold.y + .24, px.y, period.y) * (1 - opening) * kept;
        base = mix(base, paintwork * 1.12, frame * .8);
        let hood = mark(q.x, hold.x + .3, px.x, period.x) * mark(q.y - tall - .3, .07, px.y, period.y) * kept;
        base *= 1 + .16 * hood - .35 * mark(q.x, hold.x + .28, px.x, period.x) * mark(q.y - tall - .18, .05, px.y, period.y) * (1 - hood) * kept;
      }
      if (kind == BRICK && !shop) { base = mix(base, vec3f(.5, .47, .42), .7 * mark(q.x, hold.x + .14, px.x, period.x) * mark(q.y - tall - .11, .11, px.y, period.y) * kept * step(.45, h0)); }
      if ((kind == PLASTER || (kind == RUBBLE && h0 < .5)) && h0 < .66 && !shop && !door && size.x > 2 * hold.x * 2) {
        let leaf = hold.x * .5;
        var x = abs(q.x) - hold.x - leaf - .03;
        let shut = hash(cell * 5.1 + seed) < .16;
        if (shut) { x = abs(abs(q.x) - leaf); }
        let board = mark(x, leaf - .015, px.x, period.x * .5) * mark(q.y - middle.y, hold.y, px.y, period.y) * kept;
        var tone = vec3f(.045, .11, .075);
        if (h1 > .3) { tone = vec3f(.14, .19, .23); }
        if (h1 > .5) { tone = vec3f(.55, .56, .54); }
        if (h1 > .72) { tone = vec3f(.13, .07, .04); }
        if (h1 > .88) { tone = vec3f(.07, .13, .22); }
        let slats = 1 - .45 * (1 - smoothstep(.2, .7, px.y / .07)) * step(.55, fract(q.y / .07));
        base = mix(base, tone * slats, board);
        pane *= 1 - board;
        glow *= 1 - board;
      }
    }
    // Deep balconies in every bay, where the mesh has none.
    if (kind == SLAB && h0 < .8 && (state & TERRACED) == 0 && cell.y > 0 && storeys > 2) {
      let alternate = select(1., step(.5, fract(cell.x * .5)), h1 > .5);
      let width = mark(q.x, size.x * .5 - .15, px.x, size.x) * mix(alternate, .5, far * step(.5, h1));
      let rail = width * mark(q.y - .5, .5, px.y, size.y);
      let shade = width * mark(q.y - size.y * .5 - .5, size.y * .5 - .5, px.y, size.y);
      base = mix(base * (1 - .5 * shade), mix(paintwork * 1.1, vec3f(.1, .13, .14), step(.55, h1)), rail);
      base *= 1 + .1 * mark(q.y - .06, .06, px.y, size.y) * width;
      pane *= 1 - rail;
      glow *= 1 - rail;
    }
    if (kind == ARABIC && hash(cell * 7.7 + seed) < .22 && !shop) {
      let lattice = step(.42, max(abs(fract(q.x * 7) - .5), abs(fract(q.y * 7) - .5)));
      base = mix(base, vec3f(.13, .07, .035), pane);
      glow *= mix(1, .5 * (1 - mix(lattice, .4, smoothstep(.02, .07, footprint))), .8);
      pane *= .25;
    }
  }
  if (kind == SHED && !blank && at.y > 0) {
    // Gates, and a band of windows under the roof.
    let gate = floor(at.x / 7.5);
    let there = step(hash(vec2f(gate, seed)), .3) * step(9, long);
    let inGate = fract(at.x / 7.5) * 7.5 - 3.75;
    let g = mark(inGate, 1.8, px.x, 7.5) * mark(at.y - 2, 2, px.y, 99) * there * step(5, high);
    let frame = mark(inGate, 1.95, px.x, 7.5) * mark(at.y - 2.08, 2.08, px.y, 99) * there * step(5, high);
    base = mix(base, base * .45, frame);
    base = mix(base, mix(vec3f(.42, .43, .43), hue(h0) * .25 + .06, step(.6, h1)) * (1 - .3 * mark(fract(at.y / .5) - .5, .05, px.y / .5, 1)), g);
    // Beside it, or alone, a door for people, with a step and a lamp over it: by that one sees how large the hall is.
    let door = step(hash(vec2f(gate, seed + 3.1)), .45) * step(6, long) * step(2.6, high);
    let inDoor = inGate - 2.75;
    base = mix(base, vec3f(.55, .55, .53), mark(inDoor, .56, px.x, 7.5) * mark(at.y - 1.12, 1.08, px.y, 99) * door);
    base = mix(base, mix(vec3f(.1, .13, .16), vec3f(.3, .31, .31), step(.5, h0)), mark(inDoor, .47, px.x, 7.5) * mark(at.y - 1.08, 1.02, px.y, 99) * door);
    glow += vec3f(1, .9, .7) * mark(inDoor, .16, px.x, 7.5) * mark(at.y - 2.38, .07, px.y, 99) * door * night * 2.5;
    lean *= 1 - max(frame, door * mark(inDoor, .56, px.x, 7.5) * mark(at.y - 1.12, 1.08, px.y, 99));
    // Offices behind the wall have windows at the height of a desk, a hall has them under its roof.
    let office = step(.62, hash(vec2f(floor(at.x / 15), seed + 7.7))) * (1 - max(frame, there * mark(inGate, 2.1, px.x, 7.5))) * (1 - door * mark(inDoor, .7, px.x, 7.5)) * step(3, high);
    let inWindow = fract(at.x / 2.5) * 2.5 - 1.25;
    let window = mark(inWindow, .72, px.x, 2.5) * mark(at.y - 1.65, .6, px.y, 99) * office;
    base = mix(base, vec3f(.62, .63, .62), mark(inWindow, .8, px.x, 2.5) * mark(at.y - 1.65, .68, px.y, 99) * office);
    pane = max(window * (1 - .8 * mark(inWindow, .03, px.x, 2.5)), mark(top - 1.7, .55, px.y, 99) * step(h0, .4) * step(5, high) * (1 - .3 * mark(fract(at.x / 2) * 2 - 1, .05, px.x, 2)));
    glow += vec3f(.9, .96, 1) * pane * night * .22 * step(hash(vec2f(floor(at.x / 12), seed)), .4);
  }

  // Resorts light their fronts: washes of colour, bright edges, screens without a word on them.
  if ((state & PODIUM) > 0 && !blank && high > 6) {
    let tone = mix(hue(h0 * 3.1), vec3f(1, .72, .4), .45);
    glow += base * tone * night * (1.3 * exp(-at.y / 3.4) + .6 * exp(-top / 2.2));
    glow += mix(tone, vec3f(1, .85, .6), .5) * mark(top - .3, .09, px.y, 99) * (.08 + 2.2 * night);
    let place = fract(at.x / 46 + h1) * 46 - 23;
    if (long > 30) {
      let screen = mark(place, 7.5, px.x, 46) * mark(at.y - high * .62, high * .26, px.y, 99);
      let wave = vec2f(place * .13, at.y * .17) + vec2f(f.time * .06, seed);
      let picture = hue(noise(wave) * .9 + h0 + f.time * .013) * (.25 + 1.3 * noise(wave * 2.3 + f.time * .11) * noise(wave.yx * 1.1));
      base = mix(base, vec3f(.02), screen);
      pane *= 1 - screen;
      glow = mix(glow, picture * mix(.9, 1.7, night), screen);
    }
  }
  if (kind == HOTEL && high > 38) {
    // A lit crown, and lines of light up the corners.
    let tone = mix(vec3f(1, .74, .42), hue(h0 * 5.3), step(.55, h1) * .8);
    glow += tone * night * (1.6 * mark(top - 1.2, .45, px.y, 99) + .5 * exp(-top / 6) * step(.4, h1) * (1 - pane));
    if (h0 < .5) { glow += tone * night * 1.5 * mark(min(at.x, long - at.x) - .3, .16, px.x, 99); }
  }

  // Street lamps shine on the lower floors, and the town on everything a little.
  glow += base * (1 - pane) * night * (vec3f(1, .74, .45) * street * .85 * exp(-max(at.y - 3, 0) / 6.5) + vec3f(.03, .024, .018));

  var s: Surface;
  s.p = in.p;
  s.v = v;
  s.face = n;
  s.n = normalize(n + along * (lean.x * (1 - pane)) + vec3f(0, lean.y * (1 - pane), 0));
  let facing = dot(s.n, v);
  if (facing < 0) { s.n = normalize(s.n - v * facing); }
  s.base = mix(base * (1 - .25 * f.wet), glass, pane);
  s.rough = mix(rough, paneRough, pane);
  s.metal = metal * (1 - pane);
  s.dielectric = .04 * (1 - pane);
  s.glow = glow;
  if (pane > .01) {
    let m = normalize(n + along * tilt.x + vec3f(0, tilt.y, 0));
    let ray = reflect(-v, m);
    let share = f0 + (1 - f0) * pow(1 - saturate(dot(m, v)), 5) * step(.001, f0);
    let coat = select(vec3f(1), mix(vec3f(1), pow(paintwork, vec3f(.4)), .45), kind == GLASS || kind == HOTEL);
    s.glow += mirroredTown(ray, at.y, seed) * coat * share * pane;
    let glint = pow(saturate(dot(ray, f.sun)), 1400);
    if (glint > .002) { s.glow += skylight.sun.rgb * glint * 14 * share * pane * visibility(in.p, n); }
  }
  return lit(s);
}
