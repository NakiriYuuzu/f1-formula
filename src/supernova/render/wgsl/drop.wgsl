// The light a falling drop or a flung one hands on to the eye. `toEye` is a unit vector.
fn throughDrop(p: vec3f, toEye: vec3f) -> vec3f {
  var lamps = 0.;
  if (f.night > LAMPS_ON) {
    let list = lampsAt(p);
    for (var k = list.x; k < list.y; k++) {
      let lamp = lampAt(floodlights.lamps[floodlights.cells[k]], p);
      lamps += lamp.w * (.07 + .5 * pow(saturate(-dot(toEye, lamp.xyz)), 6));
    }
    lamps *= LAMP_LIGHT * (f.night - LAMPS_ON) / (1 - LAMPS_ON);
  }
  return ambient(vec3f(0, 1, 0)) * .8 + skylight.sun.rgb * (.12 + 1.2 * pow(saturate(-dot(toEye, f.sun)), 12)) + vec3f(.98, .97, .92) * lamps;
}
