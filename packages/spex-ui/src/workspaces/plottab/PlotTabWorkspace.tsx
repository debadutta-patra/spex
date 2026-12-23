// PlotTabWorkspace: interactive GDB `.tab` inspector and WebGL2 XY plotter
// (`plotTab.tcl` replacement, P3-01).
//
// Pairs a WebGL2 XYPlotPane (scatter/line/error-bars, linear/log axes, brush
// selection/zoom, spex-core WASM linear/exponential fit overlays, vector
// export) with a virtualized GdbGrid and live per-column summary statistics.
// Pointer hover and brush dragging stay strictly imperative (invariant 5).

import {
  CANVAS_THEMES,
  ContextManager,
  exportVector,
  type Rgba,
  type ThemeName,
  type VectorExportFormat,
  type XyPlotMode,
  XYPlotPane,
  type XyScaleMode,
  type XySeriesSpec,
} from "@spex/canvas";
import { loadDsp, type XyFitKind, type XyFitOverlay } from "@spex/dsp-wasm";
import type { GdbCell, GdbTable, SpectrumDataProvider } from "@spex/protocol";
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { FileChooserButton } from "../../shell/FileChooser";
import { loadOver, useConfirm } from "../../shell/ConfirmDialog";
import { color, font, radius, space } from "../../shell/tokens";
import { dropDraft, keepDraft, keptDraft } from "../../state/drafts";
import { baseName, dirname } from "../../state/paths";
import { useOptionalSpexStoreApi, useTheme } from "../../state/react";
import { unless, useLimits } from "../../state/limits";
import { GdbGrid } from "./GdbGrid";
import {
  type ColumnSummaryStats,
  computeColumnStats,
  extractFloat32Column,
  guessErrorColumn,
  inferColumnKind,
} from "./stats";

export interface PlotTabWorkspaceProps {
  provider: SpectrumDataProvider;
  /** Optional `.tab` file opened on mount. */
  initialTabPath?: string | undefined;
  /** Dev/test only: exposes `window.spexPlotTab` and starts with this repository's sample table. */
  debugHandle?: boolean | undefined;
}

export interface PlotTabDebugHandle {
  openTab(path: string): Promise<void>;
  saveTab(path?: string): Promise<void>;
  selectedRows(): number[];
  pointScreenCoords(seriesId: string, pointIndex: number): { x: number; y: number } | null;
  exportPlot(format: VectorExportFormat): string | Uint8Array;
  table(): GdbTable | null;
}

declare global {
  interface Window {
    spexPlotTab?: PlotTabDebugHandle;
  }
}

const SAMPLE_TAB_PATH = "relaxation.tab";

/** The table being edited (state/drafts). */
const TABLE_DRAFT = "plotTab";

interface KeptTable {
  path: string;
  table: GdbTable;
}

/** The curves' colours, and a fit's. */
const PLOT_COLORS: Record<ThemeName, { series: readonly Rgba[]; fit: Rgba }> = {
  dark: {
    series: [
      [0.35, 0.65, 1.0, 0.96],
      [0.98, 0.48, 0.45, 0.96],
      [0.30, 0.85, 0.56, 0.96],
      [0.84, 0.58, 1.0, 0.96],
      [0.98, 0.78, 0.30, 0.96],
      [0.28, 0.84, 0.92, 0.96],
    ],
    fit: [0.98, 0.72, 0.24, 0.98],
  },
  light: {
    series: [
      [0.04, 0.41, 0.85, 0.96],
      [0.81, 0.13, 0.18, 0.96],
      [0.08, 0.50, 0.24, 0.96],
      [0.51, 0.24, 0.80, 0.96],
      [0.60, 0.40, 0.0, 0.96],
      [0.04, 0.45, 0.52, 0.96],
    ],
    fit: [0.74, 0.30, 0.0, 0.98],
  },
};

function pickDefaultColumns(table: GdbTable): { xCol: string; yCols: string[]; errCol: string } {
  const numericCols = table.vars.filter((_, idx) => inferColumnKind(table.formats[idx]) !== "string");
  const nonIndex = numericCols.filter((v) => v.toUpperCase() !== "INDEX");
  const xCol = nonIndex[0] ?? numericCols[0] ?? table.vars[0] ?? "";
  const yCol =
    nonIndex.find((v) => v !== xCol && !/^D[A-Z_]/i.test(v)) ??
    nonIndex.find((v) => v !== xCol) ??
    xCol;
  const errCol = (yCol && guessErrorColumn(table.vars, yCol)) || "";
  return { xCol, yCols: yCol ? [yCol] : [], errCol };
}

function fmtStat(v: number | null): string {
  if (v === null || !Number.isFinite(v)) {
    return "—";
  }
  const abs = Math.abs(v);
  if (abs !== 0 && (abs >= 1e5 || abs < 1e-3)) {
    return v.toExponential(3);
  }
  return Number(v.toFixed(4)).toString();
}

function downloadBlob(data: string | Uint8Array, filename: string, mime: string): void {
  const blobPart: BlobPart = typeof data === "string" ? data : new Uint8Array(data);
  const blob = new Blob([blobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function PlotTabWorkspace({ provider, initialTabPath, debugHandle = false }: PlotTabWorkspaceProps) {
  const limits = useLimits();
  const store = useOptionalSpexStoreApi();
  const startPath = initialTabPath ?? (debugHandle ? SAMPLE_TAB_PATH : "");
  /** Edits not saved when another workspace was shown. */
  const [kept] = useState(() => keptDraft<KeptTable>(store, TABLE_DRAFT));
  const [pathInput, setPathInput] = useState(kept?.path ?? startPath);
  const [loadedPath, setLoadedPath] = useState<string | null>(kept?.path ?? null);
  const [table, setTable] = useState<GdbTable | null>(kept?.table ?? null);
  const [dirty, setDirty] = useState(!!kept);
  useEffect(() => {
    if (dirty && table && loadedPath) {
      keepDraft(store, TABLE_DRAFT, { path: loadedPath, table } satisfies KeptTable, `unsaved table ${loadedPath}`);
    } else {
      dropDraft(store, TABLE_DRAFT);
    }
  }, [store, dirty, table, loadedPath]);
  const [status, setStatus] = useState(kept ? `${kept.path}: unsaved edits` : startPath ? "Ready" : "Choose a table");
  const [error, setError] = useState<string | null>(null);

  const [keptColumns] = useState(() => (kept ? pickDefaultColumns(kept.table) : null));
  const [xCol, setXCol] = useState(keptColumns?.xCol ?? "");
  const [yCols, setYCols] = useState<string[]>(keptColumns?.yCols ?? []);
  const [errCol, setErrCol] = useState(keptColumns?.errCol ?? "");
  const [plotMode, setPlotMode] = useState<XyPlotMode>("scatter+line");
  const [xScale, setXScale] = useState<XyScaleMode>("linear");
  const [yScale, setYScale] = useState<XyScaleMode>("linear");
  const [dragMode, setDragMode] = useState<"select" | "zoom">("select");
  const [fitKind, setFitKind] = useState<"none" | XyFitKind>("none");
  const [fitOverlay, setFitOverlay] = useState<XyFitOverlay | null>(null);
  const [fitError, setFitError] = useState<string | null>(null);
  const [selectedRows, setSelectedRows] = useState<Set<number>>(() => new Set());

  const stageRef = useRef<HTMLDivElement | null>(null);
  const glCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const hudCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const managerRef = useRef<ContextManager | null>(null);
  const paneRef = useRef<XYPlotPane | null>(null);
  const dragModeRef = useRef(dragMode);
  const brushRef = useRef<{ active: boolean; x0: number; y0: number; x1: number; y1: number }>({
    active: false,
    x0: 0,
    y0: 0,
    x1: 0,
    y1: 0,
  });

  const tableRef = useRef(table);
  const selectedRef = useRef(selectedRows);
  const pathInputRef = useRef(pathInput);
  /** The table whose edits no file holds, or null. */
  const unsavedRef = useRef<string | null>(null);
  const { ask, dialog } = useConfirm();

  useEffect(() => {
    dragModeRef.current = dragMode;
    tableRef.current = table;
    selectedRef.current = selectedRows;
    pathInputRef.current = pathInput;
    unsavedRef.current = dirty && loadedPath ? `unsaved table ${loadedPath}` : null;
  }, [dragMode, table, selectedRows, pathInput, dirty, loadedPath]);

  const openTab = useCallback(
    async (targetPath: string) => {
      const clean = targetPath.trim();
      if (!clean) {
        return;
      }
      const unsaved = unsavedRef.current;
      if (unsaved && !(await ask(loadOver(clean, unsaved)))) {
        return;
      }
      setError(null);
      setStatus(`Loading ${clean}…`);
      try {
        const doc = await provider.readGdbTable(clean);
        setTable(doc);
        setLoadedPath(clean);
        setPathInput(clean);
        setDirty(false);
        setSelectedRows(new Set());
        const defaults = pickDefaultColumns(doc);
        setXCol(defaults.xCol);
        setYCols(defaults.yCols);
        setErrCol(defaults.errCol);
        setStatus(`Loaded ${clean} (${doc.rows.length} rows, ${doc.vars.length} cols)`);
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        setError(msg);
        setStatus(`Failed to load ${clean}`);
      }
    },
    [provider, ask],
  );

  const saveTab = useCallback(
    async (overridePath?: string) => {
      const currentTable = tableRef.current;
      const target = (overridePath ?? pathInputRef.current).trim();
      if (!currentTable || !target) {
        return;
      }
      setError(null);
      setStatus(`Saving ${target}…`);
      try {
        const written = await provider.writeGdbTable(target, currentTable);
        setTable(written);
        setLoadedPath(target);
        setPathInput(target);
        setDirty(false);
        setStatus(`Saved ${target} (${written.rows.length} rows)`);
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        setError(msg);
        setStatus(`Save failed: ${msg}`);
      }
    },
    [provider],
  );

  // Open initial `.tab` on mount, unless unsaved edits came back.
  useEffect(() => {
    if (kept) {
      return;
    }
    let cancelled = false;
    const clean = startPath.trim();
    if (!clean) {
      return;
    }
    void provider
      .readGdbTable(clean)
      .then((doc) => {
        if (cancelled) return;
        setTable(doc);
        setLoadedPath(clean);
        setPathInput(clean);
        setDirty(false);
        setSelectedRows(new Set());
        const defaults = pickDefaultColumns(doc);
        setXCol(defaults.xCol);
        setYCols(defaults.yCols);
        setErrCol(defaults.errCol);
        setError(null);
        setStatus(`Loaded ${clean} (${doc.rows.length} rows, ${doc.vars.length} cols)`);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        const msg = e instanceof Error ? e.message : String(e);
        setError(msg);
        setStatus(`Failed to load ${clean}`);
      });
    return () => {
      cancelled = true;
    };
  }, [kept, startPath, provider]);

  // Mount WebGL2 ContextManager + XYPlotPane + 2D HUD canvas once.
  useEffect(() => {
    const stage = stageRef.current;
    const glCanvas = glCanvasRef.current;
    const hudCanvas = hudCanvasRef.current;
    if (!stage || !glCanvas || !hudCanvas) {
      return;
    }
    let manager: ContextManager;
    try {
      manager = new ContextManager(glCanvas, {
        preserveDrawingBuffer: true,
      });
    } catch (e: unknown) {
      glCanvas.dataset["state"] = "error";
      glCanvas.dataset["glErrors"] = e instanceof Error ? e.message : String(e);
      return;
    }
    const pane = new XYPlotPane(manager, {
      id: "plottab-xy",
      rect: { x: 0, y: 0, width: Math.max(200, stage.clientWidth), height: Math.max(160, stage.clientHeight) },
    });
    manager.addPane(pane);
    managerRef.current = manager;
    paneRef.current = pane;

    const redrawHud = () => {
      const dpr = globalThis.devicePixelRatio || 1;
      const w = Math.max(1, stage.clientWidth);
      const h = Math.max(1, stage.clientHeight);
      const bw = Math.round(w * dpr);
      const bh = Math.round(h * dpr);
      if (hudCanvas.width !== bw || hudCanvas.height !== bh) {
        hudCanvas.width = bw;
        hudCanvas.height = bh;
      }
      const ctx2d = hudCanvas.getContext("2d");
      if (!ctx2d) {
        return;
      }
      ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx2d.clearRect(0, 0, w, h);
      pane.drawHud(ctx2d);
    };

    const unsubAfter = manager.onAfterRender(redrawHud);

    const syncSize = () => {
      const w = Math.max(200, stage.clientWidth);
      const h = Math.max(160, stage.clientHeight);
      pane.rect = { x: 0, y: 0, width: w, height: h };
      manager.resize(globalThis.devicePixelRatio || 1);
      manager.render();
    };
    syncSize();

    const ro = new ResizeObserver(() => syncSize());
    ro.observe(stage);

    const errs = manager.takeErrors();
    glCanvas.dataset["glErrors"] = errs.join(",");
    glCanvas.dataset["state"] = errs.length === 0 ? "ready" : "error";

    return () => {
      ro.disconnect();
      unsubAfter();
      pane.dispose();
      manager.dispose();
      managerRef.current = null;
      paneRef.current = null;
    };
  }, []);

  const theme = useTheme();
  useEffect(() => managerRef.current?.setTheme(CANVAS_THEMES[theme]), [theme]);

  // Build active XY series specs (raw Float32Arrays).
  const numericVars = useMemo(
    () => (table ? table.vars.filter((_, idx) => inferColumnKind(table.formats[idx]) !== "string") : []),
    [table],
  );

  const baseSeries = useMemo<XySeriesSpec[]>(() => {
    if (!table || !xCol) {
      return [];
    }
    const xIdx = table.vars.indexOf(xCol);
    if (xIdx < 0) {
      return [];
    }
    const xArr = extractFloat32Column(table, xIdx);
    const out: XySeriesSpec[] = [];
    yCols.forEach((yc, sIdx) => {
      const yIdx = table.vars.indexOf(yc);
      if (yIdx < 0) {
        return;
      }
      const yArr = extractFloat32Column(table, yIdx);
      const matchedErr = sIdx === 0 ? errCol : guessErrorColumn(table.vars, yc) ?? "";
      const eIdx = matchedErr ? table.vars.indexOf(matchedErr) : -1;
      const yError = eIdx >= 0 ? extractFloat32Column(table, eIdx) : undefined;
      const { series } = PLOT_COLORS[theme];
      const col = series[sIdx % series.length]!;
      out.push({
        id: yc,
        label: yc,
        x: xArr,
        y: yArr,
        ...(yError ? { yError } : {}),
        mode: plotMode,
        color: col,
      });
    });
    return out;
  }, [table, xCol, yCols, errCol, plotMode, theme]);

  // Compute spex-core WASM fit overlay when enabled.
  useEffect(() => {
    if (fitKind === "none" || baseSeries.length === 0) {
      return;
    }
    const primary = baseSeries[0]!;
    let cancelled = false;

    const run = async () => {
      try {
        const dsp = await loadDsp();
        const useSel = selectedRows.size >= 2;
        const xsList: number[] = [];
        const ysList: number[] = [];
        for (let i = 0; i < primary.x.length; i++) {
          if (useSel && !selectedRows.has(i)) {
            continue;
          }
          const xv = primary.x[i]!;
          const yv = primary.y[i]!;
          if (Number.isFinite(xv) && Number.isFinite(yv)) {
            xsList.push(xv);
            ysList.push(yv);
          }
        }
        const xMin = Math.min(...xsList);
        const xMax = Math.max(...xsList);
        const nSamples = 128;
        const sampleXs = new Float32Array(nSamples);
        for (let i = 0; i < nSamples; i++) {
          sampleXs[i] = xMin + ((xMax - xMin) * i) / (nSamples - 1);
        }
        const res = dsp.fitXy(new Float32Array(xsList), new Float32Array(ysList), sampleXs, fitKind);
        if (!cancelled) {
          setFitOverlay(res);
          setFitError(null);
        }
      } catch (e: unknown) {
        if (!cancelled) {
          setFitOverlay(null);
          setFitError(e instanceof Error ? e.message : String(e));
        }
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [fitKind, baseSeries, selectedRows]);

  const activeFitOverlay = fitKind === "none" || baseSeries.length === 0 ? null : fitOverlay;
  const activeFitError = fitKind === "none" || baseSeries.length === 0 ? null : fitError;

  const allSeries = useMemo<XySeriesSpec[]>(() => {
    if (!activeFitOverlay || baseSeries.length === 0) {
      return baseSeries;
    }
    const primary = baseSeries[0]!;
    const xsFinite: number[] = [];
    for (let i = 0; i < primary.x.length; i++) {
      if (selectedRows.size >= 2 && !selectedRows.has(i)) {
        continue;
      }
      const xv = primary.x[i]!;
      if (Number.isFinite(xv)) {
        xsFinite.push(xv);
      }
    }
    if (xsFinite.length < 2) {
      return baseSeries;
    }
    const xMin = Math.min(...xsFinite);
    const xMax = Math.max(...xsFinite);
    const n = activeFitOverlay.curveY.length;
    const curveX = new Float32Array(n);
    const curveY = Float32Array.from(activeFitOverlay.curveY);
    for (let i = 0; i < n; i++) {
      curveX[i] = n > 1 ? xMin + ((xMax - xMin) * i) / (n - 1) : xMin;
    }
    return [
      ...baseSeries,
      {
        id: "__fit__",
        label: `${activeFitOverlay.kind} fit`,
        x: curveX,
        y: curveY,
        mode: "line",
        color: PLOT_COLORS[theme].fit,
        lineWidthPx: 2.0,
        isOverlay: true,
      },
    ];
  }, [baseSeries, activeFitOverlay, selectedRows, theme]);

  // Push series, scales, labels, and selection into the imperative XYPlotPane.
  useEffect(() => {
    const pane = paneRef.current;
    if (!pane) {
      return;
    }
    pane.setAxisLabels(xCol || "X", yCols.join(", ") || "Y");
    pane.setTitle(loadedPath ?? "");
    pane.setScales(xScale, yScale);
    pane.setSeries(allSeries);
    pane.setSelectedRows(selectedRows);
    managerRef.current?.render();
  }, [allSeries, xCol, yCols, xScale, yScale, loadedPath, selectedRows]);

  // Imperative pointer handling (hover & brush drag) — zero React state during pointermove.
  const onPointerDown = (ev: React.PointerEvent<HTMLDivElement>) => {
    if (ev.button !== 0 || !stageRef.current || !paneRef.current) {
      return;
    }
    const rect = stageRef.current.getBoundingClientRect();
    const x = ev.clientX - rect.left;
    const y = ev.clientY - rect.top;
    brushRef.current = { active: true, x0: x, y0: y, x1: x, y1: y };
    ev.currentTarget.setPointerCapture(ev.pointerId);
  };

  const onPointerMove = (ev: React.PointerEvent<HTMLDivElement>) => {
    const stage = stageRef.current;
    const pane = paneRef.current;
    if (!stage || !pane) {
      return;
    }
    const rect = stage.getBoundingClientRect();
    const x = ev.clientX - rect.left;
    const y = ev.clientY - rect.top;
    if (brushRef.current.active) {
      brushRef.current.x1 = x;
      brushRef.current.y1 = y;
      pane.setBrushRect({
        x0: brushRef.current.x0,
        y0: brushRef.current.y0,
        x1: x,
        y1: y,
      });
      return;
    }
    const hit = pane.hitTest(x, y, 10);
    pane.setHoveredPoint(hit);
  };

  const onPointerUp = (ev: React.PointerEvent<HTMLDivElement>) => {
    const pane = paneRef.current;
    if (!brushRef.current.active || !pane) {
      return;
    }
    const { x0, y0, x1, y1 } = brushRef.current;
    brushRef.current.active = false;
    pane.setBrushRect(null);
    if (ev.currentTarget.hasPointerCapture(ev.pointerId)) {
      ev.currentTarget.releasePointerCapture(ev.pointerId);
    }

    const dx = Math.abs(x1 - x0);
    const dy = Math.abs(y1 - y0);
    if (dx < 4 && dy < 4) {
      // Single click: toggle point under cursor if hit.
      const hit = pane.hitTest(x1, y1, 10);
      if (hit) {
        const next = new Set(selectedRef.current);
        if (ev.ctrlKey || ev.metaKey) {
          if (next.has(hit.rowIndex)) next.delete(hit.rowIndex);
          else next.add(hit.rowIndex);
        } else {
          next.clear();
          next.add(hit.rowIndex);
        }
        setSelectedRows(next);
      }
      return;
    }

    const mode = ev.shiftKey ? (dragModeRef.current === "select" ? "zoom" : "select") : dragModeRef.current;
    if (mode === "zoom") {
      const nextDom = pane.screenRectToDomain(x0, y0, x1, y1);
      if (nextDom) {
        pane.setDomain(nextDom);
      }
    } else {
      const rows = pane.rowsInScreenRect(x0, y0, x1, y1);
      setSelectedRows(new Set(rows));
    }
  };

  const onPointerLeave = () => {
    if (!brushRef.current.active) {
      paneRef.current?.setHoveredPoint(null);
    }
  };

  const handleEditCell = useCallback((rowIndex: number, colIndex: number, value: GdbCell) => {
    setTable((prev) => {
      if (!prev) {
        return prev;
      }
      const nextRows = prev.rows.map((r, i) => (i === rowIndex ? r.map((c, j) => (j === colIndex ? value : c)) : r));
      return { ...prev, rows: nextRows };
    });
    setDirty(true);
  }, []);

  const handleExport = useCallback(
    (format: VectorExportFormat) => {
      const pane = paneRef.current;
      if (!pane) {
        return "";
      }
      const out = exportVector(pane.toExportScene(), format);
      const base = baseName(loadedPath ?? "xyplot").replace(/\.[^.]+$/, "");
      const mime = format === "svg" ? "image/svg+xml" : format === "pdf" ? "application/pdf" : "application/postscript";
      downloadBlob(out, `${base}.${format}`, mime);
      return out;
    },
    [loadedPath],
  );

  // Dev/E2E debug handle.
  useEffect(() => {
    if (!debugHandle) {
      return;
    }
    window.spexPlotTab = {
      openTab,
      saveTab,
      selectedRows: () => [...selectedRef.current].sort((a, b) => a - b),
      pointScreenCoords: (seriesId, pointIndex) => {
        const pane = paneRef.current;
        const stage = stageRef.current;
        if (!pane || !stage) {
          return null;
        }
        const ser = allSeries.find((s) => s.id === seriesId);
        if (!ser || pointIndex < 0 || pointIndex >= ser.x.length) {
          return null;
        }
        const local = pane.pointToScreen(ser.x[pointIndex]!, ser.y[pointIndex]!);
        if (!local) {
          return null;
        }
        const rect = stage.getBoundingClientRect();
        return { x: rect.left + local.x, y: rect.top + local.y };
      },
      exportPlot: (format) => {
        const pane = paneRef.current;
        if (!pane) {
          throw new Error("XYPlotPane not mounted");
        }
        return exportVector(pane.toExportScene(), format);
      },
      table: () => tableRef.current,
    };
    return () => {
      delete window.spexPlotTab;
    };
  }, [debugHandle, openTab, saveTab, allSeries]);

  const statsColumns = useMemo<ColumnSummaryStats[]>(() => {
    if (!table) {
      return [];
    }
    const cols = [...new Set([xCol, ...yCols, ...(errCol ? [errCol] : [])])].filter(Boolean);
    return cols
      .map((name) => table.vars.indexOf(name))
      .filter((idx) => idx >= 0)
      .map((idx) => computeColumnStats(table, idx, selectedRows));
  }, [table, xCol, yCols, errCol, selectedRows]);

  const toggleYCol = (name: string) => {
    setYCols((prev) => {
      if (prev.includes(name)) {
        return prev.length > 1 ? prev.filter((v) => v !== name) : prev;
      }
      return [...prev, name];
    });
  };

  return (
    <div style={styles.root} data-testid="spex-plottab-workspace">
      {dialog}
      {/* Top file & export bar */}
      <div style={styles.topBar}>
        <label style={styles.fieldLabel}>
          Table
          <input
            type="text"
            aria-label="Table path"
            value={pathInput}
            onChange={(e) => setPathInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                void openTab(pathInput);
              }
            }}
            style={styles.pathInput}
          />
        </label>
        <FileChooserButton
          provider={provider}
          label="Choose table file"
          dir={dirname(pathInput)}
          current={baseName(pathInput)}
          onChoose={(chosen) => {
            setPathInput(chosen);
            void openTab(chosen);
          }}
        />
        <button type="button" style={styles.btn} onClick={() => void openTab(pathInput)}>
          Load
        </button>
        <button type="button" style={styles.btnPrimary} onClick={() => void saveTab()} {...unless(limits.edit, !table)}>
          Save{dirty ? " *" : ""}
        </button>
        <span style={styles.divider} />
        <button type="button" style={styles.btn} onClick={() => handleExport("svg")} disabled={!table}>
          Export SVG
        </button>
        <button type="button" style={styles.btn} onClick={() => handleExport("pdf")} disabled={!table}>
          Export PDF
        </button>
        <button type="button" style={styles.btn} onClick={() => handleExport("eps")} disabled={!table}>
          Export EPS
        </button>
        <span style={styles.status} role="status">
          {error ? <span style={{ color: color.danger }}>{error}</span> : status}
        </span>
      </div>

      {/* Main split: left plot controls + WebGL2 XYPlot, right stats + GdbGrid */}
      <div style={styles.mainSplit}>
        <aside style={styles.controls}>
          <label style={styles.ctrlRow}>
            <span>X column</span>
            <select aria-label="X column" value={xCol} onChange={(e) => setXCol(e.target.value)} style={styles.select}>
              {numericVars.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>

          <fieldset style={styles.fieldset}>
            <legend style={styles.legend}>Y columns</legend>
            <div style={styles.yList}>
              {numericVars.map((v) => (
                <label key={v} style={styles.checkRow}>
                  <input type="checkbox" checked={yCols.includes(v)} onChange={() => toggleYCol(v)} />
                  <span>{v}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <label style={styles.ctrlRow}>
            <span>Error column</span>
            <select aria-label="Error column" value={errCol} onChange={(e) => setErrCol(e.target.value)} style={styles.select}>
              <option value="">(none)</option>
              {numericVars.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>

          <label style={styles.ctrlRow}>
            <span>Plot mode</span>
            <select
              aria-label="Plot mode"
              value={plotMode}
              onChange={(e) => setPlotMode(e.target.value as XyPlotMode)}
              style={styles.select}
            >
              <option value="scatter+line">Scatter + Line</option>
              <option value="scatter">Scatter</option>
              <option value="line">Line</option>
            </select>
          </label>

          <div style={styles.twoCol}>
            <label style={styles.ctrlRow}>
              <span>X scale</span>
              <select
                aria-label="X scale"
                value={xScale}
                onChange={(e) => setXScale(e.target.value as XyScaleMode)}
                style={styles.select}
              >
                <option value="linear">Linear</option>
                <option value="log">Log10</option>
              </select>
            </label>
            <label style={styles.ctrlRow}>
              <span>Y scale</span>
              <select
                aria-label="Y scale"
                value={yScale}
                onChange={(e) => setYScale(e.target.value as XyScaleMode)}
                style={styles.select}
              >
                <option value="linear">Linear</option>
                <option value="log">Log10</option>
              </select>
            </label>
          </div>

          <div style={styles.twoCol}>
            <label style={styles.ctrlRow}>
              <span>Drag</span>
              <select
                aria-label="Drag mode"
                value={dragMode}
                onChange={(e) => setDragMode(e.target.value as "select" | "zoom")}
                style={styles.select}
              >
                <option value="select">Brush select</option>
                <option value="zoom">Brush zoom</option>
              </select>
            </label>
            <button type="button" style={{ ...styles.btn, alignSelf: "end" }} onClick={() => paneRef.current?.resetZoom()}>
              Reset zoom
            </button>
          </div>

          <label style={styles.ctrlRow}>
            <span>Fit overlay</span>
            <select
              aria-label="Fit overlay"
              value={fitKind}
              onChange={(e) => setFitKind(e.target.value as "none" | XyFitKind)}
              style={styles.select}
            >
              <option value="none">None</option>
              <option value="linear">Linear (a + b·x)</option>
              <option value="exponential">Exponential (I₀·e⁻ᴿˣ)</option>
            </select>
          </label>

          {activeFitOverlay ? (
            <div style={styles.fitBox} data-testid="spex-plottab-fit-params">
              <div style={styles.fitEq}>{activeFitOverlay.equation}</div>
              {Object.entries(activeFitOverlay.params).map(([k, v]) => (
                <div key={k} style={styles.fitRow}>
                  <span>{k}</span>
                  <span>{fmtStat(v)}</span>
                </div>
              ))}
              <div style={styles.fitRow}>
                <span>R²</span>
                <span>{activeFitOverlay.rSquared.toFixed(5)}</span>
              </div>
              <div style={styles.fitRow}>
                <span>RMSE</span>
                <span>{fmtStat(activeFitOverlay.rmse)}</span>
              </div>
            </div>
          ) : activeFitError ? (
            <div style={{ ...styles.fitBox, color: color.danger }}>{activeFitError}</div>
          ) : null}
        </aside>

        <div style={styles.contentCol}>
          <div
            ref={stageRef}
            data-testid="spex-plottab-stage"
            style={styles.stage}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerLeave={onPointerLeave}
          >
            <canvas
              ref={glCanvasRef}
              data-testid="spex-plottab-canvas"
              data-state="loading"
              data-gl-errors=""
              data-selected-count={String(selectedRows.size)}
              style={styles.canvas}
            />
            <canvas ref={hudCanvasRef} style={styles.hudCanvas} />
          </div>

          {/* Summary statistics strip */}
          <div style={styles.statsWrap} data-testid="spex-plottab-stats">
            <div style={styles.statsTitle}>
              Summary statistics ({selectedRows.size > 0 ? `${selectedRows.size} selected rows` : `all ${table?.rows.length ?? 0} rows`})
            </div>
            <table style={styles.statsTable}>
              <thead>
                <tr>
                  <th style={styles.stTh}>Column</th>
                  <th style={styles.stThNum}>Count</th>
                  <th style={styles.stThNum}>Mean</th>
                  <th style={styles.stThNum}>SD</th>
                  <th style={styles.stThNum}>Min</th>
                  <th style={styles.stThNum}>Max</th>
                  <th style={styles.stThNum}>Median</th>
                  <th style={styles.stThNum}>MAD</th>
                </tr>
              </thead>
              <tbody>
                {statsColumns.map((st) => (
                  <tr key={st.column} data-stats-col={st.column}>
                    <td style={styles.stTd}>{st.column}</td>
                    <td style={styles.stTdNum}>{st.count}</td>
                    <td style={styles.stTdNum}>{fmtStat(st.mean)}</td>
                    <td style={styles.stTdNum}>{fmtStat(st.sd)}</td>
                    <td style={styles.stTdNum}>{fmtStat(st.min)}</td>
                    <td style={styles.stTdNum}>{fmtStat(st.max)}</td>
                    <td style={styles.stTdNum}>{fmtStat(st.median)}</td>
                    <td style={styles.stTdNum}>{fmtStat(st.mad)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Virtualized GDB Table Grid */}
          {table ? (
            <GdbGrid
              table={table}
              selectedRows={selectedRows}
              onSelectionChange={setSelectedRows}
              onEditCell={handleEditCell}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}

const styles = {
  root: {
    display: "flex",
    flexDirection: "column",
    flex: 1,
    minHeight: 0,
    background: color.bg,
    color: color.text,
    fontFamily: font.ui,
  },
  topBar: {
    display: "flex",
    alignItems: "center",
    gap: space.sm,
    padding: `${space.sm}px ${space.md}px`,
    background: color.chrome,
    borderBottom: `1px solid ${color.border}`,
    flexShrink: 0,
    flexWrap: "wrap",
  },
  fieldLabel: { display: "flex", alignItems: "center", gap: space.sm, fontSize: font.size.md },
  pathInput: {
    width: 220,
    background: color.inset,
    color: color.text,
    border: `1px solid ${color.border}`,
    borderRadius: radius.sm,
    padding: `2px ${space.md}px`,
    fontFamily: font.mono,
    fontSize: font.size.md,
  },
  btn: {
    background: color.surface,
    color: color.text,
    border: `1px solid ${color.border}`,
    borderRadius: radius.sm,
    padding: `3px ${space.md}px`,
    fontSize: font.size.md,
    cursor: "pointer",
  },
  btnPrimary: {
    background: color.accent,
    color: color.onAccent,
    border: `1px solid ${color.accent}`,
    borderRadius: radius.sm,
    padding: `3px ${space.md}px`,
    fontSize: font.size.md,
    fontWeight: 600,
    cursor: "pointer",
  },
  divider: { width: 1, height: 18, background: color.border, margin: `0 ${space.xs}px` },
  status: { marginLeft: "auto", fontSize: font.size.sm, color: color.textMuted },
  mainSplit: { display: "flex", flex: 1, minHeight: 0 },
  controls: {
    width: 220,
    flexShrink: 0,
    display: "flex",
    flexDirection: "column",
    gap: space.md,
    padding: space.md,
    background: color.chrome,
    borderRight: `1px solid ${color.border}`,
    overflowY: "auto",
  },
  ctrlRow: { display: "flex", flexDirection: "column", gap: 3, fontSize: font.size.sm, color: color.textMuted },
  select: {
    background: color.inset,
    color: color.text,
    border: `1px solid ${color.border}`,
    borderRadius: radius.sm,
    padding: `3px ${space.sm}px`,
    fontSize: font.size.md,
  },
  fieldset: {
    margin: 0,
    padding: space.sm,
    border: `1px solid ${color.border}`,
    borderRadius: radius.sm,
  },
  legend: { fontSize: font.size.sm, color: color.textMuted, padding: `0 ${space.xs}px` },
  yList: { display: "flex", flexDirection: "column", gap: 3, maxHeight: 120, overflowY: "auto" },
  checkRow: { display: "flex", alignItems: "center", gap: space.sm, fontSize: font.size.sm, color: color.text, cursor: "pointer" },
  twoCol: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: space.sm },
  fitBox: {
    background: color.inset,
    border: `1px solid ${color.border}`,
    borderRadius: radius.sm,
    padding: space.sm,
    fontFamily: font.mono,
    fontSize: font.size.sm,
    display: "flex",
    flexDirection: "column",
    gap: 2,
  },
  fitEq: { color: color.warning, fontWeight: 600, marginBottom: 2 },
  fitRow: { display: "flex", justifyContent: "space-between", color: color.text },
  contentCol: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    gap: space.sm,
    padding: space.sm,
  },
  stage: {
    position: "relative",
    height: 300,
    flexShrink: 0,
    background: color.bg,
    border: `1px solid ${color.border}`,
    borderRadius: radius.sm,
    overflow: "hidden",
    cursor: "crosshair",
    userSelect: "none",
  },
  canvas: { position: "absolute", inset: 0, width: "100%", height: "100%", display: "block" },
  hudCanvas: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    display: "block",
    pointerEvents: "none",
  },
  statsWrap: {
    background: color.chrome,
    border: `1px solid ${color.border}`,
    borderRadius: radius.sm,
    padding: `${space.xs}px ${space.md}px`,
    flexShrink: 0,
    overflowX: "auto",
  },
  statsTitle: { fontSize: font.size.sm, color: color.textMuted, marginBottom: 2 },
  statsTable: { width: "100%", borderCollapse: "collapse", fontFamily: font.mono, fontSize: font.size.sm },
  stTh: { textAlign: "left", color: color.textMuted, fontWeight: 500, padding: "2px 6px" },
  stThNum: { textAlign: "right", color: color.textMuted, fontWeight: 500, padding: "2px 6px" },
  stTd: { textAlign: "left", padding: "2px 6px" },
  stTdNum: { textAlign: "right", padding: "2px 6px" },
} satisfies Record<string, CSSProperties>;
