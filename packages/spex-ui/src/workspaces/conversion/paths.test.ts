import { describe, expect, it } from "vitest";

import { baseName, joinPath } from "./paths";

describe("joinPath", () => {
  it("resolves script-relative paths against the directory", () => {
    expect(joinPath("bruker_2d", "./test.fid")).toBe("bruker_2d/test.fid");
    expect(joinPath("bruker_2d/", "fid.com")).toBe("bruker_2d/fid.com");
    expect(joinPath("/data/exp/1", "./fid/test%03d.fid")).toBe("/data/exp/1/fid/test%03d.fid");
    expect(joinPath("", "./test.fid")).toBe("test.fid");
    expect(joinPath(".", "test.fid")).toBe("test.fid");
  });

  it("keeps absolute paths", () => {
    expect(joinPath("bruker_2d", "/tmp/out.fid")).toBe("/tmp/out.fid");
    expect(joinPath("C:\\data", "D:\\out.fid")).toBe("D:\\out.fid");
  });
});

describe("baseName", () => {
  it("returns the last segment", () => {
    expect(baseName("a/b/c.fid")).toBe("c.fid");
    expect(baseName("a/b/")).toBe("b");
    expect(baseName("c.fid")).toBe("c.fid");
  });
});
