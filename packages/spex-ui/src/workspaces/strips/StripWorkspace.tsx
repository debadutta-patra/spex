// StripWorkspace: 3D/4D strip-plot browser (`scroll.tcl` / `stripPlot.tcl` replacement, P2-03).
//
// Renders a horizontally virtualized WebGL2 strip grid inside one ContextManager
// keeping resident textures bounded to `visible + 4`, with sorting, filtering,
// `-pair` backbone-walk interleaving, imperative match line, and click-to-jump
// back to NmrDrawWorkspace.

import {
  CANVAS_THEMES,
  ContextManager,
  type ContourLevels,
  defaultContourLevels,
  STRIP_MARGINS,
  StripGridPane,
} from "@spex/canvas";
import type { GdbTable, SpectrumDataProvider, SpectrumMetadata } from "@spex/protocol";
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { CommandRow } from "../../shell/CommandRow";
import { CanvasToggle } from "../../shell/CanvasToggle";
import { ContourToolbar, ToolbarGroup } from "../../shell/ContourToolbar";
import { FileChooserButton } from "../../shell/FileChooser";
import { color, font, PALETTE, radius, space } from "../../shell/tokens";
import { BOTH_SIGNS, type ContourSigns, ContourSlot, drawnLevels } from "../../state/contour";
import { baseName, dirname } from "../../state/paths";
import { useCanvasTheme, useContourStyle } from "../../state/react";
import { estimateNoiseLevels } from "../nmrdraw/mouse-modes";
import { madNoise } from "../nmrdraw/plane-controller";
import {
  availablePermutations,
  type AxisPermutation,
  buildStripSlots,
  extractStripRows,
  filterAndSortStrips,
  parseStripArgs,
  permutationAxes,
  type StripSlotEntry,
} from "./model";

export interface StripJumpTarget {
  path: string;
  z?: number;
  xPpm?: number;
  yPpm?: number;
}

export interface StripWorkspaceProps {
  provider: SpectrumDataProvider;
  initialSpectrumPath?: string | undefined;
  initialTabPath?: string | undefined;
  initialStripArgs?: string | undefined;
  onJumpToPeak?: (target: StripJumpTarget) => void;
  debugHandle?: boolean;
}

export interface StripsDebugHandle {
  load(spectrumPath: string, tabPath: string): Promise<void>;
  setPair(enabled: boolean, pairPath?: string): Promise<void>;
  scrollTo(px: number): Promise<void>;
  scrollToEnd(): Promise<void>;
  residentTextures(): number;
  visibleCount(): number;
  stripCount(): number;
  slotLabels(): string[];
}

declare global {
  interface Window {
    spexStrips?: StripsDebugHandle;
  }
}

/** One of this repository's fixtures, for development and tests. */
const SAMPLE_CUBE = "cube3d/test%03d.ft3";

function shortTag(path: string): string {
  return baseName(path).replace(/\.[^.]+$/, "").slice(0, 8);
}

export function StripWorkspace({
  provider,
  initialSpectrumPath,
  initialTabPath,
  initialStripArgs,
  onJumpToPeak,
  debugHandle = false,
}: StripWorkspaceProps) {
  const parsedArgs = useMemo(() => parseStripArgs(initialStripArgs ?? ""), [initialStripArgs]);
  const startPath = initialSpectrumPath ?? (debugHandle ? SAMPLE_CUBE : "");
  const [spectrumPath, setSpectrumPath] = useState(startPath);
  const [tabPath, setTabPath] = useState(initialTabPath ?? "peaks.tab");
  const [pairMode, setPairMode] = useState(!!parsedArgs.pair);
  const [pairPath, setPairPath] = useState(startPath);
  const [perm, setPerm] = useState<AxisPermutation>("XZ");
  const [widthPpm, setWidthPpm] = useState(String(parsedArgs.widthPpm ?? 0.6));

  const [sortColumn, setSortColumn] = useState("INDEX");
  const [sortAsc, setSortAsc] = useState(true);
  const [assFilter, setAssFilter] = useState("");
  const [rangeColumn, setRangeColumn] = useState("");
  const [rangeMin, setRangeMin] = useState("");
  const [rangeMax, setRangeMax] = useState("");

  const [primaryMeta, setPrimaryMeta] = useState<SpectrumMetadata | null>(null);
  const [pairMeta, setPairMeta] = useState<SpectrumMetadata | null>(null);
  const [table, setTable] = useState<GdbTable | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scrollLeft, setScrollLeft] = useState(0);

  const stageRef = useRef<HTMLDivElement>(null);
  const glRef = useRef<HTMLCanvasElement>(null);
  const hudRef = useRef<HTMLCanvasElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const managerRef = useRef<ContextManager | null>(null);
  const gridRef = useRef<StripGridPane | null>(null);
  const inflightRef = useRef<Set<string>>(new Set());

  // The contours of all strips. The first strip of a spectrum sets the levels;
  // from then on they are the user's, whatever strips scrolling brings in.
  const [levels, setLevels] = useState<ContourLevels | null>(null);
  const [signs, setSigns] = useState<ContourSigns>(BOTH_SIGNS);
  const contourRef = useRef({ levels, signs });
  /** The noise of each strip of the spectrum that has been shown. */
  const noiseRef = useRef<Map<string, number>>(new Map());
  const applyContours = useCallback(() => {
    const { levels, signs } = contourRef.current;
    if (levels) {
      gridRef.current?.setDefaultLevels(drawnLevels(levels, signs));
    }
  }, []);
  const [contours] = useState(() => new ContourSlot());
  useEffect(() => {
    contourRef.current = { levels, signs };
    contours.show(
      { levels, signs },
      { preview: (next) => gridRef.current?.setDefaultLevels(drawnLevels(next, signs)), setLevels, setSigns },
    );
    applyContours();
  }, [levels, signs, contours, applyContours]);
  const estimateNoise = () => {
    const noises = [...noiseRef.current.values()].sort((a, b) => a - b);
    const next = levels && estimateNoiseLevels(levels, noises[Math.floor(noises.length / 2)] ?? 0);
    if (next) {
      setLevels(next);
    }
  };

  const rows = useMemo(() => extractStripRows(table), [table]);
  const filteredRows = useMemo(
    () =>
      filterAndSortStrips(rows, {
        sortColumn,
        sortAsc,
        assFilter,
        rangeColumn,
        rangeMin: rangeMin.trim() ? Number(rangeMin) : null,
        rangeMax: rangeMax.trim() ? Number(rangeMax) : null,
      }),
    [rows, sortColumn, sortAsc, assFilter, rangeColumn, rangeMin, rangeMax],
  );

  const widthNum = Math.max(0.05, Number(widthPpm) || 0.6);
  const slots: StripSlotEntry[] = useMemo(
    () =>
      buildStripSlots(filteredRows, {
        pairMode: pairMode && !!pairMeta,
        primaryTag: shortTag(primaryMeta?.path ?? spectrumPath),
        pairTag: shortTag(pairMeta?.path ?? pairPath),
        perm,
        widthPpm: widthNum,
      }),
    [filteredRows, pairMode, pairMeta, primaryMeta?.path, spectrumPath, pairPath, perm, widthNum],
  );

  const slotsRef = useRef<StripSlotEntry[]>(slots);
  useEffect(() => {
    slotsRef.current = slots;
  }, [slots]);

  const primaryMetaRef = useRef<SpectrumMetadata | null>(primaryMeta);
  const pairMetaRef = useRef<SpectrumMetadata | null>(pairMeta);
  const tabPathRef = useRef(tabPath);
  const permRef = useRef(perm);
  const widthRef = useRef(widthNum);
  const onJumpRef = useRef(onJumpToPeak);
  useEffect(() => {
    primaryMetaRef.current = primaryMeta;
    pairMetaRef.current = pairMeta;
    tabPathRef.current = tabPath;
    permRef.current = perm;
    widthRef.current = widthNum;
    onJumpRef.current = onJumpToPeak;
  }, [primaryMeta, pairMeta, tabPath, perm, widthNum, onJumpToPeak]);

  const drawHudNow = useCallback(() => {
    const hudCanvas = hudRef.current;
    const grid = gridRef.current;
    if (!hudCanvas || !grid) {
      return;
    }
    const dpr = globalThis.devicePixelRatio || 1;
    const w = Math.max(1, hudCanvas.clientWidth);
    const h = Math.max(1, hudCanvas.clientHeight);
    if (hudCanvas.width !== Math.round(w * dpr) || hudCanvas.height !== Math.round(h * dpr)) {
      hudCanvas.width = Math.round(w * dpr);
      hudCanvas.height = Math.round(h * dpr);
    }
    const ctx = hudCanvas.getContext("2d");
    if (ctx) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      grid.drawHud(ctx, w, h);
    }
  }, []);

  const syncResidentAttr = useCallback(() => {
    const glCanvas = glRef.current;
    const grid = gridRef.current;
    if (glCanvas && grid) {
      glCanvas.dataset.residentTextures = String(grid.residentTextureCount);
      glCanvas.dataset.strips = String(grid.stripCount);
      glCanvas.dataset.state = grid.stripCount > 0 ? "ready" : "idle";
    }
  }, []);

  /** Fetches missing strip textures inside the active virtual window (`visible + 4`). */
  const fillVisibleWindow = useCallback(async () => {
    const grid = gridRef.current;
    const manager = managerRef.current;
    const pMeta = primaryMetaRef.current;
    if (!grid || !manager || !pMeta) {
      return;
    }
    const win = grid.evictOutsideWindow();
    syncResidentAttr();
    if (win.lastVisible < win.firstVisible) {
      return;
    }
    const curSlots = slotsRef.current;
    const primaryMissing: StripSlotEntry[] = [];
    const pairMissing: StripSlotEntry[] = [];
    for (let i = win.keepStart; i <= win.keepEnd; i++) {
      const entry = curSlots[i];
      if (!entry || grid.hasTexture(entry.meta.key) || inflightRef.current.has(entry.meta.key)) {
        continue;
      }
      if (entry.source === "primary") {
        primaryMissing.push(entry);
      } else if (pairMetaRef.current) {
        pairMissing.push(entry);
      }
    }

    const [xAxis, yAxis] = permutationAxes(permRef.current);
    const fetchGroup = async (meta: SpectrumMetadata, entries: StripSlotEntry[]) => {
      if (entries.length === 0) {
        return;
      }
      for (const e of entries) {
        inflightRef.current.add(e.meta.key);
      }
      try {
        const frames = await provider.stripsFromTable(meta.id, {
          tabPath: tabPathRef.current,
          xAxis,
          yAxis,
          widthPpm: widthRef.current,
          rowIndices: entries.map((e) => e.row.rowIndex),
        });
        frames.forEach((frame, idx) => {
          const entry = entries[idx];
          if (!entry) {
            return;
          }
          if (entry.source === "primary" && frame.data.length > 0 && primaryMetaRef.current?.id === meta.id) {
            noiseRef.current.set(entry.meta.key, frame.noiseMad || madNoise(frame.data));
            if (!contourRef.current.levels) {
              const first = defaultContourLevels(frame);
              contourRef.current = { ...contourRef.current, levels: first };
              applyContours();
              setLevels(first);
            }
          }
          grid.setStripData(entry.meta.key, frame);
        });
      } finally {
        for (const e of entries) {
          inflightRef.current.delete(e.meta.key);
        }
      }
    };

    await Promise.all([
      fetchGroup(pMeta, primaryMissing),
      pairMetaRef.current ? fetchGroup(pairMetaRef.current, pairMissing) : Promise.resolve(),
    ]);
    grid.evictOutsideWindow();
    manager.render();
    drawHudNow();
    syncResidentAttr();
  }, [provider, drawHudNow, syncResidentAttr, applyContours]);

  const loadData = useCallback(
    async (specPath: string, tPath: string, enablePair = pairMode, pPath = pairPath) => {
      setBusy(true);
      setError(null);
      try {
        const [meta, gdb] = await Promise.all([provider.openSpectrum(specPath), provider.readGdbTable(tPath)]);
        if (meta.id !== primaryMetaRef.current?.id) {
          contourRef.current = { ...contourRef.current, levels: null };
          noiseRef.current.clear();
          setLevels(null);
        }
        setPrimaryMeta(meta);
        setTable(gdb);
        setSpectrumPath(specPath);
        setTabPath(tPath);
        const perms = availablePermutations(meta.dims);
        setPerm((cur) => (perms.includes(cur) ? cur : perms[0]!));
        if (enablePair && pPath.trim()) {
          const pm = await provider.openSpectrum(pPath.trim());
          setPairMeta(pm);
        } else {
          setPairMeta(null);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [provider, pairMode, pairPath],
  );

  const theme = useCanvasTheme();
  const themeRef = useRef(theme);
  useEffect(() => {
    themeRef.current = theme;
    managerRef.current?.setTheme(CANVAS_THEMES[theme]);
    drawHudNow();
  }, [theme, drawHudNow]);

  // The colours of 2D Colors, as in the Spectrum view.
  const contourStyle = useContourStyle();
  const contourStyleRef = useRef(contourStyle);
  useEffect(() => {
    contourStyleRef.current = contourStyle;
    gridRef.current?.setContourStyle(contourStyle);
  }, [contourStyle]);

  // Mount WebGL2 ContextManager + StripGridPane once.
  useEffect(() => {
    const stage = stageRef.current;
    const glCanvas = glRef.current;
    const hudCanvas = hudRef.current;
    if (!stage || !glCanvas || !hudCanvas) {
      return;
    }
    const manager = new ContextManager(glCanvas);
    manager.setTheme(CANVAS_THEMES[themeRef.current]);
    const grid = new StripGridPane(manager, { id: "strips-main", stripWidthPx: 92, gapPx: 4 });
    grid.setContourStyle(contourStyleRef.current);
    manager.addPane(grid);
    managerRef.current = manager;
    gridRef.current = grid;
    applyContours();

    const resize = () => {
      const w = Math.max(1, stage.clientWidth);
      const h = Math.max(1, stage.clientHeight);
      glCanvas.style.width = `${w}px`;
      glCanvas.style.height = `${h}px`;
      hudCanvas.style.width = `${w}px`;
      hudCanvas.style.height = `${h}px`;
      manager.resize();
      grid.setRect({
        x: STRIP_MARGINS.left,
        y: STRIP_MARGINS.top,
        width: Math.max(1, w - STRIP_MARGINS.left - STRIP_MARGINS.right),
        height: Math.max(1, h - STRIP_MARGINS.top - STRIP_MARGINS.bottom),
      });
      manager.render();
      drawHudNow();
      void fillVisibleWindow();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(stage);
    resize();

    // Hot-path horizontal match line & click-to-jump (zero React commits on pointermove).
    const onMove = (e: PointerEvent) => {
      const rect = stage.getBoundingClientRect();
      const py = e.clientY - rect.top - grid.rect.y;
      grid.setMatchLineY(py >= 0 && py <= grid.rect.height ? py : null);
      drawHudNow();
    };
    const onLeave = () => {
      grid.setMatchLineY(null);
      drawHudNow();
    };
    const onClick = (e: MouseEvent) => {
      const rect = stage.getBoundingClientRect();
      const px = e.clientX - rect.left - grid.rect.x;
      const py = e.clientY - rect.top - grid.rect.y;
      if (py < 0 || py > grid.rect.height) {
        return;
      }
      const idx = grid.hitStripIndex(px);
      const entry = idx >= 0 ? slotsRef.current[idx] : undefined;
      const meta = entry?.source === "pair" ? pairMetaRef.current : primaryMetaRef.current;
      if (entry && meta && onJumpRef.current) {
        const jump: StripJumpTarget = { path: meta.path };
        if (entry.row.zAxis !== null) {
          jump.z = Math.max(0, Math.round(entry.row.zAxis - 1));
        }
        if (entry.row.xPpm !== null) {
          jump.xPpm = entry.row.xPpm;
        }
        if (entry.row.yPpm !== null) {
          jump.yPpm = entry.row.yPpm;
        }
        onJumpRef.current(jump);
      }
    };
    const onWheel = (e: WheelEvent) => {
      if (e.shiftKey) {
        return;
      }
      e.preventDefault();
      const rect = stage.getBoundingClientRect();
      const py = e.clientY - rect.top - grid.rect.y;
      grid.zoomYAt(py, Math.exp(e.deltaY * 0.0015));
      manager.render();
      drawHudNow();
    };

    stage.addEventListener("pointermove", onMove);
    stage.addEventListener("pointerleave", onLeave);
    stage.addEventListener("click", onClick);
    stage.addEventListener("wheel", onWheel, { passive: false });

    if (debugHandle) {
      window.spexStrips = {
        load: (sp, tp) => loadData(sp, tp),
        setPair: async (enabled, pp) => {
          setPairMode(enabled);
          const nextPath = pp ?? pairPath;
          if (pp) {
            setPairPath(pp);
          }
          if (enabled && primaryMetaRef.current) {
            const pm = await provider.openSpectrum(nextPath);
            setPairMeta(pm);
          } else {
            setPairMeta(null);
          }
        },
        scrollTo: async (px) => {
          if (scrollRef.current) {
            scrollRef.current.scrollLeft = px;
          }
          setScrollLeft(px);
          grid.setScrollLeft(px);
          await fillVisibleWindow();
        },
        scrollToEnd: async () => {
          const end = Math.max(0, grid.totalContentWidth - grid.rect.width);
          if (scrollRef.current) {
            scrollRef.current.scrollLeft = end;
          }
          setScrollLeft(end);
          grid.setScrollLeft(end);
          await fillVisibleWindow();
        },
        residentTextures: () => grid.residentTextureCount,
        visibleCount: () => grid.visibleWindow().visibleCount,
        stripCount: () => grid.stripCount,
        slotLabels: () => slotsRef.current.map((s) => `${s.source}:${s.meta.label}`),
      };
    }

    return () => {
      ro.disconnect();
      stage.removeEventListener("pointermove", onMove);
      stage.removeEventListener("pointerleave", onLeave);
      stage.removeEventListener("click", onClick);
      stage.removeEventListener("wheel", onWheel);
      grid.dispose();
      manager.dispose();
      managerRef.current = null;
      gridRef.current = null;
      if (debugHandle) {
        delete window.spexStrips;
      }
    };
  }, [drawHudNow, fillVisibleWindow, debugHandle, loadData, pairPath, provider, applyContours]);

  // Synchronize slots, Y axis calibration, and scroll offset into StripGridPane.
  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) {
      return;
    }
    const [, yAxis] = permutationAxes(perm);
    const yCal = primaryMeta?.axes[yAxis];
    if (yCal) {
      grid.setYAxis(yCal, true);
    }
    grid.setSlots(slots.map((s) => s.meta));
    grid.setScrollLeft(scrollLeft);
    drawHudNow();
    void fillVisibleWindow();
  }, [slots, primaryMeta, perm, scrollLeft, drawHudNow, fillVisibleWindow]);

  const perms = availablePermutations(primaryMeta?.dims ?? 3);
  const columns = table?.vars ?? ["INDEX", "X_PPM", "Y_PPM", "ASS"];
  const totalWidth = Math.max(1, slots.length * 96);

  return (
    <div style={styles.root} data-testid="spex-strip-workspace">
      <div style={styles.toolbar}>
        <div style={styles.row}>
          <label style={styles.field}>
            <span>Spectrum</span>
            <input
              aria-label="Strip spectrum path"
              style={styles.pathInput}
              value={spectrumPath}
              onChange={(e) => setSpectrumPath(e.target.value)}
            />
            <FileChooserButton provider={provider} label="Choose strip spectrum" dir={dirname(spectrumPath)} current={baseName(spectrumPath)} onChoose={setSpectrumPath} />
          </label>
          <label style={styles.field}>
            <span>Root .tab</span>
            <input
              aria-label="Strip root table"
              style={styles.pathInput}
              value={tabPath}
              onChange={(e) => setTabPath(e.target.value)}
            />
            <FileChooserButton provider={provider} label="Choose root table" dir={dirname(tabPath)} current={baseName(tabPath)} onChoose={setTabPath} />
          </label>
          <button
            type="button"
            style={styles.btnPrimary}
            disabled={busy || !spectrumPath.trim() || !tabPath.trim()}
            onClick={() => void loadData(spectrumPath.trim(), tabPath.trim())}
          >
            {busy ? "Loading…" : "Load Strips"}
          </button>
          <label style={styles.check}>
            <input
              type="checkbox"
              aria-label="Pair mode"
              checked={pairMode}
              onChange={(e) => {
                const on = e.target.checked;
                setPairMode(on);
                if (on && primaryMeta) {
                  void provider
                    .openSpectrum(pairPath.trim())
                    .then(setPairMeta)
                    .catch((err) => setError(err instanceof Error ? err.message : String(err)));
                } else {
                  setPairMeta(null);
                }
              }}
            />
            <span>-pair</span>
          </label>
          {pairMode && (
            <label style={styles.field}>
              <span>Partner</span>
              <input
                aria-label="Pair spectrum path"
                style={styles.pathInput}
                value={pairPath}
                onChange={(e) => setPairPath(e.target.value)}
              />
              <FileChooserButton provider={provider} label="Choose pair spectrum" dir={dirname(pairPath)} current={baseName(pairPath)} onChoose={setPairPath} />
            </label>
          )}
        </div>

        <div style={styles.row}>
          <label style={styles.field}>
            <span>Sort</span>
            <select aria-label="Sort column" style={styles.select} value={sortColumn} onChange={(e) => setSortColumn(e.target.value)}>
              {columns.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <button type="button" style={styles.btn} onClick={() => setSortAsc((a) => !a)}>
              {sortAsc ? "Asc" : "Desc"}
            </button>
          </label>
          <label style={styles.field}>
            <span>ASS filter</span>
            <input
              aria-label="Filter ASS"
              placeholder="e.g. G12"
              style={styles.filterInput}
              value={assFilter}
              onChange={(e) => setAssFilter(e.target.value)}
            />
          </label>
          <label style={styles.field}>
            <span>Range</span>
            <select aria-label="Range column" style={styles.select} value={rangeColumn} onChange={(e) => setRangeColumn(e.target.value)}>
              <option value="">None</option>
              {columns.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <input aria-label="Range min" placeholder="min" style={styles.numInput} value={rangeMin} onChange={(e) => setRangeMin(e.target.value)} />
            <input aria-label="Range max" placeholder="max" style={styles.numInput} value={rangeMax} onChange={(e) => setRangeMax(e.target.value)} />
          </label>
          <span style={styles.metaText}>{slots.length} strips</span>
        </div>

        {error && (
          <div style={styles.err} role="alert">
            {error}
          </div>
        )}
      </div>

      <CommandRow>
        <ToolbarGroup label="Strip axes and width" first>
          <label style={styles.field}>
            Axes
            <select aria-label="Strip axes" value={perm} onChange={(e) => setPerm(e.target.value as AxisPermutation)}>
              {perms.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </label>
          <label style={styles.field}>
            Width (ppm)
            <input aria-label="Strip width ppm" style={styles.widthInput} value={widthPpm} onChange={(e) => setWidthPpm(e.target.value)} />
          </label>
        </ToolbarGroup>
        <ContourToolbar source={contours} onEstimateNoise={estimateNoise} why={levels ? null : "Load strips first"} />
        <ToolbarGroup label="View">
          <button
            type="button"
            title="Show the whole Y axis"
            onClick={() => {
              gridRef.current?.resetYView();
              managerRef.current?.render();
              drawHudNow();
            }}
          >
            Full
          </button>
          <CanvasToggle />
        </ToolbarGroup>
      </CommandRow>

      <div ref={stageRef} data-canvas={theme} style={{ ...styles.stage, background: PALETTE[theme].bg }} data-testid="spex-strip-stage">
        <canvas ref={glRef} data-testid="spex-strip-canvas" data-state="idle" data-resident-textures="0" style={styles.canvas} />
        <canvas ref={hudRef} data-testid="spex-strip-hud" style={styles.canvas} />
      </div>

      {/* Horizontal virtual scrollbar */}
      <div
        ref={scrollRef}
        style={styles.scroller}
        data-testid="spex-strip-scroller"
        onScroll={(e) => {
          const left = e.currentTarget.scrollLeft;
          setScrollLeft(left);
        }}
      >
        <div style={{ width: totalWidth + STRIP_MARGINS.left + STRIP_MARGINS.right, height: 1 }} />
      </div>
    </div>
  );
}

const styles = {
  root: { display: "flex", flexDirection: "column", flex: 1, minHeight: 0, background: color.bg, color: color.text, fontFamily: font.ui, fontSize: font.size.md },
  toolbar: { padding: `${space.sm}px ${space.md}px`, background: color.surface, borderBottom: `1px solid ${color.border}`, display: "flex", flexDirection: "column", gap: space.xs },
  row: { display: "flex", alignItems: "center", gap: space.sm, flexWrap: "wrap" },
  field: { display: "flex", alignItems: "center", gap: 4, fontSize: font.size.sm },
  check: { display: "flex", alignItems: "center", gap: 4, cursor: "pointer", fontSize: font.size.sm },
  pathInput: { width: 160, padding: "2px 6px", background: color.bg, color: color.text, border: `1px solid ${color.border}`, borderRadius: radius.sm, fontFamily: font.mono, fontSize: font.size.sm },
  filterInput: { width: 88, padding: "2px 6px", background: color.bg, color: color.text, border: `1px solid ${color.border}`, borderRadius: radius.sm, fontFamily: font.mono, fontSize: font.size.sm },
  numInput: { width: 52, padding: "2px 4px", background: color.bg, color: color.text, border: `1px solid ${color.border}`, borderRadius: radius.sm, fontFamily: font.mono, fontSize: font.size.sm },
  widthInput: { width: 46, fontFamily: font.mono },
  select: { padding: "2px 4px", background: color.bg, color: color.text, border: `1px solid ${color.border}`, borderRadius: radius.sm, fontSize: font.size.sm },
  btn: { padding: "2px 8px", background: color.chrome, color: color.text, border: `1px solid ${color.border}`, borderRadius: radius.sm, cursor: "pointer", fontSize: font.size.sm },
  btnPrimary: { padding: "2px 10px", background: color.accent, color: color.onAccent, border: `1px solid ${color.accent}`, borderRadius: radius.sm, cursor: "pointer", fontWeight: 600, fontSize: font.size.sm },
  metaText: { marginLeft: "auto", color: color.textMuted, fontFamily: font.mono, fontSize: font.size.sm },
  err: { color: color.danger, fontSize: font.size.sm },
  stage: { position: "relative", flex: 1, minHeight: 0, overflow: "hidden", cursor: "crosshair" },
  canvas: { position: "absolute", inset: 0, display: "block" },
  scroller: { height: 18, flexShrink: 0, overflowX: "auto", overflowY: "hidden", background: color.chrome, borderTop: `1px solid ${color.border}` },
} satisfies Record<string, CSSProperties>;
