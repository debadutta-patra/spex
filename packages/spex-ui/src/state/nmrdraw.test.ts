import { describe, expect, it } from "vitest";

import { DEFAULT_PHASE, initialNmrDrawSettings } from "./nmrdraw";
import { createSpexStore, initialSpexData } from "./store";

describe("nmrdraw store slice", () => {
  it("starts unphased with a default trial chain and no script", () => {
    const s = initialSpexData();
    expect(s.nmrdraw).toEqual(initialNmrDrawSettings());
    expect(s.nmrdraw.phase).toEqual(DEFAULT_PHASE);
    expect(s.nmrdraw.comPath).toBeNull();
    expect(s.nmrdraw.trial.steps.map((t) => t.fn)).toEqual(["SP", "ZF", "FT", "PS"]);
  });

  it("merges phase updates and rejects non-finite values", () => {
    const store = createSpexStore();
    const { actions } = store.getState();
    actions.setPhase({ p0: 12.5, p1: -40 });
    actions.setPhase({ p0: Number.NaN, pivotPpm: 8.2, zfht: true });
    expect(store.getState().nmrdraw.phase).toEqual({ p0: 12.5, p1: -40, pivotPpm: 8.2, zfht: true, axis: 0 });
    actions.setPhase({ pivotPpm: null, axis: 1 });
    expect(store.getState().nmrdraw.phase).toMatchObject({ pivotPpm: null, axis: 1, p0: 12.5 });
  });

  it("trims the script path and only writes on change", () => {
    const store = createSpexStore();
    const { actions } = store.getState();
    actions.setComPath("  sub/nmrproc.com ");
    const before = store.getState().nmrdraw;
    actions.setComPath("sub/nmrproc.com");
    expect(store.getState().nmrdraw).toBe(before);
    expect(before.comPath).toBe("sub/nmrproc.com");
    actions.setComPath("");
    expect(store.getState().nmrdraw.comPath).toBeNull();
  });

  it("shows another file in the script editor without moving the processing script (Edit NUS)", () => {
    const store = createSpexStore();
    const { actions } = store.getState();
    actions.setComPath("hnca/nmrproc.com");
    actions.setEditPath("hnca/nmr_nus.com");
    expect(store.getState().nmrdraw).toMatchObject({ comPath: "hnca/nmrproc.com", editPath: "hnca/nmr_nus.com" });
    // The processing script itself is no separate file.
    actions.setEditPath("hnca/nmrproc.com");
    expect(store.getState().nmrdraw.editPath).toBeNull();
    // Edit FT (setComPath) shows the processing script again.
    actions.setEditPath("hnca/nmr_nus.com");
    actions.setComPath("hnca/nmrproc.com");
    expect(store.getState().nmrdraw).toMatchObject({ comPath: "hnca/nmrproc.com", editPath: null });
  });

  it("keeps only trial functions and positive rows", () => {
    const store = createSpexStore();
    const { actions } = store.getState();
    actions.setTrial({
      steps: [
        { fn: "EM", args: "-lb 5" },
        { fn: "TP" as never, args: "" },
      ],
      row: 0,
    });
    expect(store.getState().nmrdraw.trial).toEqual({ steps: [{ fn: "EM", args: "-lb 5" }], row: 1 });
    actions.setTrial({ row: 7.9 });
    expect(store.getState().nmrdraw.trial.row).toBe(7);
  });
});
