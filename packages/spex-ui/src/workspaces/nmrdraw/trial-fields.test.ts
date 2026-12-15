import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { TRIAL_FUNCTIONS } from "../../state/nmrdraw";
import { buildTrialScript, trialChainFromScript } from "./com-script";
import { DEFAULT_TRIAL_ARGS, readStepArgs, setStepField, setStepRaw, TRIAL_FIELDS, trialFields } from "./trial-fields";

const golden = readFileSync(new URL("../../../../../fixtures/golden/nmrproc.com", import.meta.url), "utf8");

describe("trial stage fields", () => {
  it("maps each stage's arguments to fields named like ProcParams", () => {
    expect(readStepArgs("SP", "-off 0.5 -end 0.98 -pow 2 -c 0.5")).toEqual({
      values: { off: "0.5", end: "0.98", pow: "2", elb: "", glb: "", c: "0.5" },
      switches: {},
      raw: "",
    });
    expect(readStepArgs("EM", "-lb 5")).toEqual({ values: { lb: "5", c: "" }, switches: {}, raw: "" });
    expect(readStepArgs("GM", "-g1 5 -g2 10 -g3 0").values).toEqual({ g1: "5", g2: "10", g3: "0", c: "" });
    expect(readStepArgs("ZF", "-zf 2 -auto")).toEqual({
      values: { zf: "2", size: "", pad: "" },
      switches: { auto: true },
      raw: "",
    });
    expect(readStepArgs("FT", "-neg -alt").switches).toEqual({ neg: true, alt: true, auto: false, inv: false });
    expect(readStepArgs("PS", "-p0 -98.0 -p1 12.5 -di")).toEqual({
      values: { p0: "-98.0", p1: "12.5" },
      switches: { di: true },
      raw: "",
    });
    expect(readStepArgs("POLY", "-auto -ord 1")).toEqual({ values: { ord: "1" }, switches: { auto: true }, raw: "" });
    expect(readStepArgs("LP", "-fb -pred 32 -ord 8")).toEqual({
      values: { pred: "32", ord: "8" },
      switches: { fb: true },
      raw: "",
    });
  });

  it("reads the SP stage processingDefaults emits", () => {
    const f = readStepArgs("SP", "-off 0.50 -end 0.98 -pow 2 -elb 0.0 -glb 0.0 -c 0.5");
    expect(f.values).toEqual({ off: "0.50", end: "0.98", pow: "2", elb: "0.0", glb: "0.0", c: "0.5" });
    expect(f.raw).toBe("");
  });

  it("keeps unknown words, repeated flags and field-less functions in the raw field", () => {
    expect(readStepArgs("EM", "-lb 5 -lb 7 -size 100")).toEqual({
      values: { lb: "5", c: "" },
      switches: {},
      raw: "-lb 7 -size 100",
    });
    // A value flag with no value is raw.
    expect(readStepArgs("PS", "-p0").raw).toBe("-p0");
    expect(readStepArgs("SOL", "-fl 32 -mode 1")).toEqual({ values: {}, switches: {}, raw: "-fl 32 -mode 1" });
    expect(readStepArgs("CBF", "-last 10").raw).toBe("-last 10");
    expect(trialFields("SOL")).toEqual([]);
  });

  it("edits one flag in place and leaves the other words alone", () => {
    const args = "-off 0.5 -foo bar -end 0.98 -pow 2 -c 0.5";
    expect(setStepField("SP", args, "end", "0.95")).toBe("-off 0.5 -foo bar -end 0.95 -pow 2 -c 0.5");
    expect(setStepField("SP", args, "c", "")).toBe("-off 0.5 -foo bar -end 0.98 -pow 2");
    expect(setStepField("EM", "", "lb", "3")).toBe("-lb 3");
    expect(setStepField("EM", "-c 1", "lb", " 3 ")).toBe("-c 1 -lb 3");
    expect(setStepField("FT", "-auto", "neg", true)).toBe("-auto -neg");
    expect(setStepField("FT", "-neg -auto", "neg", false)).toBe("-auto");
    expect(setStepField("FT", "-auto", "neg", false)).toBe("-auto");
    expect(() => setStepField("EM", "", "nope", "1")).toThrow(/no field/);
  });

  it("replaces the raw words and keeps the fields", () => {
    expect(setStepRaw("EM", "-xyz 1 -lb 5", "-size 64")).toBe("-lb 5 -size 64");
    expect(setStepRaw("SOL", "-fl 32", "")).toBe("");
    expect(setStepRaw("SOL", "", "-fl 16")).toBe("-fl 16");
  });

  it("round-trips the stages read from a script", () => {
    const steps = trialChainFromScript(golden, 0);
    expect(steps.map((s) => s.fn)).toEqual(["SP", "ZF", "FT", "PS"]);
    for (const step of steps) {
      const f = readStepArgs(step.fn, step.args);
      // Setting every field to the value it shows changes nothing.
      let args = step.args;
      for (const [k, v] of Object.entries(f.values)) {
        args = setStepField(step.fn, args, k, v);
      }
      for (const [k, v] of Object.entries(f.switches)) {
        args = setStepField(step.fn, args, k, v);
      }
      args = setStepRaw(step.fn, args, f.raw);
      expect(args).toBe(step.args);
    }
    // The trial script runs them with the script's exact words.
    const text = buildTrialScript({ input: "2d_hypercomplex.fid", output: "t.ft1", steps });
    expect(text).toContain("| nmrPipe -fn SP -off 0.5 -end 0.98 -pow 2 -c 0.5 \\\n");
    expect(text).toContain("| nmrPipe -fn PS -p0 0.0 -p1 0.0 -di \\\n");
  });

  it("has defaults made only of known fields, for every trial function", () => {
    for (const fn of TRIAL_FUNCTIONS) {
      const f = readStepArgs(fn, DEFAULT_TRIAL_ARGS[fn]);
      expect(f.raw, fn).toBe("");
      for (const field of TRIAL_FIELDS[fn] ?? []) {
        expect(field.flag).toBe(`-${field.key}`);
      }
    }
  });
});
