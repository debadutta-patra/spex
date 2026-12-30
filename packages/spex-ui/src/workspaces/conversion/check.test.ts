import { readFileSync } from "node:fs";

import type { ConversionSpec } from "@spex/protocol";
import { describe, expect, it } from "vitest";

import { canRun, type CheckContext, checkConversion, parseNumber, parseWhole } from "./check";
import { bruker2dSpec, bruker3d, brukerSeriesSpec } from "./fixtures.test-util";
import { withDim, withOptions } from "./spec-edit";

const SER = 32768; // 256 × 32 points of 4 bytes

const said = (spec: ConversionSpec, context?: CheckContext) => checkConversion(spec, context).map((m) => `${m.level}: ${m.text}`);
const only = (spec: ConversionSpec, context?: CheckContext) => {
  const all = said(spec, context);
  expect(all).toHaveLength(1);
  return all[0]!;
};

describe("numbers as they are typed", () => {
  it("takes what JavaScript and Rust both read as a number, and nothing else", () => {
    for (const [text, v] of [["7500", 7500], [" -3.5 ", -3.5], ["+1.", 1], [".5", 0.5], ["1e3", 1000], ["1.5E-2", 0.015]] as const) {
      expect(parseNumber(text), text).toBe(v);
    }
    for (const text of ["", " ", "7500.abc", "7,500", "1 2", "0x10", "Infinity", "NaN", "1e999", "H2O", "--1", "1e", ".", "1_000"]) {
      expect(parseNumber(text), text).toBeNull();
    }
    expect(parseWhole("1024")).toBe(1024);
    expect(parseWhole("1e3")).toBe(1000);
    expect(parseWhole("10.5")).toBeNull();
  });

  it("says what is wrong with an entry that is no value, by its name", () => {
    const texts = said(bruker2dSpec(), {
      drafts: { "dims.1.swHz": "2432.abc", "dims.0.n": "25.5", "dims.0.carPpm": "4,7", "dims.1.t": " ", scale: "x", tauList: "1 b" },
    });
    expect(texts).toEqual([
      'error: Y Spectral Width: "2432.abc" is not a number.',
      'error: X Total Points: "25.5" is not a whole number.',
      'error: X Center Position: "4,7" is not a number: write the decimal point as "."',
      "error: Y Valid Points is empty.",
      'error: Intensity Scale: "x" is not a number.',
      'error: Tau Values: "1 b" is not a list of numbers (units s, m and u are allowed: 20m).',
    ]);
  });
});

describe("the list the backend is held to as well", () => {
  const list = JSON.parse(
    readFileSync(new URL("../../../../../crates/spex-conv/tests/data/entries.json", import.meta.url), "utf8"),
  ) as { at: string; value: unknown; with?: Record<string, unknown>; ok: boolean }[];

  it.each(list.map((e) => [`${e.at} = ${JSON.stringify([e.value, e.with])}`, e] as const))("%s", (_, { at, value, with: others, ok }) => {
    const spec = structuredClone(bruker2dSpec()) as unknown as Record<string, unknown>;
    for (const [pointer, v] of [[at, value] as const, ...Object.entries(others ?? {})]) {
      const keys = pointer.split("/").slice(1);
      const last = keys.pop()!;
      const parent = keys.reduce((o, k) => o[k] as Record<string, unknown>, spec);
      parent[last] = v;
    }
    expect(canRun(checkConversion(spec as unknown as ConversionSpec))).toBe(ok);
  });
});

describe("a form that is right", () => {
  it("gets no message", () => {
    expect(said(bruker2dSpec(), { scriptName: "fid.com", inputBytes: SER })).toEqual([]);
    expect(said(bruker3d(), { scriptName: "fid.com", inputBytes: 256 * 8 * 32 * 4 })).toEqual([]);
    expect(said(brukerSeriesSpec())).toEqual([]);
  });
});

describe("sizes against the data file", () => {
  it("refuses more than there is, which would make the converter wait for ever", () => {
    expect(only(withDim(bruker2dSpec(), 1, { n: 64 }), { inputBytes: SER })).toBe(
      "error: Y Total Points: 256 × 64 points of 4 bytes are 65,536 bytes, but ./ser has only 32,768. " +
        "With the other sizes as they are, 32 would fit.",
    );
    expect(only(withDim(bruker3d(), 2, { n: 34 }), { inputBytes: 256 * 8 * 32 * 4 })).toMatch(/^error: Z Total Points: .* 32 would fit\.$/);
  });

  it("puts it down to the size that was changed", () => {
    const spec = withDim(bruker3d(), 1, { n: 16 });
    const inputBytes = 256 * 8 * 32 * 4;
    expect(only(spec, { inputBytes })).toMatch(/^error: Z Total Points: .* 16 would fit\.$/);
    expect(only(spec, { inputBytes, changed: new Set(["dims.1.n", "dims.2.label"]) })).toMatch(/^error: Y Total Points: .* 8 would fit\.$/);
  });

  it("refuses an X size that does not divide the file, and warns when some of it is left", () => {
    expect(only(withDim(bruker2dSpec(), 0, { n: 250 }), { inputBytes: SER })).toMatch(/^error: X Total Points: .*not a whole number of FIDs/);
    expect(only(withDim(bruker2dSpec(), 1, { n: 16 }), { inputBytes: SER })).toMatch(/^warning: Y Total Points: .*the rest is not converted/);
  });

  it("counts 8 bytes for floating-point data", () => {
    const float = withOptions(bruker2dSpec(), { float64: true });
    expect(canRun(checkConversion(float, { inputBytes: SER }))).toBe(false);
    expect(said(float, { inputBytes: 2 * SER })).toEqual([]);
  });

  it("says nothing of a size it does not know, and once of one the parser noted", () => {
    expect(said(withDim(bruker2dSpec(), 1, { n: 64 }))).toEqual([]);
    const noted = { ...withDim(bruker2dSpec(), 1, { n: 16 }), notes: ["ser is 32768 bytes, expected 16384 from TD values", "another"] };
    expect(said(noted, { inputBytes: SER })).toEqual([expect.stringMatching(/^warning: Y Total/), "info: another"]);
  });

  it("refuses a missing or an empty file", () => {
    expect(only(bruker2dSpec(), { inputBytes: null })).toBe("error: Spectrometer Input: there is no file ./ser in this directory.");
    expect(said(bruker2dSpec(), { inputBytes: 0 })).toContain("error: Spectrometer Input: ./ser is empty.");
  });

  it("holds NUS data to its schedule, not to a file still to be made", () => {
    const nus: ConversionSpec = { ...bruker2dSpec(), input: "./ser_full", nus: { rows: [[0], [3], [15]] } };
    expect(canRun(checkConversion(nus, { inputBytes: null }))).toBe(true);
    const tooSmall = checkConversion(withDim(nus, 1, { n: 16 }), { inputBytes: null });
    expect(tooSmall[0]).toMatchObject({ level: "error", entry: "dims.1.n", text: expect.stringMatching(/needs at least 32/) });
  });
});

describe("names", () => {
  it("refuses a script that would replace the data, its output or leave the folder", () => {
    for (const scriptName of ["", " ", "ser", "ACQUS", "sub/fid.com", "../fid.com", "/tmp/fid.com", "-fid.com", "fid com", "test.fid", "a;b"]) {
      expect(canRun(checkConversion(bruker2dSpec(), { scriptName })), scriptName).toBe(false);
    }
    for (const scriptName of ["fid.com", "fid_2.com", "my-fid.com", "fid"]) {
      // "fid" is the recorded file of 1D data.
      expect(canRun(checkConversion(bruker2dSpec(), { scriptName })), scriptName).toBe(scriptName !== "fid");
    }
  });

  it("warns when the output template does not fit the dimensions", () => {
    expect(only({ ...bruker3d(), output: "./test.fid" })).toMatch(/^warning: Output Template: 3D and 4D/);
    expect(only({ ...bruker2dSpec(), output: "./test%03d.fid" })).toMatch(/^warning: Output Template: a number field/);
  });
});

describe("values that are unusual but possible", () => {
  it("are warnings, and the script can run", () => {
    const cases: [ConversionSpec, RegExp][] = [
      [withDim(bruker2dSpec(), 1, { carPpm: 1180 }), /Y Center Position: 1180 ppm is unusual for 15N/],
      [withDim(bruker2dSpec(), 1, { obsMhz: 201.2 }), /Y Observe Freq: 201.2 MHz does not fit 15N, which is at about 81.1 MHz/],
      [withDim(bruker2dSpec(), 1, { label: "HN" }), /Y Axis Label is the same as that of X/],
      [withDim(bruker2dSpec(), 1, { label: "Nitrogen15" }), /only the first 8 characters are kept \(Nitrogen\)/],
      [withDim(bruker2dSpec(), 1, { n: 31, t: 15 }), /Y Total Points: 31 is odd/],
      [{ ...bruker2dSpec(), temperature: 25 }, /Temperature: 25 K is unusual .* not °C/],
      [withOptions(bruker2dSpec(), { digitalFilter: { decim: "1", dspfvs: "20", grpdly: "0" } }), /DECIM: 1 means/],
    ];
    for (const [spec, text] of cases) {
      const messages = checkConversion(spec);
      expect(messages.map((m) => m.text).join("\n")).toMatch(text);
      expect(messages.every((m) => m.level === "warning")).toBe(true);
      expect(canRun(messages)).toBe(true);
    }
  });

  it("refuses temperatures that are none", () => {
    expect(canRun(checkConversion({ ...bruker2dSpec(), temperature: 0 }))).toBe(false);
    expect(canRun(checkConversion({ ...bruker2dSpec(), temperature: -5 }))).toBe(false);
  });
});

describe("the data itself", () => {
  it("needs one tau value per plane", () => {
    const messages = checkConversion({ ...brukerSeriesSpec(), tauList: [1, 2, 3] });
    expect(messages[0]).toMatchObject({ level: "error", entry: "tauList", text: expect.stringMatching(/3 values for 4 planes/) });
  });

  it("says how NUS data is converted", () => {
    const expanded = { ...bruker2dSpec(), input: "./ser_full", nus: { rows: [[0], [3], [5]] } };
    expect(only(expanded)).toMatch(/^info: NUS data \(3 sampled increments\): the script reads ser_full/);
    expect(only({ ...expanded, input: "./ser" })).toMatch(/^warning: NUS data \(3 sampled increments\).*unexpanded/);
  });

  it("labels JEOL Delta conversion unverified and passes parser notes on", () => {
    const delta: ConversionSpec = { ...bruker2dSpec(), vendor: "delta", options: { vendor: "delta", digitalFilter: true } };
    expect(only(delta)).toMatch(/Delta.*unverified.*delta2pipe/);
    expect(only({ ...bruker2dSpec(), notes: ["BF1 missing; used SFO1 - O1"] })).toBe("info: BF1 missing; used SFO1 - O1");
  });

  it("puts what stops the script first", () => {
    const spec = { ...withDim(withDim(bruker2dSpec(), 1, { carPpm: 1180 }), 0, { swHz: 0 }), notes: ["n"] };
    expect(checkConversion(spec).map((m) => m.level)).toEqual(["error", "warning", "info"]);
  });
});
