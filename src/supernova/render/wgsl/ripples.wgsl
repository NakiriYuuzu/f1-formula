// Rings of rain drops on standing water, as slopes. In heavy rain 300 a second begin on each square metre.
fn rings(xz: vec2f, footprint: f32) -> vec2f {
  var sum = vec2f(0);
  if (f.rain <= .02 || footprint > .018) { return sum; }
  let busy = min(1, 1.25 * pow(f.rain, 1.6));
  for (var i = 0; i < 2; i++) {
    let q = xz * (6.1 + 1.9 * f32(i)) + f32(i) * 5.3;
    let cell = floor(q);
    let clock = f.time * (2.9 + .8 * hash(cell + 3.1)) + hash(cell) * 7;
    let turn = floor(clock) % 4096;
    if (hash(cell * 1.3 + turn * .71) > busy) { continue; }
    let off = fract(q) - .3 - .4 * vec2f(hash(cell + turn * 1.7), hash(cell - turn * 2.3));
    let far = length(off);
    let age = fract(clock);
    // It runs outwards at 25 cm/s, up on the outside and down on the inside.
    let wave = (far - age * .3) * mix(26, 16, age);
    sum += off / max(far, .01) * wave * exp(-wave * wave) * (1 - age) * smoothstep(.5, .4, max(abs(fract(q.x) - .5), abs(fract(q.y) - .5)));
  }
  return sum * 2.2 * (1 - smoothstep(.007, .018, footprint));
}
