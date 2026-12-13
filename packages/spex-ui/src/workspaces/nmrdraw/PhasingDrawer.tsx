// The phasing drawer ($ Phase Settings): P0, P1 and pivot sliders phase the
// current slice live through @spex/dsp-wasm, with the `PS` text beside them.
//
// Hot path (AGENTS.md invariant 5): the sliders are uncontrolled. Their
// native `input` events re-phase the slice through Trace1DRenderer buffers
// and write the readouts to the DOM; only `change` (release) writes the
// store. Nothing here renders React while a slider moves.

import { pointToPpm, ppmToPoint } from "@spex/canvas";
import type { PatchPsResponse } from "@spex/protocol";
import { type CSSProperties, useEffect, useRef, useState } from "react";

import type { PhaseAxis, PhaseSettings } from "../../state/nmrdraw";
import { useSpexStore } from "../../state/react";
import { lineDiff } from "./com-script";
import { errorText, type NmrDrawTools, phaseDim } from "./tools";

export interface PhasingDrawerProps {
  tools: NmrDrawTools;
  onClose(): void;
}

export const P0_RANGE = 180;
export const P1_RANGE = 360;

export function PhasingDrawer({ tools, onClose }: PhasingDrawerProps) {
  const { store, provider } = tools;
  const comPath = useSpexStore((s) => s.nmrdraw.comPath);
  const axisRef = useRef<HTMLSelectElement>(null);
  const p0Ref = useRef<HTMLInputElement>(null);
  const p1Ref = useRef<HTMLInputElement>(null);
  const pivotRef = useRef<HTMLInputElement>(null);
  const zfhtRef = useRef<HTMLInputElement>(null);
  const p0Out = useRef<HTMLSpanElement>(null);
  const p1Out = useRef<HTMLSpanElement>(null);
  const pivotOut = useRef<HTMLSpanElement>(null);
  const psRef = useRef<HTMLElement>(null);
  const [diff, setDiff] = useState<PatchPsResponse["diff"] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const els = {
      axis: axisRef.current!,
      p0: p0Ref.current!,
      p1: p1Ref.current!,
      pivot: pivotRef.current!,
      zfht: zfhtRef.current!,
    };
    let disposed = false;

    const cal = (axis: PhaseAxis) => {
      const c = tools.controller();
      return c?.slices.getSlice(axis)?.cal ?? c?.camera.calibration?.[axis] ?? null;
    };

    /** The phase the controls show. */
    const read = (): PhaseSettings => {
      const axis = (Number(els.axis.value) === 1 ? 1 : 0) as PhaseAxis;
      const c = cal(axis);
      const pivot = Number(els.pivot.value);
      return {
        axis,
        p0: Number(els.p0.value),
        p1: Number(els.p1.value),
        pivotPpm: c && pivot > 0 ? pointToPpm(pivot, c) : null,
        zfht: els.zfht.checked,
      };
    };

    const readout = (phase: PhaseSettings) => {
      const c = cal(phase.axis);
      if (p0Out.current) p0Out.current.textContent = phase.p0.toFixed(1);
      if (p1Out.current) p1Out.current.textContent = phase.p1.toFixed(1);
      if (pivotOut.current) {
        pivotOut.current.textContent = c ? `${pointToPpm(Number(els.pivot.value), c).toFixed(3)} ppm` : "–";
      }
      const ps = tools.controller()?.slices.ps(phase);
      if (psRef.current) psRef.current.textContent = ps?.text ?? "";
    };

    /** Writes `phase` into the controls (from the store, the editor or a pivot drag). */
    const write = (phase: PhaseSettings) => {
      els.axis.value = String(phase.axis);
      els.p0.value = String(phase.p0);
      els.p1.value = String(phase.p1);
      els.zfht.checked = phase.zfht;
      const c = cal(phase.axis);
      els.pivot.max = String(Math.max(0, (c?.size ?? 1) - 1));
      els.pivot.value = String(c && phase.pivotPpm !== null ? Math.round(ppmToPoint(phase.pivotPpm, c)) : 0);
    };

    const live = () => {
      const phase = read();
      tools.controller()?.slices.setPhase(phase);
      readout(phase);
    };
    const commit = () => store.getState().actions.setPhase(read());

    const sync = (phase: PhaseSettings) => {
      write(phase);
      tools.controller()?.slices.setPhase(read());
      readout(read());
    };

    const start = store.getState().nmrdraw.phase;
    write(start);
    sync(start);

    void tools.ensureSlice(start.axis).then(() => !disposed && sync(store.getState().nmrdraw.phase));
    void tools.loadDsp().then((dsp) => {
      if (!disposed && dsp) {
        tools.controller()?.slices.setDsp(dsp);
        readout(read());
      }
    });

    const onAxis = () => {
      const axis = (Number(els.axis.value) === 1 ? 1 : 0) as PhaseAxis;
      void tools.ensureSlice(axis).then(() => {
        if (!disposed) {
          const phase = { ...read(), axis, pivotPpm: null };
          write(phase);
          live();
          commit();
        }
      });
    };

    const sliders = [els.p0, els.p1, els.pivot];
    for (const el of sliders) {
      el.addEventListener("input", live);
      el.addEventListener("change", commit);
    }
    els.zfht.addEventListener("change", live);
    els.zfht.addEventListener("change", commit);
    els.axis.addEventListener("change", onAxis);

    tools.pivotListener.set((ppm, settled) => {
      const c = cal(read().axis);
      if (c) {
        els.pivot.value = String(Math.round(ppmToPoint(ppm, c)));
      }
      readout(read());
      if (settled) {
        commit();
      }
    });

    const unsubscribe = store.subscribe((s, prev) => {
      const phase = s.nmrdraw.phase;
      if (phase !== prev.nmrdraw.phase && !samePhase(phase, read())) {
        sync(phase);
      }
    });

    return () => {
      disposed = true;
      unsubscribe();
      tools.pivotListener.set(null);
      for (const el of sliders) {
        el.removeEventListener("input", live);
        el.removeEventListener("change", commit);
      }
      els.zfht.removeEventListener("change", live);
      els.zfht.removeEventListener("change", commit);
      els.axis.removeEventListener("change", onAxis);
      tools.controller()?.slices.setPhase(null);
    };
  }, [store, tools]);

  const apply = async () => {
    const path = store.getState().nmrdraw.comPath;
    const c = tools.controller();
    const phase = store.getState().nmrdraw.phase;
    const ps = c?.slices.ps(phase);
    if (!path || !ps) {
      setError(path ? "No slice to phase" : "Set the .com script in the macro editor first");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const bridge = tools.editor.get();
      const open = bridge && bridge.path() === path ? bridge : null;
      const text = open?.text();
      const before = open?.savedText();
      const res = await provider.patchComPs({
        path,
        p0: ps.p0,
        p1: ps.p1,
        dim: phaseDim(store, phase.axis),
        write: true,
        ...(text !== undefined ? { text } : {}),
      });
      if (res.stagesPatched === 0) {
        setError(`${path} has no PS stage for this dimension`);
      }
      open?.setText(res.text, true);
      // Show what changed on disk (the buffer may already hold the synced PS).
      setDiff(before !== undefined ? (lineDiff(before, res.text) ?? res.diff) : res.diff);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const run = async () => {
    if (comPath) {
      setBusy(true);
      await tools.runJob(comPath, { scriptPath: comPath });
      setBusy(false);
    }
  };

  return (
    <section style={styles.drawer} aria-label="Phasing" data-testid="spex-phasing">
      <header style={styles.header}>
        <strong>Phase</strong>
        <select ref={axisRef} aria-label="Phase slice" defaultValue="0">
          <option value="0">X slice (horizontal)</option>
          <option value="1">Y slice (vertical)</option>
        </select>
        <label style={styles.inline}>
          <input ref={zfhtRef} type="checkbox" aria-label="zfht" />
          -zfht
        </label>
        <button type="button" onClick={onClose} aria-label="Close phasing" style={styles.close}>
          ×
        </button>
      </header>
      <label style={styles.row}>
        <span style={styles.name}>P0</span>
        <input ref={p0Ref} type="range" aria-label="P0" min={-P0_RANGE} max={P0_RANGE} step={0.1} defaultValue={0} style={styles.slider} />
        <span ref={p0Out} style={styles.value} />
      </label>
      <label style={styles.row}>
        <span style={styles.name}>P1</span>
        <input ref={p1Ref} type="range" aria-label="P1" min={-P1_RANGE} max={P1_RANGE} step={0.1} defaultValue={0} style={styles.slider} />
        <span ref={p1Out} style={styles.value} />
      </label>
      <label style={styles.row} title="Drag the pivot line on the plot, or use this slider">
        <span style={styles.name}>Pivot</span>
        <input ref={pivotRef} type="range" aria-label="Pivot" min={0} max={1} step={1} defaultValue={0} style={styles.slider} />
        <span ref={pivotOut} style={styles.value} />
      </label>
      <code ref={psRef} data-testid="spex-ps-text" style={styles.ps} />
      <div style={styles.actions}>
        <button type="button" onClick={() => void apply()} disabled={busy} title={comPath ?? ""}>
          Apply to {comPath ?? ".com"}
        </button>
        {diff && (
          <button type="button" onClick={() => void run()} disabled={busy || !comPath}>
            Run
          </button>
        )}
      </div>
      {error && (
        <p role="alert" style={styles.error}>
          {error}
        </p>
      )}
      {diff && (
        <pre data-testid="spex-ps-diff" style={styles.diff}>
          {diff.length === 0
            ? "No change"
            : diff.map((d) => `${d.line + 1}: - ${d.old.trim()}\n${d.line + 1}: + ${d.new.trim()}`).join("\n")}
        </pre>
      )}
    </section>
  );
}

function samePhase(a: PhaseSettings, b: PhaseSettings): boolean {
  const close = (x: number, y: number) => Math.abs(x - y) < 1e-6;
  const pivot =
    a.pivotPpm === null || b.pivotPpm === null ? a.pivotPpm === b.pivotPpm : Math.abs(a.pivotPpm - b.pivotPpm) < 1e-3;
  return a.axis === b.axis && a.zfht === b.zfht && close(a.p0, b.p0) && close(a.p1, b.p1) && pivot;
}

export const drawerStyles = {
  drawer: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    minWidth: 0,
    flex: "1 1 18rem",
    padding: 8,
    border: "1px solid #2d333b",
    borderRadius: 6,
    fontSize: 13,
  },
  header: { display: "flex", alignItems: "center", gap: 8 },
  inline: { display: "flex", alignItems: "center", gap: 4 },
  close: { marginLeft: "auto" },
  error: { color: "#f85149", margin: 0 },
} satisfies Record<string, CSSProperties>;

const styles = {
  ...drawerStyles,
  row: { display: "grid", gridTemplateColumns: "3rem 1fr 6rem", alignItems: "center", gap: 6 },
  name: { fontFamily: "monospace" },
  slider: { width: "100%" },
  value: { fontFamily: "monospace", textAlign: "right" },
  ps: { fontFamily: "monospace", padding: "2px 4px", background: "#161b22", borderRadius: 4, minHeight: "1.3em" },
  actions: { display: "flex", gap: 8 },
  diff: { margin: 0, fontSize: 12, maxHeight: "6rem", overflow: "auto", background: "#161b22", padding: 4 },
} satisfies Record<string, CSSProperties>;
