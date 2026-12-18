import { readFileSync } from "node:fs";

import type { AxisMetadata } from "@spex/protocol";
import { describe, expect, it } from "vitest";

import { autoP0Text, autoPhaseBlock, autoPhaseRegion, coordIndex, nativeAutoPhase, parseCoord, widthPoints, zeroBand } from "./autophase";

/** The X axis of fixtures/golden/autophase/hsqc_band.ft2 (HN, 1024 points). */
const hn: AxisMetadata = { label: "HN", size: 1024, swHz: 9615.38, origHz: 3365.49, obsMhz: 800.13, complex: false, domain: "freq" };
const n15 = { size: 32, swHz: 2432.0, origHz: 7000.0, obsMhz: 81.08 };

describe("auto-phase regions", () => {
  it("defaults from the X label as basicAutoPhase.com does", () => {
    expect(autoPhaseRegion("HN")).toEqual({ x1: "15%", xn: "45%", y1: "33%", yn: "66%" });
    expect(autoPhaseRegion("hn2")).toMatchObject({ x1: "15%", xn: "45%" });
    expect(autoPhaseRegion("H1")).toMatchObject({ x1: "55%", xn: "95%" });
    expect(autoPhaseRegion(undefined)).toMatchObject({ x1: "55%", xn: "95%" });
  });

  it("resolves coordinates to the points phaseNMR uses", () => {
    // fixtures/golden/autophase/results.tsv: -ix1 15% -ixn 45% on 1024 points is 154..461.
    expect(coordIndex("15%", hn)).toBe(154);
    expect(coordIndex("45%", hn)).toBe(461);
    expect(coordIndex("33%", n15)).toBe(11);
    expect(coordIndex("66%", n15)).toBe(21);
    expect(coordIndex("42", hn)).toBe(42);
    expect(coordIndex("42pts", hn)).toBe(42);
    // ppm and Hz invert invariant 3's axis math: the first point is the highest ppm.
    const firstPpm = (hn.origHz + (hn.swHz / hn.size) * (hn.size - 1)) / hn.obsMhz;
    expect(coordIndex(`${firstPpm}ppm`, hn)).toBe(1);
    expect(coordIndex(`${hn.origHz}Hz`, hn)).toBe(1024);
    // phaseNMR's default region "0" folds to the last point.
    expect(coordIndex("0", hn)).toBe(1024);
    expect(coordIndex("8.5 ppm", hn)).not.toBeNull();
    expect(coordIndex("abc", hn)).toBeNull();
    expect(parseCoord("1e1%")).toEqual({ value: 10, unit: "%" });
  });

  it("reads widths in points", () => {
    expect(widthPoints("8", hn)).toBe(8);
    expect(widthPoints("2%", hn)).toBeCloseTo(20.48, 4);
    expect(widthPoints("0.1ppm", hn)).toBeCloseTo((1024 * 0.1 * 800.13) / 9615.38, 3);
  });
});

describe("nativeAutoPhase", () => {
  it("takes basicAutoPhase.com's defaults with no settings", () => {
    const { opts, solvent, ignored } = nativeAutoPhase(null, hn, n15, 0);
    expect(opts).toMatchObject({ x1: 154, xn: 461, y1: 11, yn: 21, p0First: -200, p0Last: 200, p0Step: 1, p1: 0, metric: "sumNeg" });
    expect(opts.baseline).toEqual({ kind: "auto", ord: 0, window: 8 });
    expect(opts.bdx).toBe(Math.round((1024 * 0.1 * 800.13) / 9615.38));
    expect(solvent).toBeNull();
    expect(ignored).toEqual([]);
  });

  it("uses the panel's settings, and a one-row search has no Y region", () => {
    const { opts, solvent, ignored } = nativeAutoPhase(
      { ord: 0, xz: false, mode: "rms", x1: "10", xn: "5", p0Step: "2", bx1: "900", bxn: "1000", sx1: "500", sxn: "510", xElb: "5" },
      hn,
      null,
      45,
    );
    expect(opts).toMatchObject({ x1: 5, xn: 10, p0Step: 2, p1: 45, metric: "rms" });
    expect(opts.y1).toBeUndefined();
    expect(opts.baseline).toEqual({ kind: "region", bx1: 900, bxn: 1000 });
    expect(solvent).toEqual([500, 510]);
    expect(ignored).toEqual(["-apxELB"]);
    expect(nativeAutoPhase({ ord: -1, xz: false }, hn, null, 0).opts.baseline).toEqual({ kind: "none" });
    expect(() => nativeAutoPhase({ ord: 0, xz: false, x1: "15 %%" }, hn, null, 0)).toThrow(/X start/);
  });

  it("zeroes a solvent band in every row", () => {
    const rows = new Float32Array([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(Array.from(zeroBand(rows, 4, [2, 3]))).toEqual([1, 0, 0, 4, 5, 0, 0, 8]);
    expect(Array.from(rows)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });
});

describe("autoPhaseBlock", () => {
  const script = readFileSync(
    new URL("../../../../../crates/spex-runner/tests/data/proc_script/hsqc_nmrdraw_auto.com", import.meta.url),
    "utf8",
  );

  it("keeps the script up to the line that prints the P0", () => {
    const block = autoPhaseBlock(script);
    expect(block.startsWith("#!/bin/csh\n")).toBe(true);
    expect(block).toContain("set xP0 = (`basicAutoPhase.com -in test.fid");
    expect(block.trimEnd().endsWith('nmrPrintf "Auto-Phase xP0: %.1f\\n\\n" $xP0')).toBe(true);
    // Only basicFT's header comment names the output.
    const commands = block.split("\n").filter((l) => !l.trimStart().startsWith("#"));
    expect(commands.join("\n")).not.toMatch(/nmrPipe|-out/);
  });

  it("refuses a script without auto-phase", () => {
    expect(() => autoPhaseBlock("#!/bin/csh\nnmrPipe -in test.fid -out test.ft2\n")).toThrow(/no auto-phase block/);
  });

  it("formats the P0 as nmrDraw shows it", () => {
    expect(autoP0Text(-98)).toBe("-98.0");
    expect(autoP0Text(12.34)).toBe("12.3");
  });
});
