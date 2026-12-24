// ConversionWorkspace: conv.tcl parity. Scan a spectrometer directory, edit
// the conversion parameters, preview the fid.com the backend emits (and its
// diff against the script on disk), write and run it, then open the result.
//
// Cold state (the `conversion` store slice): directory, scanned and edited
// spec, script name, recent directories. The run, its log and its result
// outlive the view (ConversionRun). Transient state (preview text, script on
// disk) is local; job log lines go straight to the DOM.

import type { ConversionSpec, SpectrumDataProvider } from "@spex/protocol";
import {
  type CSSProperties,
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { FileBrowser } from "../../shell/FileChooser";
import { color } from "../../shell/tokens";
import { useKeptState } from "../../state/drafts";
import { SpexStoreProvider, useOptionalSpexStoreApi, useSpexStore, useSpexStoreApi } from "../../state/react";
import type { SpexStore } from "../../state/store";
import { unless, useLimits } from "../../state/limits";
import { NmrDrawWorkspace } from "../nmrdraw/NmrDrawWorkspace";
import { ConversionRun } from "./conversion-run";
import { diffLines, hasChanges } from "./line-diff";
import { conversionRunPaths, readScriptOnDisk } from "./run";
import {
  AQ2D_MODES,
  AXIS_MODES,
  AXIS_NAMES,
  type BrukerOptions,
  canRun,
  changedFields,
  CONVERTER,
  type ConversionAq2D,
  type ConversionAxisMode,
  type ConversionDim,
  conversionMessages,
  DEFAULT_DIGITAL_FILTER,
  type DigitalFilter,
  numberedPlanes,
  parseTauList,
  type SeriesAxis,
  seriesAxis,
  withDim,
  withOptions,
  withSeries,
} from "./spec-edit";

export interface ConversionWorkspaceProps {
  provider: SpectrumDataProvider;
  /** Scanned on mount when given. */
  initialDir?: string | undefined;
  /** Share a store with the host; one is created per workspace otherwise. */
  store?: SpexStore;
  /**
   * "Open result": the host shows `path` in its NmrDrawWorkspace. Without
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

const PREVIEW_DEBOUNCE_MS = 120;

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function Shell({ provider, initialDir, onOpenResult }: ConversionWorkspaceProps) {
  const limits = useLimits();
  const recentId = useId();
  const store = useSpexStoreApi();
  const dir = useSpexStore((s) => s.conversion.dir);
  const inspected = useSpexStore((s) => s.conversion.inspected);
  const spec = useSpexStore((s) => s.conversion.spec);
  const scriptName = useSpexStore((s) => s.conversion.scriptName);
  const recentDirs = useSpexStore((s) => s.conversion.recentDirs);
  const actions = useSpexStore((s) => s.actions.conversion);
  const setLayout = useSpexStore((s) => s.actions.setLayout);

  const [scan, setScan] = useState<ScanStatus>({ kind: "idle" });
  /** The directory the current spec came from (the input may since have changed). */
  const [scannedDir, setScannedDir] = useKeptState(store, "conversion:scanned-dir", dir);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [disk, setDisk] = useState<{ path: string; version: number; text: string | null } | null>(null);
  const [showDiff, setShowDiff] = useState(false);
  const conversion = useMemo(() => ConversionRun.of(store), [store]);
  const { status: run, ended: diskVersion } = useSyncExternalStore(conversion.subscribe, conversion.get, conversion.get);
  const [browsing, setBrowsing] = useState(false);
  const [embeddedResult, setEmbeddedResult] = useState<string | null>(null);
  /** The log starts with what the run has printed so far. */
  const attachLog = useCallback((pre: HTMLPreElement | null) => conversion.log.attach({ pre }), [conversion]);
  const previewSeq = useRef(0);

  const scriptPath = spec ? conversionRunPaths(scannedDir, scriptName, spec).scriptPath : null;
  const messages = useMemo(() => (spec ? conversionMessages(spec) : []), [spec]);
  const changed = useMemo(() => new Set(changedFields(inspected, spec)), [inspected, spec]);

  const scanDir = useCallback(
    async (target: string) => {
      const trimmed = target.trim();
      if (!trimmed) {
        return;
      }
      setScan({ kind: "scanning" });
      try {
        const next = await provider.inspectConversionDir(trimmed);
        actions.inspected(trimmed, next);
        setScannedDir(trimmed);
        conversion.clear();
        setScan({ kind: "idle" });
      } catch (err) {
        setScan({ kind: "error", message: errorText(err) });
      }
    },
    [provider, actions, conversion, setScannedDir],
  );

  // Scan the initial directory once, not on every return to this view: that would drop the edits.
  const initialScanned = useRef(false);
  useEffect(() => {
    if (initialDir && !initialScanned.current && conversion.takeInitialDir(initialDir)) {
      initialScanned.current = true;
      actions.setDir(initialDir);
      void scanDir(initialDir);
    }
  }, [initialDir, conversion, scanDir, actions]);

  // Live preview: the backend's emitter is the only fid.com renderer.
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
    }, PREVIEW_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [provider, spec]);

  // The script on disk, read only while the diff is shown (a missing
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
    }, PREVIEW_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [provider, scriptPath, showDiff, diskVersion]);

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

  const onScan = (event: FormEvent) => {
    event.preventDefault();
    void scanDir(dir);
  };

  const writeRun = () => {
    if (spec && canRun(messages)) {
      void conversion.start(provider, { dir: scannedDir, scriptName, spec });
    }
  };

  const openResult = (nus = false) => {
    if (run.kind !== "finished") {
      return;
    }
    if (nus) {
      // NUS data opens with the processing panel shown: it finds the mask
      // beside the FID and starts in NUS mode (P1-29).
      setLayout({ leftPanel: { open: true } });
    }
    if (onOpenResult) {
      onOpenResult(run.outputPath);
    } else {
      setEmbeddedResult(run.outputPath);
    }
  };

  const edit = actions.editSpec;
  const previewReady = preview && spec && preview.spec === spec ? preview : null;
  const previewState = !spec ? "idle" : !previewReady ? "pending" : previewReady.error ? "error" : "ready";
  const previewText = previewReady?.text ?? (preview?.text && spec ? preview.text : "");
  const diskText = disk && disk.path === scriptPath && disk.version === diskVersion ? disk.text : undefined;
  const diff = previewReady?.text !== undefined && typeof diskText === "string" ? diffLines(diskText, previewReady.text) : null;
  const running = run.kind === "running";

  return (
    <section style={styles.root} data-testid="spex-conversion">
      <form onSubmit={onScan} style={styles.toolbar} aria-label="Conversion toolbar">
        <label style={styles.label}>
          Directory
          <input
            aria-label="Spectrometer directory"
            value={dir}
            list={recentId}
            onChange={(e) => actions.setDir(e.target.value)}
            placeholder="path/to/bruker/expno"
            style={styles.pathInput}
          />
          <datalist id={recentId}>
            {recentDirs.map((d) => (
              <option key={d} value={d} />
            ))}
          </datalist>
        </label>
        {(provider.pickPath || provider.listDirectory) && (
          <button
            type="button"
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
        <button type="submit" disabled={!dir.trim() || scan.kind === "scanning" || running}>
          Scan
        </button>
        {spec && (
          <span style={styles.vendor} data-testid="spex-conv-vendor">
            {spec.vendor} → {CONVERTER[spec.vendor]}, {seriesAxis(spec) ? "pseudo-3D" : `${spec.dims.length}D`}
          </span>
        )}
        {scan.kind === "scanning" && <span>Scanning…</span>}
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

      {spec && messages.length > 0 && (
        <ul style={styles.messages} data-testid="spex-conv-messages">
          {messages.map((m, i) => (
            <li key={i} data-level={m.level} style={{ ...styles.message, ...LEVEL_STYLE[m.level] }}>
              {m.text}
            </li>
          ))}
        </ul>
      )}

      {spec ? (
        <div style={styles.body}>
          <div style={styles.params}>
            <DimensionTable spec={spec} changed={changed} onEdit={edit} />
            <GlobalFields spec={spec} inspected={inspected} changed={changed} onEdit={edit} />
            <div style={styles.row}>
              <label style={styles.label}>
                Script
                <input
                  aria-label="Script name"
                  value={scriptName}
                  onChange={(e) => actions.setScriptName(e.target.value)}
                  style={styles.textInput}
                />
              </label>
              <button type="button" onClick={actions.resetSpec} disabled={changed.size === 0 || running}>
                Reset
              </button>
            </div>
            <div style={styles.row}>
              <button
                type="button"
                onClick={writeRun}
                {...unless(
                  limits.jobs,
                  running || !canRun(messages) || !scriptName.trim(),
                  `Write ${scriptName} (staged) and run it in ${scannedDir || "."}`,
                )}
              >
                Write and run
              </button>
              <button type="button" onClick={conversion.cancel} disabled={!running}>
                Cancel
              </button>
              <button type="button" onClick={() => openResult()} disabled={run.kind !== "finished"}>
                Open result
              </button>
              {run.kind === "finished" && run.maskPath && (
                <button
                  type="button"
                  onClick={() => openResult(true)}
                  title="Open the converted FID with the processing panel in NUS mode (mask and nuslist beside it)"
                >
                  Open in NUS mode
                </button>
              )}
              <span role="status" data-testid="spex-conv-status" data-run-state={run.kind} style={styles.status}>
                {run.kind === "running" && "Running…"}
                {run.kind === "finished" &&
                  `Converted: ${run.outputPath}${run.maskPath ? ` (NUS mask: ${run.maskPath})` : ""}`}
                {run.kind === "failed" && run.message}
                {run.kind === "cancelled" && "Cancelled"}
              </span>
            </div>
            <pre ref={attachLog} style={styles.log} data-testid="spex-conv-log" aria-label="Job log" />
          </div>

          <div style={styles.previewPane}>
            <div style={styles.row}>
              <strong>{scriptName || "fid.com"}</strong>
              <label style={styles.label}>
                <input type="checkbox" checked={showDiff} onChange={(e) => setShowDiff(e.target.checked)} />
                Compare with disk
              </label>
              {showDiff && (
                <span data-testid="spex-conv-diff-summary" style={styles.dim}>
                  {diskText === undefined
                    ? "Reading…"
                    : diskText === null
                      ? `No ${scriptName} on disk yet`
                      : diff && hasChanges(diff)
                        ? `${diff.filter((d) => d.op === "del").length} removed, ${diff.filter((d) => d.op === "add").length} added`
                        : "Identical to disk"}
                </span>
              )}
            </div>
            {previewReady?.error && (
              <div role="alert" style={styles.error}>
                {previewReady.error}
              </div>
            )}
            {showDiff && diff ? (
              <pre style={styles.preview} data-testid="spex-conv-diff">
                {diff.map((d, i) => (
                  <div key={i} data-op={d.op} style={DIFF_STYLE[d.op]}>
                    {d.op === "add" ? "+ " : d.op === "del" ? "- " : "  "}
                    {d.text}
                  </div>
                ))}
              </pre>
            ) : (
              <pre
                style={{ ...styles.preview, opacity: previewState === "pending" ? 0.6 : 1 }}
                data-testid="spex-conv-preview"
                data-state={previewState}
                aria-label="fid.com preview"
                aria-readonly="true"
              >
                {previewText}
              </pre>
            )}
          </div>
        </div>
      ) : (
        <p style={styles.dim}>
          Scan a Bruker, Varian or JEOL Delta directory to edit its conversion parameters.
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

type EditFn = (edit: (spec: ConversionSpec) => ConversionSpec) => void;

interface FieldProps {
  spec: ConversionSpec;
  changed: Set<string>;
  onEdit: EditFn;
}

const DIM_ROWS: { key: keyof ConversionDim; flag: string; title: string }[] = [
  { key: "n", flag: "N", title: "Total stored points (real + imaginary)" },
  { key: "t", flag: "T", title: "Valid time-domain points" },
  { key: "mode", flag: "MODE", title: "Acquisition mode" },
  { key: "swHz", flag: "SW", title: "Spectral width (Hz)" },
  { key: "obsMhz", flag: "OBS", title: "Observe frequency (MHz)" },
  { key: "carPpm", flag: "CAR", title: "Carrier (ppm)" },
  { key: "label", flag: "LAB", title: "Axis label" },
];

/** The parameter table, laid out as in fid.com: one row per flag, one column per axis. */
function DimensionTable({ spec, changed, onEdit }: FieldProps) {
  return (
    <table style={styles.table} aria-label="Dimensions">
      <thead>
        <tr>
          <th />
          {spec.dims.map((_, i) => (
            <th key={i} scope="col">
              {AXIS_NAMES[i]}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {DIM_ROWS.map(({ key, flag, title }) => (
          <tr key={key}>
            <th scope="row" title={title} style={styles.rowHead}>
              {flag}
            </th>
            {spec.dims.map((d, i) => {
              const label = `${AXIS_NAMES[i]} ${flag}`;
              const isChanged = changed.has(`dims.${i}.${key}`);
              const set = (patch: Partial<ConversionDim>) => onEdit((s) => withDim(s, i, patch));
              let field: ReactNode;
              if (key === "mode") {
                field = (
                  <select
                    aria-label={label}
                    value={d.mode}
                    onChange={(e) => set({ mode: e.target.value as ConversionAxisMode })}
                    style={changedStyle(isChanged, styles.cellInput)}
                  >
                    {AXIS_MODES.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                );
              } else if (key === "label") {
                field = (
                  <input
                    aria-label={label}
                    value={d.label}
                    onChange={(e) => set({ label: e.target.value })}
                    style={changedStyle(isChanged, styles.cellInput)}
                  />
                );
              } else {
                field = (
                  <NumberField
                    label={label}
                    value={d[key] as number}
                    integer={key === "n" || key === "t"}
                    changed={isChanged}
                    onCommit={(v) => set({ [key]: v })}
                  />
                );
              }
              return <td key={i}>{field}</td>;
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Input/output paths, `-aq2D` and the converter's vendor flags. */
function GlobalFields({ spec, inspected, changed, onEdit }: FieldProps & { inspected: ConversionSpec | null }) {
  const opts = spec.options;
  return (
    <div style={styles.globals}>
      <label style={styles.label}>
        Input
        <input
          aria-label="Input"
          value={spec.input}
          onChange={(e) => onEdit((s) => ({ ...s, input: e.target.value }))}
          style={changedStyle(changed.has("input"), styles.textInput)}
        />
      </label>
      <label style={styles.label}>
        Output
        <input
          aria-label="Output"
          value={spec.output}
          onChange={(e) => onEdit((s) => ({ ...s, output: e.target.value }))}
          style={changedStyle(changed.has("output"), styles.textInput)}
        />
      </label>
      {spec.dims.length > 1 && (
        <label style={styles.label}>
          aq2D
          <select
            aria-label="aq2D"
            value={spec.aq2d}
            onChange={(e) => onEdit((s) => ({ ...s, aq2d: e.target.value as ConversionAq2D }))}
            style={changedStyle(changed.has("aq2d"), {})}
          >
            {AQ2D_MODES.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
      )}
      {spec.dims.length === 3 && <SeriesFields spec={spec} changed={changed} onEdit={onEdit} />}
      {opts.vendor === "bruker" && (
        <BrukerFields
          options={opts}
          scannedFilter={inspected?.options.vendor === "bruker" ? (inspected.options.digitalFilter ?? null) : null}
          changed={changed}
          onEdit={onEdit}
        />
      )}
      {opts.vendor === "varian" && (
        <label style={styles.label} title="-aqORD 1 when the array lists phase before phase2">
          aqORD
          <select
            aria-label="aqORD"
            value={opts.aqOrder}
            onChange={(e) => onEdit((s) => withOptions(s, { aqOrder: Number(e.target.value) }))}
            style={changedStyle(changed.has("options.aqOrder"), {})}
          >
            <option value={0}>0</option>
            <option value={1}>1</option>
          </select>
        </label>
      )}
      {opts.vendor === "delta" && (
        <label style={styles.label} title="delta2pipe -df / -nodf">
          <input
            type="checkbox"
            aria-label="Digital filter"
            checked={opts.digitalFilter}
            onChange={(e) => onEdit((s) => withOptions(s, { digitalFilter: e.target.checked }))}
          />
          Digital filter (-df)
        </label>
      )}
    </div>
  );
}

/** conv.tcl's Pseudo-ND Loop and tau list: which axis is a series of 2D planes, and each plane's value. */
function SeriesFields({ spec, changed, onEdit }: FieldProps) {
  const axis = seriesAxis(spec);
  const [draft, setDraft] = useState<string | null>(null);
  const isChanged = [...changed].some((path) => path.startsWith("tauList"));
  const invalid = draft !== null && parseTauList(draft) === null;
  return (
    <>
      <label
        style={styles.label}
        title="A series of 2D planes (relaxation, CEST, titration ...) recorded as a 3D. Inner loop: every plane was recorded before the next increment"
      >
        Pseudo-3D series
        <select
          aria-label="Pseudo-3D series"
          value={axis}
          onChange={(e) => onEdit((s) => withSeries(s, Number(e.target.value) as SeriesAxis))}
          style={changedStyle(isChanged, {})}
        >
          <option value={0}>None</option>
          <option value={1}>Y (inner loop)</option>
          <option value={2}>Z (outer loop)</option>
        </select>
      </label>
      {axis !== 0 && (
        <label
          style={{ ...styles.label, alignItems: "flex-start" }}
          title="One value per plane, as recorded; the planes are written in order of tau. Empty: number the planes"
        >
          Tau list
          <textarea
            aria-label="Tau list"
            rows={2}
            spellCheck={false}
            aria-invalid={invalid || undefined}
            value={draft ?? (spec.tauList ?? []).join(" ")}
            onFocus={(e) => setDraft(e.target.value)}
            onBlur={() => setDraft(null)}
            onChange={(e) => {
              setDraft(e.target.value);
              const tau = parseTauList(e.target.value);
              if (tau) {
                onEdit((s) => ({ ...s, tauList: tau.length > 0 ? tau : numberedPlanes(s.dims[axis]!.n) }));
              }
            }}
            style={{ ...changedStyle(isChanged, styles.tauInput), ...(invalid ? styles.invalid : {}) }}
          />
        </label>
      )}
    </>
  );
}

function BrukerFields({
  options,
  scannedFilter,
  changed,
  onEdit,
}: {
  options: BrukerOptions;
  /** The scanned filter, restored when the filter is switched back on. */
  scannedFilter: DigitalFilter | null;
  changed: Set<string>;
  onEdit: EditFn;
}) {
  const filter = options.digitalFilter ?? null;
  const setFilter = (patch: Partial<DigitalFilter>) =>
    onEdit((s) => {
      const cur = s.options.vendor === "bruker" ? s.options.digitalFilter : null;
      return withOptions<BrukerOptions>(s, { digitalFilter: { ...(cur ?? DEFAULT_DIGITAL_FILTER), ...patch } });
    });
  return (
    <>
      <label style={styles.label} title="BYTORDA: -aswap (little-endian) or -noaswap (big-endian)">
        Byte order
        <select
          aria-label="Byte order"
          value={options.bigEndian ? "big" : "little"}
          onChange={(e) => onEdit((s) => withOptions<BrukerOptions>(s, { bigEndian: e.target.value === "big" }))}
          style={changedStyle(changed.has("options.bigEndian"), {})}
        >
          <option value="little">Little-endian (-aswap)</option>
          <option value="big">Big-endian (-noaswap)</option>
        </select>
      </label>
      <label style={styles.label} title="DTYPA = 2: 64-bit float samples (-ws 8 -noi2f)">
        <input
          type="checkbox"
          aria-label="64-bit float samples"
          checked={options.float64}
          onChange={(e) => onEdit((s) => withOptions<BrukerOptions>(s, { float64: e.target.checked }))}
        />
        Float64 (-ws 8 -noi2f)
      </label>
      <label style={styles.label} title="-AMX -decim -dspfvs -grpdly: digital-filter correction">
        <input
          type="checkbox"
          aria-label="Digital filter"
          checked={filter !== null}
          onChange={(e) =>
            onEdit((s) =>
              withOptions<BrukerOptions>(s, {
                digitalFilter: e.target.checked ? { ...(scannedFilter ?? DEFAULT_DIGITAL_FILTER) } : null,
              }),
            )
          }
        />
        Digital filter (-AMX)
      </label>
      {filter && (
        <>
          {(["decim", "dspfvs", "grpdly"] as const).map((k) => (
            <label key={k} style={styles.label}>
              {k.toUpperCase()}
              <input
                aria-label={k.toUpperCase()}
                value={filter[k]}
                onChange={(e) => setFilter({ [k]: e.target.value.trim() })}
                style={changedStyle(changed.has(`options.digitalFilter.${k}`), styles.shortInput)}
              />
            </label>
          ))}
        </>
      )}
    </>
  );
}

/**
 * A numeric cell: free text while focused, committed whenever it parses,
 * shown as the spec's value otherwise.
 */
function NumberField({
  label,
  value,
  integer,
  changed,
  onCommit,
}: {
  label: string;
  value: number;
  integer: boolean;
  changed: boolean;
  onCommit: (v: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const parse = (text: string): number | null => {
    if (!text.trim()) {
      return null;
    }
    const v = Number(text);
    if (!Number.isFinite(v) || (integer && !Number.isInteger(v))) {
      return null;
    }
    return v;
  };
  const invalid = draft !== null && parse(draft) === null;
  return (
    <input
      aria-label={label}
      inputMode={integer ? "numeric" : "decimal"}
      aria-invalid={invalid || undefined}
      value={draft ?? String(value)}
      onFocus={() => setDraft(String(value))}
      onBlur={() => setDraft(null)}
      onChange={(e) => {
        setDraft(e.target.value);
        const v = parse(e.target.value);
        if (v !== null && v !== value) {
          onCommit(v);
        }
      }}
      style={{ ...changedStyle(changed, styles.cellInput), ...(invalid ? styles.invalid : {}) }}
    />
  );
}

function changedStyle(isChanged: boolean, base: CSSProperties): CSSProperties {
  return isChanged ? { ...base, ...styles.changed } : base;
}

const LEVEL_STYLE: Record<"error" | "warning" | "info", CSSProperties> = {
  error: { color: color.danger },
  warning: { color: color.warning },
  info: { opacity: 0.8 },
};

const DIFF_STYLE: Record<"same" | "add" | "del", CSSProperties> = {
  same: { opacity: 0.75 },
  add: { color: color.success, background: color.addedBg },
  del: { color: color.danger, background: color.removedBg },
};

const styles = {
  root: { display: "flex", flexDirection: "column", height: "100%", minHeight: 0, gap: 8, overflow: "auto" },
  toolbar: { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" },
  label: { display: "flex", alignItems: "center", gap: 6 },
  pathInput: { width: "22rem", maxWidth: "50vw", fontFamily: "monospace" },
  textInput: { width: "12rem", fontFamily: "monospace" },
  tauInput: { width: "22rem", maxWidth: "60vw", fontFamily: "monospace", resize: "vertical" },
  shortInput: { width: "8rem", fontFamily: "monospace" },
  cellInput: { width: "8.5rem", fontFamily: "monospace", boxSizing: "border-box" },
  vendor: { opacity: 0.85, fontFamily: "monospace" },
  error: { color: color.danger },
  messages: { margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 2, fontSize: 13 },
  message: {},
  body: { display: "flex", gap: 16, flexWrap: "wrap", alignItems: "flex-start", minHeight: 0 },
  params: { display: "flex", flexDirection: "column", gap: 8, flex: "1 1 28rem", minWidth: 0 },
  table: { borderCollapse: "collapse" },
  rowHead: { textAlign: "left", paddingRight: 8, fontFamily: "monospace", fontWeight: 600 },
  globals: { display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" },
  row: { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" },
  status: { opacity: 0.85 },
  log: {
    margin: 0,
    minHeight: "4rem",
    maxHeight: "12rem",
    overflow: "auto",
    background: color.inset,
    border: `1px solid ${color.border}`,
    padding: 6,
    fontSize: 12,
  },
  previewPane: { display: "flex", flexDirection: "column", gap: 6, flex: "1 1 32rem", minWidth: 0 },
  preview: {
    margin: 0,
    padding: 8,
    background: color.inset,
    border: `1px solid ${color.border}`,
    fontSize: 12,
    overflow: "auto",
    whiteSpace: "pre",
  },
  dim: { opacity: 0.7 },
  changed: { outline: `1px solid ${color.warning}` },
  invalid: { outline: `1px solid ${color.danger}` },
  embedded: { flex: "1 0 24rem", minHeight: "24rem", display: "flex", flexDirection: "column" },
} satisfies Record<string, CSSProperties>;
