// GLSL ES 3.00 shaders for the WebGL2 XYPlot engine (P3-01):
// 1. Instanced anti-aliased 2D segments (polylines, error-bar stems & caps).
// 2. Instanced anti-aliased circular scatter markers with selection/hover flags.

export const XY_SEGMENT_VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_p0; // CSS pixels inside the plot rect (top-down)
layout(location = 1) in vec2 a_p1;

uniform vec2 u_plotSize;   // CSS pixels (width, height)
uniform float u_halfWidth; // CSS pixels

out float v_across;
out float v_halfWidth;

void main() {
  // 6 vertices = 2 triangles per segment.
  float along = (gl_VertexID == 1 || gl_VertexID == 4 || gl_VertexID == 5) ? 1.0 : 0.0;
  float side  = (gl_VertexID == 2 || gl_VertexID == 3 || gl_VertexID == 5) ? 1.0 : -1.0;

  vec2 d = a_p1 - a_p0;
  float len = length(d);
  vec2 dir = len > 1e-5 ? d / len : vec2(1.0, 0.0);
  vec2 perp = vec2(-dir.y, dir.x);

  float pad = u_halfWidth + 0.75;
  vec2 px = mix(a_p0, a_p1, along) + perp * (side * pad);
  vec2 ndc = vec2(
    (px.x / max(u_plotSize.x, 1.0)) * 2.0 - 1.0,
    1.0 - (px.y / max(u_plotSize.y, 1.0)) * 2.0
  );
  gl_Position = vec4(ndc, 0.0, 1.0);
  v_across = side * pad;
  v_halfWidth = u_halfWidth;
}
`;

export const XY_SEGMENT_FRAGMENT_SHADER = `#version 300 es
precision highp float;

uniform vec4 u_color;

in float v_across;
in float v_halfWidth;
out vec4 outColor;

void main() {
  float dist = abs(v_across) - v_halfWidth;
  float alpha = clamp(0.75 - dist, 0.0, 1.0) * u_color.a;
  if (alpha <= 0.01) {
    discard;
  }
  outColor = vec4(u_color.rgb, alpha);
}
`;

export const XY_POINT_VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_pos;   // CSS pixels inside the plot rect (top-down)
layout(location = 1) in float a_flags; // bit 0: selected, bit 1: hovered

uniform vec2 u_plotSize;   // CSS pixels (width, height)
uniform float u_radiusPx;  // CSS pixels

out vec2 v_local;
out float v_flags;

void main() {
  int f = int(a_flags + 0.5);
  bool isSel = (f & 1) != 0;
  bool isHov = (f & 2) != 0;
  float r = u_radiusPx + (isSel ? 2.5 : 0.0) + (isHov ? 1.5 : 0.0) + 1.0;

  vec2 corner = vec2(
    (gl_VertexID == 1 || gl_VertexID == 4 || gl_VertexID == 5) ? 1.0 : -1.0,
    (gl_VertexID == 2 || gl_VertexID == 3 || gl_VertexID == 5) ? 1.0 : -1.0
  );
  vec2 px = a_pos + corner * r;
  vec2 ndc = vec2(
    (px.x / max(u_plotSize.x, 1.0)) * 2.0 - 1.0,
    1.0 - (px.y / max(u_plotSize.y, 1.0)) * 2.0
  );
  gl_Position = vec4(ndc, 0.0, 1.0);
  v_local = corner * r;
  v_flags = a_flags;
}
`;

export const XY_POINT_FRAGMENT_SHADER = `#version 300 es
precision highp float;

uniform vec4 u_color;
uniform vec4 u_selectedColor;
uniform vec4 u_hoverColor;
uniform float u_radiusPx;

in vec2 v_local;
in float v_flags;
out vec4 outColor;

void main() {
  int f = int(v_flags + 0.5);
  bool isSel = (f & 1) != 0;
  bool isHov = (f & 2) != 0;

  float d = length(v_local);
  float fillAlpha = clamp(u_radiusPx + 0.6 - d, 0.0, 1.0);
  vec4 col = vec4(u_color.rgb, u_color.a * fillAlpha);

  if (isSel) {
    float ringR = u_radiusPx + 1.6;
    float ring = clamp(1.1 - abs(d - ringR), 0.0, 1.0);
    if (ring > 0.01) {
      col = mix(col, vec4(u_selectedColor.rgb, max(col.a, ring * u_selectedColor.a)), ring);
    }
  }
  if (isHov) {
    float haloR = u_radiusPx + (isSel ? 3.2 : 2.0);
    float halo = clamp(1.0 - abs(d - haloR), 0.0, 1.0);
    if (halo > 0.01) {
      col = mix(col, vec4(u_hoverColor.rgb, max(col.a, halo * u_hoverColor.a)), halo);
    }
  }

  if (col.a <= 0.01) {
    discard;
  }
  outColor = col;
}
`;
