// The 1D trial `Proc` menu (p Auto-Process 1D): a chain of SOL, SP, EM, GM,
// ZF, LP, FT, PS, POLY or CBF steps run on the script's input as a job
// (`runJob` with script text) on the chosen row, cut with `EXT` first; the
// one-row result is overlaid on the plane.
//
// Each step shows its arguments as fields named after `ProcParams`
// (`trial-fields.ts`), plus an "other" field for the words no field claims.
// Steps keep their argument text, so a chain loaded "From script" runs with
// the script's exact arguments until a field is edited.

import { type CSSProperties, type KeyboardEvent, useState } from "react";

import { color, font, space } from "../../shell/tokens";

import { TRIAL_FUNCTIONS, type TrialFunction, type TrialStep } from "../../state/nmrdraw";
import { dirname, joinPath } from "../../state/paths";
import { useSpexStore } from "../../state/react";
import { unless, useLimits } from "../../state/limits";
import { buildTrialScript, scriptInput, trialChainFromScript, type TrialInputQuad } from "./com-script";
import { drawerStyles } from "./drawer-styles";
import { errorText, type NmrDrawTools, phaseDim } from "./tools";
import { DEFAULT_TRIAL_ARGS, readStepArgs, setStepField, setStepRaw, trialFields } from "./trial-fields";

/** Where trial results are written, next to the `.com` script. */
export const TRIAL_OUTPUT = "spex_trial.ft1";

export interface TrialPanelProps {
  tools: NmrDrawTools;
  onClose(): void;
}

export function TrialPanel({ tools, onClose }: TrialPanelProps) {
  const limits = useLimits();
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
      setError("Set the .com script in the script editor first");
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

  /** The trial input's Y points and X/Y quadrature (opened only to read its header). */
  const inputShape = async (path: string): Promise<{ rows: number; quad: TrialInputQuad } | null> => {
    const meta = await provider.openSpectrum(path);
    if (!(meta.id in store.getState().spectra)) {
      await provider.closeSpectrum(meta.id).catch(() => {});
    }
    const [x, y] = meta.axes;
    if (meta.dims < 2 || !x || !y) {
      return null;
    }
    const pairs = y.interleaved === true;
    return { rows: pairs ? y.size / 2 : y.size, quad: { xComplex: x.complex, yComplex: y.complex || pairs } };
  };

  const run = async () => {
    if (!comPath) {
      setError("Set the .com script in the script editor first");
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
      // The dock stays on this tab: the status bar and the Job log tab show the job.
      const last = await tools.runJob("Trial", { text, cwd }, { showLog: false });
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
          <StepRow
            key={i}
            index={i}
            step={step}
            onChange={(next) => update(i, next)}
            onRemove={() => setSteps(trial.steps.filter((_, k) => k !== i))}
          />
        ))}
      </ol>
      <div style={styles.actions}>
        <button type="button" onClick={() => setSteps([...trial.steps, { fn: "EM", args: DEFAULT_TRIAL_ARGS.EM }])}>
          Add step
        </button>
        <button type="button" onClick={() => void fromScript()} disabled={!comPath}>
          From script
        </button>
        <button type="button" onClick={() => void run()} {...unless(limits.jobs, busy || !trial.steps.length)}>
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

interface StepRowProps {
  index: number;
  step: TrialStep;
  onChange(step: TrialStep): void;
  onRemove(): void;
}

/** One trial step: the function, its named fields and the other arguments. */
function StepRow({ index, step, onChange, onRemove }: StepRowProps) {
  const n = index + 1;
  const fields = trialFields(step.fn);
  const parsed = readStepArgs(step.fn, step.args);
  // The other-arguments field commits on blur or Enter, so a half-typed flag
  // is not claimed by a named field while it is typed.
  const [draft, setDraft] = useState<string | null>(null);
  const commitRaw = () => {
    if (draft !== null && draft !== parsed.raw) {
      onChange({ ...step, args: setStepRaw(step.fn, step.args, draft) });
    }
    setDraft(null);
  };
  const onRawKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      commitRaw();
    } else if (e.key === "Escape") {
      setDraft(null);
    }
  };
  return (
    <li style={styles.step} data-testid={`spex-trial-step-${n}`}>
      <select
        aria-label={`Step ${n} function`}
        value={step.fn}
        onChange={(e) => {
          const fn = e.target.value as TrialFunction;
          setDraft(null);
          onChange({ fn, args: DEFAULT_TRIAL_ARGS[fn] });
        }}
        style={styles.fn}
      >
        {TRIAL_FUNCTIONS.map((f) => (
          <option key={f} value={f}>
            {f}
          </option>
        ))}
      </select>
      {fields.map((f) =>
        f.kind === "value" ? (
          <label key={f.key} style={styles.field} title={`${f.flag}: ${f.title}`}>
            {f.key}
            <input
              aria-label={`Step ${n} ${step.fn} ${f.key}`}
              value={parsed.values[f.key] ?? ""}
              onChange={(e) => onChange({ ...step, args: setStepField(step.fn, step.args, f.key, e.target.value) })}
              style={styles.value}
            />
          </label>
        ) : (
          <label key={f.key} style={styles.field} title={`${f.flag}: ${f.title}`}>
            <input
              type="checkbox"
              aria-label={`Step ${n} ${step.fn} ${f.key}`}
              checked={parsed.switches[f.key] ?? false}
              onChange={(e) => onChange({ ...step, args: setStepField(step.fn, step.args, f.key, e.target.checked) })}
            />
            {f.key}
          </label>
        ),
      )}
      <label style={{ ...styles.field, ...styles.rawLabel }} title="Arguments no field above covers, as nmrPipe takes them">
        {fields.length ? "other" : "args"}
        <input
          aria-label={`Step ${n} other arguments`}
          value={draft ?? parsed.raw}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitRaw}
          onKeyDown={onRawKey}
          placeholder={fields.length ? "" : `${step.fn} arguments`}
          style={styles.raw}
        />
      </label>
      <button type="button" aria-label={`Remove step ${n}`} title="Remove this step" onClick={onRemove}>
        −
      </button>
    </li>
  );
}

const styles = {
  list: { margin: 0, paddingLeft: "1.5rem", display: "flex", flexDirection: "column", gap: space.sm, overflow: "auto" },
  step: { display: "flex", alignItems: "center", gap: space.md, flexWrap: "wrap" },
  fn: { width: "5.5rem" },
  field: { display: "flex", alignItems: "center", gap: space.xs, color: color.textMuted, fontSize: font.size.md },
  value: { width: "4.5rem", fontFamily: font.mono },
  rawLabel: { flex: "1 1 8rem", minWidth: "8rem" },
  raw: { flex: 1, minWidth: 0, fontFamily: font.mono },
  actions: { display: "flex", gap: 8, flexWrap: "wrap" },
} satisfies Record<string, CSSProperties>;
