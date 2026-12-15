// The phasing row ($ Phase Settings, P1-15): nmrDraw's always-available
// phasing controls in one row under the command row. In nmrDraw's order:
// P0 coarse + fine, P1 coarse + fine, the P0 / P1 number fields, Pivot,
// Phasing On/Off and H-axis (which slice is phased), then the `PS` text with
// Apply and Run. The slice phases live through @spex/dsp-wasm.
//
// Hot path (AGENTS.md invariant 5): every control is uncontrolled. Native
// `input` events re-phase the slice through Trace1DRenderer buffers and write
// the readouts and number fields to the DOM; only `change` (release, Enter)
// writes the store. On/Off flips an attribute. Nothing here renders React
// while a slider moves.
//
// The row mounts the first time it opens and stays mounted while collapsed,
// so a collapsed row keeps its phase (On/Off decides whether the slice shows
// it).

import { pointToPpm, ppmToPoint } from "@spex/canvas";
import type { PatchPsResponse } from "@spex/protocol";
import { type CSSProperties, useEffect, useRef, useState } from "react";

import { color, font, radius, size, space } from "../../shell/tokens";
import type { PhaseAxis, PhaseSettings } from "../../state/nmrdraw";
import { useSpexStore } from "../../state/react";
import { lineDiff } from "./com-script";
import { errorText, type NmrDrawTools, phaseDim } from "./tools";

export interface PhasingRowProps {
  tools: NmrDrawTools;
  /** Shown (true) or collapsed. */
  open: boolean;
  /** Collapses the row. */
  onClose(): void;
}

/** Coarse slider ranges (degrees). */
export const P0_RANGE = 180;
export const P1_RANGE = 360;
/** Fine slider ranges (degrees), added to the coarse value. */
export const P0_FINE_RANGE = 10;
export const P1_FINE_RANGE = 20;

/** The row; renders nothing until it is first opened. */
export function PhasingRow({ tools, open, onClose }: PhasingRowProps) {
  const [opened, setOpened] = useState(open);
  if (open && !opened) {
    setOpened(true);
  }
  if (!opened) {
    return null;
  }
  return <PhasingRowBody tools={tools} open={open} onClose={onClose} />;
}

function PhasingRowBody({ tools, open, onClose }: PhasingRowProps) {
  const { store, provider } = tools;
  const comPath = useSpexStore((s) => s.nmrdraw.comPath);
  const xLabel = useSpexStore((s) => (s.activeId ? s.spectra[s.activeId]?.axes[0]?.label : undefined) ?? "X");
  const yLabel = useSpexStore((s) => (s.activeId ? s.spectra[s.activeId]?.axes[1]?.label : undefined) ?? "Y");
  const axisRef = useRef<HTMLSelectElement>(null);
  const p0Ref = useRef<HTMLInputElement>(null);
  const p0FineRef = useRef<HTMLInputElement>(null);
  const p1Ref = useRef<HTMLInputElement>(null);
  const p1FineRef = useRef<HTMLInputElement>(null);
  const p0FieldRef = useRef<HTMLInputElement>(null);
  const p1FieldRef = useRef<HTMLInputElement>(null);
  const pivotRef = useRef<HTMLInputElement>(null);
  const onOffRef = useRef<HTMLButtonElement>(null);
  const zfhtRef = useRef<HTMLInputElement>(null);
  const pivotOut = useRef<HTMLSpanElement>(null);
  const psRef = useRef<HTMLElement>(null);
  const [diff, setDiff] = useState<PatchPsResponse["diff"] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const els = {
      axis: axisRef.current!,
      p0: p0Ref.current!,
      p0Fine: p0FineRef.current!,
      p1: p1Ref.current!,
      p1Fine: p1FineRef.current!,
      p0Field: p0FieldRef.current!,
      p1Field: p1FieldRef.current!,
      pivot: pivotRef.current!,
      onOff: onOffRef.current!,
      zfht: zfhtRef.current!,
    };
    let disposed = false;
    /** Phasing On: the slice shows the phase. Off: the raw slice. */
    let enabled = els.onOff.getAttribute("aria-checked") !== "false";

    const cal = (axis: PhaseAxis) => {
      const c = tools.controller();
      return c?.slices.getSlice(axis)?.cal ?? c?.camera.calibration?.[axis] ?? null;
    };

    /** The phase the controls show (coarse + fine). */
    const read = (): PhaseSettings => {
      const axis = (Number(els.axis.value) === 1 ? 1 : 0) as PhaseAxis;
      const c = cal(axis);
      const pivot = Number(els.pivot.value);
      return {
        axis,
        p0: Number(els.p0.value) + Number(els.p0Fine.value),
        p1: Number(els.p1.value) + Number(els.p1Fine.value),
        pivotPpm: c && pivot > 0 ? pointToPpm(pivot, c) : null,
        zfht: els.zfht.checked,
      };
    };

    const readout = (phase: PhaseSettings) => {
      const c = cal(phase.axis);
      // A field being typed in keeps its text until Enter or blur.
      if (document.activeElement !== els.p0Field) els.p0Field.value = phase.p0.toFixed(2);
      if (document.activeElement !== els.p1Field) els.p1Field.value = phase.p1.toFixed(2);
      if (pivotOut.current) {
        pivotOut.current.textContent = c ? `${pointToPpm(Number(els.pivot.value), c).toFixed(3)} ppm` : "–";
      }
      const ps = tools.controller()?.slices.ps(phase);
      if (psRef.current) psRef.current.textContent = ps?.text ?? "";
    };

    /** Shows `phase` on the slice, or the raw slice while phasing is off. */
    const show = (phase: PhaseSettings) => tools.controller()?.slices.setPhase(enabled ? phase : null);

    /** Splits `value` into a coarse slider value and a fine remainder. */
    const split = (coarse: HTMLInputElement, fine: HTMLInputElement, value: number, range: number, fineRange: number) => {
      coarse.value = String(clamp(Math.round(value * 10) / 10, -range, range));
      fine.value = String(clamp(value - Number(coarse.value), -fineRange, fineRange));
    };

    /** Writes `phase` into the controls (from the store, the editor, a field or a pivot drag). */
    const write = (phase: PhaseSettings) => {
      els.axis.value = String(phase.axis);
      split(els.p0, els.p0Fine, phase.p0, P0_RANGE, P0_FINE_RANGE);
      split(els.p1, els.p1Fine, phase.p1, P1_RANGE, P1_FINE_RANGE);
      els.zfht.checked = phase.zfht;
      const c = cal(phase.axis);
      els.pivot.max = String(Math.max(0, (c?.size ?? 1) - 1));
      els.pivot.value = String(c && phase.pivotPpm !== null ? Math.round(ppmToPoint(phase.pivotPpm, c)) : 0);
    };

    const live = () => {
      const phase = read();
      show(phase);
      readout(phase);
    };
    const commit = () => store.getState().actions.setPhase(read());

    const sync = (phase: PhaseSettings) => {
      write(phase);
      show(read());
      readout(read());
    };

    const start = store.getState().nmrdraw.phase;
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

    /** A number field's value, typed and confirmed (change or Enter). */
    const onField = (event: Event) => {
      const field = event.target as HTMLInputElement;
      const value = Number(field.value);
      if (field.value.trim() === "" || !Number.isFinite(value)) {
        readout(read());
        return;
      }
      const phase = read();
      write(field === els.p0Field ? { ...phase, p0: value } : { ...phase, p1: value });
      const next = read();
      show(next);
      // The field shows what the sliders hold (the fine range limits it).
      field.value = (field === els.p0Field ? next.p0 : next.p1).toFixed(2);
      readout(next);
      commit();
    };
    const onFieldKey = (event: KeyboardEvent) => {
      if (event.key === "Enter") {
        onField(event);
      }
    };

    const onToggle = () => {
      enabled = !enabled;
      els.onOff.setAttribute("aria-checked", String(enabled));
      live();
    };

    const sliders = [els.p0, els.p0Fine, els.p1, els.p1Fine, els.pivot];
    const fields = [els.p0Field, els.p1Field];
    for (const el of sliders) {
      el.addEventListener("input", live);
      el.addEventListener("change", commit);
    }
    for (const el of fields) {
      el.addEventListener("change", onField);
      el.addEventListener("keydown", onFieldKey);
    }
    els.zfht.addEventListener("change", live);
    els.zfht.addEventListener("change", commit);
    els.axis.addEventListener("change", onAxis);
    els.onOff.addEventListener("click", onToggle);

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
      for (const el of fields) {
        el.removeEventListener("change", onField);
        el.removeEventListener("keydown", onFieldKey);
      }
      els.zfht.removeEventListener("change", live);
      els.zfht.removeEventListener("change", commit);
      els.axis.removeEventListener("change", onAxis);
      els.onOff.removeEventListener("click", onToggle);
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
    <section
      aria-label="Phasing row"
      data-testid="spex-phasing-row"
      data-spex-phasing=""
      hidden={!open}
      style={open ? styles.row : styles.hidden}
    >
      <style>{PHASING_CSS}</style>
      <div style={styles.controls} data-testid="spex-phasing">
        <span style={styles.group} title="Zero-order phase (degrees at the pivot): coarse and fine">
          <span style={styles.name}>P0</span>
          <input ref={p0Ref} type="range" aria-label="P0" min={-P0_RANGE} max={P0_RANGE} step={0.1} defaultValue={0} style={styles.coarse} />
          <input
            ref={p0FineRef}
            type="range"
            aria-label="P0 fine"
            min={-P0_FINE_RANGE}
            max={P0_FINE_RANGE}
            step="any"
            defaultValue={0}
            style={styles.fine}
          />
        </span>
        <span style={styles.group} title="First-order phase (degrees across the slice): coarse and fine">
          <span style={styles.name}>P1</span>
          <input ref={p1Ref} type="range" aria-label="P1" min={-P1_RANGE} max={P1_RANGE} step={0.1} defaultValue={0} style={styles.coarse} />
          <input
            ref={p1FineRef}
            type="range"
            aria-label="P1 fine"
            min={-P1_FINE_RANGE}
            max={P1_FINE_RANGE}
            step="any"
            defaultValue={0}
            style={styles.fine}
          />
        </span>
        {/* A span, not a label: getByLabel("P0") stays the coarse slider. */}
        <span style={styles.group} title="P0 in degrees (Enter to set)">
          P0
          <input ref={p0FieldRef} type="number" aria-label="P0 degrees" step={0.1} defaultValue="0.00" style={styles.field} />
        </span>
        {/* A span, not a label: getByLabel("P1") stays the coarse slider. */}
        <span style={styles.group} title="P1 in degrees (Enter to set)">
          P1
          <input ref={p1FieldRef} type="number" aria-label="P1 degrees" step={0.1} defaultValue="0.00" style={styles.field} />
        </span>
        <label style={styles.group} title="Pivot point: drag the pivot line on the plot, or use this slider">
          Pivot
          <input ref={pivotRef} type="range" aria-label="Pivot" min={0} max={1} step={1} defaultValue={0} style={styles.pivot} />
          <span ref={pivotOut} data-testid="spex-pivot-ppm" style={styles.value} />
        </label>
        <span style={styles.group}>
          Phasing
          <button
            ref={onOffRef}
            type="button"
            role="switch"
            aria-checked="true"
            aria-label="Phasing"
            title="Phasing On/Off: show the slice phased or raw"
            className="spex-onoff"
          >
            <span data-on="">On</span>
            <span data-off="">Off</span>
          </button>
        </span>
        <label style={styles.group} title="H-axis: which slice is phased">
          H-axis
          <select ref={axisRef} aria-label="H-axis" defaultValue="0">
            <option value="0">X: {xLabel}</option>
            <option value="1">Y: {yLabel}</option>
          </select>
        </label>
        <label style={styles.group} title="Zero-fill to a power of two for the Hilbert transform (HT -zf)">
          <input ref={zfhtRef} type="checkbox" aria-label="zfht" />
          -zfht
        </label>
        <code ref={psRef} data-testid="spex-ps-text" style={styles.ps} />
        <button type="button" onClick={() => void apply()} disabled={busy} title={comPath ?? ""}>
          Apply to {comPath ?? ".com"}
        </button>
        {diff && (
          <button type="button" onClick={() => void run()} disabled={busy || !comPath}>
            Run
          </button>
        )}
        <button type="button" onClick={onClose} aria-label="Hide phasing row" title="Hide the phasing row ($)" style={styles.close}>
          ×
        </button>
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

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function samePhase(a: PhaseSettings, b: PhaseSettings): boolean {
  const close = (x: number, y: number) => Math.abs(x - y) < 1e-6;
  const pivot =
    a.pivotPpm === null || b.pivotPpm === null ? a.pivotPpm === b.pivotPpm : Math.abs(a.pivotPpm - b.pivotPpm) < 1e-3;
  return a.axis === b.axis && a.zfht === b.zfht && close(a.p0, b.p0) && close(a.p1, b.p1) && pivot;
}

/** The On/Off switch: the segment that matches `aria-checked` is lit. */
const PHASING_CSS = `
[data-spex-phasing] .spex-onoff { display: inline-flex; padding: 0; border: 1px solid ${color.border}; border-radius: ${radius.sm}px; background: ${color.inset}; color: ${color.textMuted}; font: inherit; cursor: pointer; }
[data-spex-phasing] .spex-onoff > span { padding: 1px ${space.md}px; }
[data-spex-phasing] .spex-onoff[aria-checked="true"] > [data-on],
[data-spex-phasing] .spex-onoff[aria-checked="false"] > [data-off] { background: ${color.hover}; color: ${color.text}; }
[data-spex-phasing] .spex-onoff:focus-visible { outline: 1px solid ${color.accent}; }
`;

const styles = {
  row: {
    display: "flex",
    flexDirection: "column",
    gap: space.sm,
    flexShrink: 0,
    padding: `${space.xs}px ${space.md}px`,
    minHeight: size.commandRow,
    boxSizing: "border-box",
    background: color.chrome,
    borderBottom: `1px solid ${color.border}`,
    fontSize: font.size.md,
    justifyContent: "center",
  },
  hidden: { display: "none" },
  controls: { display: "flex", flexWrap: "wrap", alignItems: "center", columnGap: space.lg, rowGap: space.sm },
  group: { display: "flex", alignItems: "center", gap: space.sm },
  name: { fontFamily: font.mono },
  coarse: { width: 120 },
  fine: { width: 56 },
  pivot: { width: 96 },
  field: { width: "5rem", fontFamily: font.mono },
  value: { fontFamily: font.mono, minWidth: "6rem" },
  ps: {
    fontFamily: font.mono,
    padding: `1px ${space.sm}px`,
    background: color.inset,
    borderRadius: radius.sm,
    minHeight: "1.3em",
    minWidth: "11rem",
  },
  close: { marginLeft: "auto" },
  error: { color: color.danger, margin: 0 },
  diff: {
    margin: 0,
    fontSize: font.size.sm,
    maxHeight: "6rem",
    overflow: "auto",
    background: color.inset,
    padding: space.sm,
  },
} satisfies Record<string, CSSProperties>;
