import { describe, expect, it } from "vitest";

import { initialConversionDir, initialSpectrumPath, initialTabPath, initialWorkspace } from "./boot";

describe("initialSpectrumPath", () => {
  it("prefers ?file= and falls back to the golden 2D plane", () => {
    expect(initialSpectrumPath("?file=sub%2Fa.ft2")).toBe("sub/a.ft2");
    expect(initialSpectrumPath("")).toBe("2d_real.ft2");
    expect(initialSpectrumPath("?file=")).toBe("2d_real.ft2");
  });
});

describe("initialWorkspace", () => {
  it("starts in nmrDraw unless ?workspace=conversion|overlay|strips|plotTab", () => {
    expect(initialWorkspace("")).toBe("nmrDraw");
    expect(initialWorkspace("?workspace=conversion")).toBe("conversion");
    expect(initialWorkspace("?workspace=overlay")).toBe("overlay");
    expect(initialWorkspace("?workspace=strips")).toBe("strips");
    expect(initialWorkspace("?workspace=plotTab")).toBe("plotTab");
    expect(initialWorkspace("?workspace=seriesFit")).toBe("seriesFit");
    expect(initialWorkspace("?workspace=coupling")).toBe("coupling");
    expect(initialWorkspace("?workspace=imageStack")).toBe("imageStack");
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

describe("initialTabPath", () => {
  it("reads ?tab= and is undefined otherwise", () => {
    expect(initialTabPath("?tab=relaxation.tab")).toBe("relaxation.tab");
    expect(initialTabPath("?tab=")).toBeUndefined();
    expect(initialTabPath("")).toBeUndefined();
  });
});
