// Makes the sprites of smoke, dust and spray once, at the start: small clouds, ray-marched, each lit from six sides. Lit in the
// race by weighting the six pictures, a flat sprite takes light like the cloud (six-way lighting, as film explosions are baked).
// Four clouds in the four channels of one volume: two that billow, two of fine drops, soft towards all sides and full of threads.
@compute @workgroup_size(4, 4, 4) fn fillClouds(@builtin(global_invocation_id) id: vec3u) {
  let p = (vec3f(id) + .5) / VOLUME * 2 - 1;
  let r = length(p);
  var density: vec4f;
  for (var i = 0; i < 4; i++) {
    let q = p * .5 + vec3f(.37, .11, .73) * f32(i + 1);
    let swell = billows(q, 2);
    let curl = billows(q * 1.7 + swell * .3, 3);
    if (i < 2) {
      let grain = .5 + .5 * gradients(q * 9, 64);
      let lump = (1 - r) * 1.55 + (swell - .62) * 1.5 + (curl - .5) * .7;
      density[i] = smoothstep(.2, .85, lump) * (.6 + .4 * grain);
    } else {
      // Where a field of noise passes through zero lies a sheet: folded by a wider one, they look like water torn by the wind.
      let folded = q + .16 * vec3f(gradients(q * 3 + 1.7, 64), gradients(q * 3 + 5.1, 64), gradients(q * 3 + 9.4, 64));
      let sheets = 1 - saturate(3.2 * abs(gradients(folded * 4, 64)));
      let threads = 1 - saturate(2.6 * abs(gradients(folded * 9 + 3.3, 64)));
      density[i] = pow(max(0., 1 - r * r), 1.7) * (.22 + .5 * curl + .7 * sheets * sheets + .45 * threads * threads);
    }
  }
  textureStore(written, id, density * smoothstep(1., .82, r));
}

// What tears the spray: noise that repeats, lumps of a sixth and a twelfth of its length. Its spread is a sixth of what the texture holds.
@compute @workgroup_size(4, 4, 4) fn fillTears(@builtin(global_invocation_id) id: vec3u) {
  let p = (vec3f(id) + .5) / VOLUME;
  textureStore(written, id, vec4f(.5 + TEAR_GAIN * (gradients(p * 6, 6) + .5 * gradients(p * 12, 12)), 0, 0, 1));
}
