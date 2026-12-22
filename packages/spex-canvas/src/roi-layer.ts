// Pure-TypeScript ROI (Box & Polygon) geometry and 2D HUD canvas overlay
// renderer for ImageStackWorkspace (P3-04). Zero React or transport imports.

export type RoiShapeSpec =
  | { kind: "box"; x0: number; y0: number; x1: number; y1: number }
  | { kind: "polygon"; vertices: [number, number][] };

export interface RoiViewport {
  /** Plot-area rectangle inside the 2D HUD canvas (CSS pixels). */
  left: number;
  top: number;
  width: number;
  height: number;
  /** Visible axis extents (in ppm or pixel units; left > right for NMR ppm). */
  xLeft: number;
  xRight: number;
  yBottom: number;
  yTop: number;
}

export interface RoiStyle {
  stroke: string;
  fill: string;
  vertexFill: string;
  lineWidth: number;
  vertexRadius: number;
}

export const DEFAULT_ROI_STYLE: RoiStyle = {
  stroke: "#22d3ee",
  fill: "rgba(34, 211, 238, 0.16)",
  vertexFill: "#f8fafc",
  lineWidth: 1.75,
  vertexRadius: 4,
};

/** Maps a data coordinate `(x, y)` to HUD canvas CSS pixel coordinates. */
export function dataToCanvas(vp: RoiViewport, x: number, y: number): [number, number] {
  const dx = vp.xRight - vp.xLeft;
  const dy = vp.yTop - vp.yBottom;
  const nx = Math.abs(dx) > 1e-12 ? (x - vp.xLeft) / dx : 0.5;
  const ny = Math.abs(dy) > 1e-12 ? (y - vp.yBottom) / dy : 0.5;
  return [vp.left + nx * vp.width, vp.top + (1 - ny) * vp.height];
}

/** Maps a HUD canvas CSS pixel coordinate `(px, py)` back to data coordinates. */
export function canvasToData(vp: RoiViewport, px: number, py: number): [number, number] {
  const nx = vp.width > 0 ? (px - vp.left) / vp.width : 0.5;
  const ny = vp.height > 0 ? 1 - (py - vp.top) / vp.height : 0.5;
  return [vp.xLeft + nx * (vp.xRight - vp.xLeft), vp.yBottom + ny * (vp.yTop - vp.yBottom)];
}

/** Draws a box or polygon ROI (and optional in-progress draft polygon) onto a
 *  2D canvas context. */
export function drawRoiOverlay(
  ctx: CanvasRenderingContext2D,
  vp: RoiViewport,
  roi: RoiShapeSpec | null,
  draftVertices: readonly [number, number][] = [],
  style: RoiStyle = DEFAULT_ROI_STYLE,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(vp.left, vp.top, vp.width, vp.height);
  ctx.clip();

  if (roi) {
    ctx.strokeStyle = style.stroke;
    ctx.fillStyle = style.fill;
    ctx.lineWidth = style.lineWidth;

    if (roi.kind === "box") {
      const [px0, py0] = dataToCanvas(vp, roi.x0, roi.y0);
      const [px1, py1] = dataToCanvas(vp, roi.x1, roi.y1);
      const x = Math.min(px0, px1);
      const y = Math.min(py0, py1);
      const w = Math.abs(px1 - px0);
      const h = Math.abs(py1 - py0);
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x, y, w, h);
    } else if (roi.vertices.length >= 2) {
      ctx.beginPath();
      roi.vertices.forEach(([vx, vy], i) => {
        const [px, py] = dataToCanvas(vp, vx, vy);
        if (i === 0) {
          ctx.moveTo(px, py);
        } else {
          ctx.lineTo(px, py);
        }
      });
      if (roi.vertices.length >= 3) {
        ctx.closePath();
        ctx.fill();
      }
      ctx.stroke();

      ctx.fillStyle = style.vertexFill;
      for (const [vx, vy] of roi.vertices) {
        const [px, py] = dataToCanvas(vp, vx, vy);
        ctx.beginPath();
        ctx.arc(px, py, style.vertexRadius, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
  }

  if (draftVertices.length > 0) {
    ctx.strokeStyle = "#facc15";
    ctx.lineWidth = style.lineWidth;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    draftVertices.forEach(([vx, vy], i) => {
      const [px, py] = dataToCanvas(vp, vx, vy);
      if (i === 0) {
        ctx.moveTo(px, py);
      } else {
        ctx.lineTo(px, py);
      }
    });
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#facc15";
    for (const [vx, vy] of draftVertices) {
      const [px, py] = dataToCanvas(vp, vx, vy);
      ctx.beginPath();
      ctx.arc(px, py, style.vertexRadius, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.restore();
}
