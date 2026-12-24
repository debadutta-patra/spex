// CPU marching-squares iso-contour extractor matching Contour2DShader's exact
// level heights (`contourLevelHeights`) and HSV color ramps (`rampColor`, P2-04).

import type { ViewRect } from "../camera";
import { type HsvRamp, levelOpacity, rampColor, type Rgb } from "../color";
import { type ContourLevels, contourLevelHeights } from "../levels";
import type { PlaneSource } from "../texture-pool";

export type Point2 = [number, number];
export type Polyline = Point2[];

export interface ContourLevelPolylines {
  /** Signed level height (`+fhi*mult^k` or `-fhi*mult^k`). */
  height: number;
  /** 0-based level index within its sign. */
  levelIndex: number;
  negative: boolean;
  rgb: Rgb;
  /** 1 for a solid line. */
  opacity: number;
  polylines: Polyline[];
}

/** Liang–Barsky segment clipping to `[minX, maxX] × [minY, maxY]`. */
function clipSegment(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
): [Point2, Point2] | null {
  const dx = x1 - x0;
  const dy = y1 - y0;
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-12) {
      return q >= 0;
    }
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  if (
    !clip(-dx, x0 - minX) ||
    !clip(dx, maxX - x0) ||
    !clip(-dy, y0 - minY) ||
    !clip(dy, maxY - y0)
  ) {
    return null;
  }
  return [
    [x0 + t0 * dx, y0 + t0 * dy],
    [x0 + t1 * dx, y0 + t1 * dy],
  ];
}

function interp(v0: number, v1: number, h: number): number {
  const d = v1 - v0;
  if (Math.abs(d) < 1e-12) {
    return 0.5;
  }
  return Math.max(0, Math.min(1, (h - v0) / d));
}

function keyOf(p: Point2): string {
  return `${Math.round(p[0] * 1e4)},${Math.round(p[1] * 1e4)}`;
}

/** Chains unordered line segments sharing endpoints into continuous polylines. */
function chainSegments(segments: Array<[Point2, Point2]>): Polyline[] {
  if (segments.length === 0) {
    return [];
  }
  const adj = new Map<string, number[]>();
  const addAdj = (k: string, idx: number) => {
    let list = adj.get(k);
    if (!list) {
      list = [];
      adj.set(k, list);
    }
    list.push(idx);
  };
  for (let i = 0; i < segments.length; i++) {
    addAdj(keyOf(segments[i]![0]), i);
    addAdj(keyOf(segments[i]![1]), i);
  }

  const used = new Uint8Array(segments.length);
  const polylines: Polyline[] = [];

  for (let i = 0; i < segments.length; i++) {
    if (used[i]) {
      continue;
    }
    used[i] = 1;
    const [a, b] = segments[i]!;
    const chain: Polyline = [a, b];

    // Extend forward from tail
    while (true) {
      const tail = chain[chain.length - 1]!;
      const candidates = adj.get(keyOf(tail));
      let nextIdx = -1;
      if (candidates) {
        for (const c of candidates) {
          if (!used[c]) {
            nextIdx = c;
            break;
          }
        }
      }
      if (nextIdx < 0) {
        break;
      }
      used[nextIdx] = 1;
      const [p0, p1] = segments[nextIdx]!;
      chain.push(keyOf(p0) === keyOf(tail) ? p1 : p0);
    }

    // Extend backward from head
    while (true) {
      const head = chain[0]!;
      const candidates = adj.get(keyOf(head));
      let nextIdx = -1;
      if (candidates) {
        for (const c of candidates) {
          if (!used[c]) {
            nextIdx = c;
            break;
          }
        }
      }
      if (nextIdx < 0) {
        break;
      }
      used[nextIdx] = 1;
      const [p0, p1] = segments[nextIdx]!;
      chain.unshift(keyOf(p0) === keyOf(head) ? p1 : p0);
    }

    polylines.push(chain);
  }
  return polylines;
}

/** Extracts clipped marching-squares segments for a single iso-level `h`. */
function extractLevel(plane: PlaneSource, h: number, view: ViewRect): Polyline[] {
  const { width, height, data } = plane;
  if (width < 2 || height < 2) {
    return [];
  }
  const minX = Math.min(view.x0, view.x1);
  const maxX = Math.max(view.x0, view.x1);
  const minY = Math.min(view.y0, view.y1);
  const maxY = Math.max(view.y0, view.y1);

  const ix0 = Math.max(0, Math.floor(minX));
  const ix1 = Math.min(width - 2, Math.ceil(maxX));
  const iy0 = Math.max(0, Math.floor(minY));
  const iy1 = Math.min(height - 2, Math.ceil(maxY));
  if (ix0 > ix1 || iy0 > iy1) {
    return [];
  }

  const segments: Array<[Point2, Point2]> = [];
  const pushClipped = (a: Point2, b: Point2) => {
    const clipped = clipSegment(a[0], a[1], b[0], b[1], minX, maxX, minY, maxY);
    if (clipped) {
      segments.push(clipped);
    }
  };

  for (let y = iy0; y <= iy1; y++) {
    const row0 = y * width;
    const row1 = (y + 1) * width;
    for (let x = ix0; x <= ix1; x++) {
      const v00 = data[row0 + x]!;
      const v10 = data[row0 + x + 1]!;
      const v11 = data[row1 + x + 1]!;
      const v01 = data[row1 + x]!;

      const c =
        (v00 >= h ? 1 : 0) |
        (v10 >= h ? 2 : 0) |
        (v11 >= h ? 4 : 0) |
        (v01 >= h ? 8 : 0);
      if (c === 0 || c === 15) {
        continue;
      }

      // Edge midpoints: bottom (0), right (1), top (2), left (3)
      const e0: Point2 = [x + interp(v00, v10, h), y];
      const e1: Point2 = [x + 1, y + interp(v10, v11, h)];
      const e2: Point2 = [x + interp(v01, v11, h), y + 1];
      const e3: Point2 = [x, y + interp(v00, v01, h)];

      switch (c) {
        case 1:
        case 14:
          pushClipped(e3, e0);
          break;
        case 2:
        case 13:
          pushClipped(e0, e1);
          break;
        case 3:
        case 12:
          pushClipped(e3, e1);
          break;
        case 4:
        case 11:
          pushClipped(e1, e2);
          break;
        case 5: {
          const center = 0.25 * (v00 + v10 + v11 + v01);
          if (center >= h) {
            pushClipped(e3, e2);
            pushClipped(e0, e1);
          } else {
            pushClipped(e3, e0);
            pushClipped(e1, e2);
          }
          break;
        }
        case 6:
        case 9:
          pushClipped(e0, e2);
          break;
        case 7:
        case 8:
          pushClipped(e3, e2);
          break;
        case 10: {
          const center = 0.25 * (v00 + v10 + v11 + v01);
          if (center >= h) {
            pushClipped(e3, e0);
            pushClipped(e1, e2);
          } else {
            pushClipped(e3, e2);
            pushClipped(e0, e1);
          }
          break;
        }
      }
    }
  }

  return chainSegments(segments);
}

/**
 * Extracts iso-contour polylines for every active positive and negative level
 * of `levels` inside `view`, matching `Contour2DShader`'s levels and HSV ramps.
 */
export function extractContours(
  plane: PlaneSource,
  levels: ContourLevels,
  view: ViewRect,
  positiveRamp: HsvRamp,
  negativeRamp: HsvRamp,
): ContourLevelPolylines[] {
  const { positive, negative } = contourLevelHeights(levels);
  const out: ContourLevelPolylines[] = [];

  for (let k = 0; k < positive.length; k++) {
    const h = positive[k]!;
    const t = positive.length > 1 ? k / (positive.length - 1) : 0;
    const polylines = extractLevel(plane, h, view);
    out.push({
      height: h,
      levelIndex: k,
      negative: false,
      rgb: rampColor(positiveRamp, t),
      opacity: levelOpacity(positiveRamp, k, positive.length),
      polylines,
    });
  }

  for (let k = 0; k < negative.length; k++) {
    const h = negative[k]!;
    const t = negative.length > 1 ? k / (negative.length - 1) : 0;
    const polylines = extractLevel(plane, h, view);
    out.push({
      height: h,
      levelIndex: k,
      negative: true,
      rgb: rampColor(negativeRamp, t),
      opacity: levelOpacity(negativeRamp, k, negative.length),
      polylines,
    });
  }

  return out;
}
