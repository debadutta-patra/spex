import { describe, expect, it } from "vitest";

import type { ScriptRun } from "../script-jobs";
import { type PillInput, pillOf } from "./run-state";

const kind = (over: Partial<PillInput>) => pillOf({ touched: false, isNew: false, handEdited: false, run: "unknown", noJobs: null, ...over }).kind;

describe("the status pill", () => {
  it("claims nothing about the result before a run in this session", () => {
    expect(kind({})).toBe("idle");
    expect(kind({ handEdited: true })).toBe("idle");
  });

  it("follows the last run while the form holds the script's settings", () => {
    const kinds: Record<ScriptRun, string> = {
      unknown: "idle",
      notRun: "notRun",
      running: "running",
      finished: "upToDate",
      failed: "failed",
      cancelled: "failed",
    };
    for (const [run, expected] of Object.entries(kinds)) {
      expect(kind({ run: run as ScriptRun })).toBe(expected);
    }
  });

  it("shows a changed form over any result, but not over a run", () => {
    expect(kind({ touched: true, run: "finished" })).toBe("notWritten");
    expect(kind({ touched: true, run: "failed" })).toBe("notWritten");
    expect(kind({ touched: true, run: "running" })).toBe("running");
  });

  it("does not promise a run where none is possible", () => {
    expect(pillOf({ touched: true, isNew: true, handEdited: false, run: "unknown", noJobs: "no NMRPipe" }).title).not.toContain("Execute");
  });
});
