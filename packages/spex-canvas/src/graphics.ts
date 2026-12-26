/**
 * What draws WebGL2 here, for a log: the renderer and its version, or that
 * there is none.
 */
export function describeGraphics(): string {
  // On a canvas of its own, given back at once: a page may have only a few.
  const gl = document.createElement("canvas").getContext("webgl2");
  if (!gl) {
    return "WebGL2 is not available";
  }
  const names = gl.getExtension("WEBGL_debug_renderer_info");
  const vendor: unknown = gl.getParameter(names?.UNMASKED_VENDOR_WEBGL ?? gl.VENDOR);
  const renderer: unknown = gl.getParameter(names?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
  // WebKit names every graphics card so, on Linux too.
  const hidden = String(vendor) === "Apple Inc." && String(renderer) === "Apple GPU";
  const card = hidden ? "a card the web view does not name" : `${String(renderer)} (${String(vendor)})`;
  const text = `${card}, ${String(gl.getParameter(gl.VERSION))}, textures up to ${String(gl.getParameter(gl.MAX_TEXTURE_SIZE))}`;
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return text;
}
