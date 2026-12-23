import type { ProcAxis, ProcParams } from "@spex/protocol";
import { describe, expect, it } from "vitest";

import { baseName } from "../../state/paths";
import {
  axisKeys,
  dimAxisKey,
  intText,
  isCoord,
  isFid,
  isNotFound,
  isNum,
  optionalInt,
  ownsPath,
  phaseOf,
  projectionDir,
  projectionFiles,
  planeChoiceOf,
  planeChoices,
  sameParams,
  samePath,
  scriptFiles,
  scriptIo,
  BASELINES,
  baselineChoice,
  canTakeXyPlane,
  defaultParmPath,
  LP_MODES,
  mergeLoaded,
  mirrorMode,
  parmScriptName,
  phasePresets,
  REGION_PRESETS,
  scriptNameProblem,
  setBaseline,
  setBaselineChoice,
  setExtract,
  setRegion,
  shapeOf,
  toXyPlane,
  planeAxes,
  planeCoords,
  withScriptName,
  setFirstPoint,
  setLp,
  setWindow,
  updateApod,
  updateAxis,
  validate,
  formChanged,
  setAutoPhase,
  validateAutoPhase,
  withPhase,
  withXP0,
} from "./proc-form";

/** spex-runner `AxisProc::indirect`. */
function indirect(off: string): ProcAxis {
  return {
    sol: "none",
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
      sol: "sol",
      apod: { ...indirect("0.5").apod, q3: "2" },
      ext: { x1: "3%", xn: "47%", sw: true },
      baseline: { ord: null },
    },
    y: indirect("0.5"),
    z: null,
    intermediate: null,
    exchangeYz: false,
    exchangeYa: false,
    pseudo3d: false,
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
    expect(q.y!.ft.neg).toBe(true);
    expect(q.x).toBe(p.x);
    expect(p.y!.ft.neg).toBe(false);
    expect(updateAxis(p, "z", (a) => ({ ...a, sol: "sol" }))).toBe(p);
  });
});

describe("window", () => {
  it("resets q1..q3 to the new window's defaults and keeps the rest", () => {
    const p = updateApod(defaults2d(), "x", { elb: "1.0" });
    const em = setWindow(p, "x", "EM");
    expect(em.x.apod).toMatchObject({ window: "EM", q1: "5.0", q2: "0.0", q3: "0.0", elb: "1.0" });
    // Back to SP: basicFT's power (2 on X, 1 on Y/Z).
    expect(setWindow(em, "x", "SP").x.apod).toMatchObject({ window: "SP", q1: "0.5", q2: "0.95", q3: "2" });
    expect(setWindow(setWindow(p, "y", "GM"), "y", "SP").y!.apod.q3).toBe("1");
    // Choosing the same window keeps the typed values.
    expect(setWindow(p, "x", "SP")).toBe(p);
  });

  it("maps an empty first-point field to Auto (null)", () => {
    const p = setFirstPoint(defaults2d(), "y", " 1.0 ");
    expect(p.y!.apod.c).toBe("1.0");
    expect(setFirstPoint(p, "y", "").y!.apod.c).toBeNull();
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
    expect(lp.y!.lp).toEqual({ mode: "fb", pred: null, ord: 8 });
    expect(setLp(lp, "y", false).y!.lp).toBeNull();
    expect(setLp(p, "x", true)).toBe(p);
    // basicFT's LP output names, while any LP is on.
    expect(lp.output).toBe("lp/test%03d.ft3");
    expect(setLp(setLp(lp, "z", true), "y", false).output).toBe("lp/test%03d.ft3");
    expect(setLp(lp, "y", false).output).toBe("ft/test%03d.ft3");
    expect(setLp(defaults2d(), "y", true).output).toBe("lp.ft2");
    expect(setLp({ ...defaults2d(), output: "mine.ft2" }, "y", true).output).toBe("mine.ft2");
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

describe("nmrDraw menus", () => {
  it("lists every shape's axes", () => {
    const one: ProcParams = { ...defaults2d(), y: null, output: "test.ft1" };
    expect(axisKeys(one)).toEqual(["x"]);
    expect(shapeOf(one)).toBe("1D");
    expect(shapeOf(defaults2d())).toBe("2D");
    expect(shapeOf(defaults3d())).toBe("3D");
    const four: ProcParams = { ...defaults3d(), a: indirect("0.50"), output: "ft/test%04d.ft4" };
    expect(axisKeys(four)).toEqual(["x", "y", "z", "a"]);
    expect(shapeOf(four)).toBe("4D");
    expect(shapeOf({ ...defaults2d(), pseudo3d: true })).toBe("pseudo-3D");
    expect(dimAxisKey(four, 3)).toBe("a");
  });

  it("maps the baseline menu to POLY -auto orders", () => {
    const p = defaults2d();
    expect(baselineChoice(p.x)).toBe("auto");
    expect(baselineChoice(p.y!)).toBe("none");
    const q = setBaselineChoice(p, "y", "2");
    expect(q.y!.baseline).toEqual({ ord: 2 });
    expect(baselineChoice(q.y!)).toBe("2");
    expect(setBaselineChoice(q, "x", "none").x.baseline).toBeNull();
    expect(setBaselineChoice(q, "x", "auto").x.baseline).toEqual({ ord: null });
    expect(BASELINES.map((b) => b.label)).toEqual(["None", "ord=0", "ord=1", "ord=2", "ord=3", "ord=4", "POLY -auto"]);
    // An order the menu lacks still shows (as POLY -auto's entry).
    expect(baselineChoice({ ...p.x, baseline: { ord: 7 } })).toBe("auto");
  });

  it("has nmrDraw's phase and region presets, Auto on X only", () => {
    expect(phasePresets("x").map(([a, b]) => `${a} ${b}`)).toEqual([
      "0.0 0.0",
      "Auto 0.0",
      "90.0 0.0",
      "-90.0 0.0",
      "-90.0 180.0",
      "-45.0 180.0",
      "-135.0 180.0",
      "-180.0 360.0",
    ]);
    expect(phasePresets("y").some(([a]) => a === "Auto")).toBe(false);
    expect(phasePresets("y")).toHaveLength(7);
    expect(REGION_PRESETS).toHaveLength(12);
    expect(setRegion(setExtract(defaults2d(), false), "11.5ppm", "5.5ppm").x.ext).toEqual({
      x1: "11.5ppm",
      xn: "5.5ppm",
      sw: true,
    });
  });

  it("picks nmrDraw's mirror LP mode from P1", () => {
    expect(mirrorMode("180.0")).toBe("ps90-180");
    expect(mirrorMode("0.0")).toBe("ps0-0");
    expect(mirrorMode("360")).toBe("ps0-0");
    expect(LP_MODES.map((m) => m.value)).toContain("ps90-180");
  });

  it("accepts Auto as X P0 only", () => {
    const p = updateAxis(defaults2d(), "x", (a) => ({ ...a, p0: "Auto" }));
    expect(validate(p)).toEqual([]);
    expect(validate(updateAxis(p, "y", (a) => ({ ...a, p0: "Auto" })))).toEqual(['Y P0: "Auto" is not a number']);
  });

  it("checks pseudo-3D templates and exchanges", () => {
    expect(validate({ ...defaults2d(), pseudo3d: true })).toEqual([
      "Input: a pseudo-3D script needs a file template such as ft/test%03d.ft2",
      "Output: a pseudo-3D script needs a file template such as ft/test%03d.ft2",
    ]);
    expect(validate({ ...defaults3d(), exchangeYz: true, exchangeYa: true })).toContain("Exchange Y with Z or with A, not both");
  });
});

describe("settings", () => {
  it("renames the script in its directory and checks the name", () => {
    expect(withScriptName("hsqc/nmrproc.com", "my_ft.com")).toBe("hsqc/my_ft.com");
    expect(withScriptName("nmrproc.com", "a.com")).toBe("a.com");
    expect(baseName("hsqc/nmrproc.com")).toBe("nmrproc.com");
    expect(scriptNameProblem("a/b.com")).not.toBeNull();
    expect(scriptNameProblem(" ")).not.toBeNull();
    expect(scriptNameProblem("my_ft.com")).toBeNull();
    expect(defaultParmPath("hsqc/nmrproc.com")).toBe("hsqc/procParm.txt");
  });

  it("takes a parameter file's script name, except nmrDraw's default", () => {
    expect(parmScriptName("nmr_ft.com", "hsqc/nmrproc.com")).toBeNull();
    expect(parmScriptName("my_ft.com", "hsqc/nmrproc.com")).toBe("my_ft.com");
    expect(parmScriptName("nmrproc.com", "hsqc/nmrproc.com")).toBeNull();
    expect(parmScriptName(null, "hsqc/nmrproc.com")).toBeNull();
    expect(parmScriptName("../x.com", "hsqc/nmrproc.com")).toBeNull();
  });

  it("keeps the form's auto-phase options when a file keeps X P0 Auto", () => {
    const auto = updateAxis(defaults2d(), "x", (a) => ({ ...a, p0: "Auto" }));
    const current: ProcParams = { ...auto, autophase: { ord: 0, xz: false, mode: "rms" } };
    expect(mergeLoaded(auto, current).autophase).toEqual({ ord: 0, xz: false, mode: "rms" });
    expect(mergeLoaded(defaults2d(), current).autophase).toBeUndefined();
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

  it("takes a hand-edited script's own input and output", () => {
    // The golden nmrproc.com: one line, its output after `-ov`.
    const text =
      "#!/bin/csh\n\n# -out not.this\nnmrPipe -in 2d_hypercomplex.fid | nmrPipe -fn FT -auto | nmrPipe -fn TP   -ov -out 2d_processed.ft2\n";
    expect(scriptFiles("data/nmrproc.com", defaults2d(), text)).toEqual({
      fid: "data/2d_hypercomplex.fid",
      ft: "data/2d_processed.ft2",
    });
    // Continued lines and several -out: the last one is the result.
    const multi = "xyz2pipe -in fid/test%03d.fid -x \\\n| nmrPipe -fn FT -out tmp.ft1 -ov\nnmrPipe -in tmp.ft1 \\\n  -out ft/test%03d.ft3 -ov\n";
    expect(scriptIo(multi)).toEqual({ input: "fid/test%03d.fid", output: "ft/test%03d.ft3" });
    // Shell variables and no text: the form's names stay.
    expect(scriptFiles("nmrproc.com", defaults2d(), "nmrPipe -in $in -out $out\n")).toEqual({ fid: "test.fid", ft: "test.ft2" });
    expect(scriptFiles("nmrproc.com", defaults2d(), null)).toEqual({ fid: "test.fid", ft: "test.ft2" });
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

  it("names a 3D/4D script's projections as proj3D.tcl/proj4D.tcl -axis -outDir ftproj do", () => {
    const d2 = defaults2d();
    const d3: ProcParams = { ...d2, z: indirect("0.5"), output: "ft/test%03d.ft3" };
    const d4: ProcParams = { ...d3, a: indirect("0.5"), output: "ft/test%02d%03d.ft4" };
    expect(projectionFiles("hnco/nmrproc.com", d2)).toBeNull();
    expect(projectionFiles("hnco/nmrproc.com", { ...d2, pseudo3d: true })).toBeNull();
    expect(projectionFiles("hnco/nmrproc.com", d3)).toEqual([
      { pair: "XY", path: "hnco/ftproj/projXY.dat" },
      { pair: "XZ", path: "hnco/ftproj/projXZ.dat" },
      { pair: "YZ", path: "hnco/ftproj/projYZ.dat" },
    ]);
    expect(projectionFiles("nmrproc.com", d4)?.map((f) => f.pair)).toEqual(["XY", "XZ", "XA", "YZ", "YA", "ZA"]);
    expect(projectionDir("/data/hnco/nmrproc.com")).toBe("/data/hnco/ftproj");
    expect(ownsPath("hnco/nmrproc.com", d3, "hnco/ftproj/projXZ.dat")).toBe(true);
    expect(ownsPath("hnco/nmrproc.com", d3, "./hnco/ft/test%03d.ft3")).toBe(true);
    expect(ownsPath("hnco/nmrproc.com", d3, "hnco/other.ft2")).toBe(false);
    // A hand-edited script owns the files it names, not the form's defaults.
    const hand = "nmrPipe -in 2d_hypercomplex.fid | nmrPipe -fn FT -auto -ov -out 2d_processed.ft2\n";
    expect(ownsPath("data/nmrproc.com", defaults2d(), "data/2d_processed.ft2", hand)).toBe(true);
    expect(ownsPath("data/nmrproc.com", defaults2d(), "data/test.ft2", hand)).toBe(false);
  });

  it("recognises a missing file from either transport", () => {
    expect(isNotFound(Object.assign(new Error("HTTP 404"), { status: 404 }))).toBe(true);
    expect(isNotFound("No such file or directory (os error 2)")).toBe(true);
    expect(isNotFound(new Error("HTTP 500 from /api"))).toBe(false);
  });
});

describe("auto-phase options (P1-21)", () => {
  const auto = (): ProcParams => withXP0(defaults2d(), "Auto");

  it("sets options, and an emptied field goes back to the default", () => {
    const p = setAutoPhase(auto(), { mode: "rms", x1: "10%" });
    expect(p.autophase).toEqual({ ord: 0, xz: false, mode: "rms", x1: "10%" });
    expect(setAutoPhase(p, { x1: " " }).autophase?.x1).toBeNull();
  });

  it("validates as AutoPhaseArgs::validate does, only while X P0 is Auto", () => {
    expect(validate(setAutoPhase(auto(), { x1: "10%", p0Step: "2" }))).toEqual([]);
    const bad = setAutoPhase(auto(), { x1: "ten", p0Step: "2%", bx1: "1" });
    expect(validate(bad)).toEqual([
      'Auto-phase x1: "ten" is not a number with an optional %, ppm, Hz or pts',
      'Auto-phase p0Step: "2%" is not a number',
      "Auto-phase: give both baseline bx1 and bxn, or neither",
    ]);
    expect(validate(withXP0(bad, "0.0"))).toEqual([]);
    expect(validateAutoPhase({ ord: -2, xz: true, plane: 2 }, "2D")).toEqual([
      "Auto-phase baseline order: -2 (use -1 for no baseline, or an order of 0 or more)",
      "Auto-phase plane applies to 3D and 4D scripts only",
      "Auto-phase XZ applies to 3D scripts only",
    ]);
    expect(validateAutoPhase({ ord: 0, xz: false, y1: "10%" }, "1D")).toEqual([
      "Auto-phase: the Y options apply to 2D and up, not 1D",
    ]);
  });

  it("does not count the P0 a run found as a change to the script", () => {
    const saved = auto();
    const shown = withXP0(saved, "-98.0");
    expect(formChanged(shown, saved, "-98.0")).toBe(false);
    expect(formChanged(shown, saved, null)).toBe(true);
    expect(formChanged(withXP0(saved, "-90.0"), saved, "-98.0")).toBe(true);
    expect(formChanged({ ...shown, output: "x.ft2" }, saved, "-98.0")).toBe(true);
  });
});

describe("XY plane (basicFT2.com -xy)", () => {
  it("turns 3D parameters into one plane, keeping X and Y", () => {
    const three = updateAxis(defaults3d(), "y", (a) => ({ ...a, p1: "180" }));
    expect(canTakeXyPlane(three)).toBe(true);
    const xy = toXyPlane({ ...three, exchangeYz: true });
    expect(shapeOf(xy)).toBe("2D");
    expect(xy.input).toBe("fid/test%03d.fid");
    expect(xy.output).toBe("test.ft2");
    expect(xy.y!.p1).toBe("180");
    expect([xy.z, xy.intermediate, xy.exchangeYz]).toEqual([null, null, false]);
    expect(xy.xyPlane).toEqual({ axes: "xy", temp: "tmp_xy.fid", y: 1, z: 1, a: 1, clean: true });
    expect(validate(xy)).toEqual([]);
    expect(canTakeXyPlane(xy)).toBe(true);
  });

  it("an XZ plane takes Z's settings for its second axis; XA needs 4D (P1-31)", () => {
    const three = updateAxis(defaults3d(), "z", (a) => ({ ...a, p1: "90" }));
    const xz = toXyPlane(three, { axes: "xz", temp: "tmp_xy.fid", y: 2, z: 1, a: 1, clean: true });
    expect(shapeOf(xz)).toBe("2D");
    expect(xz.y!.p1).toBe("90");
    expect(validate(xz)).toEqual([]);
    expect(planeCoords("xz", false)).toEqual(["y"]);
    expect(planeCoords("xy", true)).toEqual(["z", "a"]);
    expect(planeCoords("xa", true)).toEqual(["y", "z"]);
    // A coordinate the plane does not have must stay 1.
    expect(validate({ ...xz, xyPlane: { ...xz.xyPlane!, z: 2 } })[0]).toMatch(/not a coordinate/);
    expect(validate({ ...xz, xyPlane: { ...xz.xyPlane!, y: 0 } })[0]).toMatch(/counts from 1/);
    const xa = { ...xz, xyPlane: { ...xz.xyPlane!, axes: "xa" as const } };
    expect(validate(xa)[0]).toMatch(/4D plane series/);
    expect(validate({ ...xa, input: "fid/test%03d%03d.fid" })).toEqual([]);
    // An older plane without axes or y is an XY plane.
    expect(planeAxes({ temp: "t.fid", z: 1, a: 1, clean: true })).toBe("xy");
  });

  it("needs a plane-series FID and planes from 1", () => {
    expect(canTakeXyPlane({ ...defaults3d(), input: "test.fid" })).toBe(false);
    expect(canTakeXyPlane(defaults2d())).toBe(false);
    const xy = toXyPlane(defaults3d());
    expect(validate({ ...xy, input: "test.fid" })[0]).toMatch(/plane series/);
    expect(validate({ ...xy, xyPlane: { ...xy.xyPlane!, a: 2 } })[0]).toMatch(/4D plane series/);
    expect(validate({ ...xy, xyPlane: { ...xy.xyPlane!, z: 0 } })[0]).toMatch(/counts from 1/);
    expect(validate({ ...xy, input: "fid/test%03d%03d.fid", xyPlane: { ...xy.xyPlane!, a: 2 } })).toEqual([]);
  });

  it("stays a plane when a parameter file is read", () => {
    const current = toXyPlane(defaults3d(), { temp: "tmp_xy.fid", z: 3, a: 1, clean: true }, "xy.ft2");
    const merged = mergeLoaded(updateAxis(defaults3d(), "x", (a) => ({ ...a, p1: "-30" })), current);
    expect(merged.xyPlane!.z).toBe(3);
    expect(merged.output).toBe("xy.ft2");
    expect(merged.x.p1).toBe("-30");
    expect(merged.z).toBeNull();
  });
});
