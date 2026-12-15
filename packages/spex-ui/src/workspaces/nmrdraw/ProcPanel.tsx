// The processing panel (P1-17): nmrDraw's left panel as a form over
// `ProcParams` (`basicFT2.com` / `basicFT3.com`), in nmrDraw's order:
//
//   Update Script / Edit Script / Execute Script
//   Show FID / Show FT / Show XY / Show XZ / Show YZ
//   Output, then per-axis sections X / Y / Z (solvent filter, window, zero
//   fill, FT, phase, extract, baseline), Linear prediction (Y/Z) and Special
//   (exchange Y/Z; NUS reconstruction, shown disabled).
//
// The form starts from the script beside the data (`parseProcScript`), or
// from `processingDefaults` when a FID has none. A script that does not
// parse was edited by hand: the panel says so, and Update replaces it only
// after showing the diff. Update also shows the diff when the file changed
// on disk since the panel last read or wrote it.
//
// Cold state only: the form is React state changed by typing and by the
// phasing row's settled phase (the store), never per frame.

import type { ProcAxis, ProcParams, ProcWindow, SpectrumMetadata } from "@spex/protocol";
import { type CSSProperties, type ReactNode, useCallback, useEffect, useRef, useState } from "react";

import { color, font, radius, space } from "../../shell/tokens";
import { useSpexStore } from "../../state/react";
import { activeSpectrum } from "../../state/store";
import { type DiffLine, diffLines } from "../conversion/line-diff";
import {
  type AxisKey,
  axisKeys,
  axisOf,
  dimAxisKey,
  intText,
  isFid,
  isNotFound,
  optionalInt,
  PLANE_AXES,
  type PlaneChoice,
  planeChoiceOf,
  planeChoices,
  phaseOf,
  sameParams,
  samePath,
  samePhase,
  scriptFiles,
  setBaseline,
  setExtract,
  setFirstPoint,
  setLp,
  setWindow,
  updateApod,
  updateAxis,
  validate,
  WINDOW_PARAMS,
  WINDOWS,
  withPhase,
} from "./proc-form";
import { errorText, type NmrDrawTools, phaseDim } from "./tools";

export interface ProcPanelProps {
  tools: NmrDrawTools;
  /** Opens a file in the view (Show FID, Show FT). */
  onOpen(path: string): void;
  /** Shows the dock's Script tab (Edit Script). */
  onEditScript(): void;
}

/** The script the form belongs to, as last read from or written to disk. */
interface ScriptDoc {
  path: string;
  /** The file's text as last read or written; null when there is no file yet. */
  disk: string | null;
  /** What that text means as parameters; null when there is no file or it was edited by hand. */
  saved: ProcParams | null;
  handEdited: boolean;
}

interface PendingWrite {
  text: string;
  params: ProcParams;
  diff: DiffLine[];
}

type Message = { kind: "info" | "error"; text: string } | null;

/** Phase typed in the form settles into the phasing row after this many ms. */
const PHASE_SETTLE_MS = 150;

const NUS_TOOLTIP = "NUS reconstruction runs nusPipe (SMILE), which spex does not run yet";

export function ProcPanel({ tools, onOpen, onEditScript }: ProcPanelProps) {
  const { store, provider } = tools;
  const meta = useSpexStore(activeSpectrum);
  const comPath = useSpexStore((s) => s.nmrdraw.comPath);
  // Only the axis pair: Z/A stepping must not re-render the panel (invariant 5).
  const shownPlane = useSpexStore((s) => planeChoiceOf(s.plane));
  const [docState, setDoc] = useState<ScriptDoc | null>(null);
  const [paramsState, setParams] = useState<ProcParams | null>(null);
  /** The spectrum the form was loaded for. */
  const [owner, setOwner] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState<"load" | "update" | "execute" | null>(null);
  const [pending, setPending] = useState<PendingWrite | null>(null);
  // The form belongs to the open data when it was loaded for it, or the data is
  // its script's input or output (Show FID / Show FT); otherwise it is hidden.
  const ownFiles = docState && paramsState ? scriptFiles(docState.path, paramsState) : null;
  const showing =
    !!meta &&
    !!owner &&
    (samePath(meta.path, owner) || (!!ownFiles && (samePath(meta.path, ownFiles.fid) || samePath(meta.path, ownFiles.ft))));
  const doc = showing ? docState : null;
  const params = showing ? paramsState : null;
  // The latest doc and form, for async handlers.
  const docRef = useRef(doc);
  const paramsRef = useRef(params);
  useEffect(() => {
    docRef.current = doc;
    paramsRef.current = params;
  }, [doc, params]);
  const visibleMessage = showing || (!docState && !paramsState) ? message : null;
  const loadRef = useRef(0);
  const settleRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** The script's text, or null when it does not exist. */
  const readScript = useCallback(
    async (path: string): Promise<string | null> => {
      try {
        return (await provider.readComScript(path)).text;
      } catch (e) {
        if (isNotFound(e)) {
          return null;
        }
        throw e;
      }
    },
    [provider],
  );

  /** Loads the form for `target`: its script if there is one, else the FID's defaults. */
  const load = useCallback(
    async (target: Pick<SpectrumMetadata, "path" | "axes">) => {
      const request = ++loadRef.current;
      setBusy("load");
      setPending(null);
      try {
        let script = store.getState().nmrdraw.comPath;
        let defaults: ProcParams | null = null;
        let found: string[] = [];
        if (isFid(target)) {
          const d = await provider.processingDefaults(target.path);
          script = d.script;
          defaults = d.params;
          found = d.notes;
        }
        if (!script) {
          if (request === loadRef.current) {
            setDoc(null);
            setParams(null);
            setOwner(target.path);
            setNotes([]);
            setMessage({ kind: "info", text: "Open a FID to start a processing script from its defaults." });
          }
          return;
        }
        const disk = await readScript(script);
        const parsed = disk === null ? null : await provider.parseProcScript(disk);
        if (request !== loadRef.current) {
          return;
        }
        const handEdited = disk !== null && parsed === null;
        setDoc({ path: script, disk, saved: parsed, handEdited });
        setOwner(target.path);
        setParams(parsed ?? defaults);
        setNotes(found);
        setMessage(
          disk === null && !defaults
            ? { kind: "info", text: `No ${script} yet. Open its FID to start from the processing defaults.` }
            : null,
        );
        if (defaults) {
          // Phasing, the Script tab and Proc ▸ Execute script use the same file.
          store.getState().actions.setComPath(script);
        }
      } catch (e) {
        if (request === loadRef.current) {
          setMessage({ kind: "error", text: errorText(e) });
        }
      } finally {
        if (request === loadRef.current) {
          setBusy(null);
        }
      }
    },
    [provider, store, readScript],
  );

  // A newly opened spectrum loads its script, unless it is the input or the
  // output of the script the form already shows (Show FID / Show FT).
  const metaPath = meta?.path ?? null;
  useEffect(() => {
    const target = metaPath ? activeSpectrum(store.getState()) : null;
    if (!target) {
      return;
    }
    const current = docRef.current;
    const p = paramsRef.current;
    if (current && p) {
      const files = scriptFiles(current.path, p);
      if (samePath(target.path, files.fid) || samePath(target.path, files.ft)) {
        return;
      }
    }
    if (!isFid(target)) {
      // Processed data: the script is read on request (Read script), so opening
      // a spectrum never probes for a file that may not exist.
      loadRef.current++;
      return;
    }
    // Started as a task (not inside the effect); a quicker next open cancels it.
    const start = setTimeout(() => void load(target), 0);
    return () => clearTimeout(start);
  }, [metaPath, store, load]);

  // The phasing row's settled phase -> the phased axis' P0/P1 (as the macro editor does).
  useEffect(
    () =>
      store.subscribe((s, prev) => {
        if (s.nmrdraw.phase === prev.nmrdraw.phase) {
          return;
        }
        const ps = tools.controller()?.slices.ps(s.nmrdraw.phase);
        if (!ps) {
          return;
        }
        const dim = phaseDim(store, s.nmrdraw.phase.axis);
        setParams((p) => (p ? withPhase(p, dim, ps.p0, ps.p1) : p));
      }),
    [store, tools],
  );

  useEffect(
    () => () => {
      if (settleRef.current !== null) clearTimeout(settleRef.current);
    },
    [],
  );

  /** P0/P1 typed for `key` -> the phasing row, when that axis is the one being phased. */
  const settlePhase = (next: ProcParams, key: AxisKey) => {
    if (settleRef.current !== null) clearTimeout(settleRef.current);
    settleRef.current = setTimeout(() => {
      settleRef.current = null;
      const phase = store.getState().nmrdraw.phase;
      const dim = phaseDim(store, phase.axis);
      const overlay = tools.controller()?.slices;
      const typed = phaseOf(next, dim);
      const current = overlay?.ps(phase);
      if (dimAxisKey(next, dim) !== key || !typed || !overlay || !current) {
        return;
      }
      if (samePhase(typed.p0, current.p0) && samePhase(typed.p1, current.p1)) {
        return;
      }
      store.getState().actions.setPhase(overlay.phaseFromPs(typed.p0, typed.p1, phase));
    }, PHASE_SETTLE_MS);
  };

  const edit = (f: (p: ProcParams) => ProcParams) => setParams((p) => (p ? f(p) : p));
  const editAxis = (key: AxisKey, f: (a: ProcAxis) => ProcAxis) => edit((p) => updateAxis(p, key, f));
  const editPhase = (key: AxisKey, field: "p0" | "p1", value: string) => {
    const p = paramsRef.current;
    if (!p) {
      return;
    }
    const next = updateAxis(p, key, (a) => ({ ...a, [field]: value }));
    paramsRef.current = next;
    setParams(next);
    settlePhase(next, key);
  };

  // ---- Update / Edit / Execute ----

  const write = async (target: ScriptDoc, text: string, written: ProcParams) => {
    const res = await provider.writeComScript(target.path, text);
    setDoc({ path: target.path, disk: res.text, saved: written, handEdited: false });
    setPending(null);
    const editor = tools.editor.get();
    if (editor?.path() === target.path) {
      if (editor.dirty()) {
        setMessage({ kind: "info", text: `Wrote ${target.path}. The Script tab still has unsaved edits of it.` });
        return;
      }
      editor.setText(res.text, true);
    }
    setMessage({ kind: "info", text: `Wrote ${target.path}` });
  };

  const update = async () => {
    const target = docRef.current;
    const p = paramsRef.current;
    if (!target || !p) {
      return;
    }
    const problems = validate(p);
    if (problems.length) {
      setMessage({ kind: "error", text: problems.join("\n") });
      return;
    }
    setBusy("update");
    setMessage(null);
    try {
      const text = await provider.emitProcScript(p);
      const disk = await readScript(target.path);
      if (disk !== null && disk !== text && (disk !== target.disk || target.handEdited)) {
        // Edited outside the panel: show what Update would replace.
        setPending({ text, params: p, diff: diffLines(disk, text) });
        return;
      }
      await write(target, text, p);
    } catch (e) {
      setMessage({ kind: "error", text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  const confirmWrite = async () => {
    const target = docRef.current;
    const write_ = pending;
    if (!target || !write_) {
      return;
    }
    setBusy("update");
    try {
      await write(target, write_.text, write_.params);
    } catch (e) {
      setMessage({ kind: "error", text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  const execute = async () => {
    const target = docRef.current;
    if (!target) {
      return;
    }
    const editor = tools.editor.get();
    if (editor?.path() === target.path && editor.dirty()) {
      setMessage({ kind: "error", text: `${target.path} has unsaved edits in the Script tab: save or run it there.` });
      onEditScript();
      return;
    }
    if (target.disk === null) {
      setMessage({ kind: "error", text: `${target.path} does not exist yet: press Update Script first.` });
      return;
    }
    setBusy("execute");
    setMessage(null);
    const last = await tools.runJob(target.path, { scriptPath: target.path });
    setBusy(null);
    if (last?.kind === "finished" && last.exitCode === 0) {
      setMessage({ kind: "info", text: "Script finished: Show FT opens the result." });
    } else if (last) {
      setMessage({ kind: "error", text: "Script did not finish: see the Job log." });
    }
  };

  // ---- view ----

  const files = doc && params ? scriptFiles(doc.path, params) : null;
  const planes = planeChoices(meta);
  const dirty = !!doc && !!params && (doc.disk === null || doc.handEdited || !sameParams(params, doc.saved));
  const problems = params ? validate(params) : [];
  const labels = meta?.axes.map((a) => a.label) ?? [];

  return (
    <div style={styles.root} data-testid="spex-proc-panel" data-busy={busy ?? ""} data-dirty={dirty}>
      <div style={styles.buttons}>
        <button
          type="button"
          style={styles.button}
          title="Update Script: write nmrproc.com from this form"
          disabled={!params || !doc || busy !== null}
          onClick={() => void update()}
        >
          Update{dirty ? " *" : ""}
        </button>
        <button type="button" style={styles.button} title="Edit Script: open the script in the Script tab (m)" onClick={onEditScript}>
          Edit
        </button>
        <button
          type="button"
          style={styles.button}
          title="Execute Script: run the script on disk (Proc ▸ Execute script)"
          disabled={!doc || busy !== null}
          onClick={() => void execute()}
        >
          Execute
        </button>
      </div>
      <div style={styles.buttons}>
        <button
          type="button"
          style={styles.small}
          title={files ? `Show FID: open ${files.fid}` : "Show FID: open the script's input"}
          disabled={!files}
          onClick={() => files && onOpen(files.fid)}
        >
          FID
        </button>
        <button
          type="button"
          style={styles.small}
          title={files ? `Show FT: open ${files.ft}` : "Show FT: open the script's output"}
          disabled={!files}
          onClick={() => files && onOpen(files.ft)}
        >
          FT
        </button>
        {(["xy", "xz", "yz"] as const).map((c: PlaneChoice) => (
          <button
            key={c}
            type="button"
            style={{ ...styles.small, ...(shownPlane === c && planes[c] ? styles.pressed : null) }}
            title={`Show ${c.toUpperCase()}: draw the ${c.toUpperCase()} plane`}
            aria-label={`Show ${c.toUpperCase()}`}
            aria-pressed={shownPlane === c}
            disabled={!planes[c]}
            onClick={() => store.getState().actions.selectPlane(PLANE_AXES[c])}
          >
            {c.toUpperCase()}
          </button>
        ))}
      </div>

      {!doc && !params && meta && !isFid(meta) && busy === null && (
        <div style={styles.buttons}>
          <button
            type="button"
            style={styles.button}
            title={`Read Script: load ${comPath ?? "nmrproc.com"} into the form`}
            disabled={!comPath}
            onClick={() => void load(meta)}
          >
            Read script
          </button>
        </div>
      )}
      {!doc && !params && meta && !isFid(meta) && !visibleMessage && (
        <p style={styles.info}>Open a FID to start from its processing defaults, or read the script beside this spectrum.</p>
      )}
      {doc && (
        <div style={styles.script} title={doc.path} data-testid="spex-proc-script">
          {doc.path}
          {doc.disk === null && " (new)"}
          <button
            type="button"
            aria-label="Reload script"
            title="Read the script from disk again"
            style={styles.reload}
            disabled={busy !== null || !meta}
            onClick={() => meta && void load(meta)}
          >
            ↻
          </button>
        </div>
      )}
      {doc?.handEdited && (
        <p role="note" style={styles.warning} data-testid="spex-proc-hand-edited">
          This script was edited by hand: the form shows {params ? "the processing defaults" : "nothing it can read"}, and Update
          Script replaces the file after showing the diff.
        </p>
      )}
      {visibleMessage && message && (
        // aria-live, not role=status: the status bar's file line is the page's one status region.
        <p
          role={message.kind === "error" ? "alert" : undefined}
          aria-live={message.kind === "error" ? undefined : "polite"}
          data-testid="spex-proc-message"
          style={message.kind === "error" ? styles.error : styles.info}
        >
          {message.text}
        </p>
      )}
      {notes.map((n) => (
        <p key={n} style={styles.info}>
          {n}
        </p>
      ))}
      {dirty && !visibleMessage && params && (
        <p style={styles.info}>{problems.length ? problems[0] : "Not written yet: press Update."}</p>
      )}

      {params && (
        <>
          <Field label="Output" title="Output: the processed file (2D) or file template (3D)">
            <input aria-label="Output" style={styles.input} value={params.output} onChange={(e) => edit((p) => ({ ...p, output: e.target.value }))} />
          </Field>
          {params.z && (
            <Field label="Interm." title="3D: the template the XY pass writes and the Z pass reads (basicFT3.com -ft2)">
              <input
                aria-label="Intermediate"
                style={styles.input}
                value={params.intermediate ?? ""}
                onChange={(e) => edit((p) => ({ ...p, intermediate: e.target.value }))}
              />
            </Field>
          )}

          {axisKeys(params).map((key, i) => (
            <AxisSection
              key={key}
              axisKey={key}
              label={labels[i]}
              axis={axisOf(params, key)!}
              edit={edit}
              editAxis={editAxis}
              editPhase={editPhase}
            />
          ))}

          {params.z && (
            <Section title="Linear prediction" testId="spex-proc-lp">
              {(["y", "z"] as const).map((key) => {
                const a = axisOf(params, key)!;
                const K = key.toUpperCase();
                return (
                  <div key={key} style={styles.group}>
                    <Check
                      label={`${K} LP`}
                      title={`LP on ${K}: linear prediction before the window (basicFT3 -${key}LP)`}
                      checked={!!a.lp}
                      onChange={(on) => edit((p) => setLp(p, key, on))}
                    />
                    {a.lp && <LpFields axisKey={key} lp={a.lp} editAxis={editAxis} />}
                  </div>
                );
              })}
            </Section>
          )}
          {!params.z && (
            <Section title="Linear prediction" testId="spex-proc-lp">
              <Check
                label="Y LP"
                title="LP on Y: linear prediction before the window (basicFT2 -yLP)"
                checked={!!params.y.lp}
                onChange={(on) => edit((p) => setLp(p, "y", on))}
              />
              {params.y.lp && <LpFields axisKey="y" lp={params.y.lp} editAxis={editAxis} />}
            </Section>
          )}

          <Section title="Special" testId="spex-proc-special">
            <Check
              label="Exchange Y/Z"
              title={params.z ? "Write the result with Y and Z exchanged (basicFT3.com -yz)" : "Exchange Y/Z applies to 3D data"}
              checked={params.exchangeYz}
              disabled={!params.z}
              onChange={(on) => edit((p) => ({ ...p, exchangeYz: on }))}
            />
            <span title={NUS_TOOLTIP} style={styles.disabledWrap}>
              <Check label="NUS reconstruction" title={NUS_TOOLTIP} checked={false} disabled onChange={() => undefined} />
            </span>
          </Section>
        </>
      )}

      {pending && doc && (
        <DiffDialog
          path={doc.path}
          handEdited={doc.handEdited}
          diff={pending.diff}
          busy={busy !== null}
          onConfirm={() => void confirmWrite()}
          onCancel={() => setPending(null)}
        />
      )}
    </div>
  );
}

// ---- per-axis section ----

interface AxisSectionProps {
  axisKey: AxisKey;
  label: string | undefined;
  axis: ProcAxis;
  edit(f: (p: ProcParams) => ProcParams): void;
  editAxis(key: AxisKey, f: (a: ProcAxis) => ProcAxis): void;
  editPhase(key: AxisKey, field: "p0" | "p1", value: string): void;
}

function AxisSection({ axisKey: key, label, axis: a, edit, editAxis, editPhase }: AxisSectionProps) {
  const K = key.toUpperCase();
  const direct = key === "x";
  const q = WINDOW_PARAMS[a.apod.window];
  const qFields = (["q1", "q2", "q3"] as const).flatMap((field, i) => {
    const name = q[i];
    return name ? [{ field, name }] : [];
  });
  return (
    <Section title={`${K} axis${label ? `: ${label}` : ""}`} testId={`spex-proc-axis-${key}`} open>
      {direct && (
        <Check
          label={`${K} solvent filter`}
          text="Solvent filter (SOL)"
          title="SOL: time-domain solvent filter (basicFT -xSOL)"
          checked={a.sol}
          onChange={(on) => editAxis(key, (x) => ({ ...x, sol: on }))}
        />
      )}
      <Field label="Window" title={`${K} window function (basicFT -${key}APOD)`}>
        <select
          aria-label={`${K} window`}
          style={styles.input}
          value={a.apod.window}
          onChange={(e) => edit((p) => setWindow(p, key, e.target.value as ProcWindow))}
        >
          {WINDOWS.map((w) => (
            <option key={w} value={w}>
              {w}
            </option>
          ))}
        </select>
      </Field>
      <div style={styles.triple}>
        {qFields.map(({ field, name }) => (
          <label key={field} style={styles.mini} title={`${a.apod.window} -${a.apod.window === "SP" ? name : field} (${name})`}>
            <span style={styles.miniLabel}>{name}</span>
            <input
              aria-label={`${K} ${name}`}
              style={styles.input}
              value={a.apod[field]}
              onChange={(e) => edit((p) => updateApod(p, key, { [field]: e.target.value }))}
            />
          </label>
        ))}
        <label style={styles.mini} title="-c: first-point scale; empty is basicFT's Auto (0.5, or 1.0 when |P1| ≥ 10)">
          <span style={styles.miniLabel}>c</span>
          <input
            aria-label={`${K} first point`}
            style={styles.input}
            placeholder="Auto"
            value={a.apod.c ?? ""}
            onChange={(e) => edit((p) => setFirstPoint(p, key, e.target.value))}
          />
        </label>
      </div>
      <Field label="Zero fill" title={`${K} ZF: -zf doubles N times, -size sets the size, -pad adds points`}>
        <div style={styles.inline}>
          <select
            aria-label={`${K} zero fill mode`}
            style={{ ...styles.input, flex: "0 0 4.2em" }}
            value={a.zf.mode}
            onChange={(e) => editAxis(key, (x) => ({ ...x, zf: { ...x.zf, mode: e.target.value as ProcAxis["zf"]["mode"] } }))}
          >
            <option value="zf">-zf</option>
            <option value="size">-size</option>
            <option value="pad">-pad</option>
          </select>
          <input
            aria-label={`${K} zero fill`}
            style={styles.input}
            type="number"
            min={0}
            step={1}
            value={a.zf.count}
            onChange={(e) => {
              const n = optionalInt(e.target.value);
              if (n !== null) editAxis(key, (x) => ({ ...x, zf: { ...x.zf, count: n } }));
            }}
          />
          <Check
            label={`${K} zero fill auto`}
            text="-auto"
            title="-auto: round up to a power of two"
            checked={a.zf.auto}
            onChange={(on) => editAxis(key, (x) => ({ ...x, zf: { ...x.zf, auto: on } }))}
          />
        </div>
      </Field>
      <Field label="FT" title={`${K} FT flags`}>
        <div style={styles.inline}>
          {(["neg", "alt", "auto"] as const).map((flag) => (
            <Check
              key={flag}
              label={`${K} FT -${flag}`}
              text={`-${flag}`}
              title={
                flag === "neg"
                  ? "-neg: negate imaginaries (reverse the spectrum)"
                  : flag === "alt"
                    ? "-alt: sign-alternate the data (centre the spectrum)"
                    : "-auto: choose the FT mode from the header"
              }
              checked={a.ft[flag]}
              onChange={(on) => editAxis(key, (x) => ({ ...x, ft: { ...x.ft, [flag]: on } }))}
            />
          ))}
        </div>
      </Field>
      <Field label="Phase" title={`${K} PS: P0 and P1 in degrees; follows the phasing row for the phased axis`}>
        <div style={styles.inline}>
          <input aria-label={`${K} P0`} title="P0 (degrees)" style={styles.input} value={a.p0} onChange={(e) => editPhase(key, "p0", e.target.value)} />
          <input aria-label={`${K} P1`} title="P1 (degrees)" style={styles.input} value={a.p1} onChange={(e) => editPhase(key, "p1", e.target.value)} />
        </div>
      </Field>
      {direct && (
        <>
          <Check
            label={`${K} extract`}
            text="Extract region (EXT)"
            title="EXT: keep part of the spectrum (basicFT -xEXT)"
            checked={!!a.ext}
            onChange={(on) => edit((p) => setExtract(p, on))}
          />
          {a.ext && (
            <div style={styles.inline}>
              <input
                aria-label={`${K} extract x1`}
                title="-x1: first point, with an optional %, ppm, Hz or pts unit"
                style={styles.input}
                value={a.ext.x1}
                onChange={(e) => editAxis(key, (x) => ({ ...x, ext: x.ext ? { ...x.ext, x1: e.target.value } : null }))}
              />
              <input
                aria-label={`${K} extract xn`}
                title="-xn: last point, with an optional %, ppm, Hz or pts unit"
                style={styles.input}
                value={a.ext.xn}
                onChange={(e) => editAxis(key, (x) => ({ ...x, ext: x.ext ? { ...x.ext, xn: e.target.value } : null }))}
              />
              <Check
                label={`${K} extract -sw`}
                text="-sw"
                title="-sw: adjust the spectral width and origin"
                checked={a.ext.sw}
                onChange={(on) => editAxis(key, (x) => ({ ...x, ext: x.ext ? { ...x.ext, sw: on } : null }))}
              />
            </div>
          )}
        </>
      )}
      <div style={styles.inline}>
        <Check
          label={`${K} baseline`}
          text="Baseline (POLY)"
          title={`POLY -auto: automatic polynomial baseline correction${direct ? " (runs last, after the indirect axes)" : ""}`}
          checked={!!a.baseline}
          onChange={(on) => edit((p) => setBaseline(p, key, on))}
        />
        {a.baseline && (
          <input
            aria-label={`${K} baseline order`}
            title="-ord: polynomial order; empty is NMRPipe's default"
            placeholder="ord"
            style={{ ...styles.input, flex: "0 0 3.5em" }}
            value={intText(a.baseline.ord)}
            onChange={(e) => editAxis(key, (x) => ({ ...x, baseline: { ord: optionalInt(e.target.value) } }))}
          />
        )}
      </div>
    </Section>
  );
}

function LpFields({
  axisKey: key,
  lp,
  editAxis,
}: {
  axisKey: AxisKey;
  lp: NonNullable<ProcAxis["lp"]>;
  editAxis(key: AxisKey, f: (a: ProcAxis) => ProcAxis): void;
}) {
  const K = key.toUpperCase();
  const set = (patch: Partial<typeof lp>) => editAxis(key, (a) => ({ ...a, lp: a.lp ? { ...a.lp, ...patch } : null }));
  return (
    <div style={styles.inline}>
      <Check label={`${K} LP -fb`} text="-fb" title="-fb: forward-backward prediction" checked={lp.fb} onChange={(fb) => set({ fb })} />
      <input
        aria-label={`${K} LP points`}
        title="-pred: points to predict; empty is NMRPipe's default"
        placeholder="pred"
        style={styles.input}
        value={intText(lp.pred)}
        onChange={(e) => set({ pred: optionalInt(e.target.value) })}
      />
      <input
        aria-label={`${K} LP order`}
        title="-ord: prediction order; empty is NMRPipe's default"
        placeholder="ord"
        style={styles.input}
        value={intText(lp.ord)}
        onChange={(e) => set({ ord: optionalInt(e.target.value) })}
      />
    </div>
  );
}

// ---- small pieces ----

function Section({ title, testId, open, children }: { title: string; testId: string; open?: boolean; children: ReactNode }) {
  return (
    <details open={open} style={styles.section} data-testid={testId}>
      <summary style={styles.summary}>{title}</summary>
      <div style={styles.sectionBody}>{children}</div>
    </details>
  );
}

function Field({ label, title, children }: { label: string; title: string; children: ReactNode }) {
  return (
    <div style={styles.field} title={title}>
      <span style={styles.fieldLabel}>{label}</span>
      <div style={styles.fieldBody}>{children}</div>
    </div>
  );
}

function Check({
  label,
  text,
  title,
  checked,
  disabled,
  onChange,
}: {
  /** Accessible name. */
  label: string;
  /** Visible text; the accessible name when omitted. */
  text?: string;
  title: string;
  checked: boolean;
  disabled?: boolean;
  onChange(on: boolean): void;
}) {
  return (
    <label style={{ ...styles.check, ...(disabled ? styles.disabled : null) }} title={title}>
      <input type="checkbox" aria-label={label} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      {text ?? label}
    </label>
  );
}

function DiffDialog({
  path,
  handEdited,
  diff,
  busy,
  onConfirm,
  onCancel,
}: {
  path: string;
  handEdited: boolean;
  diff: DiffLine[];
  busy: boolean;
  onConfirm(): void;
  onCancel(): void;
}) {
  return (
    <div role="dialog" aria-modal="true" aria-label="Replace processing script" style={styles.dialog} data-testid="spex-proc-diff">
      <strong>Replace {path}?</strong>
      <p style={styles.info}>
        {handEdited ? "The script was edited by hand." : "The script changed on disk since the panel read it."} Update Script
        replaces it with the form's script:
      </p>
      <pre style={styles.diff}>
        {diff.map((d, i) => (
          <div key={i} style={d.op === "add" ? styles.add : d.op === "del" ? styles.del : undefined} data-op={d.op}>
            {d.op === "add" ? "+ " : d.op === "del" ? "- " : "  "}
            {d.text}
          </div>
        ))}
      </pre>
      <div style={styles.buttons}>
        <button type="button" onClick={onConfirm} disabled={busy}>
          Replace script
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

const input: CSSProperties = {
  flex: 1,
  minWidth: 0,
  width: "100%",
  boxSizing: "border-box",
  fontSize: font.size.md,
  fontFamily: font.mono,
};

const styles = {
  root: { display: "flex", flexDirection: "column", gap: space.sm, fontSize: font.size.md, minWidth: 0 },
  buttons: { display: "flex", gap: space.sm, flexWrap: "wrap" },
  button: { flex: 1, minWidth: 0 },
  small: { flex: 1, minWidth: 0, padding: "1px 2px" },
  pressed: { background: color.hover },
  script: {
    display: "flex",
    alignItems: "center",
    gap: space.sm,
    color: color.textMuted,
    fontFamily: font.mono,
    fontSize: font.size.sm,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  reload: { marginLeft: "auto", padding: "0 4px" },
  warning: { margin: 0, color: color.warning, fontSize: font.size.sm },
  error: { margin: 0, color: color.danger, fontSize: font.size.sm, whiteSpace: "pre-wrap" },
  info: { margin: 0, color: color.textMuted, fontSize: font.size.sm },
  section: { border: `1px solid ${color.border}`, borderRadius: radius.md, padding: `${space.xs}px ${space.sm}px` },
  summary: { cursor: "pointer", color: color.text, fontWeight: 600 },
  sectionBody: { display: "flex", flexDirection: "column", gap: space.sm, paddingTop: space.sm },
  group: { display: "flex", flexDirection: "column", gap: space.xs },
  field: { display: "flex", alignItems: "center", gap: space.sm, minWidth: 0 },
  fieldLabel: { flex: "0 0 4.2em", color: color.textMuted },
  fieldBody: { flex: 1, minWidth: 0, display: "flex" },
  triple: { display: "flex", gap: space.sm, minWidth: 0 },
  mini: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column" },
  miniLabel: { color: color.textMuted, fontSize: font.size.sm },
  inline: { display: "flex", alignItems: "center", gap: space.sm, minWidth: 0, flex: 1 },
  check: { display: "inline-flex", alignItems: "center", gap: 2, whiteSpace: "nowrap" },
  disabled: { opacity: 0.5 },
  disabledWrap: { display: "inline-block" },
  input,
  dialog: {
    position: "fixed",
    left: "50%",
    top: "15%",
    transform: "translateX(-50%)",
    width: "min(40rem, 90vw)",
    maxHeight: "70vh",
    display: "flex",
    flexDirection: "column",
    gap: space.md,
    padding: space.lg,
    background: color.surface,
    border: `1px solid ${color.border}`,
    borderRadius: radius.md,
    boxShadow: "0 8px 24px rgba(0,0,0,0.5)",
    zIndex: 20,
  },
  diff: {
    margin: 0,
    overflow: "auto",
    flex: 1,
    minHeight: 0,
    background: color.inset,
    border: `1px solid ${color.border}`,
    padding: space.sm,
    fontFamily: font.mono,
    fontSize: font.size.sm,
  },
  add: { color: color.success },
  del: { color: color.danger },
} satisfies Record<string, CSSProperties>;
