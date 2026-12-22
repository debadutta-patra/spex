import type { GdbTable, JobEvent, SpectrumDataProvider } from "@spex/protocol";
import { describe, expect, it, vi } from "vitest";

import { besideFile, cellNumber, parseNumbers, runQuant, seriesColumnCount } from "./quant-job";

const table = (vars: string[], rows: GdbTable["rows"] = []): GdbTable => ({ vars, formats: [], remarks: [], data: [], rows });

function provider(last: JobEvent, lines: string[] = []) {
  const runJob = vi.fn(async (_req: unknown, onEvent: (ev: JobEvent) => void) => {
    lines.forEach((line) => onEvent({ kind: "log", stream: "stderr", line }));
    return { job: {}, cancel: vi.fn(), done: Promise.resolve(last) };
  });
  const quantPlan = vi.fn(async () => ({ text: "script", cwd: "fit", outputs: ["fit/nlin.tab"] }));
  return { runJob, quantPlan } as unknown as SpectrumDataProvider & { runJob: typeof runJob };
}

const req = { kind: "ipap" as const, inPhase: "a", antiPhase: "b", outDir: "fit" };

describe("runQuant", () => {
  it("runs the planned script in its folder", async () => {
    const p = provider({ kind: "finished", exitCode: 0 });
    await expect(runQuant(p, req)).resolves.toMatchObject({ outputs: ["fit/nlin.tab"] });
    expect(p.runJob.mock.calls[0]![0]).toEqual({ text: "script", cwd: "fit" });
  });

  it("reports the tool's output, a refusal and a cancel as errors", async () => {
    await expect(runQuant(provider({ kind: "finished", exitCode: 1 }, ["No such file"]), req)).rejects.toThrow("No such file");
    await expect(runQuant(provider({ kind: "failed", message: "not allowed" }), req)).rejects.toThrow("not allowed");
    await expect(runQuant(provider({ kind: "cancelled" }), req)).rejects.toThrow("Cancelled");
  });
});

describe("helpers", () => {
  it("parses numbers and refuses anything else", () => {
    expect(parseNumbers("0.01, 0.05\n1.5 # s\n")).toEqual([0.01, 0.05, 1.5]);
    expect(parseNumbers("0.1 abc")).toBeNull();
    expect(parseNumbers("")).toEqual([]);
  });

  it("reads tables and paths", () => {
    expect(seriesColumnCount(table(["INDEX", "Z_A0", "Z_A1", "Z_AX"]))).toBe(2);
    expect(seriesColumnCount(table(["INDEX"]))).toBe(0);
    expect(cellNumber(table(["A"], [["2.5"], [null]]), 0, "A")).toBe(2.5);
    expect(cellNumber(table(["A"], [[null]]), 0, "A", 7)).toBe(7);
    expect(besideFile("a/b/t.tab", "fit")).toBe("a/b/fit");
    expect(besideFile("t.tab", "fit")).toBe("fit");
  });
});
