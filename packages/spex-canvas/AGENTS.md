# @spex/canvas Agent Rules

- **Framework Agnostic:** NEVER import `react`, `react-dom`, `zustand`, `@tauri-apps/api`, or `@spex/ui`.
- **Single WebGL2 Context:** All multi-pane layouts (main 2D plot, edge projections, multi-strip grids) MUST render inside a single WebGL2 context via `gl.viewport()` and `gl.scissor()`.
- **R32F Portability:** Use `gl.NEAREST` sampling on `R32F` textures with manual bilinear interpolation inside the fragment shader so Linux/Mesa drivers without `OES_texture_float_linear` render identically.
- **NMR Axis Orientation:** High ppm MUST map to left (`x = 0`) and bottom (`y = height`) of the viewport. Every camera PR must keep coordinate-inversion unit tests green.
- **Two Themes:** Every colour a pane, layer or HUD draws by itself comes from `manager.theme` (`src/theme.ts`), read while drawing.
- **Zero Per-Frame React State:** All pan/zoom/contour/phasing updates mutate imperative uniforms and trigger `requestAnimationFrame` directly.
