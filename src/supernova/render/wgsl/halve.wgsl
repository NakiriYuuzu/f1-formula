// The next smaller mip level: every pixel is the mean of four.
@fragment fn halve(@builtin(position) at: vec4f) -> @location(0) vec4f {
  return textureSampleLevel(larger, linearSampler, at.xy * 2 / vec2f(textureDimensions(larger)), 0);
}
