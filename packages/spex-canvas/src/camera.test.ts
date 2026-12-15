import { describe, expect, it, vi } from "vitest";

import manifest from "../../../fixtures/golden/manifest.json";
import { type AxisCalibration, axisTicksInRange, pointToPpm, viewportToPoint } from "./axis";
import { Camera2D } from "./camera";

const plane = manifest.fixtures["2d_real"];
const [xAxis, yAxis] = plane.nmrpipe.axes.map((a) => ({
  size: a.size,
  swHz: a.sw_hz,
  origHz: a.orig_hz,
  obsMhz: a.obs_mhz,
})) as [AxisCalibration, AxisCalibration];

/** A camera over the golden plane in a 400 x 200 pane. */
function goldenCamera(): Camera2D {
  const camera = new Camera2D();
  camera.setViewport(400, 200);
  camera.setData(xAxis.size, yAxis.size, [xAxis, yAxis]);
  return camera;
}

describe("Camera2D coordinate inversion (AGENTS.md invariant 3)", () => {
  it("starts at the full view", () => {
    const camera = goldenCamera();
    expect(camera.view).toEqual({ x0: -0.5, x1: xAxis.size - 0.5, y0: -0.5, y1: yAxis.size - 0.5 });
  });

  it("puts the highest ppm at x = 0 (left) and at the bottom", () => {
    const camera = goldenCamera();
    const bottomLeft = camera.screenToPpm(0, 200);
    const topRight = camera.screenToPpm(400, 0);
    expect(bottomLeft.x).toBeCloseTo(pointToPpm(-0.5, xAxis), 9);
    expect(bottomLeft.y).toBeCloseTo(pointToPpm(-0.5, yAxis), 9);
    expect(bottomLeft.x).toBeGreaterThan(topRight.x);
    expect(bottomLeft.y).toBeGreaterThan(topRight.y);
    const ppm = camera.visiblePpm();
    expect(ppm.left).toBeGreaterThan(ppm.right);
    expect(ppm.bottom).toBeGreaterThan(ppm.top);
  });

  it("matches the golden plane's ppm bounds at point centres", () => {
    const camera = goldenCamera();
    const [xHi, xLo] = plane.x_ppm_bounds as [number, number];
    const [yHi, yLo] = plane.y_ppm_bounds as [number, number];
    const first = camera.pointToScreen(0, 0);
    const last = camera.pointToScreen(xAxis.size - 1, yAxis.size - 1);
    expect(camera.screenToPpm(first.x, first.y).x).toBeCloseTo(xHi, 9);
    expect(camera.screenToPpm(first.x, first.y).y).toBeCloseTo(yHi, 9);
    expect(camera.screenToPpm(last.x, last.y).x).toBeCloseTo(xLo, 9);
    expect(camera.screenToPpm(last.x, last.y).y).toBeCloseTo(yLo, 9);
  });

  it("agrees with viewportToPoint at the full view", () => {
    const camera = goldenCamera();
    for (const [sx, sy] of [
      [0, 0],
      [123.4, 56.7],
      [400, 200],
    ] as const) {
      const p = camera.screenToPoint(sx, sy);
      const q = viewportToPoint(sx, sy, 400, 200, xAxis.size, yAxis.size);
      expect(p.x).toBeCloseTo(q.x, 9);
      expect(p.y).toBeCloseTo(q.y, 9);
    }
  });

  it("round-trips screen, point and ppm coordinates", () => {
    const camera = goldenCamera();
    camera.zoomToRect(50, 20, 250, 150);
    for (const [sx, sy] of [
      [0, 0],
      [17.25, 190],
      [400, 200],
    ] as const) {
      const p = camera.screenToPoint(sx, sy);
      const back = camera.pointToScreen(p.x, p.y);
      expect(back.x).toBeCloseTo(sx, 9);
      expect(back.y).toBeCloseTo(sy, 9);
      const ppm = camera.screenToPpm(sx, sy);
      const s = camera.ppmToScreen(ppm.x, ppm.y);
      expect(s.x).toBeCloseTo(sx, 6);
      expect(s.y).toBeCloseTo(sy, 6);
    }
  });

  it("keeps high ppm at the left and bottom after zooming and panning", () => {
    const camera = goldenCamera();
    camera.zoomAt(200, 100, 3);
    camera.panBy(37, -12);
    const ppm = camera.visiblePpm();
    expect(ppm.left).toBeGreaterThan(ppm.right);
    expect(ppm.bottom).toBeGreaterThan(ppm.top);
    const v = camera.view;
    expect(v.x0).toBeLessThan(v.x1);
    expect(v.y0).toBeLessThan(v.y1);
  });
});

describe("Camera2D navigation", () => {
  it("zooms to a rubber-band box given in any corner order", () => {
    const camera = goldenCamera();
    const a = camera.screenToPoint(100, 150);
    const b = camera.screenToPoint(300, 50);
    expect(camera.zoomToRect(300, 50, 100, 150)).toBe(true);
    const v = camera.view;
    expect(v.x0).toBeCloseTo(a.x, 9);
    expect(v.x1).toBeCloseTo(b.x, 9);
    expect(v.y0).toBeCloseTo(a.y, 9);
    expect(v.y1).toBeCloseTo(b.y, 9);
  });

  it("ignores click-sized rubber bands", () => {
    const camera = goldenCamera();
    expect(camera.zoomToRect(10, 10, 12, 80)).toBe(false);
    expect(camera.historyDepth).toBe(0);
  });

  it("keeps the point under the cursor fixed when zooming at it", () => {
    const camera = goldenCamera();
    const before = camera.screenToPoint(120, 70);
    camera.zoomAt(120, 70, 2.5);
    const after = camera.screenToPoint(120, 70);
    expect(after.x).toBeCloseTo(before.x, 9);
    expect(after.y).toBeCloseTo(before.y, 9);
    expect(camera.view.x1 - camera.view.x0).toBeCloseTo(xAxis.size / 2.5, 9);
  });

  it("pans so the content follows the pointer", () => {
    const camera = goldenCamera();
    camera.zoomAt(200, 100, 4);
    const p = camera.screenToPoint(200, 100);
    camera.panBy(10, 5);
    const moved = camera.pointToScreen(p.x, p.y);
    expect(moved.x).toBeCloseTo(210, 9);
    expect(moved.y).toBeCloseTo(105, 9);
  });

  it("clamps pans and zooms to the data limits", () => {
    const camera = goldenCamera();
    camera.zoomAt(200, 100, 2);
    camera.panBy(1e6, -1e6);
    const v = camera.view;
    expect(v.x0).toBeCloseTo(-0.5, 9);
    expect(v.y0).toBeCloseTo(-0.5, 9);
    camera.zoomAt(0, 0, 1e-3);
    expect(camera.view).toEqual(camera.dataBounds);
    camera.zoomAt(200, 100, 1e9);
    expect(camera.view.x1 - camera.view.x0).toBeCloseTo(2, 9);
    expect(camera.view.y1 - camera.view.y0).toBeCloseTo(2, 9);
  });

  it("records rubber-band zooms and full views on the history stack", () => {
    const camera = goldenCamera();
    const full = camera.view;
    camera.zoomToRect(0, 0, 200, 100);
    const first = camera.view;
    camera.zoomToRect(0, 0, 200, 100);
    camera.zoomAt(10, 10, 1.5); // continuous zoom is not recorded
    expect(camera.historyDepth).toBe(2);
    camera.fullView();
    expect(camera.view).toEqual(full);
    expect(camera.historyDepth).toBe(3);
    camera.back(); // undo full view -> the wheel-zoomed view
    expect(camera.back()).toBe(true);
    expect(camera.view).toEqual(first);
    expect(camera.back()).toBe(true);
    expect(camera.view).toEqual(full);
    expect(camera.back()).toBe(false);
  });

  it("does not record a full view when already there", () => {
    const camera = goldenCamera();
    camera.fullView();
    expect(camera.historyDepth).toBe(0);
  });

  it("bounds the history depth", () => {
    const camera = new Camera2D({ maxHistory: 3 });
    camera.setViewport(100, 100);
    camera.setData(1000, 1000);
    for (let i = 0; i < 6; i++) {
      camera.zoomToRect(0, 0, 90, 90);
      camera.fullView();
    }
    expect(camera.historyDepth).toBe(3);
  });

  it("resets the view and history when the plane size changes", () => {
    const camera = goldenCamera();
    camera.zoomToRect(0, 0, 100, 100);
    camera.setData(10, 20);
    expect(camera.view).toEqual({ x0: -0.5, x1: 9.5, y0: -0.5, y1: 19.5 });
    expect(camera.historyDepth).toBe(0);
  });

  it("notifies listeners synchronously and can unsubscribe", () => {
    const camera = goldenCamera();
    const listener = vi.fn();
    const off = camera.subscribe(listener);
    camera.panBy(1, 1);
    expect(listener).toHaveBeenCalledTimes(1);
    off();
    camera.panBy(1, 1);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("exposes the view as a reusable vec4 uniform", () => {
    const camera = goldenCamera();
    const u = camera.viewUniform();
    expect(Array.from(u)).toEqual([-0.5, -0.5, xAxis.size - 0.5, yAxis.size - 0.5]);
    camera.zoomAt(0, 0, 2);
    expect(camera.viewUniform()).toBe(u);
    expect(u[2]).toBeCloseTo(camera.view.x1, 4);
  });
});

describe("Camera2D aspect lock", () => {
  function ppmPerPixel(camera: Camera2D) {
    const { width, height } = camera.viewportSize;
    const ppm = camera.visiblePpm();
    return [Math.abs(ppm.left - ppm.right) / width, Math.abs(ppm.bottom - ppm.top) / height] as const;
  }

  it("makes one pixel span the same ppm on both axes", () => {
    const camera = new Camera2D({ clampToData: false });
    camera.setViewport(400, 200);
    camera.setData(xAxis.size, yAxis.size, [xAxis, yAxis]);
    camera.setAspectLock(true);
    const [px, py] = ppmPerPixel(camera);
    expect(px).toBeCloseTo(py, 9);
    camera.zoomToRect(10, 10, 300, 40);
    const [qx, qy] = ppmPerPixel(camera);
    expect(qx).toBeCloseTo(qy, 9);
  });

  it("grows the narrower axis and centres views larger than the data", () => {
    const camera = new Camera2D();
    camera.setViewport(200, 100);
    camera.setData(100, 100);
    camera.setAspectLock(true);
    const v = camera.view;
    // Points per pixel are equal: 100 points over 100 px tall -> 200 points wide.
    expect(v.y1 - v.y0).toBeCloseTo(100, 9);
    expect(v.x1 - v.x0).toBeCloseTo(200, 9);
    expect((v.x0 + v.x1) / 2).toBeCloseTo(49.5, 9);
    camera.setAspectLock(false);
    expect(camera.view.x1 - camera.view.x0).toBeCloseTo(100, 9);
  });
});

describe("axisTicksInRange", () => {
  it("follows a zoomed view with high ppm nearest the start edge", () => {
    const camera = goldenCamera();
    camera.zoomToRect(40, 40, 240, 160);
    const v = camera.view;
    const ticks = axisTicksInRange(xAxis, v.x0, v.x1, 5);
    expect(ticks.length).toBeGreaterThanOrEqual(2);
    for (const t of ticks) {
      expect(t.fraction).toBeGreaterThanOrEqual(0);
      expect(t.fraction).toBeLessThanOrEqual(1);
      // The tick's screen position maps back to its ppm.
      expect(camera.screenToPpm(t.fraction * 400, 0).x).toBeCloseTo(t.value, 6);
    }
    for (let i = 1; i < ticks.length; i++) {
      expect(ticks[i]!.value).toBeGreaterThan(ticks[i - 1]!.value);
      expect(ticks[i]!.fraction).toBeLessThan(ticks[i - 1]!.fraction);
    }
  });
});
