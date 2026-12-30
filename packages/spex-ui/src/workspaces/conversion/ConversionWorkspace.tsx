// ConversionWorkspace: the page that NMRPipe's `bruker` window (conv.tcl) is
// in nmrDraw. Read the parameters of a spectrometer directory, edit them in a
// form laid out as `bruker`'s, see the fid.com the backend emits (and its
// difference from the script on disk), save and execute it, and open the
// result.
//
// What `bruker` does not do: every entry is checked (check.ts), and a script
// with a wrong one is neither saved nor run.
//
// Cold state (the `conversion` store slice): directory, the spec as read and
// as edited, entries that are not values, script name. The run, its log and
// its result outlive the view (ConversionRun). Transient state (preview text,
// script on disk, size of the data) is local; log lines go straight to the DOM.

import type { ConversionSpec, SpectrumDataProvider } from "@spex/protocol";
import { type FormEvent, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { useConfirm } from "../../shell/ConfirmDialog";
import { FileBrowser } from "../../shell/FileChooser";
import { useKeptState } from "../../state/drafts";
import { unless, useLimits } from "../../state/limits";
import { SpexStoreProvider, useOptionalSpexStoreApi, useSpexStore, useSpexStoreApi } from "../../state/react";
import type { SpexStore } from "../../state/store";
import { NmrDrawWorkspace } from "../nmrdraw/NmrDrawWorkspace";
import { canRun, checkConversion, type ConversionMessage, entryName } from "./check";
import { ConversionForm } from "./ConversionForm";
import { ConversionRun } from "./conversion-run";
import { Form, type FormContext } from "./entries";
import { diffLines, hasChanges } from "./line-diff";
import { rememberedChoice } from "./interleave";
import { conversionRunPaths, dataFolder, readScriptOnDisk } from "./run";
import { type Calibration, inspectedInOrder, interleaveIsOpen, startingSpec } from "./slice";
import { changedFields, CONVERTER, seriesAxis, swapDims } from "./spec-edit";
import { CONVERSION_CSS, DIFF_STYLE, styles } from "./styles";

export interface ConversionWorkspaceProps {
  provider: SpectrumDataProvider;
  /** Read on mount when given. */
  initialDir?: string | undefined;
  /** Share a store with the host; one is created per workspace otherwise. */
  store?: SpexStore;
  /**
   * "Open Result": the host shows `path` in its NmrDrawWorkspace. Without
   * it, the workspace opens the result in an NmrDrawWorkspace of its own.
   */
  onOpenResult?: (path: string) => void;
}

export function ConversionWorkspace(props: ConversionWorkspaceProps) {
  const outer = useOptionalSpexStoreApi();
  if (props.store || !outer) {
    return (
      <SpexStoreProvider {...(props.store ? { store: props.store } : {})}>
        <Shell {...props} />
      </SpexStoreProvider>
    );
  }
  return <Shell {...props} />;
}

type ScanStatus = { kind: "idle" } | { kind: "scanning" } | { kind: "error"; message: string };

/** The preview of one spec: `text` or `error` once `emitFidCom` answered. */
interface Preview {
  spec: ConversionSpec;
  text?: string;
  error?: string;
}

/** New carriers on their way, or why there are none. */
type Recalibration = { kind: "pending"; by: Calibration } | { kind: "error"; message: string } | null;

const DEBOUNCE_MS = 120;

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function Shell({ provider, initialDir, onOpenResult }: ConversionWorkspaceProps) {
  const limits = useLimits();
  const recentId = useId();
  const rootRef = useRef<HTMLElement>(null);
  const store = useSpexStoreApi();
  const state = useSpexStore((s) => s.conversion);
  const { dir, inspected, spec, drafts, order, calibration, openAfter, scriptName, recentDirs, interleaveChoices } = state;
  const actions = useSpexStore((s) => s.actions.conversion);
  const setLayout = useSpexStore((s) => s.actions.setLayout);
  const { ask, dialog } = useConfirm();

  const [scan, setScan] = useState<ScanStatus>({ kind: "idle" });
  /** The directory the current spec came from (the entry may since have changed). */
  const [scannedDir, setScannedDir] = useKeptState(store, "conversion:scanned-dir", dir);
  const [recalibration, setRecalibration] = useState<Recalibration>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [size, setSize] = useState<{ key: string; bytes: number | null | undefined } | null>(null);
  const [disk, setDisk] = useState<{ path: string; version: number; text: string | null } | null>(null);
  const [showDiff, setShowDiff] = useState(false);
  /** What Save Script, or a refusal to run, has to say; until the next step. */
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);
  const [saves, setSaves] = useState(0);
  const conversion = useMemo(() => ConversionRun.of(store), [store]);
  const { status: run, ended, requested } = useSyncExternalStore(conversion.subscribe, conversion.get, conversion.get);
  const [browsing, setBrowsing] = useState(false);
  const [embeddedResult, setEmbeddedResult] = useState<string | null>(null);
  /** The log starts with what the run has printed so far. */
  const attachLog = useCallback((pre: HTMLPreElement | null) => conversion.log.attach({ pre }), [conversion]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const running = run.kind === "running";
  const folder = spec ? dataFolder(scannedDir, spec) : scannedDir;
  const name = scriptName.trim();
  const scriptPath = spec ? conversionRunPaths(folder, name, spec).scriptPath : null;
  const diskVersion = ended + saves;

  // --- reading the parameters ---

  const calibrationSeq = useRef(0);
  const calibrationTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** Carriers still on their way are for a form that is no more. */
  const dropCalibration = useCallback(() => {
    calibrationSeq.current++;
    clearTimeout(calibrationTimer.current);
    setRecalibration(null);
  }, []);

  const scanSeq = useRef(0);
  const scanDir = useCallback(
    async (target: string) => {
      const trimmed = target.trim();
      if (!trimmed) {
        return;
      }
      // The folder asked for last is the one shown, whichever is read first.
      const seq = ++scanSeq.current;
      setScan({ kind: "scanning" });
      try {
        const by = store.getState().conversion.calibration;
        const next = await provider.inspectConversionDir(trimmed, by === "h2o" ? undefined : { calibration: by });
        if (seq !== scanSeq.current) {
          return;
        }
        dropCalibration();
        actions.inspected(trimmed, next);
        setScannedDir(trimmed);
        conversion.clear();
        setNote(null);
        setScan({ kind: "idle" });
      } catch (err) {
        if (seq === scanSeq.current) {
          setScan({ kind: "error", message: errorText(err) });
        }
      }
    },
    [provider, store, actions, conversion, setScannedDir, dropCalibration],
  );

  // Read the initial directory once, not on every return to this view: that would drop the edits.
  const initialScanned = useRef(false);
  useEffect(() => {
    if (initialDir && !initialScanned.current && conversion.takeInitialDir(initialDir)) {
      initialScanned.current = true;
      actions.setDir(initialDir);
      void scanDir(initialDir);
    }
  }, [initialDir, conversion, scanDir, actions]);

  /** Reads the carriers again for another temperature or source; the other entries stay. */
  const calibrate = useCallback(
    (by: Calibration, temperature?: number) => {
      dropCalibration();
      const seq = calibrationSeq.current;
      setRecalibration({ kind: "pending", by });
      calibrationTimer.current = setTimeout(() => {
        provider.inspectConversionDir(scannedDir, { calibration: by, ...(temperature === undefined ? {} : { temperature }) }).then(
          (read) => {
            if (seq === calibrationSeq.current) {
              actions.calibrated(by, read);
              setRecalibration(null);
            }
          },
          (err: unknown) =>
            seq === calibrationSeq.current && setRecalibration({ kind: "error", message: errorText(err) }),
        );
      }, DEBOUNCE_MS);
    },
    [provider, scannedDir, actions, dropCalibration],
  );

  const reset = () => {
    dropCalibration();
    actions.resetSpec();
  };

  // --- checking ---

  // The size of the data, which the sizes in the table must fit.
  const input = spec?.input ?? "";
  const sizeKey = `${folder}\n${input}\n${ended}`;
  useEffect(() => {
    if (!input) {
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      provider.conversionFileSize(folder, input).then(
        (bytes) => current && setSize({ key: sizeKey, bytes }),
        // Not to be found out: the converter will say it.
        () => current && setSize({ key: sizeKey, bytes: undefined }),
      );
    }, DEBOUNCE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [provider, folder, input, sizeKey]);
  const inputBytes = size?.key === sizeKey ? size.bytes : undefined;

  /** As the form started, with the axes as they are now, and what differs from it. */
  const read = useMemo(
    () => inspectedInOrder({ inspected: inspected && startingSpec(inspected, interleaveChoices), order }),
    [inspected, interleaveChoices, order],
  );
  const changed = useMemo(() => {
    const paths = new Set(changedFields(read, spec));
    if (inspected && inspected.dims.length !== spec?.dims.length) {
      paths.add("dimCount");
    }
    return paths;
  }, [read, inspected, spec]);

  const unansweredInterleave = interleaveIsOpen(state);
  const messages = useMemo(() => {
    if (!spec) {
      return [];
    }
    const own = checkConversion(spec, { drafts, scriptName, inputBytes, changed, unansweredInterleave });
    return recalibration?.kind === "error"
      ? [
          { level: "error", entry: "temperature", text: `The centers were not calculated: ${recalibration.message}` } satisfies ConversionMessage,
          ...own,
        ]
      : own;
  }, [spec, drafts, scriptName, inputBytes, changed, unansweredInterleave, recalibration]);

  // Live preview: the backend's emitter is the only fid.com renderer.
  const previewSeq = useRef(0);
  useEffect(() => {
    if (!spec) {
      return;
    }
    const seq = ++previewSeq.current;
    const timer = setTimeout(() => {
      provider.emitFidCom(spec).then(
        (text) => seq === previewSeq.current && setPreview({ spec, text }),
        (err: unknown) => seq === previewSeq.current && setPreview({ spec, error: errorText(err) }),
      );
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [provider, spec]);
  const previewReady = preview && spec && preview.spec === spec ? preview : null;
  const previewState = !spec ? "idle" : !previewReady ? "pending" : previewReady.error ? "error" : "ready";
  const previewText = previewReady?.text ?? (preview?.text && spec ? preview.text : "");

  // The script on disk, read only while the difference is shown (a missing
  // script is a 404, which browsers log). `diskVersion` re-reads after a run.
  const diskSeq = useRef(0);
  useEffect(() => {
    if (!scriptPath || !showDiff) {
      return;
    }
    const seq = ++diskSeq.current;
    const timer = setTimeout(() => {
      void readScriptOnDisk(provider, scriptPath).then(
        (text) => seq === diskSeq.current && setDisk({ path: scriptPath, version: diskVersion, text }),
      );
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [provider, scriptPath, showDiff, diskVersion]);
  const diskText = disk && disk.path === scriptPath && disk.version === diskVersion ? disk.text : undefined;
  const diff = previewReady?.text !== undefined && typeof diskText === "string" ? diffLines(diskText, previewReady.text) : null;

  const form = useMemo<FormContext | null>(() => {
    if (!spec) {
      return null;
    }
    const first = new Map<string, ConversionMessage>();
    for (const m of messages) {
      if (m.entry && !first.has(m.entry)) {
        first.set(m.entry, m);
      }
    }
    return { spec, inspected: read, drafts, changed, messages: first, edit: actions.editSpec, setDraft: actions.setDraft };
  }, [spec, read, drafts, changed, messages, actions]);
  const asRead = changed.size === 0 && Object.keys(drafts).length === 0 && order.every((k, i) => k === i);

  // --- a folder dropped on the window ---

  const readDropped = async (target: string) => {
    if (running) {
      setScan({ kind: "error", message: `${target} was not read: a conversion is running. Drop it again when that has ended.` });
      return;
    }
    // Entries that are in a script this page wrote are not lost.
    const saved = async () => {
      const text = spec && (await provider.emitFidCom(spec).catch(() => null));
      return !!scriptPath && !!text && conversion.isOwn(scriptPath, text);
    };
    if (spec && !asRead && (Object.keys(drafts).length > 0 || !(await saved()))) {
      const yes = await ask({
        title: `Read ${target} and lose unsaved entries?`,
        items: [`changed entries for ${scannedDir}`],
        confirm: "Read it",
        cancel: "Keep them",
      });
      if (!yes) {
        return;
      }
    }
    actions.setDir(target);
    await scanDir(target);
  };
  const readDroppedNow = useRef(readDropped);
  useLayoutEffect(() => {
    readDroppedNow.current = readDropped;
  });
  useEffect(() => {
    const target = requested === null ? null : conversion.takeRequestedDir();
    if (target !== null) {
      void readDroppedNow.current(target);
    }
  }, [requested, conversion]);

  // --- saving and running ---

  /** Why the script is neither saved nor run; null when nothing speaks against it. */
  const refusal = !canRun(messages)
    ? "Correct the invalid entries first"
    : previewReady?.error
      ? `The script was refused: ${previewReady.error}`
      : recalibration?.kind === "pending"
        ? "The centers are being calculated"
        : null;

  /**
   * The last look before the script is written: the size of the data as it is
   * now, whatever the page knew of it, and a question before somebody else's
   * script is replaced. Whether to go on.
   */
  const mayWrite = async (): Promise<boolean> => {
    if (!spec || !scriptPath) {
      return false;
    }
    setNote(null);
    const bytes = await provider.conversionFileSize(folder, spec.input).catch(() => undefined);
    setSize({ key: sizeKey, bytes });
    const wrong = checkConversion(spec, { drafts, scriptName, inputBytes: bytes, unansweredInterleave }).find((m) => m.level === "error");
    if (wrong) {
      setNote({ text: `Not run: ${wrong.text}`, error: true });
      return false;
    }
    const exists = await provider.conversionFileSize(folder, `./${name}`).catch(() => null);
    if (exists === null) {
      return true;
    }
    const [there, text] = await Promise.all([
      readScriptOnDisk(provider, scriptPath),
      provider.emitFidCom(spec).catch(() => null),
    ]);
    if (there !== null && (there === text || conversion.isOwn(scriptPath, there))) {
      return true;
    }
    return ask({
      title: `Replace ${name}?`,
      items: [`${scriptPath} exists and differs from this script. "Compare with disk" shows how.`],
      confirm: "Replace",
      cancel: "Keep it",
    });
  };

  const save = async () => {
    if (!spec || !scriptPath || !(await mayWrite())) {
      return;
    }
    try {
      const { text } = await provider.writeComScript(scriptPath, await provider.emitFidCom(spec));
      conversion.scriptWritten(scriptPath, text);
      setSaves((n) => n + 1);
      setNote({ text: `Saved: ${scriptPath}`, error: false });
    } catch (err) {
      setNote({ text: `Not saved: ${errorText(err)}`, error: true });
    }
  };

  const openResult = (inProcessMode = false) => {
    const { status } = conversion.get();
    if (status.kind !== "finished") {
      return;
    }
    if (inProcessMode) {
      // The processing panel finds the mask beside a NUS FID and starts in NUS mode (P1-29).
      setLayout({ leftPanel: { open: true } });
    }
    if (onOpenResult) {
      onOpenResult(status.outputPath);
    } else {
      setEmbeddedResult(status.outputPath);
    }
  };

  const execute = async () => {
    if (!spec || !(await mayWrite())) {
      return;
    }
    await conversion.start(provider, { dir: folder, scriptName: name, spec });
    // Whoever went to another view meanwhile is not called back.
    if (mounted.current && store.getState().conversion.openAfter) {
      openResult(true);
    }
  };

  const browse = async () => {
    if (!provider.pickPath) {
      if (provider.listDirectory) {
        setBrowsing(true);
      }
      return;
    }
    try {
      const picked = await provider.pickPath({ directory: true, start: dir.trim() });
      if (picked) {
        actions.setDir(picked);
        await scanDir(picked);
      }
    } catch (err) {
      setScan({ kind: "error", message: errorText(err) });
    }
  };

  const onRead = (event: FormEvent) => {
    event.preventDefault();
    void scanDir(dir);
  };

  const showEntry = (entry: string) =>
    rootRef.current?.querySelector<HTMLElement>(`[data-entry="${entry}"]`)?.focus();

  /** Whether the axes at `a` and `b` can change places, for the button's `disabled` and `title`. */
  const swap = (a: number, b: number, names: string) => ({
    ...(!spec || spec.dims.length <= b
      ? { disabled: true, title: `The data has no ${names[1]} axis` }
      : spec.nus
        ? { disabled: true, title: "The sampling schedule belongs to the axes as they are" }
        : { disabled: running, title: `Exchange the ${names[0]} and ${names[1]} axes` }),
    onClick: () => actions.editSpec((s) => swapDims(s, a, b)),
  });

  const next = running ? null : !spec ? "read" : run.kind === "finished" ? "open" : refusal ? null : "execute";
  const button = (step: string) => ({ type: "button" as const, className: "spex-button", "data-next": next === step });
  const errors = messages.filter((m) => m.level === "error").length;

  return (
    <section ref={rootRef} className="spex-conv" style={styles.root} data-testid="spex-conversion">
      <style>{CONVERSION_CSS}</style>
      {dialog}
      <form onSubmit={onRead} style={styles.toolbar} aria-label="Conversion toolbar">
        <label style={styles.inline}>
          Spectrometer Directory
          <span className="spex-entry" style={styles.dir}>
            <input
              aria-label="Spectrometer directory"
              title="The folder with the recorded data"
              value={dir}
              list={recentId}
              onChange={(e) => actions.setDir(e.target.value)}
              placeholder="path/to/bruker/expno"
            />
          </span>
          <datalist id={recentId}>
            {recentDirs.map((d) => (
              <option key={d} value={d} />
            ))}
          </datalist>
        </label>
        {(provider.pickPath || provider.listDirectory) && (
          <button
            type="button"
            className="spex-button"
            onClick={() => void browse()}
            disabled={scan.kind === "scanning" || running}
            title={
              provider.pickPath
                ? "Choose an experiment directory with the system dialog"
                : "Choose an experiment directory in the server's workspace"
            }
          >
            Browse…
          </button>
        )}
        <button
          {...button("read")}
          type="submit"
          disabled={!dir.trim() || scan.kind === "scanning" || running}
          title="Read the parameters in this directory; edits are replaced"
        >
          Read Parameters
        </button>
        {spec && (
          <span style={styles.vendor} data-testid="spex-conv-vendor" title="Input format, converter and dimensions">
            {spec.vendor} → {CONVERTER[spec.vendor]}, {seriesAxis(spec) ? "pseudo-3D" : `${spec.dims.length}D`}
            {spec.interleave && `, ${spec.interleave.names.length} interleaved experiments`}
          </span>
        )}
        {scan.kind === "scanning" && <span>Reading…</span>}
        {scan.kind === "error" && (
          <span role="alert" style={styles.error} data-testid="spex-conv-scan-error">
            {scan.message}
          </span>
        )}
      </form>

      {browsing && provider.listDirectory && (
        <FileBrowser
          title="Choose spectrometer directory"
          provider={provider}
          dir={dir.trim()}
          directory
          onChoose={(chosen) => {
            setBrowsing(false);
            actions.setDir(chosen);
            void scanDir(chosen);
          }}
          onClose={() => setBrowsing(false)}
        />
      )}

      {spec && form ? (
        <div style={styles.body}>
          <div style={styles.form}>
            <Form.Provider value={form}>
              <ConversionForm
                scriptName={scriptName}
                onScriptName={actions.setScriptName}
                onDimCount={actions.setDimCount}
                calibration={recalibration?.kind === "pending" ? recalibration.by : calibration}
                onCalibrate={calibrate}
                openAfter={openAfter}
                onOpenAfter={actions.setOpenAfter}
                open={unansweredInterleave}
                remembered={rememberedChoice(spec, state.interleaveChoices) !== undefined}
                onSplit={actions.setInterleaved}
                onRemember={actions.rememberInterleave}
              />
            </Form.Provider>

            {messages.length > 0 && <Messages messages={messages} errors={errors} onShow={showEntry} />}

            <div style={styles.actions}>
              <button
                {...button("save")}
                onClick={() => void save()}
                {...unless(limits.edit, running || refusal !== null, refusal ?? `Write ${name} in ${folder || "."}`)}
              >
                Save Script
              </button>
              <button
                {...button("execute")}
                onClick={() => void execute()}
                {...unless(limits.jobs, running || refusal !== null, refusal ?? `Write ${name} (staged) and run it in ${folder || "."}`)}
              >
                Execute Script
              </button>
              <button {...button("cancel")} onClick={conversion.cancel} disabled={!running} title="Stop the conversion">
                Cancel
              </button>
              <button {...button("yz")} {...swap(1, 2, "YZ")}>
                Swap YZ
              </button>
              <button {...button("ya")} {...swap(1, 3, "YA")}>
                Swap YA
              </button>
              <button {...button("reset")} onClick={reset} disabled={asRead || running} title="Back to the parameters as read">
                Reset
              </button>
              <button
                {...button("open")}
                onClick={() => openResult(openAfter)}
                disabled={run.kind !== "finished"}
                title="Show the converted data in the Spectrum view"
              >
                Open Result
              </button>
              {run.kind === "finished" && run.maskPath && (
                <button
                  {...button("nus")}
                  onClick={() => openResult(true)}
                  title="Open the converted FID with the processing panel in NUS mode (mask and nuslist beside it)"
                >
                  Open in NUS mode
                </button>
              )}
            </div>
            <div>
              <span role="status" data-testid="spex-conv-status" data-run-state={run.kind} style={run.kind === "failed" ? styles.error : styles.status}>
                {run.kind === "running" && "Running…"}
                {run.kind === "finished" &&
                  `Converted: ${run.outputPath}${run.maskPath ? ` (NUS mask: ${run.maskPath})` : ""}`}
                {run.kind === "failed" && run.message}
                {run.kind === "cancelled" && "Cancelled"}
              </span>
              {note && (
                <div role={note.error ? "alert" : undefined} data-testid="spex-conv-note" style={note.error ? styles.error : styles.status}>
                  {note.text}
                </div>
              )}
            </div>
          </div>

          <div style={styles.side}>
            <div style={styles.sideHead}>
              <strong>{name || "fid.com"}</strong>
              <label style={styles.inline} title="Show how this script differs from the one in the folder">
                <input type="checkbox" checked={showDiff} onChange={(e) => setShowDiff(e.target.checked)} />
                Compare with disk
              </label>
              {showDiff && (
                <span data-testid="spex-conv-diff-summary" style={styles.muted}>
                  {diskText === undefined
                    ? "Reading…"
                    : diskText === null
                      ? `No ${name} on disk yet`
                      : diff && hasChanges(diff)
                        ? `${diff.filter((d) => d.op === "del").length} removed, ${diff.filter((d) => d.op === "add").length} added`
                        : "Identical to disk"}
                </span>
              )}
            </div>
            {previewReady?.error && canRun(messages) && (
              <div role="alert" style={styles.error}>
                {previewReady.error}
              </div>
            )}
            {showDiff && diff ? (
              <pre style={styles.code} data-testid="spex-conv-diff">
                {diff.map((d, i) => (
                  <div key={i} data-op={d.op} style={DIFF_STYLE[d.op]}>
                    {d.op === "add" ? "+ " : d.op === "del" ? "- " : "  "}
                    {d.text}
                  </div>
                ))}
              </pre>
            ) : (
              <pre
                style={{ ...styles.code, opacity: previewState === "ready" && errors === 0 ? 1 : 0.6 }}
                data-testid="spex-conv-preview"
                data-state={previewState}
                aria-label="fid.com preview"
                aria-readonly="true"
              >
                {previewText}
              </pre>
            )}
            {Object.keys(drafts).length > 0 && (
              <span style={styles.muted}>
                {`The script still has the last valid value of: ${Object.keys(drafts).map(entryName).join(", ")}.`}
              </span>
            )}
            <strong>Log</strong>
            <pre ref={attachLog} style={{ ...styles.code, ...styles.log }} data-testid="spex-conv-log" aria-label="Job log" />
          </div>
        </div>
      ) : (
        <p style={styles.muted}>
          Choose a Bruker, Varian or JEOL Delta directory and read its parameters to convert the data.
        </p>
      )}

      {embeddedResult && (
        <div style={styles.embedded}>
          <NmrDrawWorkspace provider={provider} initialPath={embeddedResult} key={embeddedResult} />
        </div>
      )}
    </section>
  );
}

/** What the checker found; a line about an entry leads to it. */
function Messages({ messages, errors, onShow }: { messages: readonly ConversionMessage[]; errors: number; onShow(entry: string): void }) {
  return (
    <div
      className="spex-messages"
      role={errors > 0 ? "alert" : undefined}
      data-level={errors > 0 ? "error" : undefined}
      data-testid="spex-conv-messages"
    >
      {errors > 0 && (
        <strong>
          {errors === 1 ? "1 invalid entry" : `${errors} invalid entries`}: the script cannot run
        </strong>
      )}
      <ul>
        {messages.map((m, i) => (
          <li key={i} data-level={m.level}>
            {m.entry ? (
              <button type="button" className="spex-message" title="Go to this entry" onClick={() => onShow(m.entry!)}>
                {m.text}
              </button>
            ) : (
              m.text
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
