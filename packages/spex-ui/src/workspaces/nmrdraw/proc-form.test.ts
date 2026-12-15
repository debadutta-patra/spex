import type { ProcAxis, ProcParams } from "@spex/protocol";
import { describe, expect, it } from "vitest";

import {
  axisKeys,
  dimAxisKey,
  intText,
  isCoord,
  isFid,
  isNotFound,
  isNum,
  optionalInt,
  phaseOf,
  planeChoiceOf,
  planeChoices,
  sameParams,
  samePath,
  scriptFiles,
  setBaseline,
  setExtract,
  setFirstPoint,
  setLp,
  setWindow,
  updateApod,
  updateAxis,
  validate,
  withPhase,
} from "./proc-form";

/** spex-runner `AxisProc::indirect`. */
function indirect(off: string): ProcAxis {
  return {
    sol: false,
    lp: null,
    apod: { window: "SP", q1: off, q2: "0.95", q3: "1", elb: "0.0", glb: "0.0", goff: "0.0", c: null },
    zf: { mode: "zf", count: 1, auto: true },
    ft: { neg: false, alt: false, auto: false },
    p0: "0.0",
    p1: "0.0",
    ext: null,
    baseline: null,
  };
}

/** basicFT2's defaults for an HN-detected FID (`ProcParams::defaults`). */
function defaults2d(): ProcParams {
  return {
    input: "test.fid",
    output: "test.ft2",
    x: {
      ...indirect("0.5"),
      sol: true,
      apod: { ...indirect("0.5").apod, q3: "2" },
      ext: { x1: "3%", xn: "47%", sw: true },
      baseline: { ord: null },
    },
    y: indirect("0.5"),
    z: null,
    intermediate: null,
    exchangeYz: false,
  };
}

function defaults3d(): ProcParams {
  return {
    ...defaults2d(),
    input: "fid/test%03d.fid",
    output: "ft/test%03d.ft3",
    y: indirect("0.50"),
    z: indirect("0.50"),
    intermediate: "ft2/test%05d.ft2",
  };
}

describe("axes", () => {
  it("lists X and Y for 2D, and Z when the script is 3D", () => {
    expect(axisKeys(defaults2d())).toEqual(["x", "y"]);
    expect(axisKeys(defaults3d())).toEqual(["x", "y", "z"]);
  });

  it("updates one axis without touching the others, and leaves a missing Z alone", () => {
    const p = defaults2d();
    const q = updateAxis(p, "y", (a) => ({ ...a, ft: { ...a.ft, neg: true } }));
    expect(q.y.ft.neg).toBe(true);
    expect(q.x).toBe(p.x);
    expect(p.y.ft.neg).toBe(false);
    expect(updateAxis(p, "z", (a) => ({ ...a, sol: true }))).toBe(p);
  });
});

describe("window", () => {
  it("resets q1..q3 to the new window's defaults and keeps the rest", () => {
    const p = updateApod(defaults2d(), "x", { elb: "1.0" });
    const em = setWindow(p, "x", "EM");
    expect(em.x.apod).toMatchObject({ window: "EM", q1: "5.0", q2: "0.0", q3: "0.0", elb: "1.0" });
    // Back to SP: basicFT's power (2 on X, 1 on Y/Z).
    expect(setWindow(em, "x", "SP").x.apod).toMatchObject({ window: "SP", q1: "0.5", q2: "0.95", q3: "2" });
    expect(setWindow(setWindow(p, "y", "GM"), "y", "SP").y.apod.q3).toBe("1");
    // Choosing the same window keeps the typed values.
    expect(setWindow(p, "x", "SP")).toBe(p);
  });

  it("maps an empty first-point field to Auto (null)", () => {
    const p = setFirstPoint(defaults2d(), "y", " 1.0 ");
    expect(p.y.apod.c).toBe("1.0");
    expect(setFirstPoint(p, "y", "").y.apod.c).toBeNull();
  });
});

describe("optional stages", () => {
  it("toggles EXT on X, keeping the typed region", () => {
    const off = setExtract(defaults2d(), false);
    expect(off.x.ext).toBeNull();
    expect(setExtract(off, true).x.ext).toEqual({ x1: "0%", xn: "100%", sw: true });
    const p = defaults2d();
    expect(setExtract(p, true).x.ext).toBe(p.x.ext);
  });

  it("toggles POLY per axis and LP only on indirect axes", () => {
    const p = setBaseline(defaults3d(), "z", true);
    expect(p.z?.baseline).toEqual({ ord: null });
    expect(setBaseline(p, "x", false).x.baseline).toBeNull();
    const lp = setLp(p, "y", true);
    expect(lp.y.lp).toEqual({ fb: true, pred: null, ord: null });
    expect(setLp(lp, "y", false).y.lp).toBeNull();
    expect(setLp(p, "x", true)).toBe(p);
  });

  it("reads optional whole numbers", () => {
    expect(optionalInt("4")).toBe(4);
    expect(optionalInt(" ")).toBeNull();
    expect(optionalInt("2.5")).toBeNull();
    expect(optionalInt("-1")).toBeNull();
    expect(intText(null)).toBe("");
    expect(intText(3)).toBe("3");
  });
});

describe("phase", () => {
  it("maps dimensions to axes", () => {
    expect(dimAxisKey(defaults2d(), 0)).toBe("x");
    expect(dimAxisKey(defaults2d(), 1)).toBe("y");
    expect(dimAxisKey(defaults2d(), 2)).toBeNull();
    expect(dimAxisKey(defaults3d(), 2)).toBe("z");
  });

  it("writes PS in spex-runner's fmt_phase form and reads it back", () => {
    const p = withPhase(defaults2d(), 0, -98, 12.34567);
    expect(p.x.p0).toBe("-98.0");
    expect(p.x.p1).toBe("12.3457");
    expect(phaseOf(p, 0)).toEqual({ p0: -98, p1: 12.3457 });
    expect(withPhase(p, 0, -98.00001, 12.3457)).toBe(p);
    expect(withPhase(p, 2, 1, 1)).toBe(p);
    expect(phaseOf(updateAxis(p, "y", (a) => ({ ...a, p0: "abc" })), 1)).toBeNull();
  });
});

describe("validate", () => {
  it("accepts the defaults", () => {
    expect(validate(defaults2d())).toEqual([]);
    expect(validate(defaults3d())).toEqual([]);
  });

  it("reports the fields the backend would refuse", () => {
    let p = updateApod(defaults2d(), "x", { q1: "0.5x", c: "auto" });
    p = updateAxis(p, "x", (a) => ({ ...a, p1: "", ext: { x1: "3%", xn: "10.5 ppm", sw: true } }));
    p = { ...p, output: " " };
    expect(validate(p)).toEqual([
      "Output: not a usable path",
      'X window q1: "0.5x" is not a number',
      'X P1: "" is not a number',
      'X first point: "auto" is not a number',
      'X extract xn: "10.5 ppm" is not a number with an optional %, ppm, Hz or pts',
    ]);
  });

  it("needs templates and a separate intermediate for 3D", () => {
    const p = { ...defaults3d(), output: "test.ft3", intermediate: "fid/test%03d.fid" };
    expect(validate(p)).toEqual([
      "Output: a 3D script needs a file template such as ft/test%03d.ft3",
      "Intermediate: must differ from the input and the output",
    ]);
  });

  it("matches spex-runner's number and coordinate rules", () => {
    expect(isNum("-98.0")).toBe(true);
    expect(isNum("1e3")).toBe(true);
    expect(isNum("")).toBe(false);
    expect(isNum("1,0")).toBe(false);
    expect(isCoord("47%")).toBe(true);
    expect(isCoord("10.5ppm")).toBe(true);
    expect(isCoord("200pts")).toBe(true);
    expect(isCoord("%")).toBe(false);
  });
});

describe("sameParams", () => {
  it("ignores key order and absent-vs-null optionals", () => {
    const a = defaults2d();
    // Reversed keys, and the null optionals left out.
    const entries = Object.entries(a).filter(([k]) => k !== "z" && k !== "intermediate");
    const reordered = Object.fromEntries(entries.reverse()) as unknown as ProcParams;
    expect(sameParams(a, reordered)).toBe(true);
    expect(sameParams(a, withPhase(a, 1, 90, 0))).toBe(false);
    expect(sameParams(null, null)).toBe(true);
    expect(sameParams(a, null)).toBe(false);
  });
});

describe("paths and data", () => {
  it("resolves the script's input and output next to it", () => {
    expect(scriptFiles("hnco/nmrproc.com", defaults3d())).toEqual({ fid: "hnco/fid/test%03d.fid", ft: "hnco/ft/test%03d.ft3" });
    expect(scriptFiles("nmrproc.com", defaults2d())).toEqual({ fid: "test.fid", ft: "test.ft2" });
    expect(scriptFiles("/data/x/nmrproc.com", { ...defaults2d(), output: "/abs/out.ft2" }).ft).toBe("/abs/out.ft2");
    expect(samePath("./a//b/./c.fid", "a/b/c.fid")).toBe(true);
    expect(samePath("a/b.fid", "a/c.fid")).toBe(false);
  });

  it("tells a FID from processed data and offers the planes it has", () => {
    const axis = (domain: "time" | "freq", size: number) => ({ domain, size }) as never;
    expect(isFid({ axes: [axis("time", 512), axis("time", 128)] })).toBe(true);
    expect(isFid({ axes: [axis("freq", 512), axis("time", 128)] })).toBe(false);
    expect(planeChoices({ axes: [axis("freq", 512), axis("freq", 128)] })).toEqual({ xy: true, xz: false, yz: false });
    expect(planeChoices({ axes: [axis("freq", 512), axis("freq", 128), axis("freq", 64)] })).toEqual({ xy: true, xz: true, yz: true });
    expect(planeChoices({ axes: [axis("freq", 512), axis("freq", 128), axis("freq", 1)] })).toEqual({ xy: true, xz: false, yz: false });
    expect(planeChoices(null)).toEqual({ xy: false, xz: false, yz: false });
    expect(planeChoiceOf({ xAxis: 1, yAxis: 2 })).toBe("yz");
    expect(planeChoiceOf({ xAxis: 1, yAxis: 0 })).toBeNull();
  });

  it("recognises a missing file from either transport", () => {
    expect(isNotFound(Object.assign(new Error("HTTP 404"), { status: 404 }))).toBe(true);
    expect(isNotFound("No such file or directory (os error 2)")).toBe(true);
    expect(isNotFound(new Error("HTTP 500 from /api"))).toBe(false);
  });
});
