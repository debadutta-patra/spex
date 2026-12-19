import { describe, expect, it, vi } from "vitest";

import type { AxisCalibration } from "./axis";
import { pointToPpm } from "./axis";
import { Camera2D } from "./camera";
import type { ContextManager } from "./context-manager";
import { PEAK_FLAG_HOVERED, PEAK_FLAG_NEGATIVE, PEAK_FLAG_SELECTED, PeakLayer } from "./peak-layer";

const X_CAL: AxisCalibration = { size: 128, swHz: 4800, origHz: 4800.78, obsMhz: 800.13 };
const Y_CAL: AxisCalibration = { size: 64, swHz: 2400, origHz: 8513.4, obsMhz: 81.08 };

function mockManager() {
  const gl = {
    ARRAY_BUFFER: 0x8892,
    FLOAT: 0x1406,
    DYNAMIC_DRAW: 0x88e8,
    BLEND: 0x0be2,
    SRC_ALPHA: 0x0302,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    TRIANGLE_STRIP: 0x0005,
    getUniformLocation: vi.fn(() => ({})),
    createVertexArray: vi.fn(() => ({})),
    createBuffer: vi.fn(() => ({})),
    bindVertexArray: vi.fn(),
    bindBuffer: vi.fn(),
    enableVertexAttribArray: vi.fn(),
    vertexAttribPointer: vi.fn(),
    vertexAttribDivisor: vi.fn(),
    bufferData: vi.fn(),
    useProgram: vi.fn(),
    enable: vi.fn(),
    blendFunc: vi.fn(),
    uniform4fv: vi.fn(),
    uniform2f: vi.fn(),
    uniform1f: vi.fn(),
    drawArraysInstanced: vi.fn(),
    deleteBuffer: vi.fn(),
    deleteVertexArray: vi.fn(),
  };
  const manager = {
    gl,
    program: vi.fn(() => ({})),
    requestRender: vi.fn(),
  } as unknown as ContextManager;
  return { manager, gl };
}

describe("PeakLayer", () => {
  it("hit-tests peaks in ppm space and mutates typed arrays without reallocating", () => {
    const { manager } = mockManager();
    const layer = new PeakLayer(manager);
    const camera = new Camera2D();
    camera.setData(128, 64, [X_CAL, Y_CAL]);
    camera.setViewport(640, 320);

    const p0x = pointToPpm(32, X_CAL);
    const p0y = pointToPpm(16, Y_CAL);
    const p1x = pointToPpm(96, X_CAL);
    const p1y = pointToPpm(48, Y_CAL);

    layer.setPeaks(
      new Float32Array([p0x, p0y, p1x, p1y]),
      new Uint8Array([0, PEAK_FLAG_NEGATIVE]),
      ["G12", "L47"],
    );

    const sc0 = camera.pointToScreen(32, 16);
    expect(layer.hitTest(sc0.x + 2, sc0.y - 2, camera, 10)).toBe(0);
    expect(layer.hitTest(0, 0, camera, 5)).toBe(-1);

    layer.setSelected(1);
    expect(layer.getFlags()[1]! & PEAK_FLAG_SELECTED).toBeTruthy();
    expect(layer.getFlags()[0]! & PEAK_FLAG_SELECTED).toBe(0);

    layer.setHovered(0);
    expect(layer.getFlags()[0]! & PEAK_FLAG_HOVERED).toBeTruthy();

    // Hot-path position move
    const movedX = pointToPpm(40, X_CAL);
    const movedY = pointToPpm(20, Y_CAL);
    layer.setPeakPosition(0, movedX, movedY);
    const scMoved = camera.pointToScreen(40, 20);
    expect(layer.hitTest(scMoved.x, scMoved.y, camera, 6)).toBe(0);

    const exp = layer.getExportPeaks(camera);
    expect(exp).toHaveLength(2);
    expect(exp[0]!.label).toBe("G12");
    expect(exp[1]!.negative).toBe(true);
  });
});
