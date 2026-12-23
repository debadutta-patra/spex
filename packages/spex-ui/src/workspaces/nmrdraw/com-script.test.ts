import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { dirname, joinPath, relativePath } from "../../state/paths";
import {
  buildTrialScript,
  cshQuote,
  fmtPhase,
  lineDiff,
  parseComPipelines,
  psForDim,
  scriptInput,
  splitArgs,
  trialChainFromScript,
  trialRowExt,
} from "./com-script";

// spex-runner script_ast's own test script.
const SCRIPT = `#!/bin/csh
# user comment: keep me  -fn PS -p0 1
nmrPipe -in test.fid \\
| nmrPipe  -fn SP -off 0.5 -end 0.98 -pow 2 -c 0.5 \\
| nmrPipe  -fn ZF -auto \\
| nmrPipe  -fn FT -auto \\
| nmrPipe  -fn PS -p0 43.0  -p1 0.0 -di \\
| nmrPipe  -fn TP \\
| nmrPipe  -fn FT -auto \\
| nmrPipe  -fn PS -di \\
| nmrPipe  -fn TP \\
   -ov -out "test.ft2"   # inline comment
`;

const golden = readFileSync(new URL("../../../../../fixtures/golden/nmrproc.com", import.meta.url), "utf8");

describe("parseComPipelines", () => {
  it("follows transposes like spex-runner", () => {
    const stages = parseComPipelines(SCRIPT).flat();
    expect(stages.map((s) => s.fn)).toEqual([null, "SP", "ZF", "FT", "PS", "TP", "FT", "PS", "TP"]);
    expect(stages.filter((s) => s.fn === "PS").map((s) => s.dim)).toEqual([0, 1]);
    expect(stages[4]!.line).toBe(6);
    expect(stages.at(-1)!.args).toContain("test.ft2");
  });

  it("restarts at xyz2pipe's axis and swaps for ZTP", () => {
    const stages = parseComPipelines("xyz2pipe -in a%03d.ft3 -z | nmrPipe -fn PS -p0 1 | nmrPipe -fn ZTP | nmrPipe -fn FT\n").flat();
    // xyz2pipe -z reads Z as X; ZTP acts on Z and swaps it back.
    expect(stages.map((s) => s.dim)).toEqual([2, 2, 2, 0]);
  });
});

describe("psForDim", () => {
  it("reads the first PS stage of a dimension", () => {
    expect(psForDim(SCRIPT, 0)).toEqual({ p0: 43, p1: 0 });
    expect(psForDim(SCRIPT, 1)).toEqual({ p0: 0, p1: 0 });
    expect(psForDim(SCRIPT, 2)).toBeNull();
    expect(psForDim(golden, 1)).toEqual({ p0: 0, p1: 0 });
  });

  it("ignores PS in comments", () => {
    expect(psForDim("# nmrPipe -fn PS -p0 9\nnmrPipe -in a -fn PS -p0 2 -p1 3\n", 0)).toEqual({ p0: 2, p1: 3 });
  });
});

describe("trial chains", () => {
  it("takes the trial steps of a dimension from a script", () => {
    expect(scriptInput(SCRIPT)).toBe("test.fid");
    expect(scriptInput(golden)).toBe("2d_hypercomplex.fid");
    expect(trialChainFromScript(SCRIPT, 0)).toEqual([
      { fn: "SP", args: "-off 0.5 -end 0.98 -pow 2 -c 0.5" },
      { fn: "ZF", args: "-auto" },
      { fn: "FT", args: "-auto" },
      { fn: "PS", args: "-p0 43.0 -p1 0.0 -di" },
    ]);
    expect(trialChainFromScript(SCRIPT, 1).map((s) => s.fn)).toEqual(["FT", "PS"]);
  });

  it("renders a script like TrialChain::render", () => {
    const text = buildTrialScript({
      input: "2d_hypercomplex.fid",
      output: "spex_trial.ft1",
      steps: [
        { fn: "SP", args: "-off 0.5 -end 0.98" },
        { fn: "FT", args: "-auto" },
      ],
    });
    expect(text).toBe(
      "#!/bin/csh\n\nnmrPipe -in 2d_hypercomplex.fid \\\n" +
        "| nmrPipe -fn SP -off 0.5 -end 0.98 \\\n" +
        "| nmrPipe -fn FT -auto \\\n" +
        "   -ov -out spex_trial.ft1\n",
    );
  });

  // EXT bounds checked against NMRPipe 12.6 on fixtures/golden/2d_hypercomplex.fid:
  // each cut row, processed, equals that row of the full-plane result.
  it("cuts one complex row of complex-X data as its stored pair", () => {
    const quad = { xComplex: true, yComplex: true };
    expect(trialRowExt(1, quad)).toEqual([1, 2]);
    expect(trialRowExt(3, quad)).toEqual([5, 6]);
    const text = buildTrialScript({ input: "a.fid", output: "t.ft1", steps: [{ fn: "FT", args: "" }], row: { row: 3, ...quad } });
    expect(text).toBe(
      "#!/bin/csh\n\nnmrPipe -in a.fid \\\n| nmrPipe -fn EXT -y1 5 -yn 6 \\\n| nmrPipe -fn FT \\\n   -ov -out t.ft1\n",
    );
    expect(parseComPipelines(text).flat().map((st) => st.fn)).not.toContain("TP");
  });

  it("cuts one complex point of real-X/complex-Y data, and one row of real-Y data", () => {
    expect(trialRowExt(3, { xComplex: false, yComplex: true })).toEqual([3, 3]);
    expect(trialRowExt(3, { xComplex: true, yComplex: false })).toEqual([3, 3]);
    expect(trialRowExt(3, { xComplex: false, yComplex: false })).toEqual([3, 3]);
    const text = buildTrialScript({
      input: "a.ft1",
      output: "t.ft1",
      steps: [{ fn: "POLY", args: "-auto" }],
      row: { row: 3, xComplex: false, yComplex: true },
    });
    expect(text).toContain("nmrPipe -in a.ft1 \\\n| nmrPipe -fn EXT -y1 3 -yn 3 \\\n| nmrPipe -fn POLY -auto \\\n");
    expect(() => trialRowExt(0, { xComplex: true, yComplex: true })).toThrow(/at least 1/);
  });

  it("refuses other functions, shell syntax and I/O flags", () => {
    const base = { input: "a.fid", output: "t.ft1" };
    expect(() => buildTrialScript({ ...base, steps: [{ fn: "TP" as never, args: "" }] })).toThrow(/not allowed/);
    expect(() => buildTrialScript({ ...base, steps: [{ fn: "EM", args: "-lb 5; rm -rf x" }] })).toThrow(/not allowed/);
    expect(() => buildTrialScript({ ...base, steps: [{ fn: "EM", args: "-lb `date`" }] })).toThrow(/not allowed/);
    expect(() => buildTrialScript({ ...base, steps: [{ fn: "EM", args: "-out x" }] })).toThrow(/not allowed/);
    expect(() => buildTrialScript({ ...base, steps: [] })).toThrow(/empty/);
  });
});

describe("formatting helpers", () => {
  it("prints phases like fmt_phase", () => {
    expect(fmtPhase(37.5)).toBe("37.5");
    expect(fmtPhase(-112)).toBe("-112.0");
    expect(fmtPhase(0.123456)).toBe("0.1235");
    expect(fmtPhase(-0.00001)).toBe("0.0");
  });

  it("quotes like csh_quote and splits arguments", () => {
    expect(cshQuote("a/b.fid")).toBe("a/b.fid");
    expect(cshQuote("a b")).toBe("'a b'");
    expect(cshQuote("it's")).toBe("'it'\\''s'");
    expect(splitArgs("-off 0.5  'x y'")).toEqual(["-off", "0.5", "x y"]);
    expect(() => buildTrialScript({ input: "a", output: "b", steps: [{ fn: "EM", args: "-lb '5'" }] })).toThrow(/not allowed/);
  });

  it("splits and joins paths", () => {
    expect(dirname("cube3d/test%03d.ft3")).toBe("cube3d");
    expect(dirname("2d_real.ft2")).toBe("");
    expect(dirname("/a")).toBe("/");
    expect(joinPath("", "nmrproc.com")).toBe("nmrproc.com");
    expect(joinPath("sub/", "x")).toBe("sub/x");
    expect(joinPath("sub", "/abs")).toBe("/abs");
  });

  it("relativePath gives a chooser's answer relative to the script's directory", () => {
    expect(relativePath("e2e/hsqc", "e2e/hsqc/mask.fid")).toBe("mask.fid");
    expect(relativePath("e2e/hsqc", "e2e/hsqc/mask/test001.fid")).toBe("mask/test001.fid");
    expect(relativePath("e2e/hsqc", "e2e/other/nuslist")).toBe("../other/nuslist");
    expect(relativePath("", "hsqc/nuslist")).toBe("hsqc/nuslist");
    expect(relativePath("hsqc", "nuslist")).toBe("../nuslist");
    expect(relativePath("/data/hsqc", "/data/hsqc/./mask.fid")).toBe("mask.fid");
    expect(relativePath("/data/hsqc", "/elsewhere/x.fid")).toBe("../../elsewhere/x.fid");
    // Mixed forms (or `..` in either) are left alone.
    expect(relativePath("hsqc", "/data/x.fid")).toBe("/data/x.fid");
    expect(relativePath("/data", "hsqc/x.fid")).toBe("hsqc/x.fid");
    expect(relativePath("a/../b", "b/x")).toBe("b/x");
    for (const [dir, file] of [["e2e/hsqc", "e2e/hsqc/a/b.fid"], ["e2e/hsqc", "e2e/x.fid"], ["/a/b", "/c/d"]] as const) {
      expect(joinPath(dir, relativePath(dir, file)).split("/").reduce<string[]>((acc, s) => (s === ".." ? acc.slice(0, -1) : [...acc, s]), []).join("/")).toBe(file);
    }
  });
});

describe("lineDiff", () => {
  it("lists changed lines, or null when lines were added", () => {
    expect(lineDiff("a\nb\nc", "a\nB\nc")).toEqual([{ line: 1, old: "b", new: "B" }]);
    expect(lineDiff("a", "a")).toEqual([]);
    expect(lineDiff("a", "a\nb")).toBeNull();
  });
});
