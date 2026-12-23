// Asphalt, gravel and concrete by the millimetre, for the road and for what tyres leave on it: the layers of `gritty`, see
// roadInputs.ts. Reads group 3. `dx`, `dz`: slopes of the place over the picture.

// The camera of a scan sees less of the depth between the stones than there is: read off close-ups of real tracks.
const DEEPER = 1.9;

struct Grain {
  lean: vec2f, // of the normal
  shade: f32, // brightness over the mean of the scan
  height: f32, // -1 to 1, most of it within .4
  blurred: f32, // variance of the slopes that this picture is too coarse to show
}
fn layer(tile: Scan, at: vec2f, dx: vec2f, dz: vec2f) -> vec4f { return textureSampleGrad(gritty, tileSampler, at, tile.layer, dx, dz); }

// A tile that does not repeat: the ground is cut into triangles of half a metre, and each corner shows another place of the
// scan. The nearest corner counts. Only in the hand's breadth where two of them meet both are read, and the higher stones win.
fn strewn(tile: Scan, xz: vec2f, dx: vec2f, dz: vec2f) -> Grain {
  let at = xz / tile.metres;
  let gx = dx / tile.metres;
  let gz = dz / tile.metres;
  // What the anisotropic filter leaves unresolved.
  let coarse = max(min(length(dx), length(dz)), max(length(dx), length(dz)) * .125);
  var t: vec4f;
  if (!FINE || coarse > .02) {
    t = layer(tile, at, gx, gz);
  } else {
    let q = vec2f(xz.x - .57735 * xz.y, 1.1547 * xz.y) * 1.7;
    let cell = floor(q);
    let in = q - cell;
    let upper = in.x + in.y > 1;
    var a = vec3f(cell + select(vec2f(0), vec2f(1), upper), abs(1 - in.x - in.y));
    var b = vec3f(cell + vec2f(1, 0), select(in.x, 1 - in.y, upper));
    let c = vec3f(cell + vec2f(0, 1), select(in.y, 1 - in.x, upper));
    if (b.z > a.z) { let other = a; a = b; b = other; }
    if (c.z > a.z) { b = a; a = c; } else if (c.z > b.z) { b = c; }
    t = layer(tile, at + vec2f(hash(a.xy), hash(a.xy + 17.3)), gx, gz);
    let lead = (a.z - b.z) / .11;
    if (lead < 1) {
      let other = layer(tile, at + vec2f(hash(b.xy), hash(b.xy + 17.3)), gx, gz);
      let share = smoothstep(0, 1, .5 + .5 * lead + (t.w - other.w) * 2.2 * (1 - lead));
      // A mean of two has less contrast than either: give it back.
      let mean = vec4f(.5, .5, .25, .5);
      t = mean + (mix(other, t, share) - mean) / sqrt(share * share + (1 - share) * (1 - share));
    }
  }
  let kept = 1 / (1 + coarse * coarse * 1.1e5);
  return Grain((t.xy * 2 - 1) * tile.lean * DEEPER, t.z * 4, t.w * 2 - 1, tile.varies * DEEPER * DEEPER * (1 - kept));
}
// Slopes too small to see make a highlight as wide as their own spread.
fn blurred(rough: f32, variance: f32) -> f32 { return min(.97, pow(pow(rough, 4) + 2 * variance, .25)); }

// Pale stones in dark bitumen. `filled`: how far bitumen, dust and rubber have closed the gaps between them.
fn paved(s: ptr<function, Surface>, grain: Grain, albedo: f32, filled: f32) {
  (*s).n = normalize((*s).n + vec3f(grain.lean.x, 0, grain.lean.y) * (1 - .75 * filled) * mix(.2, 1, smoothstep(-.35, .15, grain.height)));
  // What lies deep is dark by its neighbours' shadow. The tips are sand-coloured.
  let open = mix(mix(.55, .85, filled), 1.05, smoothstep(-.45, .04, grain.height));
  (*s).base = albedo * mix(1, grain.shade, 1 - .28 * filled) * open * mix(vec3f(.985, 1, 1.015), vec3f(1.035, 1, .955), saturate(grain.shade * .5));
  (*s).rough = blurred(.7, grain.blurred);
}
// Worn asphalt as the road beside it, for what lies on the road. Returns the height of the stones.
fn stones(s: ptr<function, Surface>, dx: vec2f, dz: vec2f, filled: f32) -> f32 {
  let grain = strewn(SCAN_WORN, (*s).p.xz, dx, dz);
  paved(s, grain, roadMap.tar, filled);
  return grain.height;
}

// What a film of water leaves of the light that matt ground sends back: most of it is thrown down again from below the
// surface, .475 of it, and lost there (Angstrom's film). The mirror of the film comes on top.
fn drenched(base: vec3f) -> vec3f { return base * .525 / (1 - .475 * base); }