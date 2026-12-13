import { SPEX_VERSION } from "@spex/ui";
import { describe, expect, it } from "vitest";

import { bootInfo, initialConversionDir, initialSpectrumPath, initialWorkspace } from "./boot";

describe("bootInfo", () => {
  it("names the web shell and the shared UI version", () => {
    expect(bootInfo()).toBe(`spex web shell v${SPEX_VERSION}`);
  });
});

describe("initialSpectrumPath", () => {
  it("prefers ?file= and falls back to the golden 2D plane", () => {
    expect(initialSpectrumPath("?file=sub%2Fa.ft2")).toBe("sub/a.ft2");
    expect(initialSpectrumPath("")).toBe("2d_real.ft2");
    expect(initialSpectrumPath("?file=")).toBe("2d_real.ft2");
  });
});

describe("initialWorkspace", () => {
  it("starts in nmrDraw unless ?workspace=conversion", () => {
    expect(initialWorkspace("")).toBe("nmrDraw");
    expect(initialWorkspace("?workspace=conversion")).toBe("conversion");
    expect(initialWorkspace("?workspace=bogus")).toBe("nmrDraw");
  });
});

describe("initialConversionDir", () => {
  it("reads ?dir= and is undefined otherwise", () => {
    expect(initialConversionDir("?dir=bruker_2d")).toBe("bruker_2d");
    expect(initialConversionDir("?dir=")).toBeUndefined();
    expect(initialConversionDir("")).toBeUndefined();
  });
});
