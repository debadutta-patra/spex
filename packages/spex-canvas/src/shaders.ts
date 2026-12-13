// GLSL ES 3.00 shaders for the R32F plane.
//
// The texture uses gl.NEAREST and the fragment shader interpolates by hand,
// because linear filtering of float textures needs OES_texture_float_linear,
// which Linux/Mesa drivers often lack (SYSTEM_ARCHITECTURE.md §4).

/** Full-viewport quad from gl_VertexID; no vertex buffers needed. */
export const PLANE_VERTEX_SHADER = `#version 300 es
out vec2 v_uv;
void main() {
  // Triangle strip: (0,0) (1,0) (0,1) (1,1).
  vec2 corner = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1));
  v_uv = corner;
  // uv (0,0) is the bottom-left of the viewport: point (0,0), the highest
  // ppm on both axes, lands at the left of X and the bottom of Y.
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}
`;

export const PLANE_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp sampler2D;

uniform sampler2D u_plane;   // R32F, NEAREST
uniform float u_threshold;   // |v| below this is background
uniform float u_maxAbs;      // |v| at full colour

in vec2 v_uv;
out vec4 outColor;

float fetchClamped(ivec2 p, ivec2 size) {
  return texelFetch(u_plane, clamp(p, ivec2(0), size - 1), 0).r;
}

// Manual bilinear interpolation between point centers.
float sampleBilinear(vec2 uv) {
  ivec2 size = textureSize(u_plane, 0);
  vec2 pos = uv * vec2(size) - 0.5;
  vec2 base = floor(pos);
  vec2 f = pos - base;
  ivec2 p = ivec2(base);
  float v00 = fetchClamped(p, size);
  float v10 = fetchClamped(p + ivec2(1, 0), size);
  float v01 = fetchClamped(p + ivec2(0, 1), size);
  float v11 = fetchClamped(p + ivec2(1, 1), size);
  return mix(mix(v00, v10, f.x), mix(v01, v11, f.x), f.y);
}

const vec3 BACKGROUND = vec3(0.043, 0.055, 0.078);

void main() {
  float v = sampleBilinear(v_uv);
  float a = abs(v);
  if (!(a >= u_threshold) || u_maxAbs <= u_threshold) {
    outColor = vec4(BACKGROUND, 1.0);
    return;
  }
  // Log scale between threshold and maximum, like contour levels.
  float t = clamp(log(a / u_threshold) / log(u_maxAbs / u_threshold), 0.0, 1.0);
  vec3 lo = v > 0.0 ? vec3(0.55, 0.10, 0.10) : vec3(0.08, 0.20, 0.55);
  vec3 hi = v > 0.0 ? vec3(1.00, 0.85, 0.35) : vec3(0.45, 0.90, 1.00);
  outColor = vec4(mix(lo, hi, t), 1.0);
}
`;
