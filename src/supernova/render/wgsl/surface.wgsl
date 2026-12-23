// The solid finishes of mesh.ts that no other file has: verges, pits, barriers. Nothing here may discard.

// Screen-space slopes of the coordinates the textures use. Taken before any branch, where derivatives are defined.
struct Slopes { dx: vec2f, dz: vec2f, du: vec2f, dv: vec2f, wall: vec2f, wallDx: vec2f, wallDy: vec2f }
fn slopes(in: Fragment, n: vec3f) -> Slopes {
  let wall = vec2f(dot(in.p.xz, vec2f(n.z, -n.x)), in.p.y);
  return Slopes(dpdx(in.p.xz), dpdy(in.p.xz), dpdx(in.material.xy), dpdy(in.material.xy), wall, dpdx(wall), dpdy(wall));
}
fn surfaceOf(in: Fragment) -> Surface {
  let view = f.eye - in.p;
  let v = view / max(length(view), .0001);
  var n = normalize(in.normal + vec3f(0, 1e-7, 0));
  // Turn over what is seen from behind. A normal that only just leans away belongs to the rim of something round.
  let facing = dot(n, v);
  if (facing < -.3) { n = -n; } else if (facing < 0) { n = normalize(n - v * facing); }
  var s: Surface;
  s.p = in.p;
  s.v = v;
  s.n = n;
  s.face = n;
  s.base = in.color;
  s.rough = clamp(in.material.x, .09, .97);
  s.metal = in.material.y;
  s.dielectric = .04;
  return s;
}

fn concrete(s: ptr<function, Surface>, k: Slopes, contrast: f32) {
  let grain = textureSampleGrad(surfaceDetail, tileSampler, k.wall / 4.5, k.wallDx / 4.5, k.wallDy / 4.5).b;
  (*s).base *= clamp(1 + (grain - .51) * contrast, .43, 1.43);
}

// Loose or growing ground of one kind, coloured by the mesh, as wgsl/terrain.wgsl draws the land that goes on behind it.
fn laid(s: ptr<function, Surface>, k: Slopes, footprint: f32, layer: u32) -> Tile {
  let uv = (*s).p.xz;
  let near = nearTile(footprint);
  let tile = tileAt(layer, uv / TILE_SIZE, k.dx / TILE_SIZE, k.dz / TILE_SIZE);
  let broad = broadTile(layer, uv, k.dx, k.dz);
  let far = nearBroad(footprint);
  (*s).base *= (.9 + .2 * noise(uv / 14)) * mix(vec3f(1), tile.tint, near * .85) * mix(vec3f(1), broad.tint, .6 * far);
  let lean = tile.lean * near + broad.lean * .35 * far;
  (*s).n = normalize((*s).n + vec3f(lean.x, 0, lean.y));
  (*s).rough = .96;
  (*s).metal = 0;
  (*s).dielectric = .022;
  return tile;
}
// `place`: metres from the tarmac or its kerb, metres along the lap. Without a lap its second part is below 1.
fn grass(s: ptr<function, Surface>, k: Slopes, footprint: f32, place: vec2f) {
  let uv = (*s).p.xz;
  let lap = place.y >= 1;
  let tile = laid(s, k, footprint, TILE_TURF);
  let beside = select(20., place.x, lap);
  // Mowers go along the track, and earth shows where cars run wide.
  (*s).base *= 1 + .1 * sin(beside * 1.7) * (1 - smoothstep(.4, 2, footprint));
  let worn = saturate(wornAt(beside, place.y, uv) * (1 + (tile.height - .5) * nearTile(footprint)));
  let earth = vec3f(.135, .102, .067) * mix(1, dot(tile.tint, LUMA), .5);
  (*s).base = mix((*s).base, earth, worn * .85);
}
// Raked along the lap, scattered where it meets the grass and the tarmac.
fn gravel(s: ptr<function, Surface>, k: Slopes, footprint: f32, place: vec2f) {
  _ = laid(s, k, footprint, TILE_GRAVEL);
  let furrow = sin(place.x * 9 + 2 * noise(vec2f(place.y * .21, place.x * .3)));
  let seen = 1 - smoothstep(.06, .3, footprint);
  (*s).base *= 1 + .08 * furrow * seen;
}
// Rain darkens the ground, and it shines where it lies level: as the land that goes on behind it.
fn damp(s: ptr<function, Surface>) {
  if (f.wet <= 0) { return; }
  let at = (*s).p.xz;
  let pool = smoothstep(.52, .75, noise(at / 3.1) * .7 + .3 * noise(at / 11)) * smoothstep(.985, .999, (*s).face.y);
  (*s).base *= 1 - .45 * f.wet * (.55 + .45 * pool);
  (*s).rough = mix((*s).rough, mix(.62, .12, pool * .55), f.wet);
  (*s).dielectric = mix((*s).dielectric, .04, f.wet);
}
fn solid(in: Fragment) -> vec4f {
  var s = surfaceOf(in);
  let k = slopes(in, s.n);
  let footprint = max(length(k.dx), length(k.dz));
  switch (in.kind) {
    case GRASS: { grass(&s, k, footprint, in.material.xy); damp(&s); }
    case GRAVEL: { gravel(&s, k, footprint, in.material.xy); damp(&s); }
    case SAND: { _ = laid(&s, k, footprint, TILE_SAND); damp(&s); }
    case TERRAIN: { _ = laid(&s, k, footprint, TILE_PAVED); }
    case BARRIER: { barrier(&s, k, placeOn(in, k)); }
    case GUARD_RAIL: { guardRail(&s, placeOn(in, k)); }
    case TYRE_WALL: { tyreWall(&s, placeOn(in, k), in.color); }
    default: {}
  }
  // Added last: a branch right before the lighting makes the compiled shader much slower (scene pass 4.1 against 2.5 ms).
  let light = lit(s);
  let glow = emission(in);
  let seen = dot(light.rgb, LUMA);
  return vec4f(light.rgb + glow, light.a * seen / max(seen + dot(glow, LUMA), .0001));
}
@fragment fn opaque(in: Fragment) -> @location(0) vec4f { return solid(in); }
