import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  buildTrialScript,
  cshQuote,
  dirname,
  fmtPhase,
  joinPath,
  lineDiff,
  parseComPipelines,
  psForDim,
  scriptInput,
  splitArgs,
  trialChainFromScript,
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

  it("deletes the Y imaginaries at the end for complex-Y input", () => {
    const text = buildTrialScript({ input: "a.fid", output: "t.ft1", steps: [{ fn: "FT", args: "" }], realY: true });
    expect(text).toContain(
      "| nmrPipe -fn FT \\\n| nmrPipe -fn TP \\\n| nmrPipe -fn PS -p0 0.0 -p1 0.0 -di \\\n| nmrPipe -fn TP \\\n   -ov -out t.ft1\n",
    );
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
});

describe("lineDiff", () => {
  it("lists changed lines, or null when lines were added", () => {
    expect(lineDiff("a\nb\nc", "a\nB\nc")).toEqual([{ line: 1, old: "b", new: "B" }]);
    expect(lineDiff("a", "a")).toEqual([]);
    expect(lineDiff("a", "a\nb")).toBeNull();
  });
});
