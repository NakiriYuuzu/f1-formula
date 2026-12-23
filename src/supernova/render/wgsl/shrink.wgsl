// One level of a picture from the one before: the mean of four. What is not covered is 0 in every channel, so nothing bleeds in.
@compute @workgroup_size(8, 8) fn shrink(@builtin(global_invocation_id) id: vec3u) {
  let at = vec2i(id.xy) * 2;
  let last = vec2i(textureDimensions(source)) - 1;
  var sum = vec4f(0);
  for (var i = 0; i < 4; i++) { sum += textureLoad(source, min(at + vec2i(i & 1, i >> 1), last), 0); }
  textureStore(written, id.xy, sum * .25);
}
