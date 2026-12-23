// SeriesFitWorkspace: Relaxation/Evolution Cards (showEvolve), 1D Lineshape
// Simulation (sim1D), and 2D DOSY (dosyView) — P3-02.

import {
  type DecayModelKind,
  type DosyResult,
  type EvolutionCard,
  loadDsp,
  type ModelXyOverride,
  type Sim1DResult,
  type SimPeakSpec,
} from "@spex/dsp-wasm";
import type { GdbTable, SeriesMethod, SpectrumDataProvider } from "@spex/protocol";
import { type CSSProperties, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { inks } from "../../shell/inks";
import { PathField } from "../../shell/PathField";
import { color, font, radius, space } from "../../shell/tokens";
import { useKeptState } from "../../state/drafts";
import { besideFile } from "../../state/paths";
import { focusIsElsewhere } from "../../shell/page";
import { useOptionalSpexStoreApi, useTheme } from "../../state/react";
import { unless, useLimits } from "../../state/limits";
import { cellNumber, parseNumbers, seriesColumnCount, useQuantRunner } from "../quant/quant-job";
import { QuantNote } from "../quant/QuantNote";

export interface SeriesFitWorkspaceProps {
  provider: SpectrumDataProvider;
  initialTablePath?: string | undefined;
  debugHandle?: boolean | undefined;
}

export interface SeriesFitDebugHandle {
  mode(): SeriesTabMode;
  setMode(m: SeriesTabMode): void;
  cards(): EvolutionCard[];
  page(): number;
  pageCount(): number;
  dosy(): DosyResult | null;
  sim1d(): Sim1DResult | null;
}

declare global {
  interface Window {
    spexSeriesFit?: SeriesFitDebugHandle;
  }
}

export type SeriesTabMode = "relaxation" | "sim1d" | "dosy";
type SortField = "index" | "rate" | "chi2";

const CARDS_PER_PAGE = 6;
/** This repository's fixtures, for development and tests. */
const SAMPLES = {
  table: "series_fit/nlin.tab",
  delays: "0.01, 0.05, 0.12, 0.25, 0.45, 0.70, 1.05, 1.50",
  dosySpec: "series_fit/dosy_2comp.ft2",
  dosyB: "series_fit/dosy_b.txt",
};
const NO_SAMPLES: typeof SAMPLES = { table: "", delays: "", dosySpec: "", dosyB: "" };

const DEFAULT_SIM_PEAKS: SimPeakSpec[] = [
  { label: "P1", kind: "lorentzian", center: 7.8, fwhm: 0.16, height: 100 },
  { label: "P2", kind: "gaussian", center: 7.2, fwhm: 0.22, height: 75 },
  { label: "P3", kind: "doublet", center: 6.5, fwhm: 0.12, height: 90, jSplit: 0.18, antiPhase: false },
];

function serializeGdbTable(vars: string[], formats: string[], rows: (number | string | null)[][]): string {
  const lines = [`VARS   ${vars.join(" ")}`, `FORMAT ${formats.join(" ")}`, ""];
  for (const row of rows) {
    lines.push(row.map((v) => (v === null ? "None" : String(v))).join(" "));
  }
  return `${lines.join("\n")}\n`;
}

/** The rows of a `modelXY` job's `decay.tab`. */
function readDecayFits(table: GdbTable): ModelXyOverride[] {
  return table.rows.map((_, i) => ({
    index: cellNumber(table, i, "INDEX", i + 1),
    amp: cellNumber(table, i, "AMP"),
    ampErr: cellNumber(table, i, "DAMP"),
    rate: cellNumber(table, i, "RATE"),
    rateErr: cellNumber(table, i, "DRATE"),
    offset: null,
    offsetErr: null,
    chi2: cellNumber(table, i, "CHI2"),
  }));
}

/** `modelXY` results, valid for one table and one set of delays. */
interface DecayFit {
  tablePath: string;
  delaysText: string;
  fits: ModelXyOverride[];
}

function CardMiniPlot({ card }: { card: EvolutionCard }) {
  const w = 260;
  const h = 112;
  const resH = 26;
  const padL = 28;
  const padR = 8;
  const padT = 8;
  const padB = 14;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const xMin = Math.min(...card.xs, ...card.fitX);
  const xMax = Math.max(...card.xs, ...card.fitX);
  const yMin = Math.min(0, ...card.ys, ...card.fitY);
  const yMax = Math.max(...card.ys, ...card.fitY) * 1.08;
  const dx = Math.max(1e-9, xMax - xMin);
  const dy = Math.max(1e-9, yMax - yMin);

  const sx = (x: number) => padL + ((x - xMin) / dx) * plotW;
  const sy = (y: number) => padT + (1 - (y - yMin) / dy) * plotH;

  const fitPath = card.fitX
    .map((x, i) => `${i === 0 ? "M" : "L"}${sx(x).toFixed(1)},${sy(card.fitY[i] ?? 0).toFixed(1)}`)
    .join(" ");

  const maxRes = Math.max(1e-4, ...card.residuals.map((r) => Math.abs(r)));
  const rMid = resH / 2;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      <svg width={w} height={h} style={{ background: color.inset, borderRadius: 4, display: "block" }}>
        <line x1={padL} y1={padT} x2={padL} y2={h - padB} stroke={color.border} strokeWidth={1} />
        <line x1={padL} y1={h - padB} x2={w - padR} y2={h - padB} stroke={color.border} strokeWidth={1} />
        <path d={fitPath} fill="none" stroke={color.fitCurve} strokeWidth={1.6} />
        {card.xs.map((x, i) => {
          const y = card.ys[i] ?? 0;
          const err = card.yErr[i] ?? 0;
          const cx = sx(x);
          const cy = sy(y);
          const yTop = sy(y + err);
          const yBot = sy(y - err);
          return (
            <g key={i}>
              <line x1={cx} y1={yTop} x2={cx} y2={yBot} stroke={color.errorBar} strokeWidth={1} />
              <circle cx={cx} cy={cy} r={2.6} fill={color.dataPoint} />
            </g>
          );
        })}
        <text x={4} y={padT + 8} fill={color.textMuted} fontSize={9}>
          {yMax.toFixed(1)}
        </text>
        <text x={padL} y={h - 2} fill={color.textMuted} fontSize={9}>
          {xMin.toFixed(2)}
        </text>
        <text x={w - padR - 22} y={h - 2} fill={color.textMuted} fontSize={9}>
          {xMax.toFixed(2)}s
        </text>
      </svg>
      <svg width={w} height={resH} style={{ background: color.inset, borderRadius: 3, display: "block" }}>
        <line x1={padL} y1={rMid} x2={w - padR} y2={rMid} stroke={color.border} strokeDasharray="2,2" strokeWidth={1} />
        {card.xs.map((x, i) => {
          const r = card.residuals[i] ?? 0;
          const cx = sx(x);
          const cy = rMid - (r / maxRes) * (rMid - 3);
          return <circle key={i} cx={cx} cy={cy} r={2} fill={color.residual} />;
        })}
        <text x={3} y={10} fill={color.textMuted} fontSize={8}>
          res
        </text>
      </svg>
    </div>
  );
}

export function SeriesFitWorkspace({
  provider,
  initialTablePath,
  debugHandle = false,
}: SeriesFitWorkspaceProps) {
  const limits = useLimits();
  const start = debugHandle ? SAMPLES : NO_SAMPLES;
  const rootRef = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<SeriesTabMode>("relaxation");
  // Kept while another workspace is shown: a running fit puts its result here.
  const store = useOptionalSpexStoreApi();
  const [tablePath, setTablePath] = useKeptState(store, "series:table", initialTablePath ?? start.table);
  const [delaysText, setDelaysText] = useKeptState(store, "series:delays", start.delays);
  const [model, setModel] = useKeptState<DecayModelKind>(store, "series:model", "expDecay2p");
  const [sortBy, setSortBy] = useState<SortField>("index");
  const [page, setPage] = useState(0);
  const [cards, setCards] = useState<EvolutionCard[]>([]);
  const [status, setStatus] = useState("Loading relaxation series…");
  const [decayFit, setDecayFit] = useKeptState<DecayFit | null>(store, "series:fit", null);
  // Bumped when a job rewrites the table at the same path.
  const [reload, setReload] = useState(0);

  // Inputs of the NMRPipe series fit.
  const [showRun, setShowRun] = useKeptState(store, "series:showRun", false);
  const [planes, setPlanes] = useKeptState(store, "series:planes", "");
  const [peakTable, setPeakTable] = useKeptState(store, "series:peaks", "");
  const [method, setMethod] = useKeptState<SeriesMethod>(store, "series:method", "heights");
  const [outDir, setOutDir] = useKeptState(store, "series:outDir", "");
  const quant = useQuantRunner(provider, "series");

  // 1D Lineshape simulation state
  const [simPeaks, setSimPeaks] = useState<SimPeakSpec[]>(DEFAULT_SIM_PEAKS);
  const [simResult, setSimResult] = useState<Sim1DResult | null>(null);

  // 2D DOSY state
  const [dosyResult, setDosyResult] = useState<DosyResult | null>(null);
  const [dosyStatus, setDosyStatus] = useState("Idle");
  const [dosySpec, setDosySpec] = useState(start.dosySpec);
  const [dosyB, setDosyB] = useState(start.dosyB);
  const [dosyMax, setDosyMax] = useState("3");
  const dosyCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      if (!tablePath) {
        setCards([]);
        setStatus("Choose a series table, or fit one from planes and peaks");
        return;
      }
      try {
        const [tab, dsp] = await Promise.all([provider.readGdbTable(tablePath), loadDsp()]);
        if (!active) return;
        const delays = parseNumbers(delaysText);
        const columns = seriesColumnCount(tab);
        if (!delays) {
          throw new Error("Delays must be numbers");
        }
        if (columns !== delays.length) {
          throw new Error(`${tablePath} has ${columns} series columns, but ${delays.length} delays are given`);
        }
        const text = serializeGdbTable(tab.vars, tab.formats, tab.rows);
        // modelXY's macro is the 2-parameter decay; other models fit natively.
        const fits =
          model === "expDecay2p" && decayFit?.tablePath === tablePath && decayFit.delaysText === delaysText
            ? decayFit.fits
            : [];
        const fitted = dsp.fitEvolutionTable(text, Float32Array.from(delays), model, fits);
        setCards(fitted);
        setPage(0);
        const byNmrPipe = fitted.filter((c) => c.source === "modelXY").length;
        setStatus(
          `Fitted ${fitted.length} peaks (${model})` +
            (byNmrPipe === 0 ? "" : byNmrPipe === fitted.length ? " by modelXY" : `, ${byNmrPipe} by modelXY, the rest natively`),
        );
      } catch (err) {
        if (active) {
          setCards([]);
          setStatus(`Error: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [provider, tablePath, delaysText, model, decayFit, reload]);

  /** Measures the series when `measure`, then fits its decays with modelXY. */
  const runFit = (measure: boolean) => {
    const delays = parseNumbers(delaysText);
    if (!delays || delays.length < 2) {
      setStatus("Error: give one delay per plane, as numbers");
      return;
    }
    const files = planes.split(/[\s,]+/).filter(Boolean);
    if (measure && (files.length === 0 || !peakTable)) {
      setStatus("Error: choose the series planes and a peak table");
      return;
    }
    const dir = outDir || besideFile(measure ? peakTable : tablePath, "spex_fit");
    quant.start(async (run, note) => {
      let series = tablePath;
      if (measure) {
        note(method === "heights" ? "Measuring peak heights (seriesTab)…" : "Fitting lineshapes (nlinLS)…");
        series = (await run({ kind: "series", planes: files, table: peakTable, method, outDir: dir })).outputs[0]!;
      }
      note("Fitting decays (modelXY)…");
      const plan = await run({ kind: "decay", table: series, delays, trials: null, outDir: dir });
      const fits = readDecayFits(await provider.readGdbTable(plan.outputs[0]!));
      setModel("expDecay2p");
      setDecayFit({ tablePath: series, delaysText, fits });
      setTablePath(series);
      setReload((n) => n + 1);
    });
  };

  // Simulate 1D lineshapes whenever simPeaks change.
  useEffect(() => {
    let active = true;
    void loadDsp().then((dsp) => {
      if (!active) return;
      const n = 256;
      const xs = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        xs[i] = 9.0 - (3.5 * i) / (n - 1);
      }
      setSimResult(dsp.simulate1dLineshapes(xs, simPeaks, undefined));
    });
    return () => {
      active = false;
    };
  }, [simPeaks]);

  const loadDosy = useCallback(async () => {
    if (!dosySpec || !dosyB) {
      setDosyResult(null);
      setDosyStatus("Choose a DOSY spectrum and its list of gradients");
      return;
    }
    try {
      setDosyStatus("Fitting 2D DOSY…");
      const [meta, dsp] = await Promise.all([provider.openSpectrum(dosySpec), loadDsp()]);
      const plane = await provider.fetchPlane(meta.id, {
        xAxis: 0,
        yAxis: 1,
        fixedIndices: [0, 0, 0, 0],
        component: "real",
      });
      const bList = parseNumbers((await provider.readComScript(dosyB)).text);
      if (!bList || bList.length !== plane.height) {
        throw new Error(`${dosyB} must hold ${plane.height} numbers, one per gradient`);
      }
      const dMax = Number(dosyMax);
      if (!(dMax > 0)) {
        throw new Error("D max must be a positive number");
      }
      const bValues = Float32Array.from(bList);
      const ax = meta.axes[0];
      const ppmAxis = new Float32Array(plane.width);
      for (let i = 0; i < plane.width; i++) {
        const hz = ax ? ax.origHz + (ax.swHz / plane.width) * (plane.width - 1 - i) : plane.width - 1 - i;
        ppmAxis[i] = ax && ax.obsMhz > 0 ? hz / ax.obsMhz : hz;
      }
      const res = dsp.fitDosyPlane(plane.data, plane.width, plane.height, ppmAxis, bValues, 0.0, dMax, 64, 5.0);
      setDosyResult(res);
      setDosyStatus(`Recovered ${res.peaks.length} diffusion components`);
    } catch (err) {
      setDosyResult(null);
      setDosyStatus(`Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [provider, dosySpec, dosyB, dosyMax]);

  // Fits on opening the tab and whenever an input changes.
  useEffect(() => {
    if (mode !== "dosy") return;
    let active = true;
    void Promise.resolve().then(() => {
      if (active) void loadDosy();
    });
    return () => {
      active = false;
    };
  }, [mode, loadDosy]);

  const theme = useTheme();
  // Render DOSY pseudo-2D heatmap when ready.
  useEffect(() => {
    const canvas = dosyCanvasRef.current;
    if (!canvas || !dosyResult) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const { nx, nd, map2d } = dosyResult;
    canvas.width = nx;
    canvas.height = nd;
    const img = ctx.createImageData(nx, nd);
    let maxV = 1e-9;
    for (const v of map2d) {
      if (v > maxV) maxV = v;
    }
    for (let y = 0; y < nd; y++) {
      for (let x = 0; x < nx; x++) {
        const v = Math.max(0, (map2d[(nd - 1 - y) * nx + x] ?? 0) / maxV);
        const idx = (y * nx + x) * 4;
        const [r, g, b] =
          theme === "light"
            ? inks(0, Math.pow(v, 0.5))
            : [255 * Math.min(1, v * 2.2), 255 * Math.pow(v, 0.8) * 0.85, 255 * (0.12 + 0.88 * Math.pow(v, 0.4))];
        img.data[idx] = Math.round(r);
        img.data[idx + 1] = Math.round(g);
        img.data[idx + 2] = Math.round(b);
        img.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }, [dosyResult, theme]);

  const sortedCards = useMemo(() => {
    const copy = [...cards];
    if (sortBy === "rate") {
      copy.sort((a, b) => b.rate - a.rate);
    } else if (sortBy === "chi2") {
      copy.sort((a, b) => b.chi2 - a.chi2);
    } else {
      copy.sort((a, b) => a.index - b.index);
    }
    return copy;
  }, [cards, sortBy]);

  const pageCount = Math.max(1, Math.ceil(sortedCards.length / CARDS_PER_PAGE));
  const clampedPage = Math.min(page, pageCount - 1);
  const pageCards = sortedCards.slice(clampedPage * CARDS_PER_PAGE, (clampedPage + 1) * CARDS_PER_PAGE);

  // Keyboard paging for Relaxation Cards.
  useEffect(() => {
    const root = rootRef.current;
    if (mode !== "relaxation" || !root) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.key === "ArrowRight" || e.key === "PageDown") {
        setPage((p) => Math.min(pageCount - 1, p + 1));
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        setPage((p) => Math.max(0, p - 1));
      } else {
        return;
      }
      e.preventDefault();
    };
    root.addEventListener("keydown", onKey);
    return () => root.removeEventListener("keydown", onKey);
  }, [mode, pageCount]);

  // Debug handle for Playwright E2E. Its state is set with the commit itself: a
  // plain effect may run after the new status is already on screen.
  const stateRef = useRef({ mode, cards: sortedCards, page: clampedPage, pageCount, dosyResult, simResult });
  useLayoutEffect(() => {
    stateRef.current = { mode, cards: sortedCards, page: clampedPage, pageCount, dosyResult, simResult };
  }, [mode, sortedCards, clampedPage, pageCount, dosyResult, simResult]);

  useEffect(() => {
    if (!debugHandle) return;
    window.spexSeriesFit = {
      mode: () => stateRef.current.mode,
      setMode: (m) => setMode(m),
      cards: () => stateRef.current.cards,
      page: () => stateRef.current.page,
      pageCount: () => stateRef.current.pageCount,
      dosy: () => stateRef.current.dosyResult,
      sim1d: () => stateRef.current.simResult,
    };
    return () => {
      delete window.spexSeriesFit;
    };
  }, [debugHandle]);

  return (
    <div
      ref={rootRef}
      style={styles.root}
      data-testid="seriesfit-workspace"
      tabIndex={-1}
      onPointerEnter={() => {
        // Keys turn the pages while the pointer is here, unless something else has them.
        const root = rootRef.current;
        if (root && !root.contains(document.activeElement) && !focusIsElsewhere(root)) {
          root.focus({ preventScroll: true });
        }
      }}
    >
      <div style={styles.toolbar}>
        <div style={styles.tabGroup}>
          {(
            [
              ["relaxation", "Relaxation Cards"],
              ["sim1d", "1D Lineshapes"],
              ["dosy", "2D DOSY"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              data-testid={`seriesfit-tab-${id}`}
              style={{ ...styles.tabBtn, ...(mode === id ? styles.tabBtnActive : {}) }}
              onClick={() => setMode(id)}
            >
              {label}
            </button>
          ))}
        </div>

        {mode === "relaxation" && (
          <>
            <PathField
              label="Table"
              value={tablePath}
              onCommit={setTablePath}
              provider={provider}
              testId="seriesfit-table"
              title="A series table (nlin.tab from seriesTab or nlinLS)"
            />
            <PathField
              label="Delays"
              value={delaysText}
              onCommit={setDelaysText}
              testId="seriesfit-delays"
              title="One per plane, in seconds"
            />
            <label style={styles.label}>
              Model:
              <select
                value={model}
                onChange={(e) => setModel(e.target.value as DecayModelKind)}
                style={styles.select}
                data-testid="seriesfit-model"
              >
                <option value="expDecay2p">Exp Decay (2p)</option>
                <option value="expDecay3p">Exp Decay (3p)</option>
                <option value="expRecovery3p">Exp Recovery (3p)</option>
                <option value="biExpDecay4p">Bi-Exp (4p)</option>
              </select>
            </label>
            <label style={styles.label}>
              Sort:
              <select
                value={sortBy}
                onChange={(e) => {
                  setSortBy(e.target.value as SortField);
                  setPage(0);
                }}
                style={styles.select}
                data-testid="seriesfit-sort"
              >
                <option value="index">Index</option>
                <option value="rate">Rate R (desc)</option>
                <option value="chi2">Chi² (desc)</option>
              </select>
            </label>
            <div style={styles.pager}>
              <button
                type="button"
                data-testid="seriesfit-prev-page"
                disabled={clampedPage <= 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
              >
                ◀ Prev
              </button>
              <span data-testid="seriesfit-page-label">
                Page {clampedPage + 1} / {pageCount}
              </span>
              <button
                type="button"
                data-testid="seriesfit-next-page"
                disabled={clampedPage >= pageCount - 1}
                onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
              >
                Next ▶
              </button>
            </div>
          </>
        )}
        {mode === "relaxation" && (
          <button type="button" data-testid="seriesfit-toggle-run" aria-expanded={showRun} onClick={() => setShowRun((v) => !v)}>
            Fit with NMRPipe {showRun ? "▴" : "▾"}
          </button>
        )}
        {mode === "dosy" && (
          <>
            <PathField label="Spectrum" value={dosySpec} onCommit={setDosySpec} provider={provider} testId="seriesfit-dosy-spec" />
            <PathField label="Gradients" value={dosyB} onCommit={setDosyB} provider={provider} testId="seriesfit-dosy-b" title="A text file with one b value per row of the spectrum" />
            <PathField label="D max" value={dosyMax} onCommit={setDosyMax} width={50} testId="seriesfit-dosy-dmax" />
          </>
        )}
        <span style={styles.status} data-testid="seriesfit-status">
          {mode === "dosy" ? dosyStatus : status}
        </span>
        <QuantNote quant={quant} />
      </div>

      {mode === "relaxation" && showRun && (
        <div style={styles.toolbar} data-testid="seriesfit-run">
          <PathField label="Planes" value={planes} onCommit={setPlanes} provider={provider} placeholder="ft/test%03d.ft2" testId="seriesfit-planes" title="2D planes in delay order: a %03d template, or file names separated by spaces" />
          <PathField label="Peaks" value={peakTable} onCommit={setPeakTable} provider={provider} placeholder="peaks.tab" testId="seriesfit-peaks" />
          <label style={styles.label}>
            Intensities:
            <select value={method} onChange={(e) => setMethod(e.target.value as SeriesMethod)} style={styles.select} data-testid="seriesfit-method">
              <option value="heights">Peak heights (seriesTab)</option>
              <option value="lineshapes">Lineshape fit (nlinLS)</option>
            </select>
          </label>
          <PathField label="Output folder" value={outDir} onCommit={setOutDir} provider={provider} directory placeholder="spex_fit" testId="seriesfit-outdir" title="Created if missing; by default spex_fit beside the peak table" />
          <button type="button" {...unless(limits.jobs, quant.busy)} data-testid="seriesfit-run-series" onClick={() => runFit(true)}>
            Measure and fit
          </button>
          <button type="button" {...unless(limits.jobs, quant.busy, "modelXY on the table shown")} data-testid="seriesfit-run-decay" onClick={() => runFit(false)}>
            Fit this table
          </button>
        </div>
      )}

      {mode === "relaxation" && (
        <div style={styles.cardGrid} data-testid="seriesfit-card-grid">
          {pageCards.map((card) => (
            <div key={card.index} style={styles.card} data-testid={`seriesfit-card-${card.index}`}>
              <div style={styles.cardHeader}>
                <strong>
                  #{card.index} {card.assignment}
                </strong>
                <span style={styles.badge}>{card.source}</span>
              </div>
              <div style={styles.cardMeta}>
                <span>
                  R = {card.rate.toFixed(3)} ± {card.rateErr.toFixed(3)} s⁻¹
                </span>
                <span>R² = {card.rSquared.toFixed(4)}</span>
              </div>
              <CardMiniPlot card={card} />
            </div>
          ))}
        </div>
      )}

      {mode === "sim1d" && (
        <div style={styles.splitPane} data-testid="seriesfit-sim1d-view">
          <div style={styles.sidePanel}>
            <h3 style={styles.panelTitle}>1D Lineshape Components</h3>
            {simPeaks.map((p, idx) => (
              <div key={p.label} style={styles.peakRow}>
                <strong>{p.label}</strong> ({p.kind})
                <label style={styles.smallLabel}>
                  Center:
                  <input
                    type="number"
                    step="0.05"
                    value={p.center}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setSimPeaks((prev) => prev.map((item, i) => (i === idx ? { ...item, center: val } : item)));
                    }}
                    style={styles.numInput}
                  />
                </label>
                <label style={styles.smallLabel}>
                  FWHM:
                  <input
                    type="number"
                    step="0.02"
                    value={p.fwhm}
                    onChange={(e) => {
                      const val = Math.max(0.01, Number(e.target.value));
                      setSimPeaks((prev) => prev.map((item, i) => (i === idx ? { ...item, fwhm: val } : item)));
                    }}
                    style={styles.numInput}
                  />
                </label>
              </div>
            ))}
          </div>
          <div style={styles.plotArea}>
            {simResult && (
              <svg width="100%" height="320" viewBox="0 0 640 320" style={{ background: color.inset, borderRadius: 6 }}>
                {(() => {
                  const maxY = Math.max(1e-3, ...simResult.total.map((v) => Math.abs(v)));
                  const toPath = (arr: number[]) =>
                    arr
                      .map((v, i) => {
                        const x = 30 + (i / Math.max(1, arr.length - 1)) * 590;
                        const y = 280 - (v / maxY) * 240;
                        return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
                      })
                      .join(" ");
                  const compColors = [color.series1, color.series2, color.series3, color.series4];
                  return (
                    <>
                      {simResult.components.map((c, idx) => (
                        <path
                          key={idx}
                          d={toPath(c)}
                          fill="none"
                          stroke={compColors[idx % compColors.length]}
                          strokeWidth={1.2}
                          strokeDasharray="4,3"
                        />
                      ))}
                      <path d={toPath(simResult.total)} fill="none" stroke={color.fitCurve} strokeWidth={2.2} />
                    </>
                  );
                })()}
              </svg>
            )}
          </div>
        </div>
      )}

      {mode === "dosy" && (
        <div style={styles.splitPane} data-testid="seriesfit-dosy-view">
          <div style={styles.sidePanel}>
            <h3 style={styles.panelTitle}>DOSY Diffusion Peaks</h3>
            <button type="button" onClick={() => void loadDosy()}>
              Re-fit DOSY
            </button>
            <table style={styles.table}>
              <thead>
                <tr>
                  <th>ppm</th>
                  <th>D</th>
                  <th>±σ</th>
                  <th>R²</th>
                </tr>
              </thead>
              <tbody>
                {(dosyResult?.peaks ?? []).map((pk) => (
                  <tr key={pk.col}>
                    <td>{pk.ppm.toFixed(2)}</td>
                    <td>{pk.diffCoeff.toFixed(3)}</td>
                    <td>{pk.diffErr.toFixed(3)}</td>
                    <td>{pk.rSquared.toFixed(4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div style={styles.plotArea}>
            <canvas
              ref={dosyCanvasRef}
              data-testid="seriesfit-dosy-canvas"
              style={{ width: "100%", height: 320, imageRendering: "pixelated", borderRadius: 6, border: `1px solid ${color.border}`, background: color.inset }}
            />
          </div>
        </div>
      )}
    </div>
  );
}

const styles = {
  root: {
    outline: "none",
    display: "flex",
    flexDirection: "column",
    height: "100%",
    minHeight: 0,
    background: color.bg,
    color: color.text,
    fontFamily: font.ui,
  },
  toolbar: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: space.md,
    padding: `${space.sm}px ${space.md}px`,
    background: color.surface,
    borderBottom: `1px solid ${color.border}`,
  },
  tabGroup: { display: "flex", gap: 4 },
  tabBtn: {
    background: "transparent",
    color: color.textMuted,
    border: `1px solid ${color.border}`,
    borderRadius: radius.sm,
    padding: "3px 8px",
    fontSize: font.size.sm,
    cursor: "pointer",
  },
  tabBtnActive: {
    background: color.chrome,
    color: color.text,
    border: `1px solid ${color.chosen}`,
  },
  label: { display: "flex", alignItems: "center", gap: 4, fontSize: font.size.sm },
  smallLabel: { display: "flex", alignItems: "center", gap: 4, fontSize: 11 },
  input: {
    width: 150,
    background: color.bg,
    color: color.text,
    border: `1px solid ${color.border}`,
    borderRadius: radius.sm,
    padding: "2px 6px",
    fontSize: font.size.sm,
  },
  numInput: {
    width: 64,
    background: color.bg,
    color: color.text,
    border: `1px solid ${color.border}`,
    borderRadius: radius.sm,
    padding: "2px 4px",
    fontSize: 11,
  },
  select: {
    background: color.bg,
    color: color.text,
    border: `1px solid ${color.border}`,
    borderRadius: radius.sm,
    padding: "2px 6px",
    fontSize: font.size.sm,
  },
  pager: { display: "flex", alignItems: "center", gap: 6, fontSize: font.size.sm },
  status: { marginLeft: "auto", fontSize: font.size.sm, color: color.textMuted },
  cardGrid: {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
    display: "grid",
    gridTemplateColumns: "repeat(3, minmax(260px, 1fr))",
    gap: space.md,
    padding: space.md,
    alignContent: "start",
  },
  card: {
    background: color.surface,
    border: `1px solid ${color.border}`,
    borderRadius: radius.md,
    padding: space.sm,
    display: "flex",
    flexDirection: "column",
    gap: 6,
  },
  cardHeader: { display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: font.size.md },
  cardMeta: { display: "flex", justifyContent: "space-between", fontSize: font.size.sm, color: color.textMuted },
  badge: {
    fontSize: 10,
    padding: "1px 5px",
    borderRadius: 4,
    background: color.badgeBg,
    color: color.onBadge,
  },
  splitPane: { flex: 1, minHeight: 0, display: "flex", gap: space.md, padding: space.md },
  sidePanel: {
    width: 280,
    flexShrink: 0,
    background: color.surface,
    border: `1px solid ${color.border}`,
    borderRadius: radius.md,
    padding: space.md,
    display: "flex",
    flexDirection: "column",
    gap: space.sm,
    overflowY: "auto",
  },
  panelTitle: { margin: 0, fontSize: font.size.md },
  peakRow: {
    border: `1px solid ${color.border}`,
    borderRadius: radius.sm,
    padding: space.sm,
    display: "flex",
    flexDirection: "column",
    gap: 4,
    fontSize: font.size.sm,
  },
  plotArea: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column" },
  table: { width: "100%", borderCollapse: "collapse", fontSize: font.size.sm },
} satisfies Record<string, CSSProperties>;
