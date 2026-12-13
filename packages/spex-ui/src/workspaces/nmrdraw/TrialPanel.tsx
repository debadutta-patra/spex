// The 1D trial `Proc` menu (p Auto-Process 1D): a chain of SOL, SP, EM, GM,
// ZF, LP, FT, PS, POLY or CBF steps run on the script's input as a job
// (`runJob` with script text) on the chosen row, cut with `EXT` first; the
// one-row result is overlaid on the plane.

import { type CSSProperties, useState } from "react";

import { TRIAL_FUNCTIONS, type TrialFunction, type TrialStep } from "../../state/nmrdraw";
import { useSpexStore } from "../../state/react";
import { buildTrialScript, dirname, joinPath, scriptInput, trialChainFromScript, type TrialInputQuad } from "./com-script";
import { drawerStyles } from "./PhasingDrawer";
import { errorText, type NmrDrawTools, phaseDim } from "./tools";

/** Where trial results are written, next to the `.com` script. */
export const TRIAL_OUTPUT = "spex_trial.ft1";

export interface TrialPanelProps {
  tools: NmrDrawTools;
  onClose(): void;
}

export function TrialPanel({ tools, onClose }: TrialPanelProps) {
  const { store, provider } = tools;
  const trial = useSpexStore((s) => s.nmrdraw.trial);
  const comPath = useSpexStore((s) => s.nmrdraw.comPath);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const actions = store.getState().actions;

  const setSteps = (steps: TrialStep[]) => actions.setTrial({ steps });
  const update = (i: number, patch: Partial<TrialStep>) =>
    setSteps(trial.steps.map((s, k) => (k === i ? { ...s, ...patch } : s)));

  /** The script text: the open editor's buffer, else the file. */
  const scriptText = async (path: string) => {
    const bridge = tools.editor.get();
    return bridge && bridge.path() === path ? bridge.text() : (await provider.readComScript(path)).text;
  };

  const fromScript = async () => {
    if (!comPath) {
      setError("Set the .com script in the macro editor first");
      return;
    }
    try {
      const axis = store.getState().nmrdraw.phase.axis;
      const steps = trialChainFromScript(await scriptText(comPath), phaseDim(store, axis));
      if (steps.length) {
        setSteps(steps);
        setError(null);
      } else {
        setError(`${comPath} has no trial steps for this dimension`);
      }
    } catch (e) {
      setError(errorText(e));
    }
  };

  /** The trial input's Y size and X/Y quadrature (opened only to read its header). */
  const inputShape = async (path: string): Promise<{ rows: number; quad: TrialInputQuad } | null> => {
    const meta = await provider.openSpectrum(path);
    if (!(meta.id in store.getState().spectra)) {
      await provider.closeSpectrum(meta.id).catch(() => {});
    }
    const [x, y] = meta.axes;
    return meta.dims >= 2 && x && y ? { rows: y.size, quad: { xComplex: x.complex, yComplex: y.complex } } : null;
  };

  const run = async () => {
    if (!comPath) {
      setError("Set the .com script in the macro editor first");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const input = scriptInput(await scriptText(comPath));
      if (!input) {
        throw new Error(`${comPath} reads no -in file`);
      }
      const cwd = dirname(comPath) || ".";
      const shape = await inputShape(joinPath(dirname(comPath), input));
      const rows = shape?.rows ?? 1;
      const row = Math.min(trial.row, rows);
      const text = buildTrialScript({
        input,
        output: TRIAL_OUTPUT,
        steps: trial.steps,
        ...(shape && { row: { row, ...shape.quad } }),
      });
      const last = await tools.runJob("Trial", { text, cwd });
      if (last?.kind !== "finished" || last.exitCode !== 0) {
        return;
      }
      // The output holds only the cut row.
      const meta = await provider.openSpectrum(joinPath(dirname(comPath), TRIAL_OUTPUT));
      try {
        const frame = await provider.fetchSlice1D(meta.id, { axis: 0, coords: [0, 0, 0, 0], complex: false });
        const ax = meta.axes[0];
        const cal = ax && ax.domain === "freq" ? { size: frame.width, swHz: ax.swHz, origHz: ax.origHz, obsMhz: ax.obsMhz } : null;
        tools.controller()?.slices.setTrial(frame.data, cal, 0);
        tools.log.append(`[trial: row ${row} of ${rows}, ${frame.width} points${cal ? "" : ", time domain"}]`);
      } finally {
        await provider.closeSpectrum(meta.id).catch(() => {});
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section style={drawerStyles.drawer} aria-label="Trial processing" data-testid="spex-trial">
      <header style={drawerStyles.header}>
        <strong>Proc (1D trial)</strong>
        <label style={drawerStyles.inline}>
          Row
          <input
            type="number"
            aria-label="Trial row"
            min={1}
            value={trial.row}
            onChange={(e) => actions.setTrial({ row: Number(e.target.value) })}
            style={{ width: "4rem" }}
          />
        </label>
        <button type="button" onClick={onClose} aria-label="Close trial processing" style={drawerStyles.close}>
          ×
        </button>
      </header>
      <ol style={styles.list}>
        {trial.steps.map((step, i) => (
          <li key={i} style={styles.step}>
            <select
              aria-label={`Step ${i + 1} function`}
              value={step.fn}
              onChange={(e) => update(i, { fn: e.target.value as TrialFunction })}
            >
              {TRIAL_FUNCTIONS.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
            <input
              aria-label={`Step ${i + 1} arguments`}
              value={step.args}
              onChange={(e) => update(i, { args: e.target.value })}
              style={styles.args}
            />
            <button type="button" aria-label={`Remove step ${i + 1}`} onClick={() => setSteps(trial.steps.filter((_, k) => k !== i))}>
              −
            </button>
          </li>
        ))}
      </ol>
      <div style={styles.actions}>
        <button type="button" onClick={() => setSteps([...trial.steps, { fn: "EM", args: "-lb 5" }])}>
          Add step
        </button>
        <button type="button" onClick={() => void fromScript()} disabled={!comPath}>
          From script
        </button>
        <button type="button" onClick={() => void run()} disabled={busy || !trial.steps.length}>
          Run trial
        </button>
        <button type="button" onClick={() => tools.controller()?.slices.clearTrial()}>
          Clear
        </button>
      </div>
      {error && (
        <p role="alert" style={drawerStyles.error}>
          {error}
        </p>
      )}
    </section>
  );
}

const styles = {
  list: { margin: 0, paddingLeft: "1.5rem", display: "flex", flexDirection: "column", gap: 4, maxHeight: "9rem", overflow: "auto" },
  step: { display: "flex", gap: 4 },
  args: { flex: 1, minWidth: 0, fontFamily: "monospace" },
  actions: { display: "flex", gap: 8, flexWrap: "wrap" },
} satisfies Record<string, CSSProperties>;
