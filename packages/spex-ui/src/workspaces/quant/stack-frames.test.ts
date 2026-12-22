import type { SpectrumDataProvider } from "@spex/protocol";
import { describe, expect, it } from "vitest";

import { frameFile, readFrames } from "./stack-frames";

/** A provider holding 2D files of the given widths; templates do not open. */
function provider(files: Record<string, number>) {
  return {
    openSpectrum: async (path: string) => {
      if (!(path in files)) {
        throw new Error(`cannot open ${path}`);
      }
      return { id: path, axes: [] };
    },
    fetchPlane: async (id: string) => ({ width: files[id]!, height: 1, data: new Float32Array(files[id]!) }),
  } as unknown as SpectrumDataProvider;
}

describe("readFrames", () => {
  it("numbers template files", () => {
    expect(frameFile("a/t%03d.ft2", 7)).toBe("a/t007.ft2");
    expect(frameFile("a/t%d.ft2", 12)).toBe("a/t12.ft2");
    expect(frameFile("a/t.ft2", 1)).toBeNull();
  });

  it("reads a series of 2D files up to the first missing number", async () => {
    const frames = await readFrames(provider({ "t001.ft2": 4, "t002.ft2": 4, "t004.ft2": 4 }), "t%03d.ft2");
    expect(frames).toHaveLength(2);
  });

  it("refuses frames of different sizes and reports the template's error", async () => {
    await expect(readFrames(provider({ "t001.ft2": 4, "t002.ft2": 5 }), "t%03d.ft2")).rejects.toThrow("unlike the frames");
    await expect(readFrames(provider({}), "t%03d.ft2")).rejects.toThrow("cannot open t%03d.ft2");
  });
});
