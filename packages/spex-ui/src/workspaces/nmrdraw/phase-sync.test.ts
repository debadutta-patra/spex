import type { ProcParams, SpectrumMetadata } from "@spex/protocol";
import { describe, expect, it } from "vitest";

import { createSpexStore } from "../../state/store";
import { fromScriptPs, headerPhase, phaseMoved, rowPhaseForAxis, toScriptPs } from "./phase-sync";

/** A store whose active spectrum has these header phases on X and Y. */
function storeWith(x: { p0: number; p1: number } | undefined, y?: { p0: number; p1: number }) {
  const store = createSpexStore();
  const axis = (label: string, phase?: { p0: number; p1: number }) => ({
    label,
    size: 64,
    swHz: 1000,
    origHz: 0,
    obsMhz: 100,
    domain: "freq",
    ...(phase && { phase }),
  });
  const meta = { id: "a", path: "test.ft2", axes: [axis("HN", x), axis("15N", y)] } as unknown as SpectrumMetadata;
  store.setState((s) => ({ ...s, activeId: "a", spectra: { a: meta } }));
  return store;
}

describe("phase-sync (P1-22)", () => {
  it("adds the row to the header phase, as nmrDraw's panel does (-98 + 300 = 202)", () => {
    const store = storeWith({ p0: -98, p1: 0 });
    expect(headerPhase(store, 0)).toEqual({ p0: -98, p1: 0 });
    expect(toScriptPs(store, 0, { p0: 300, p1: 0 })).toEqual({ p0: 202, p1: 0 });
    expect(fromScriptPs(store, 0, { p0: 202, p1: 0 })).toEqual({ p0: 300, p1: 0 });
    // Y has no phase in the header: the row is the script's value.
    expect(toScriptPs(store, 1, { p0: 180, p1: 0 })).toEqual({ p0: 180, p1: 0 });
  });

  it("starts the row on a new axis from the panel's phase less the header", () => {
    const store = storeWith({ p0: -98, p1: 0 }, { p0: 0, p1: 0 });
    const params = { x: { p0: "-90.0", p1: "0.0" }, y: { p0: "45.0", p1: "0.0" } } as unknown as ProcParams;
    const form = { params: () => params, script: () => "nmrproc.com" };
    const base = { p0: 12, p1: 3, pivotPpm: 8.2, zfht: true, axis: 1 as const };
    // Panel X P0 -90 on data with header P0 -98: the row adds 8.
    const x = rowPhaseForAxis(store, { form, editor: null }, 0, base);
    expect(x).toEqual({ ...base, axis: 0, pivotPpm: null, p0: 8, p1: 0 });
    const none = rowPhaseForAxis(store, { form: null, editor: null }, 1, base);
    expect(none).toEqual({ ...base, axis: 1, pivotPpm: null, p0: 0, p1: 0 });
    const fromScript = rowPhaseForAxis(
      store,
      {
        form: null,
        editor: {
          path: () => "nmrproc.com",
          text: () => "nmrPipe -in test.fid \\\n| nmrPipe -fn FT \\\n| nmrPipe -fn PS -p0 -90.0 -p1 0.0 -di \\\n  -out test.ft2 -ov\n",
          savedText: () => "",
          setText: () => {},
          dirty: () => false,
        },
      },
      0,
      base,
    );
    expect(fromScript).toMatchObject({ axis: 0, p0: 8, p1: 0 });
  });

  it("tells a moved phase from the reset another spectrum brings: only the first reaches the script", () => {
    const store = storeWith({ p0: 0, p1: 0 });
    const moves: boolean[] = [];
    store.subscribe((s, prev) => moves.push(phaseMoved(s, prev)));
    const { setPhase, openSpectrum } = store.getState().actions;
    setPhase({ p0: 30 });
    const a = store.getState().spectra.a!;
    openSpectrum({ ...a, id: "b", path: "other.ft2" });
    expect(store.getState().nmrdraw.phase.p0).toBe(0);
    setPhase({ p0: 10 });
    expect(moves).toEqual([true, false, true]);
  });
});
