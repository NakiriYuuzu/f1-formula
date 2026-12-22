// The light a falling drop or a flung one hands on to the eye. `toEye` is a unit vector.
fn throughDrop(p: vec3f, toEye: vec3f) -> vec3f {
  var lamps = 0.;
  if (f.night > LAMPS_ON) {
    for (var i = 0u; i < LIGHTS; i++) {
      let delta = f.lamps[i].xyz - p;
      let square = dot(delta, delta);
      lamps += f.lamps[i].w * 485 / (6 + square) * (.16 + .9 * pow(saturate(-dot(toEye, delta) * inverseSqrt(square)), 6));
    }
    lamps *= (f.night - LAMPS_ON) / (1 - LAMPS_ON);
  }
  return ambient(vec3f(0, 1, 0)) * .8 + skylight.sun.rgb * (.12 + 1.2 * pow(saturate(-dot(toEye, f.sun)), 12)) + vec3f(.98, .97, .92) * lamps;
}
