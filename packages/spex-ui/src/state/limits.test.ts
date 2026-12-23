import type { HealthResponse } from "@spex/protocol";
import { describe, expect, it } from "vitest";

import { commandLimit, limitsOf, NO_JOBS, NO_LIMITS, unless, VIEW_ONLY } from "./limits";

const health = (h: Partial<HealthResponse>): HealthResponse => ({ status: "ok", version: "1", jobsUnsupported: null, access: "full", ...h });

describe("limitsOf", () => {
  it("follows the server's level", () => {
    expect(limitsOf(health({}))).toEqual(NO_LIMITS);
    expect(limitsOf(health({ access: "edit" }))).toEqual({ edit: null, jobs: NO_JOBS });
    expect(limitsOf(health({ access: "view" }))).toEqual({ edit: VIEW_ONLY, jobs: NO_JOBS });
  });

  it("keeps the reason of a system that runs no jobs", () => {
    expect(limitsOf(health({ jobsUnsupported: "not on Windows" }))).toEqual({ edit: null, jobs: "not on Windows" });
  });

  it("allows everything on a server that does not say", () => {
    const old = { status: "ok", version: "0.0.9", jobsUnsupported: null };
    expect(limitsOf(old as HealthResponse)).toEqual(NO_LIMITS);
  });
});

describe("commandLimit", () => {
  const limits = { edit: "no edit", jobs: "no jobs" };
  it("covers what writes and what runs, and nothing else", () => {
    expect(commandLimit("executeScript", limits)).toBe("no jobs");
    expect(commandLimit("nmrPipeFolder", limits)).toBe("no jobs");
    expect(commandLimit("write", limits)).toBe("no edit");
    expect(commandLimit("macroEdit", limits)).toBeNull();
    expect(commandLimit("write", NO_LIMITS)).toBeNull();
  });
});

describe("unless", () => {
  it("puts the reason in the place of the title", () => {
    expect(unless("why", false, "Save")).toEqual({ disabled: true, title: "why" });
    expect(unless(null, true, "Save")).toEqual({ disabled: true, title: "Save" });
    expect(unless(null)).toEqual({ disabled: false });
  });
});
