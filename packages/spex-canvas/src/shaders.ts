// GLSL ES 3.00 sources.
//
// Plane textures are R32F with gl.NEAREST; PLANE_SAMPLING interpolates by
// hand, because linear filtering of float textures needs
// OES_texture_float_linear, which Linux/Mesa drivers often lack
// (SYSTEM_ARCHITECTURE.md §4).
//
// Plane tiles are drawn in point coordinates (see camera.ts): point i's cell is
// [i - 0.5, i + 0.5], and the pane shows u_view = (x0, y0, x1, y1) with x0 at
// the left and y0 at the bottom. Point 0, the highest ppm, therefore lands at
// the left of X and the bottom of Y.

/** One tile quad from gl_VertexID (triangle strip), placed by the camera. */
export const TILE_VERTEX_SHADER = `#version 300 es
uniform vec4 u_view;  // visible window: x0, y0, x1, y1 (point coordinates)
uniform vec4 u_quad;  // the tile's owned rect: x0, y0, x1, y1 (point coordinates)
out vec2 v_point;
void main() {
  vec2 corner = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1));
  vec2 p = mix(u_quad.xy, u_quad.zw, corner);
  v_point = p;
  gl_Position = vec4((p - u_view.xy) / (u_view.zw - u_view.xy) * 2.0 - 1.0, 0.0, 1.0);
}
`;

/** Manual bilinear sampling of one R32F tile at a global point coordinate. */
const PLANE_SAMPLING = `
uniform sampler2D u_plane;  // R32F, NEAREST
uniform vec2 u_origin;      // point index of texel (0, 0)

float fetchClamped(ivec2 p, ivec2 size) {
  return texelFetch(u_plane, clamp(p, ivec2(0), size - 1), 0).r;
}

// The value of the point whose cell holds this position.
float nearestPoint(vec2 point) {
  return fetchClamped(ivec2(floor(point - u_origin + 0.5)), textureSize(u_plane, 0));
}

// Bilinear interpolation between point centres; edges clamp.
float samplePlane(vec2 point) {
  ivec2 size = textureSize(u_plane, 0);
  vec2 pos = point - u_origin;
  vec2 base = floor(pos);
  vec2 f = pos - base;
  ivec2 p = ivec2(base);
  float v00 = fetchClamped(p, size);
  float v10 = fetchClamped(p + ivec2(1, 0), size);
  float v01 = fetchClamped(p + ivec2(0, 1), size);
  float v11 = fetchClamped(p + ivec2(1, 1), size);
  return mix(mix(v00, v10, f.x), mix(v01, v11, f.x), f.y);
}
`;

/** Same formula as hsvToRgb in color.ts. */
const HSV = `
vec3 hsv2rgb(float h, float s, float v) {
  float hue = fract(h);
  vec3 k = mod(vec3(5.0, 3.0, 1.0) + hue * 6.0, 6.0);
  return v - v * s * clamp(min(k, 4.0 - k), 0.0, 1.0);
}
`;

/**
 * Contour iso-lines. The level coordinate s = ln(|v| / fhi) / ln(mult) is
 * evaluated per pixel; level k's line is where s == k. Distance to the nearest
 * level, divided by |grad s| in screen space, gives a pixel distance for a
 * crisp, anti-aliased line of u_lineWidth device pixels. Every parameter is a
 * uniform, so changing levels or ramps never touches the CPU-side data.
 */
export const CONTOUR_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp sampler2D;
${PLANE_SAMPLING}
${HSV}
uniform float u_fhi;        // lowest level height (> 0)
uniform float u_logMult;    // ln(mult) (> 0)
uniform float u_plev;       // positive levels drawn
uniform float u_nlev;       // negative levels drawn
uniform vec4 u_posRamp;     // hueStart, hueEnd, saturation, value
uniform vec4 u_negRamp;
uniform vec2 u_posRampEnd;  // saturation, value of the last level
uniform vec2 u_negRampEnd;
uniform vec2 u_rampOpacity; // of the lowest positive and negative level; the last is solid
uniform float u_lineWidth;  // device pixels
uniform float u_opacity;

in vec2 v_point;
out vec4 outColor;

void main() {
  float v = samplePlane(v_point);
  float s = log(max(abs(v), 1e-30) / u_fhi) / u_logMult;
  // Derivatives first: they must run in uniform control flow.
  float grad = length(vec2(dFdx(s), dFdy(s)));
  float k = floor(s + 0.5);
  bool positive = v >= 0.0;
  float count = positive ? u_plev : u_nlev;
  if (k < 0.0 || k >= count) {
    discard;
  }
  float dist = abs(s - k) / max(grad, 1e-6);
  float t = count > 1.0 ? k / (count - 1.0) : 1.0;
  float fade = mix(positive ? u_rampOpacity.x : u_rampOpacity.y, 1.0, t);
  float alpha = clamp(0.5 * u_lineWidth + 0.5 - dist, 0.0, 1.0) * u_opacity * fade;
  if (alpha <= 0.0) {
    discard;
  }
  vec4 ramp = positive ? u_posRamp : u_negRamp;
  vec2 rampEnd = positive ? u_posRampEnd : u_negRampEnd;
  t = count > 1.0 ? t : 0.0; // a single level has the first level's colour, but is solid
  outColor = vec4(hsv2rgb(mix(ramp.x, ramp.y, t), mix(ramp.z, rampEnd.x, t), mix(ramp.w, rampEnd.y, t)), alpha);
}
`;

/**
 * Pixmap (-pix) raster: |v| between threshold and maximum maps (log or
 * linearly) onto a LUT texture, row 0 for positive and row 1 for negative
 * (row 0 for both on an absolute-value scale).
 */
export const PIXMAP_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp sampler2D;
${PLANE_SAMPLING}
uniform sampler2D u_lut;    // RGBA8, size x 2, LINEAR
uniform float u_threshold;  // |v| below this is background
uniform float u_maxAbs;     // |v| at the LUT's end
uniform int u_logScale;     // 1: log between threshold and max; 0: linear
uniform int u_abs;          // 1: absolute-value scale, both signs use the positive row
uniform int u_flat;         // 1: each point is one flat cell, not interpolated
uniform vec4 u_background;

in vec2 v_point;
out vec4 outColor;

void main() {
  float v = u_flat == 1 ? nearestPoint(v_point) : samplePlane(v_point);
  float a = abs(v);
  if (!(a >= u_threshold) || u_maxAbs <= u_threshold) {
    outColor = u_background;
    return;
  }
  float t = u_logScale == 1
    ? log(a / u_threshold) / log(u_maxAbs / u_threshold)
    : (a - u_threshold) / (u_maxAbs - u_threshold);
  t = clamp(t, 0.0, 1.0);
  float n = float(textureSize(u_lut, 0).x);
  vec2 uv = vec2((t * (n - 1.0) + 0.5) / n, v >= 0.0 || u_abs == 1 ? 0.25 : 0.75);
  outColor = vec4(textureLod(u_lut, uv, 0.0).rgb, 1.0);
}
`;

/**
 * nmrDraw's Dot Plot, its display of a FID: intensity as the density of dots.
 * A dot of u_dotSize device pixels is drawn with probability 1 - fhi / |v|,
 * so there are none up to the lowest level and nearly every one is drawn at
 * the highest. The random number belongs to the place on the screen: drawing
 * again gives the same dots.
 */
export const DOT_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
${PLANE_SAMPLING}
uniform float u_fhi;       // lowest level height (> 0)
uniform bvec2 u_signs;     // whether positive and negative values are drawn
uniform float u_dotSize;   // device pixels
uniform vec4 u_positive;
uniform vec4 u_negative;

in vec2 v_point;
out vec4 outColor;

// PCG2D hash, integers only: every GPU draws the same dots.
float random(uvec2 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * 1664525u;
  v.y += v.x * 1664525u;
  v ^= v >> 16u;
  v.x += v.y * 1664525u;
  v.y += v.x * 1664525u;
  v ^= v >> 16u;
  return float(v.x >> 8u) / 16777216.0;
}

void main() {
  float v = nearestPoint(v_point);
  if (!(abs(v) * random(uvec2(gl_FragCoord.xy / u_dotSize)) > u_fhi)) {
    discard;
  }
  if (v > 0.0 ? !u_signs.x : !u_signs.y) {
    discard;
  }
  outColor = v > 0.0 ? u_positive : u_negative;
}
`;

/**
 * Instanced polyline: instance i is the segment from sample i to i + 1, drawn
 * as a quad (two triangles) of u_halfWidth device pixels plus one pixel of
 * feather, with square caps so consecutive segments join without gaps.
 */
export const TRACE_VERTEX_SHADER = `#version 300 es
in float a_v0;            // sample i
in float a_v1;            // sample i + 1
uniform vec2 u_paneSize;  // device pixels
uniform vec2 u_along;     // point index at the along-axis start and end edges
uniform vec2 u_values;    // value at the across-axis start and end edges
uniform float u_firstIndex;
uniform int u_vertical;   // 0: along = x (left to right); 1: along = y (bottom to top)
uniform float u_halfWidth;
out float v_dist;

vec2 toPx(float index, float value) {
  float along = (index - u_along.x) / (u_along.y - u_along.x);
  float across = (value - u_values.x) / (u_values.y - u_values.x);
  return (u_vertical == 1 ? vec2(across, along) : vec2(along, across)) * u_paneSize;
}

void main() {
  float i0 = u_firstIndex + float(gl_InstanceID);
  vec2 p0 = toPx(i0, a_v0);
  vec2 p1 = toPx(i0 + 1.0, a_v1);
  vec2 d = p1 - p0;
  float len = length(d);
  vec2 dir = len > 1e-6 ? d / len : vec2(1.0, 0.0);
  vec2 normal = vec2(-dir.y, dir.x);
  // Corners of two triangles: (end, side) pairs.
  int c = gl_VertexID;
  float end = (c == 1 || c == 4 || c == 5) ? 1.0 : 0.0;
  float side = (c == 2 || c == 3 || c == 5) ? 1.0 : -1.0;
  float extent = u_halfWidth + 1.0;
  vec2 p = mix(p0, p1, end) + normal * side * extent + dir * (end * 2.0 - 1.0) * u_halfWidth;
  v_dist = side * extent;
  gl_Position = vec4(p / u_paneSize * 2.0 - 1.0, 0.0, 1.0);
}
`;

export const TRACE_FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform vec4 u_color;
uniform float u_halfWidth;
in float v_dist;
out vec4 outColor;
void main() {
  float alpha = clamp(u_halfWidth + 0.5 - abs(v_dist), 0.0, 1.0) * u_color.a;
  if (alpha <= 0.0) {
    discard;
  }
  outColor = vec4(u_color.rgb, alpha);
}
`;
