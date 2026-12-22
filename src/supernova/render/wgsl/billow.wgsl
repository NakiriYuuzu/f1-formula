// Makes the sprites of smoke, dust and spray once, at the start: small clouds, ray-marched, each lit from six sides. Lit in the
// race by weighting the six pictures, a flat sprite takes light like the cloud (six-way lighting, as film explosions are baked).
// Four clouds in the four channels of one volume: two that billow, two of fine drops torn into shreds.
@compute @workgroup_size(4, 4, 4) fn fillClouds(@builtin(global_invocation_id) id: vec3u) {
  let p = (vec3f(id) + .5) / VOLUME * 2 - 1;
  let r = length(p);
  var density: vec4f;
  for (var i = 0; i < 4; i++) {
    let q = p * .5 + vec3f(.37, .11, .73) * f32(i + 1);
    let swell = billows(q, 2);
    let curl = billows(q * 1.7 + swell * .3, 3);
    let grain = .5 + .5 * gradients(q * 9, 64);
    if (i < 2) {
      let lump = (1 - r) * 1.55 + (swell - .62) * 1.5 + (curl - .5) * .7;
      density[i] = smoothstep(.2, .85, lump) * (.6 + .4 * grain);
    } else {
      let shred = (1 - r) * 1.2 + (swell - .6) * 1.15 + (curl - .5) * 1.1 + (grain - .5) * .9;
      density[i] = smoothstep(.1, 1.25, shred) * (.45 + .55 * grain);
    }
  }
  textureStore(written, id, density * smoothstep(1., .82, r));
}
