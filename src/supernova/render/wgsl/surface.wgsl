// The solid finishes of mesh.ts that no other file has: verges, barriers. Nothing here may discard.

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
  (*s).base *= mix(vec3f(1), tile.tint, near * .85) * mix(vec3f(1), broad.tint, .6 * far);
  let lean = tile.lean * near + broad.lean * .35 * far;
  (*s).n = normalize((*s).n + vec3f(lean.x, 0, lean.y));
  (*s).rough = .96;
  (*s).metal = 0;
  (*s).dielectric = .022;
  return tile;
}
// `place`: metres from the tarmac or its kerb, metres along the lap + 1. Without a lap its second part is below 1. `wear`: how much cars
// drive over it, and below 0 how near the barrier is. Returns the share of bare earth.
fn grass(s: ptr<function, Surface>, k: Slopes, footprint: f32, place: vec2f, wear: f32) -> f32 {
  let uv = (*s).p.xz;
  let lap = place.y >= 1;
  let tile = laid(s, k, footprint, TILE_TURF);
  let beside = select(20., place.x, lap);
  let way = (k.dz * k.du.x - k.dx * k.dv.x) * sign(k.du.x * k.dv.y - k.dv.x * k.du.y);
  (*s).base *= sward(beside, place.y - 1, uv, select(vec2f(0), way / max(length(way), 1e-9), lap), (*s).v, saturate(-wear), footprint);
  let worn = saturate(wornAt(beside, place.y - 1, uv, saturate(wear)) * (1 + (tile.height - .5) * 1.6 * nearTile(footprint)));
  let earth = vec3f(.135, .102, .067) * mix(1, dot(tile.tint, LUMA), .5);
  (*s).base = mix((*s).base, earth, worn * .9);
  return worn;
}
// Rain darkens the ground, as the land that goes on behind it. Water stands on bare earth: between blades of grass nobody sees it.
fn damp(s: ptr<function, Surface>, bare: f32) {
  if (f.wet <= 0) { return; }
  let at = (*s).p.xz;
  let pool = bare * smoothstep(.52, .75, noise(at / 3.1) * .7 + .3 * noise(at / 11)) * smoothstep(.985, .999, (*s).face.y);
  (*s).base = mix((*s).base, drenched((*s).base) * mix(vec3f(.95, 1.02, .9), vec3f(1), bare), f.wet);
  (*s).rough = mix((*s).rough, mix(mix(.8, .62, bare), .12, pool * .55), f.wet);
  (*s).dielectric = mix((*s).dielectric, mix(.03, .04, bare), f.wet);
}
fn solid(in: Fragment) -> vec4f {
  var s = surfaceOf(in);
  let k = slopes(in, s.n);
  let footprint = max(length(k.dx), length(k.dz));
  switch (in.kind) {
    case GRASS: { damp(&s, grass(&s, k, footprint, in.material.xy, in.material.w)); }
    case SAND: { _ = laid(&s, k, footprint, TILE_SAND); s.base *= .9 + .2 * noise(s.p.xz / 14); damp(&s, 1); }
    case TERRAIN: { _ = laid(&s, k, footprint, TILE_PAVED); s.base *= .9 + .2 * noise(s.p.xz / 14); }
    case BARRIER: { barrier(&s, k, placeOn(in, k)); }
    case GUARD_RAIL: { guardRail(&s, placeOn(in, k), in.color); }
    case BELT: { belt(&s, placeOn(in, k), in.color); }
    case HOARDING: { hoarding(&s, k, in.material.xy - vec2f(0, 1), in.color); }
    case TYRE_WALL: { tyreWall(&s, placeOn(in, k), in.color); }
    default: {}
  }
  // Added last: a branch right before the lighting makes the compiled shader much slower (scene pass 4.1 against 2.5 ms).
  let light = lit(s);
  return vec4f(light.rgb + emission(in), light.a);
}
@fragment fn opaque(in: Fragment) -> @location(0) vec4f { return solid(in); }