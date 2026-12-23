import { describe, expect, it } from "vitest";

import { baseName, besideFile, dirname, forwardSlashes, isAbsolutePath, joinPath, relativePath } from "./paths";

describe("Unix and server paths", () => {
  it("splits and joins", () => {
    expect(dirname("cube3d/test%03d.ft3")).toBe("cube3d");
    expect(dirname("2d_real.ft2")).toBe("");
    expect(dirname("/a")).toBe("/");
    expect(baseName("a/b/c.fid")).toBe("c.fid");
    expect(joinPath("", "nmrproc.com")).toBe("nmrproc.com");
    expect(joinPath("sub/", "x")).toBe("sub/x");
    expect(joinPath("sub", "/abs")).toBe("/abs");
    expect(besideFile("a/b/t.tab", "fit")).toBe("a/b/fit");
    expect(besideFile("t.tab", "fit")).toBe("fit");
    expect(besideFile("/t.tab", "fit")).toBe("/fit");
  });

  it("leaves a backslash in a name alone", () => {
    expect(forwardSlashes("data/a\\b.ft2")).toBe("data/a\\b.ft2");
    expect(baseName("/data/a\\b.ft2")).toBe("a\\b.ft2");
  });
});

describe("Windows paths", () => {
  it("knows an absolute one", () => {
    for (const p of ["C:/data/a.ft2", "C:\\data\\a.ft2", "//nmr/share/a.ft2", "\\\\nmr\\share\\a.ft2"]) {
      expect(isAbsolutePath(p)).toBe(true);
    }
    expect(isAbsolutePath("data/a.ft2")).toBe(false);
    expect(isAbsolutePath("C:a.ft2")).toBe(false);
  });

  it("splits and joins, whichever separator was typed", () => {
    expect(dirname("C:/data/a.ft2")).toBe("C:/data");
    expect(dirname("C:\\data\\a.ft2")).toBe("C:/data");
    expect(dirname("C:/a.ft2")).toBe("C:/");
    expect(baseName("C:\\data\\a.ft2")).toBe("a.ft2");
    expect(joinPath("C:/", "nmrproc.com")).toBe("C:/nmrproc.com");
    expect(joinPath("C:/data", "D:/x.fid")).toBe("D:/x.fid");
    expect(besideFile("C:/a.ft2", "spex_fit")).toBe("C:/spex_fit");
  });

  it("gives relative paths on one drive only", () => {
    expect(relativePath("C:/data/hsqc", "C:/data/hsqc/mask/test001.fid")).toBe("mask/test001.fid");
    expect(relativePath("C:/data/hsqc", "c:\\data\\other\\nuslist")).toBe("../other/nuslist");
    expect(relativePath("C:/data", "D:/data/x.fid")).toBe("D:/data/x.fid");
    expect(relativePath("C:/data", "x.fid")).toBe("x.fid");
  });
});
