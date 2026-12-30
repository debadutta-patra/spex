// StripWorkspace: 3D/4D strip-plot browser (`scroll.tcl` / `stripPlot.tcl` replacement, P2-03).
//
// Renders a horizontally virtualized WebGL2 strip grid inside one ContextManager
// keeping resident textures bounded to `visible + 4`, with sorting, filtering,
// both views of each peak side by side (HN and 15N), the experiment's other
// processed versions beside them (FT, LP, SMILE, ...), imperative match line, and click-to-jump back to NmrDrawWorkspace.
// Without a table it finds or makes nmrDraw's `hn.proj.tab` (root-table.ts).

import {
  CANVAS_THEMES,
  ContextManager,
  type ContourLevels,
  defaultContourLevels,
  STRIP_MARGINS,
  StripGridPane,
} from "@spex/canvas";
import type { GdbTable, SpectrumDataProvider, SpectrumMetadata, StripFrame } from "@spex/protocol";
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { CommandRow } from "../../shell/CommandRow";
import { CanvasToggle } from "../../shell/CanvasToggle";
import { useConfirm } from "../../shell/ConfirmDialog";
import { ContourToolbar, ToolbarGroup } from "../../shell/ContourToolbar";
import { FileChooserButton } from "../../shell/FileChooser";
import { color, font, PALETTE, radius, space } from "../../shell/tokens";
import { BOTH_SIGNS, type ContourSigns, ContourSlot, drawnLevels } from "../../state/contour";
import { baseName, dirname } from "../../state/paths";
import { unless, useLimits } from "../../state/limits";
import { comparedRamps, nameColour } from "../../state/canvas-theme";
import { useCanvasTheme, useContourRamps } from "../../state/react";
import { estimateNoiseLevels } from "../nmrdraw/mouse-modes";
import { madNoise } from "../nmrdraw/plane-controller";
import {
  availableStripAxes,
  axisName,
  buildStripSlots,
  defaultStripAxes,
  defaultStripWidth,
  extractStripRows,
  filterAndSortStrips,
  heightRatio,
  notComparable,
  parseStripArgs,
  permutationAxes,
  rootColumns,
  rowPoint,
  spectrumName,
  type StripAxes,
  stripPermutations,
  type StripSlotEntry,
  type StripSpectrum,
  type StripView,
  verticalAxis,
} from "./model";
import { findRootTable, makeRootTable, ROOT_TABLE, type RootTable, rootTablePath } from "./root-table";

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
  /** Loads the strips of `initialSpectrumPath` at once, as the Strips button does. */
  loadAtStart?: boolean;
  onJumpToPeak?: (target: StripJumpTarget) => void;
  debugHandle?: boolean;
}

export interface StripsDebugHandle {
  load(spectrumPath: string, tabPath: string): Promise<void>;
  compare(path: string): Promise<void>;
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

/** Both views of a peak take little more room than one strip did, and several spectra less for each. */
const STRIP_WIDTH = { single: 92, both: 62, compared: 48 };
/** The spectrum that is loaded, among those compared. */
const MAIN = "main";
const STRIP_GAP = 4;

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

/** The levels strips open with: of all those shown first, as one alone may lie on the water or hold no peak. */
function levelsOf(frames: readonly StripFrame[]): ContourLevels {
  const noiseMad = median(frames.map((f) => f.noiseMad || madNoise(f.data)));
  // Each strip's highest and lowest point are all that the levels need of its data.
  const data = Float32Array.from(frames.flatMap((f) => [f.data.reduce((m, v) => Math.max(m, v), 0), f.data.reduce((m, v) => Math.min(m, v), 0)]));
  return defaultContourLevels({ data, noiseMad });
}

interface LoadedTable {
  table: GdbTable;
  path: string;
  /** Counts the tables loaded, so that no strip of the one before is taken for one of this. */
  generation: number;
}

/** A spectrum beside the one that is loaded. */
interface Compared {
  key: string;
  path: string;
  name: string;
  meta: SpectrumMetadata;
  shown: boolean;
  /** Its levels as a multiple of the loaded one's; null until strips of both are there. */
  levelScale: number | null;
}

export function StripWorkspace({
  provider,
  initialSpectrumPath,
  initialTabPath,
  initialStripArgs,
  loadAtStart = false,
  onJumpToPeak,
  debugHandle = false,
}: StripWorkspaceProps) {
  const parsedArgs = useMemo(() => parseStripArgs(initialStripArgs ?? ""), [initialStripArgs]);
  const startPath = initialSpectrumPath ?? (debugHandle ? SAMPLE_CUBE : "");
  const [spectrumPath, setSpectrumPath] = useState(startPath);
  const [tabPath, setTabPath] = useState(initialTabPath ?? "");
  /** The other spectra of each peak: the versions found, and those the user added. */
  const [compared, setCompared] = useState<Compared[]>([]);
  const comparedCount = useRef(0);
  const [addPath, setAddPath] = useState("");
  /** The user's choice of axes; null for the ones that suit the spectrum. */
  const [chosenAxes, setChosenAxes] = useState<StripAxes | null>(null);
  /** The widths typed, by axis. The others follow the spectrum. */
  const [widths, setWidths] = useState<Record<number, string>>({});

  const [sortColumn, setSortColumn] = useState("INDEX");
  const [sortAsc, setSortAsc] = useState(true);
  const [assFilter, setAssFilter] = useState("");
  const [rangeColumn, setRangeColumn] = useState("");
  const [rangeMin, setRangeMin] = useState("");
  const [rangeMax, setRangeMax] = useState("");

  const [primaryMeta, setPrimaryMeta] = useState<SpectrumMetadata | null>(null);
  const [loaded, setLoaded] = useState<LoadedTable | null>(null);
  const table = loaded?.table ?? null;
  /** Where a table that spex chose came from. */
  const [note, setNote] = useState<string | null>(null);
  /** The table that spex chose, and for which spectrum: another spectrum gets its own. */
  const autoTableRef = useRef<{ spectrum: string; table: string } | null>(null);
  const generationRef = useRef(0);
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

  // The contours of all strips. The first strips of a spectrum set the levels;
  // from then on they are the user's, whatever strips scrolling brings in.
  const [levels, setLevels] = useState<ContourLevels | null>(null);
  const [signs, setSigns] = useState<ContourSigns>(BOTH_SIGNS);
  const contourRef = useRef({ levels, signs });
  /** The noise of each strip of the spectrum that has been shown. */
  const noiseRef = useRef<Map<string, number>>(new Map());
  /** The highest point of the strips that have been shown: by spectrum, then by view and peak. */
  const heightsRef = useRef<Map<string, Map<string, number>>>(new Map());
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
    const next = levels && estimateNoiseLevels(levels, median([...noiseRef.current.values()]));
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

  const dims = primaryMeta?.dims ?? 3;
  const offeredAxes = useMemo(() => availableStripAxes(dims), [dims]);
  const axes = useMemo(() => {
    const own = primaryMeta ? defaultStripAxes(primaryMeta) : "XZ+YZ";
    if (chosenAxes && offeredAxes.includes(chosenAxes)) {
      return chosenAxes;
    }
    const one = parsedArgs.views === "first" ? 0 : parsedArgs.views === "second" ? 1 : null;
    return one === null ? own : (stripPermutations(own)[one] ?? own);
  }, [primaryMeta, chosenAxes, offeredAxes, parsedArgs]);
  const spectrumAxes = useMemo(() => primaryMeta?.axes ?? [], [primaryMeta]);
  const views: StripView[] = useMemo(
    () =>
      stripPermutations(axes).map((perm, i) => {
        const [xAxis, yAxis] = permutationAxes(perm);
        const fromArgs = xAxis === 0 ? parsedArgs.widthPpm : i === 1 ? parsedArgs.secondWidthPpm : undefined;
        const typed = Number(widths[xAxis]);
        return { xAxis, yAxis, widthPpm: typed > 0 ? typed : (fromArgs ?? defaultStripWidth(spectrumAxes[xAxis], spectrumAxes)) };
      }),
    [axes, spectrumAxes, widths, parsedArgs],
  );
  const columns = useMemo(() => rootColumns(table, dims, axes), [table, dims, axes]);
  const theme = useCanvasTheme();
  // The colours of 2D Colors, as in the Spectrum view; each spectrum compared has its own.
  const contourRamps = useContourRamps();
  const versions: (StripSpectrum & { shown: boolean })[] = useMemo(
    () => [
      {
        key: MAIN,
        name: spectrumName(primaryMeta?.path ?? ""),
        axes: spectrumAxes,
        ramps: null,
        color: nameColour(contourRamps),
        levelScale: 1,
        shown: true,
      },
      ...compared.map(({ key, name, meta, shown, levelScale }, i) => {
        const ramps = comparedRamps(i, contourRamps, theme);
        return { key, name, axes: meta.axes, ramps, color: nameColour(ramps), levelScale: levelScale ?? 1, shown };
      }),
    ],
    [compared, primaryMeta, spectrumAxes, contourRamps, theme],
  );
  const slots: StripSlotEntry[] = useMemo(
    () =>
      buildStripSlots(filteredRows, {
        views,
        spectra: versions.filter((v) => v.shown),
        columns,
        generation: loaded?.generation ?? 0,
      }),
    [filteredRows, views, versions, columns, loaded?.generation],
  );

  const slotsRef = useRef<StripSlotEntry[]>(slots);
  useEffect(() => {
    slotsRef.current = slots;
  }, [slots]);

  const primaryMetaRef = useRef<SpectrumMetadata | null>(primaryMeta);
  const comparedRef = useRef(compared);
  const loadedRef = useRef(loaded);
  const columnsRef = useRef(columns);
  const onJumpRef = useRef(onJumpToPeak);
  useEffect(() => {
    primaryMetaRef.current = primaryMeta;
    comparedRef.current = compared;
    loadedRef.current = loaded;
    columnsRef.current = columns;
    onJumpRef.current = onJumpToPeak;
  }, [primaryMeta, compared, loaded, columns, onJumpToPeak]);

  const metaOf = useCallback(
    (key: string) => (key === MAIN ? primaryMetaRef.current : (comparedRef.current.find((c) => c.key === key)?.meta ?? null)),
    [],
  );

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
    /** What to fetch: one request for each spectrum and view. */
    const missing = new Map<string, StripSlotEntry[]>();
    for (let i = win.keepStart; i <= win.keepEnd; i++) {
      const entry = curSlots[i];
      if (!entry || grid.hasTexture(entry.meta.key) || inflightRef.current.has(entry.meta.key)) {
        continue;
      }
      const group = `${entry.spectrum}:${entry.view.xAxis}`;
      missing.set(group, [...(missing.get(group) ?? []), entry]);
    }

    const tab = loadedRef.current;
    const fetchGroup = async (entries: StripSlotEntry[]) => {
      const meta = metaOf(entries[0]!.spectrum);
      if (!meta || !tab) {
        return [];
      }
      for (const e of entries) {
        inflightRef.current.add(e.meta.key);
      }
      try {
        const frames = await provider.stripsFromTable(meta.id, {
          tabPath: tab.path,
          ...entries[0]!.view,
          ...columnsRef.current,
          rowIndices: entries.map((e) => e.row.rowIndex),
        });
        return entries.flatMap((entry, i) => (frames[i] ? [{ entry, frame: frames[i] }] : []));
      } finally {
        for (const e of entries) {
          inflightRef.current.delete(e.meta.key);
        }
      }
    };

    const results = await Promise.allSettled([...missing.values()].map(fetchGroup));
    if (gridRef.current !== grid) {
      return;
    }
    const strips = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
    const failed = results.find((r) => r.status === "rejected");
    if (failed) {
      setError(errorText(failed.reason));
    }
    if (primaryMetaRef.current?.id === pMeta.id) {
      const own = strips.filter((s) => s.entry.spectrum === MAIN && s.frame.data.length > 0);
      for (const { entry, frame } of own) {
        noiseRef.current.set(entry.meta.key, frame.noiseMad || madNoise(frame.data));
      }
      if (!contourRef.current.levels && own.length > 0) {
        const first = levelsOf(own.map((s) => s.frame));
        contourRef.current = { ...contourRef.current, levels: first };
        applyContours();
        setLevels(first);
      }
      for (const { entry, frame } of strips) {
        const heights = heightsRef.current.get(entry.spectrum) ?? new Map<string, number>();
        heightsRef.current.set(entry.spectrum, heights);
        heights.set(`${entry.view.xAxis}:${entry.row.rowIndex}`, frame.data.reduce((m, v) => Math.max(m, Math.abs(v)), 0));
      }
      const main = heightsRef.current.get(MAIN);
      const scales = new Map<string, number>();
      for (const c of comparedRef.current) {
        const scale = c.levelScale === null && main ? heightRatio(main, heightsRef.current.get(c.key) ?? new Map()) : null;
        if (scale !== null) {
          scales.set(c.key, scale);
        }
      }
      if (scales.size > 0) {
        setCompared((all) => all.map((c) => (c.levelScale === null && scales.has(c.key) ? { ...c, levelScale: scales.get(c.key)! } : c)));
      }
    }
    for (const { entry, frame } of strips) {
      grid.setStripData(entry.meta.key, frame);
    }
    grid.evictOutsideWindow();
    manager.render();
    drawHudNow();
    syncResidentAttr();
  }, [provider, metaOf, drawHudNow, syncResidentAttr, applyContours]);

  const limits = useLimits();
  const { ask, dialog } = useConfirm();
  /** Opens spectra to compare with `main`: those that can be, and why the others cannot. */
  const openCompared = useCallback(
    async (main: SpectrumMetadata, wanted: readonly { path: string; name: string; shown: boolean }[]) => {
      const opened = await Promise.allSettled(wanted.map((w) => provider.openSpectrum(w.path)));
      const spectra: Compared[] = [];
      const problems: string[] = [];
      opened.forEach((r, i) => {
        const { path, name, shown } = wanted[i]!;
        const why = r.status === "rejected" ? errorText(r.reason) : notComparable(main, r.value);
        if (why === null && r.status === "fulfilled") {
          spectra.push({ key: `s${++comparedCount.current}`, path, name, meta: r.value, shown, levelScale: null });
        } else {
          problems.push(`${path} is not compared: ${why}`);
        }
      });
      return { spectra, problems };
    },
    [provider],
  );
  const addSpectrum = async (path: string) => {
    const main = primaryMetaRef.current;
    if (!main || !path) {
      return;
    }
    setError(null);
    const { spectra, problems } = await openCompared(main, [{ path, name: spectrumName(path), shown: true }]);
    if (primaryMetaRef.current?.id !== main.id) {
      return;
    }
    setCompared((all) => [...all, ...spectra]);
    if (problems.length > 0) {
      setError(problems.join("; "));
    } else {
      setAddPath("");
    }
  };

  /** Loads the strips. Without a table's name spex takes the spectrum's `hn.proj.tab`, or makes it; `remake` makes it in any case. */
  const loadData = useCallback(
    async (specPath: string, tPath: string, { remake = false } = {}) => {
      setBusy(true);
      setError(null);
      setNote(null);
      try {
        const named = !remake && tPath !== "" && !(autoTableRef.current?.table === tPath && autoTableRef.current.spectrum !== specPath);
        const [meta, namedTable] = await Promise.all([
          provider.openSpectrum(specPath),
          named ? provider.readGdbTable(tPath) : null,
        ]);
        let root: RootTable = { path: tPath, table: namedTable!, found: true };
        if (!namedTable) {
          if (meta.dims < 3) {
            throw new Error(`${baseName(specPath)} is ${meta.dims}D: strips are cut from a 3D or 4D spectrum`);
          }
          const there = remake ? null : await findRootTable(provider, specPath);
          if (!there && limits.edit) {
            throw new Error(`There is no ${ROOT_TABLE} for this spectrum: name a root table. ${limits.edit}`);
          }
          const known = chosenAxes && availableStripAxes(meta.dims).includes(chosenAxes) ? chosenAxes : defaultStripAxes(meta);
          root = there ?? (await makeRootTable(provider, meta, specPath, known));
          autoTableRef.current = { spectrum: specPath, table: root.path };
          const count = `${root.table.rows.length} peaks`;
          setNote(there ? `${count} from ${root.path}, found with the spectrum` : `${count} picked in the projection, written to ${root.path}`);
        }
        if (meta.id !== primaryMetaRef.current?.id) {
          contourRef.current = { ...contourRef.current, levels: null };
          noiseRef.current.clear();
          setLevels(null);
          if (primaryMetaRef.current) {
            setWidths({});
          }
        }
        // The versions there are now, and what the user added or left out for this spectrum.
        const before = meta.id === primaryMetaRef.current?.id ? comparedRef.current : [];
        let missing: string | null = null;
        const found = await provider.spectrumVersions(meta.id).catch((e: unknown) => {
          missing = `The other versions of this spectrum could not be listed: ${errorText(e)}`;
          return [];
        });
        const { spectra, problems } = await openCompared(meta, [
          ...found.map((v) => ({ ...v, shown: before.find((c) => c.path === v.path)?.shown ?? true })),
          ...before.filter((c) => !found.some((v) => v.path === c.path)),
        ]);
        heightsRef.current.clear();
        setCompared(spectra);
        if (missing ?? problems.length > 0) {
          setError(missing ?? problems.join("; "));
        }
        setPrimaryMeta(meta);
        setLoaded({ table: root.table, path: root.path, generation: ++generationRef.current });
        setSpectrumPath(specPath);
        setTabPath(root.path);
      } catch (e) {
        setError(errorText(e));
      } finally {
        setBusy(false);
      }
    },
    [provider, openCompared, limits.edit, chosenAxes],
  );

  const remakeTable = async () => {
    const spectrum = spectrumPath.trim();
    const path = rootTablePath(spectrum);
    const there = await provider.readGdbTable(path).then(
      (t) => t.rows.length,
      () => null,
    );
    const replace =
      there === null ||
      (await ask({
        title: `Replace ${path}?`,
        items: [`its ${there} peaks, with any names given to them`],
        confirm: "Replace it",
        cancel: "Keep it",
      }));
    if (replace) {
      await loadData(spectrum, "", { remake: true });
    }
  };

  // Once, also where React mounts twice.
  const startedRef = useRef(false);
  useEffect(() => {
    if (loadAtStart && startPath && !startedRef.current) {
      startedRef.current = true;
      void loadData(startPath, tabPath);
    }
  }, [loadAtStart, startPath, tabPath, loadData]);

  const themeRef = useRef(theme);
  useEffect(() => {
    themeRef.current = theme;
    managerRef.current?.setTheme(CANVAS_THEMES[theme]);
    drawHudNow();
  }, [theme, drawHudNow]);

  const contourRampsRef = useRef(contourRamps);
  useEffect(() => {
    contourRampsRef.current = contourRamps;
    gridRef.current?.setContourRamps(contourRamps);
  }, [contourRamps]);

  // For the debug handle: the grid is not built again when these change.
  const latestRef = useRef({ loadData, addSpectrum });
  useEffect(() => {
    latestRef.current = { loadData, addSpectrum };
  });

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
    const grid = new StripGridPane(manager, { id: "strips-main", stripWidthPx: STRIP_WIDTH.single, gapPx: STRIP_GAP });
    grid.setContourRamps(contourRampsRef.current);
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
      const meta = entry ? metaOf(entry.spectrum) : null;
      if (entry && meta && onJumpRef.current) {
        const jump: StripJumpTarget = { path: meta.path };
        // The peak's plane; a table without it leaves the place clicked, where Z runs up the strip.
        const z = entry.row.zAxis !== null ? entry.row.zAxis - 1 : entry.view.yAxis === 2 ? grid.plotYToPoint(py) : rowPoint(entry.row, 2, meta.axes, columnsRef.current);
        if (z !== null) {
          jump.z = Math.max(0, Math.round(z));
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
        load: (sp, tp) => latestRef.current.loadData(sp, tp),
        compare: (path) => latestRef.current.addSpectrum(path),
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
        slotLabels: () => slotsRef.current.map((s) => `${s.spectrum}:${s.meta.label}`),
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
  }, [drawHudNow, fillVisibleWindow, debugHandle, metaOf, applyContours]);

  // A new vertical axis is shown whole; scrolling along the strips leaves its zoom.
  const vertical = verticalAxis(axes);
  useEffect(() => {
    const yCal = primaryMeta?.axes[vertical];
    if (yCal) {
      gridRef.current?.setYAxis(yCal, true);
    }
  }, [primaryMeta, vertical]);

  const comparing = compared.some((c) => c.shown);
  const stripWidth = comparing ? STRIP_WIDTH.compared : views.length > 1 ? STRIP_WIDTH.both : STRIP_WIDTH.single;
  // Synchronize slots and scroll offset into StripGridPane.
  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) {
      return;
    }
    grid.setStripWidth(stripWidth);
    grid.setSlots(slots.map((s) => s.meta));
    grid.setScrollLeft(scrollLeft);
    drawHudNow();
    void fillVisibleWindow();
  }, [slots, stripWidth, scrollLeft, drawHudNow, fillVisibleWindow]);

  const tableColumns = table?.vars ?? ["INDEX", "X_PPM", "Y_PPM", "ASS"];
  const totalWidth = Math.max(1, slots.length * (stripWidth + STRIP_GAP));
  /** `XZ + YZ (HN, 15N)`: what each view shows across, once the spectrum's names are known. */
  const axesText = (a: StripAxes) => {
    const perms = stripPermutations(a);
    const names = primaryMeta ? ` (${perms.map((p) => axisName(primaryMeta.axes, permutationAxes(p)[0])).join(", ")})` : "";
    return `${perms.join(" + ")}${names}`;
  };

  return (
    <div style={styles.root} data-testid="spex-strip-workspace">
      {dialog}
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
              placeholder={`automatic: ${ROOT_TABLE}`}
              title={`The peaks to draw strips for. Empty: ${ROOT_TABLE} of the spectrum, or the peaks of its projection when there is none`}
              style={styles.pathInput}
              value={tabPath}
              onChange={(e) => setTabPath(e.target.value)}
            />
            <FileChooserButton provider={provider} label="Choose root table" dir={dirname(tabPath)} current={baseName(tabPath)} onChoose={setTabPath} />
          </label>
          <button
            type="button"
            style={styles.btnPrimary}
            title="Load the strips of the table's peaks"
            disabled={busy || !spectrumPath.trim()}
            onClick={() => void loadData(spectrumPath.trim(), tabPath.trim())}
          >
            {busy ? "Loading…" : "Load Strips"}
          </button>
          <button
            type="button"
            style={styles.btn}
            {...unless(limits.edit, busy || !spectrumPath.trim(), `Pick the peaks in the spectrum's projection again, and write them to ${ROOT_TABLE}`)}
            onClick={() => void remakeTable()}
          >
            Pick Peaks
          </button>
        </div>

        <div style={styles.row} role="group" aria-label="Compared spectra">
          <span style={styles.field}>Compare</span>
          {primaryMeta &&
            versions.map((v) => (
              <label
                key={v.key}
                style={{ ...styles.version, background: PALETTE[theme].bg, color: v.color }}
                title={
                  v.key === MAIN
                    ? "The spectrum that is loaded"
                    : `Show the strips of ${compared.find((c) => c.key === v.key)?.path} beside it. Its levels follow its own height`
                }
              >
                <input
                  type="checkbox"
                  checked={v.shown}
                  disabled={v.key === MAIN}
                  onChange={(e) => {
                    const shown = e.target.checked;
                    setCompared((all) => all.map((c) => (c.key === v.key ? { ...c, shown } : c)));
                  }}
                />
                {v.name}
              </label>
            ))}
          <label style={styles.field}>
            <input
              aria-label="Spectrum to compare"
              placeholder="another spectrum"
              title="Another 3D or 4D spectrum with the same axes, to show beside the strips"
              style={styles.pathInput}
              value={addPath}
              onChange={(e) => setAddPath(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  void addSpectrum(addPath.trim());
                }
              }}
            />
            <FileChooserButton
              provider={provider}
              label="Choose spectrum to compare"
              dir={dirname(addPath || spectrumPath)}
              current={baseName(addPath)}
              onChoose={setAddPath}
            />
          </label>
          <button
            type="button"
            style={styles.btn}
            title={primaryMeta ? "Show its strips beside the others" : "Load strips first"}
            disabled={!primaryMeta || !addPath.trim()}
            onClick={() => void addSpectrum(addPath.trim())}
          >
            Add
          </button>
        </div>

        <div style={styles.row}>
          <label style={styles.field}>
            <span>Sort</span>
            <select aria-label="Sort column" style={styles.select} value={sortColumn} onChange={(e) => setSortColumn(e.target.value)}>
              {tableColumns.map((c) => (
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
              {tableColumns.map((c) => (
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

        {note && !error && (
          <div style={styles.note} role="status" data-testid="spex-strip-note">
            {note}
          </div>
        )}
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
            <select
              aria-label="Strip axes"
              title="The strips of each peak: the axis across, then the one that runs up. Two: side by side"
              value={axes}
              onChange={(e) => setChosenAxes(e.target.value as StripAxes)}
            >
              {offeredAxes.map((a) => (
                <option key={a} value={a}>
                  {axesText(a)}
                </option>
              ))}
            </select>
          </label>
          {views.map((v) => {
            const name = axisName(spectrumAxes, v.xAxis);
            return (
              <label key={v.xAxis} style={styles.field}>
                {name} width (ppm)
                <input
                  aria-label={`Strip width ${name} ppm`}
                  title={`Width of the ${name} strips, in ppm`}
                  style={styles.widthInput}
                  value={widths[v.xAxis] ?? (primaryMeta ? String(v.widthPpm) : "")}
                  onChange={(e) => {
                    const text = e.target.value;
                    setWidths((w) => ({ ...w, [v.xAxis]: text }));
                  }}
                />
              </label>
            );
          })}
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
  version: { display: "flex", alignItems: "center", gap: 4, padding: "0 6px", border: `1px solid ${color.border}`, borderRadius: radius.sm, cursor: "pointer", fontSize: font.size.sm },
  pathInput: { width: 160, padding: "2px 6px", background: color.bg, color: color.text, border: `1px solid ${color.border}`, borderRadius: radius.sm, fontFamily: font.mono, fontSize: font.size.sm },
  filterInput: { width: 88, padding: "2px 6px", background: color.bg, color: color.text, border: `1px solid ${color.border}`, borderRadius: radius.sm, fontFamily: font.mono, fontSize: font.size.sm },
  numInput: { width: 52, padding: "2px 4px", background: color.bg, color: color.text, border: `1px solid ${color.border}`, borderRadius: radius.sm, fontFamily: font.mono, fontSize: font.size.sm },
  widthInput: { width: 46, fontFamily: font.mono },
  select: { padding: "2px 4px", background: color.bg, color: color.text, border: `1px solid ${color.border}`, borderRadius: radius.sm, fontSize: font.size.sm },
  btn: { padding: "2px 8px", background: color.chrome, color: color.text, border: `1px solid ${color.border}`, borderRadius: radius.sm, cursor: "pointer", fontSize: font.size.sm },
  btnPrimary: { padding: "2px 10px", background: color.accent, color: color.onAccent, border: `1px solid ${color.accent}`, borderRadius: radius.sm, cursor: "pointer", fontWeight: 600, fontSize: font.size.sm },
  metaText: { marginLeft: "auto", color: color.textMuted, fontFamily: font.mono, fontSize: font.size.sm },
  note: { color: color.textMuted, fontSize: font.size.sm },
  err: { color: color.danger, fontSize: font.size.sm },
  stage: { position: "relative", flex: 1, minHeight: 0, overflow: "hidden", cursor: "crosshair" },
  canvas: { position: "absolute", inset: 0, display: "block" },
  scroller: { height: 18, flexShrink: 0, overflowX: "auto", overflowY: "hidden", background: color.chrome, borderTop: `1px solid ${color.border}` },
} satisfies Record<string, CSSProperties>;
