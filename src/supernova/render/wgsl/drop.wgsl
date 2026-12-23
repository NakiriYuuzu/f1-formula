// The light a drop of water hands on to the eye, the mean over its disc. `toEye` is a unit vector.
// It is a strong lens: it shows what lies behind it within 80 degrees, upside down (Garg and Nayar, 2004).
// From a lamp it hands on most in the direction the light came: 1.3 per steradian straight on, half of that at 20 degrees, next to
// nothing to the sides, by tracing rays through a sphere of water. A white wall in the same light sends back .32 to all sides.
fn onwards(cosine: f32) -> f32 { return .004 + 1.3 * pow(saturate(cosine), 9); }
// `torn`: how far the water is torn into so many small drops that it is white, as in a splash.
fn waterLight(p: vec3f, toEye: vec3f, torn: f32) -> vec3f {
  var lamps = 0.;
  if (f.night > LAMPS_ON) {
    let list = lampsAt(p);
    for (var k = list.x; k < list.y; k++) {
      let lamp = lampAt(floodlights.lamps[floodlights.cells[k]], p);
      lamps += lamp.w * mix(onwards(-dot(toEye, lamp.xyz)), .2, torn);
    }
    lamps *= LAMP_LIGHT * (f.night - LAMPS_ON) / (1 - LAMPS_ON);
  }
  return mix(ambient(-toEye) * .94, ambient(vec3f(0, 1, 0)) * .6, torn) + skylight.sun.rgb * mix(onwards(-dot(toEye, f.sun)), .2, torn) + vec3f(.98, .97, .92) * lamps;
}
fn throughDrop(p: vec3f, toEye: vec3f) -> vec3f { return waterLight(p, toEye, 0); }
