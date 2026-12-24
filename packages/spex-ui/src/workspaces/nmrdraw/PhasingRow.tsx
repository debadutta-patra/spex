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
//
// Auto (P1-21, a spex addition: nmrDraw's row has none) runs @spex/dsp-wasm
// `autophase` (the `phaseNMR` port) on the rows of the Y analysis region of
// the plane on screen, or on the X slice when there is no plane, with the
// processing panel's auto-phase settings (else `basicAutoPhase.com`'s
// defaults) and the row's P1, then sets P0 once as if dragged there. "Auto
// (NMRPipe)" runs the panel script's auto-phase block through the runner,
// the value the script will get at execute time. Both act on X P0 of
// frequency-domain data only. The press and the result are the only store
// and React writes; the metric curve is drawn on a canvas imperatively.

import { pointToPpm, ppmToPoint, type ThemeName } from "@spex/canvas";
import type { PatchPsResponse } from "@spex/protocol";
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";

import { useKeyHint } from "../../shell/key-hint";
import { color, font, PALETTE, radius, size, space } from "../../shell/tokens";
import type { PhaseAxis, PhaseSettings } from "../../state/nmrdraw";
import { dirname } from "../../state/paths";
import { useSpexStore, useTheme } from "../../state/react";
import { activeSpectrum } from "../../state/store";
import { unless, useLimits } from "../../state/limits";
import { autoP0Text, autoPhaseBlock, nativeAutoPhase, zeroBand } from "./autophase";
import { lineDiff } from "./com-script";
import { rowPhaseForAxis, toScriptPs } from "./phase-sync";
import { withXP0 } from "./proc-form";
import { psFrameOf, slicePsToFull, sliceP1 } from "./slice-overlay";
import { errorText, type NmrDrawTools, phaseDim } from "./tools";
import { isVector, phasingStartsOn } from "./vector-view";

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

/** What the last Auto found, shown in the popover beside the button. */
export interface AutoOutcome {
  source: "native" | "nmrpipe";
  /** `PS -p0` found (absolute for NMRPipe: the script's value). */
  p0: number;
  /** One line on what was searched. */
  detail: string;
}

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
  const limits = useLimits();
  const keyHint = useKeyHint();
  const { store, provider } = tools;
  const comPath = useSpexStore((s) => s.nmrdraw.comPath);
  const xLabel = useSpexStore((s) => (s.activeId ? s.spectra[s.activeId]?.axes[0]?.label : undefined) ?? "X");
  const yLabel = useSpexStore((s) => (s.activeId ? s.spectra[s.activeId]?.axes[1]?.label : undefined) ?? "Y");
  const oneD = useSpexStore((s) => isVector(activeSpectrum(s)));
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
  // Auto: X P0 of frequency-domain data (the direct dimension on the plot's X).
  const autoData = useSpexStore((s) => {
    const meta = activeSpectrum(s);
    return s.plane.xAxis === 0 && meta?.axes[0]?.domain === "freq";
  });
  const autoRef = useRef<HTMLButtonElement>(null);
  const autoPipeRef = useRef<HTMLButtonElement>(null);
  const autoDataRef = useRef(autoData);
  const noJobsRef = useRef(limits.jobs);
  const syncAutoRef = useRef<() => void>(() => undefined);
  const theme = useTheme();
  const curveRef = useRef<HTMLCanvasElement>(null);
  /** The last native search's metric curve, drawn by an effect, never rendered. */
  const curveData = useRef<{ p0: number[]; score: number[]; best: number } | null>(null);
  const [outcome, setOutcome] = useState<AutoOutcome | null>(null);

  useEffect(() => {
    autoDataRef.current = autoData;
    noJobsRef.current = limits.jobs;
    syncAutoRef.current();
  }, [autoData, limits.jobs]);

  useLayoutEffect(() => {
    const canvas = curveRef.current;
    if (canvas && outcome?.source === "native") {
      drawCurve(canvas, curveData.current, theme);
    }
  }, [outcome, theme]);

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
      auto: autoRef.current!,
      autoPipe: autoPipeRef.current!,
    };
    let disposed = false;
    /** Phasing On: the slice shows the phase. Off: the raw slice. */
    let enabled = true;
    const setEnabled = (on: boolean) => {
      enabled = on;
      els.onOff.setAttribute("aria-checked", String(on));
    };
    setEnabled(els.onOff.getAttribute("aria-checked") !== "false" && phasingStartsOn(activeSpectrum(store.getState())));

    /** The pivot's ppm <-> point mapping on `axis`, and the phased vector's size. */
    const scale = (axis: PhaseAxis) => tools.controller()?.slices.pivotScale(axis) ?? null;
    const cal = (axis: PhaseAxis) => scale(axis)?.cal ?? null;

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
      const sc = scale(phase.axis);
      const c = sc?.cal ?? null;
      els.pivot.max = String(Math.max(0, (sc?.size ?? 1) - 1));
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
      syncAuto();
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

    /** Auto is for X P0 of frequency-domain data: the H-axis must be X. */
    function syncAuto() {
      const off = !autoDataRef.current || els.axis.value !== "0" || els.auto.dataset.busy === "true";
      els.auto.disabled = off;
      els.autoPipe.disabled = off || noJobsRef.current !== null;
    }
    syncAutoRef.current = syncAuto;
    syncAuto();

    /** Sets `PS -p0 ps0` (with the row's P1 and pivot) once, as a drag there would, and commits it. */
    const setPsP0 = (ps0: number, p1: number) => {
      const overlay = tools.controller()?.slices;
      if (!overlay) {
        return;
      }
      write(overlay.phaseFromPs(ps0, p1, read()));
      const next = read();
      show(next);
      readout(next);
      commit();
    };

    /** Runs `task` with both Auto buttons disabled (DOM only: no render). */
    const busyAuto = async (task: () => Promise<void>) => {
      els.auto.dataset.busy = "true";
      syncAuto();
      try {
        await task();
      } catch (e) {
        setError(errorText(e));
      } finally {
        delete els.auto.dataset.busy;
        syncAuto();
      }
    };

    const onAuto = () =>
      busyAuto(async () => {
        const c = tools.controller();
        const dsp = await tools.loadDsp();
        const s = store.getState();
        const meta = activeSpectrum(s);
        const xCal = meta?.axes[s.plane.xAxis];
        const ps = c?.slices.ps(read());
        if (!c || !dsp || !meta || !xCal || !ps || disposed) {
          throw new Error(dsp ? "No X slice to phase" : "Auto needs @spex/dsp-wasm");
        }
        const form = tools.procForm.get()?.params();
        // The plane on screen: the rows of the Y analysis region (basicAutoPhase.com step 1).
        const frame = c.planeFrame;
        const slice = c.slices.getSlice(0);
        const plane = frame && frame.height > 1 && frame.width === xCal.size ? frame : null;
        const yCal = plane ? (meta.axes[s.plane.yAxis] ?? null) : null;
        // The plane and slice hold the X points EXT kept: search with P1 over them, then give
        // the result in the script's units (P1-22 fix).
        const psFrame = psFrameOf(xCal);
        const fixedP1 = sliceP1(ps.p1, xCal.size, psFrame);
        const { opts, solvent, ignored } = nativeAutoPhase(form?.autophase, xCal, yCal && { ...yCal, size: plane!.height }, fixedP1);
        let re: Float32Array;
        let im: Float32Array | undefined;
        let rows: number;
        if (plane) {
          re = plane.data;
          rows = plane.height;
        } else if (slice) {
          re = slice.re;
          im = slice.im ?? undefined;
          rows = 1;
        } else {
          throw new Error("No X slice to phase");
        }
        const width = re.length / rows;
        if (solvent) {
          re = zeroBand(re, width, solvent);
          im = im && zeroBand(im, width, solvent);
        }
        const res = dsp.autophase(re, im, rows, opts);
        if (disposed) {
          return;
        }
        const full = slicePsToFull({ p0: res.p0, p1: res.p1 }, xCal.size, psFrame);
        setPsP0(full.p0, full.p1);
        // The curve's best trial is the P0 before any 180° adjustment.
        curveData.current = { p0: res.curveP0, score: res.curveScore, best: res.adjusted180 ? res.p0 - 180 : res.p0 };
        const [x1, xn, y1, yn] = res.region;
        const where = plane ? `points ${x1}–${xn}, rows ${y1}–${yn}` : `points ${x1}–${xn} of the slice`;
        setOutcome({
          source: "native",
          p0: res.p0,
          detail: `${opts.metric ?? "sumNeg"}, ${where}${res.adjusted180 ? ", +180°" : ""}${
            ignored.length ? `; ${ignored.join(", ")} apply to the script only` : ""
          }`,
        });
      });

    const onAutoPipe = () =>
      busyAuto(async () => {
        const bridge = tools.procForm.get();
        const params = bridge?.params();
        const script = bridge?.script();
        if (!params || !script) {
          throw new Error("Auto (NMRPipe) runs the processing panel's script: open its FID or read the script first");
        }
        const text = autoPhaseBlock(await provider.emitProcScript(withXP0(params, "Auto")));
        const seen: { p0: number | null } = { p0: null };
        const last = await tools.runJob(
          "Auto (NMRPipe)",
          { text, cwd: dirname(script) },
          {
            onEvent: (ev) => {
              if (ev.kind === "autoPhase") seen.p0 = ev.p0;
            },
          },
        );
        if (disposed || !last) {
          return;
        }
        if (seen.p0 === null) {
          throw new Error("Auto (NMRPipe) printed no P0: see the Job log");
        }
        const s = store.getState();
        const header = activeSpectrum(s)?.axes[s.plane.xAxis]?.phase?.p0 ?? 0;
        const ps = tools.controller()?.slices.ps(read());
        // The row is relative to the data: the script's P0 less the phase already applied.
        setPsP0(seen.p0 - header, ps?.p1 ?? 0);
        curveData.current = null;
        setOutcome({
          source: "nmrpipe",
          p0: seen.p0,
          detail: `basicAutoPhase.com on ${params.input}${header ? `; the data already has P0 ${autoP0Text(header)}` : ""}`,
        });
      });

    const onAxis = () => {
      syncAuto();
      const axis = (Number(els.axis.value) === 1 ? 1 : 0) as PhaseAxis;
      void tools.ensureSlice(axis).then(() => {
        if (!disposed) {
          // The panel's (or script's) phase of that axis, less the header phase.
          const phase = rowPhaseForAxis(store, { form: tools.procForm.get(), editor: tools.editor.get() }, axis, read());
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
      setEnabled(!enabled);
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
    els.auto.addEventListener("click", onAuto);
    els.autoPipe.addEventListener("click", onAutoPipe);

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
      if (activeSpectrum(s)?.path !== activeSpectrum(prev)?.path) {
        // Another spectrum: the store reset the phase, and phasing is On again (Off for a 1D FID), as in nmrDraw.
        setEnabled(phasingStartsOn(activeSpectrum(s)));
        sync(phase);
        // The view takes the new plane in this same task; the pivot's range follows from it.
        queueMicrotask(() => !disposed && sync(store.getState().nmrdraw.phase));
        return;
      }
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
      els.auto.removeEventListener("click", onAuto);
      els.autoPipe.removeEventListener("click", onAutoPipe);
      syncAutoRef.current = () => undefined;
      tools.controller()?.slices.setPhase(null);
    };
  }, [store, tools, provider]);

  const apply = async () => {
    const path = store.getState().nmrdraw.comPath;
    const c = tools.controller();
    const phase = store.getState().nmrdraw.phase;
    const row = c?.slices.ps(phase);
    // The script's PS is absolute: the data's header phase plus the row's correction.
    const ps = row && toScriptPs(store, phase.axis, row);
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
      if (res.diff.length > 0 || (before !== undefined && before !== res.text)) {
        tools.scriptWritten(path, res.text);
      }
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
        <label style={styles.group} title={`The axis being phased: ${keyHint("H-Axis for a row", "slice1DHorizontal")}, ${keyHint("V-Axis for a column", "slice1DVertical")}`}>
          <select ref={axisRef} aria-label="H-axis" defaultValue="0">
            <option value="0">H-Axis: {xLabel}</option>
            <option value="1" disabled={oneD}>
              V-Axis: {oneD ? "none" : yLabel}
            </option>
          </select>
        </label>
        <label style={styles.group} title="Zero-fill to a power of two for the Hilbert transform (HT -zf)">
          <input ref={zfhtRef} type="checkbox" aria-label="zfht" />
          -zfht
        </label>
        <span style={styles.autoGroup}>
          <button
            ref={autoRef}
            type="button"
            aria-label="Auto"
            title="Auto: find X P0 here (phaseNMR's search on the plane's Y analysis region, with the processing panel's auto-phase settings)"
          >
            Auto
          </button>
          <button
            ref={autoPipeRef}
            type="button"
            aria-label="Auto (NMRPipe)"
            title={limits.jobs ?? "Auto (NMRPipe): run the panel script's basicAutoPhase.com on its input; the P0 the script will get"}
          >
            Auto (NMRPipe)
          </button>
          {outcome && (
            <span
              role="dialog"
              aria-label="Auto-phase result"
              data-testid="spex-autophase-result"
              data-source={outcome.source}
              data-p0={outcome.p0}
              style={styles.popover}
            >
              <span style={styles.popoverHead}>
                <strong>
                  {outcome.source === "native" ? "Auto" : "Auto (NMRPipe)"}: P0 {autoP0Text(outcome.p0)}
                </strong>
                <button type="button" aria-label="Close auto-phase result" onClick={() => setOutcome(null)} style={styles.popoverClose}>
                  ×
                </button>
              </span>
              <span style={styles.popoverDetail}>{outcome.detail}</span>
              {outcome.source === "native" && (
                <canvas ref={curveRef} width={240} height={80} aria-label="Metric by trial P0" data-testid="spex-autophase-curve" style={styles.curve} />
              )}
            </span>
          )}
        </span>
        <code ref={psRef} data-testid="spex-ps-text" style={styles.ps} />
        <button type="button" onClick={() => void apply()} {...unless(limits.edit, busy, comPath ?? "")}>
          Apply to {comPath ?? ".com"}
        </button>
        {diff && (
          <button type="button" onClick={() => void run()} {...unless(limits.jobs, busy || !comPath)}>
            Run
          </button>
        )}
        <button type="button" onClick={onClose} aria-label="Hide phasing row" title={keyHint("Hide the phasing row", "phaseSettings")} style={styles.close}>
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

/** Draws the metric by trial P0 (higher is better), with the chosen P0 marked. */
function drawCurve(canvas: HTMLCanvasElement, data: { p0: number[]; score: number[]; best: number } | null, theme: ThemeName): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return;
  }
  const { width: w, height: h } = canvas;
  ctx.clearRect(0, 0, w, h);
  if (!data || data.p0.length < 2) {
    return;
  }
  const x0 = data.p0[0]!;
  const x1 = data.p0[data.p0.length - 1]!;
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of data.score) {
    if (Number.isFinite(v)) {
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
  }
  if (!(hi > lo)) {
    hi = lo + 1;
  }
  const px = (p: number) => ((p - x0) / (x1 - x0 || 1)) * (w - 4) + 2;
  const py = (v: number) => h - 2 - ((v - lo) / (hi - lo)) * (h - 4);
  ctx.strokeStyle = PALETTE[theme].accent;
  ctx.lineWidth = 1;
  ctx.beginPath();
  data.p0.forEach((p, i) => {
    const v = data.score[i]!;
    if (i === 0) ctx.moveTo(px(p), py(v));
    else ctx.lineTo(px(p), py(v));
  });
  ctx.stroke();
  // The best trial, moved by whole turns into the searched range.
  let best = data.best;
  while (best > x1 && best - 360 >= x0) best -= 360;
  while (best < x0 && best + 360 <= x1) best += 360;
  ctx.strokeStyle = PALETTE[theme].warning;
  ctx.beginPath();
  ctx.moveTo(px(best), 0);
  ctx.lineTo(px(best), h);
  ctx.stroke();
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
  autoGroup: { position: "relative", display: "flex", alignItems: "center", gap: space.sm },
  popover: {
    position: "absolute",
    top: "100%",
    left: 0,
    zIndex: 20,
    marginTop: space.xs,
    display: "flex",
    flexDirection: "column",
    gap: space.xs,
    padding: space.sm,
    minWidth: 250,
    background: color.chrome,
    border: `1px solid ${color.border}`,
    borderRadius: radius.md,
    boxShadow: `0 4px 12px ${color.shadow}`,
  },
  popoverHead: { display: "flex", alignItems: "center", gap: space.md },
  popoverClose: { marginLeft: "auto", padding: "0 4px" },
  popoverDetail: { color: color.textMuted, fontSize: font.size.sm },
  curve: { width: 240, height: 80, background: color.inset, borderRadius: radius.sm },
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
