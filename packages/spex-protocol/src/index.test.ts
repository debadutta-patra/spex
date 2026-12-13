import { describe, expect, it } from "vitest";

import { decodeFloat32Plane } from "./index";

/** Encode values as raw little-endian IEEE 754 f32 bytes, as the wire format requires. */
function leBytes(values: number[]): ArrayBuffer {
  const buffer = new ArrayBuffer(values.length * 4);
  const view = new DataView(buffer);
  values.forEach((v, i) => view.setFloat32(i * 4, v, true));
  return buffer;
}

describe("decodeFloat32Plane", () => {
  it("decodes little-endian f32 bytes in row-major order", () => {
    const plane = decodeFloat32Plane(leBytes([0, 1, -1, 2.5, 1e6, -3.25]), 3, 2);
    expect(plane.width).toBe(3);
    expect(plane.height).toBe(2);
    expect(Array.from(plane.data)).toEqual([0, 1, -1, 2.5, 1e6, -3.25]);
  });

  it("returns a zero-copy view over the received buffer", () => {
    const buffer = leBytes([1, 2, 3, 4]);
    expect(decodeFloat32Plane(buffer, 2, 2).data.buffer).toBe(buffer);
  });

  it("rejects a buffer whose length does not match width x height", () => {
    expect(() => decodeFloat32Plane(leBytes([1, 2, 3]), 2, 2)).toThrow(/size mismatch/);
  });
});
