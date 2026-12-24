// OverlayWorkspace: multi-spectrum 2D overlay viewer (`view2D.tcl` / `specView.tcl` replacement, P2-02).
//
// Linked mode composites all layers inside one MultiOverlayCompositor aligned in
// ppm space (zero CPU resampling). Independent mode renders side-by-side panes
// in the same ContextManager with an imperative ppm crosshair emitter.

import {
  type AxisCalibration,
  Camera2D,
  CANVAS_THEMES,
  checkNucleiCompatibility,
  ContextManager,
  CrosshairBus,
  defaultContourLevels,
  HudOverlay2D,
  MultiOverlayCompositor,
  Plane2DPane,
  type PlaneDrawMode,
  pointToPpm,
  ppmToPoint,
  type VectorExportLayer,
  type VectorExportScene,
} from "@spex/canvas";
import type { PlaneFrame, SpectrumDataProvider, SpectrumMetadata } from "@spex/protocol";
import { type CSSProperties, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import { CommandRow } from "../../shell/CommandRow";
import { CanvasToggle } from "../../shell/CanvasToggle";
import { ContourToolbar, ToolbarGroup } from "../../shell/ContourToolbar";
import { FileChooserButton } from "../../shell/FileChooser";
import { color, font, PALETTE, radius, space } from "../../shell/tokens";
import { BOTH_SIGNS, ContourSlot, drawnLevels } from "../../state/contour";
import { baseName, dirname } from "../../state/paths";
import { useCanvasTheme, useSpexStore } from "../../state/react";
import type { SpexStore } from "../../state/store";
import { ExportDialog } from "../nmrdraw/ExportDialog";
import { estimateNoiseLevels } from "../nmrdraw/mouse-modes";
import { madNoise } from "../nmrdraw/plane-controller";
import {
  defaultPaletteForIndex,
  hexToHsvRamp,
  layerLevels,
  type OverlayLayerConfig,
  type OverlayZoomMode,
  parseOverlaySession,
  reorderList,
  scaledLevels,
  serializeOverlaySession,
  shownColor,
  stepLayerLevels,
} from "./model";

export interface OverlayWorkspaceProps {
  provider: SpectrumDataProvider;
  store: SpexStore;
  /** Optional initial spectrum paths to load on mount. */
  initialPaths?: readonly string[] | undefined;
  debugHandle?: boolean;
}

export interface OverlayDebugHandle {
  addLayer(path: string): Promise<void>;
  layerIds(): string[];
  layerCount(): number;
  ppmToLayerScreen(layerId: string, xPpm: number, yPpm: number): { x: number; y: number } | null;
  panBy(dx: number, dy: number): void;
  zoomBy(factor: number): void;
  view(): { x0: number; x1: number; y0: number; y1: number };
  lastFrameMs(): number;
}

declare global {
  interface Window {
    spexOverlay?: OverlayDebugHandle;
  }
}

interface LoadedPlane {
  meta: SpectrumMetadata;
  frame: PlaneFrame;
  cal: [AxisCalibration, AxisCalibration];
  nuclei: [string, string];
  textureKey: string;
}

const MARGINS = { left: 60, right: 14, top: 12, bottom: 40 };

function sampleAtPpm(loaded: LoadedPlane, xPpm: number, yPpm: number): number | null {
  const ix = Math.round(ppmToPoint(xPpm, loaded.cal[0]));
  const iy = Math.round(ppmToPoint(yPpm, loaded.cal[1]));
  if (ix < 0 || ix >= loaded.frame.width || iy < 0 || iy >= loaded.frame.height) {
    return null;
  }
  return loaded.frame.data[iy * loaded.frame.width + ix] ?? null;
}

let layerSeq = 1;

export function OverlayWorkspace({ provider, store, initialPaths, debugHandle = false }: OverlayWorkspaceProps) {
  const spectraMap = useSpexStore((s) => s.spectra);
  const openSpectra = Object.values(spectraMap);
  const zoomGroup = useId();
  const theme = useCanvasTheme();
  const [layers, setLayers] = useState<OverlayLayerConfig[]>([]);
  const [zoomMode, setZoomMode] = useState<OverlayZoomMode>("linked");
  const [linkCrosshair, setLinkCrosshair] = useState(true);
  const [addPath, setAddPath] = useState(debugHandle ? "2d_real.ft2" : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sessionDialog, setSessionDialog] = useState<string | null>(null);
  const [exportScene, setExportScene] = useState<Omit<
    VectorExportScene,
    "widthPt" | "heightPt" | "lineWidth" | "fontSize" | "background" | "foreground" | "includePeaks" | "includeLabels" | "projections"
  > | null>(null);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  /** The layer the toolbar works on; the first while none was chosen. */
  const [chosenId, setChosenId] = useState<string | null>(null);
  const chosen = layers.find((l) => l.id === chosenId) ?? layers[0];

  const stageRef = useRef<HTMLDivElement>(null);
  const glRef = useRef<HTMLCanvasElement>(null);
  const hudRef = useRef<HTMLCanvasElement>(null);
  const readoutRef = useRef<HTMLDivElement>(null);

  const managerRef = useRef<ContextManager | null>(null);
  const compositorRef = useRef<MultiOverlayCompositor | null>(null);
  const hudRefObj = useRef<HudOverlay2D | null>(null);
  const indepPanesRef = useRef<Array<{ id: string; pane: Plane2DPane; camera: Camera2D }>>([]);
  const loadedRef = useRef<Map<string, LoadedPlane>>(new Map());
  const layersRef = useRef<OverlayLayerConfig[]>(layers);
  const zoomModeRef = useRef<OverlayZoomMode>(zoomMode);
  const linkCrosshairRef = useRef(linkCrosshair);
  const themeRef = useRef(theme);
  const [baseSummary, setBaseSummary] = useState("");
  const crosshairBusRef = useRef<CrosshairBus>(new CrosshairBus());
  const lastFrameMsRef = useRef<number>(0);

  useEffect(() => {
    layersRef.current = layers;
    const first = layers[0] ? loadedRef.current.get(layers[0].id) : undefined;
    if (!first) {
      setBaseSummary("");
    } else {
      const x0 = pointToPpm(0, first.cal[0]).toFixed(2);
      const x1 = pointToPpm(first.cal[0].size - 1, first.cal[0]).toFixed(2);
      setBaseSummary(`${first.nuclei[0]} (${x0}..${x1} ppm) × ${first.nuclei[1]}`);
    }
  }, [layers]);

  useEffect(() => {
    zoomModeRef.current = zoomMode;
  }, [zoomMode]);

  useEffect(() => {
    linkCrosshairRef.current = linkCrosshair;
  }, [linkCrosshair]);

  const syncCanvas = useCallback(() => {
    const manager = managerRef.current;
    const compositor = compositorRef.current;
    const hud = hudRefObj.current;
    const stage = stageRef.current;
    const glCanvas = glRef.current;
    const hudCanvas = hudRef.current;
    if (!manager || !compositor || !hud || !stage || !glCanvas || !hudCanvas) {
      return;
    }

    const t0 = performance.now();
    const w = Math.max(1, stage.clientWidth);
    const h = Math.max(1, stage.clientHeight);
    glCanvas.style.width = `${w}px`;
    glCanvas.style.height = `${h}px`;
    hudCanvas.style.width = `${w}px`;
    hudCanvas.style.height = `${h}px`;
    manager.setTheme(CANVAS_THEMES[themeRef.current]);
    hud.setTheme(CANVAS_THEMES[themeRef.current]);
    manager.resize();
    hud.resize();

    // Clear previous independent panes
    for (const entry of indepPanesRef.current) {
      manager.removePane(entry.pane.id);
      entry.pane.dispose();
    }
    indepPanesRef.current = [];

    const curLayers = layersRef.current;
    if (zoomModeRef.current === "linked") {
      compositor.visible = true;
      const plot = hud.plotRect();
      compositor.setRect({ x: plot.x, y: plot.y, width: plot.width, height: plot.height });

      // Remove stale layers from compositor
      const wantIds = new Set(curLayers.map((l) => l.id));
      for (const existing of compositor.getLayers()) {
        if (!wantIds.has(existing.id)) {
          compositor.removeLayer(existing.id);
        }
      }
      for (const cfg of curLayers) {
        const loaded = loadedRef.current.get(cfg.id);
        const levels = layerLevels(cfg);
        if (!loaded || !levels) {
          continue;
        }
        compositor.upsertLayer(
          {
            id: cfg.id,
            textureKey: loaded.textureKey,
            calibration: loaded.cal,
            nuclei: loaded.nuclei,
            levels,
            thresholdMultiplier: cfg.thresholdMultiplier,
            positiveRamp: hexToHsvRamp(shownColor(cfg.color, themeRef.current)),
            negativeRamp: hexToHsvRamp(shownColor(cfg.negColor, themeRef.current)),
            opacity: cfg.opacity,
            visible: cfg.visible,
            drawMode: cfg.drawMode,
          },
          loaded.frame,
        );
      }
      compositor.reorderLayers(curLayers.map((l) => l.id));
      const base = curLayers[0] ? loadedRef.current.get(curLayers[0].id) : undefined;
      if (base) {
        hud.setLabels(base.nuclei);
      }
      hud.render();
    } else {
      // Independent side-by-side grid inside the single ContextManager.
      compositor.visible = false;
      const visible = curLayers.filter((l) => l.visible && loadedRef.current.has(l.id));
      const cols = Math.max(1, Math.ceil(Math.sqrt(visible.length)));
      const rows = Math.max(1, Math.ceil(visible.length / cols));
      const cellW = Math.max(1, Math.floor(w / cols));
      const cellH = Math.max(1, Math.floor(h / rows));
      visible.forEach((cfg, idx) => {
        const loaded = loadedRef.current.get(cfg.id)!;
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const cam = new Camera2D();
        cam.setData(loaded.frame.width, loaded.frame.height, loaded.cal);
        const rect = { x: col * cellW + 4, y: row * cellH + 4, width: Math.max(1, cellW - 8), height: Math.max(1, cellH - 8) };
        const pane = new Plane2DPane(manager, {
          id: `indep-${cfg.id}`,
          rect,
          mode: cfg.drawMode,
          camera: cam,
        });
        pane.setPlane(loaded.textureKey, loaded.frame, { resetLevels: false });
        const levels = layerLevels(cfg);
        if (levels) {
          pane.setContourLevels(scaledLevels(levels, cfg.thresholdMultiplier));
        }
        pane.contour.setStyle({
          positiveRamp: hexToHsvRamp(shownColor(cfg.color, themeRef.current)),
          negativeRamp: hexToHsvRamp(shownColor(cfg.negColor, themeRef.current)),
          opacity: cfg.opacity,
        });
        manager.addPane(pane);
        indepPanesRef.current.push({ id: cfg.id, pane, camera: cam });
      });
    }

    manager.render();
    lastFrameMsRef.current = performance.now() - t0;
    glCanvas.dataset.state = curLayers.length > 0 ? "ready" : "idle";
    glCanvas.dataset.layers = String(curLayers.length);
  }, []);

  const addLayerByPath = useCallback(
    async (
      path: string,
      overrides?: Partial<Omit<OverlayLayerConfig, "id" | "path">>,
    ): Promise<void> => {
      setBusy(true);
      setError(null);
      try {
        const meta = await provider.openSpectrum(path);
        if (meta.dims < 2) {
          throw new Error(`${path} is ${meta.dims}D; overlay requires at least 2D spectra`);
        }
        const z = overrides?.z ?? 0;
        const a = overrides?.a ?? 0;
        const nuclei: [string, string] = [meta.axes[0]?.label ?? "X", meta.axes[1]?.label ?? "Y"];
        const existingBase = layersRef.current[0] ? loadedRef.current.get(layersRef.current[0].id) : undefined;
        if (existingBase) {
          const mismatch = checkNucleiCompatibility(existingBase.nuclei, nuclei);
          if (mismatch) {
            throw new Error(mismatch);
          }
        }
        const frame = await provider.fetchPlane(meta.id, {
          xAxis: 0,
          yAxis: 1,
          fixedIndices: [0, 0, z, a],
          component: "real",
        });
        const id = `ov-${layerSeq++}`;
        const cal: [AxisCalibration, AxisCalibration] = [meta.axes[0]!, meta.axes[1]!];
        loadedRef.current.set(id, {
          meta,
          frame,
          cal,
          nuclei,
          textureKey: `overlay:${meta.id}:${z}:${a}:${id}`,
        });
        const pal = defaultPaletteForIndex(layersRef.current.length);
        const levels = overrides?.levels ?? defaultContourLevels(frame);
        const cfg: OverlayLayerConfig = {
          id,
          path: meta.path,
          color: overrides?.color ?? pal.pos,
          negColor: overrides?.negColor ?? pal.neg,
          levels,
          signs: overrides?.signs ?? BOTH_SIGNS,
          thresholdMultiplier: overrides?.thresholdMultiplier ?? 1,
          opacity: overrides?.opacity ?? 1,
          visible: overrides?.visible ?? true,
          drawMode: overrides?.drawMode ?? "contour",
          z,
          a,
        };
        setLayers((prev) => [...prev, cfg]);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        throw e;
      } finally {
        setBusy(false);
      }
    },
    [provider],
  );

  // Mount WebGL2 ContextManager + MultiOverlayCompositor + HudOverlay2D once.
  useEffect(() => {
    const stage = stageRef.current;
    const glCanvas = glRef.current;
    const hudCanvas = hudRef.current;
    if (!stage || !glCanvas || !hudCanvas) {
      return;
    }
    const manager = new ContextManager(glCanvas);
    const compositor = new MultiOverlayCompositor(manager, { id: "overlay-main" });
    manager.addPane(compositor);
    const hud = new HudOverlay2D(hudCanvas, compositor.camera, { margins: MARGINS });
    managerRef.current = manager;
    compositorRef.current = compositor;
    hudRefObj.current = hud;

    // Hot-path pointer pan, wheel zoom, and multi-layer cursor intensity readout (zero React state).
    let pan: { id: number; x: number; y: number; camera: Camera2D } | null = null;
    const bus = crosshairBusRef.current;
    const unsubBus = bus.subscribe((ppm) => {
      if (!linkCrosshairRef.current || zoomModeRef.current !== "independent") {
        return;
      }
      if (!ppm) {
        hud.setCursor(null);
        return;
      }
      const first = indepPanesRef.current[0];
      if (first && first.camera.calibration) {
        const ptX = ppmToPoint(ppm.x, first.camera.calibration[0]);
        const ptY = ppmToPoint(ppm.y, first.camera.calibration[1]);
        const sc = first.camera.pointToScreen(ptX, ptY);
        hud.setCursor({ x: first.pane.rect.x + sc.x - MARGINS.left, y: first.pane.rect.y + sc.y - MARGINS.top });
      }
    });

    const onDown = (e: PointerEvent) => {
      if (e.button !== 0 && e.button !== 1) {
        return;
      }
      const rect = stage.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      let cam = compositor.camera;
      if (zoomModeRef.current === "independent") {
        const hit = indepPanesRef.current.find(
          (p) => sx >= p.pane.rect.x && sx <= p.pane.rect.x + p.pane.rect.width && sy >= p.pane.rect.y && sy <= p.pane.rect.y + p.pane.rect.height,
        );
        if (hit) {
          cam = hit.camera;
        }
      }
      pan = { id: e.pointerId, x: e.clientX, y: e.clientY, camera: cam };
      stage.setPointerCapture?.(e.pointerId);
    };

    const onMove = (e: PointerEvent) => {
      if (pan && pan.id === e.pointerId) {
        pan.camera.panBy(e.clientX - pan.x, e.clientY - pan.y);
        pan.x = e.clientX;
        pan.y = e.clientY;
      }
      const rect = stage.getBoundingClientRect();
      const plot = hud.plotRect();
      const px = e.clientX - rect.left - plot.x;
      const py = e.clientY - rect.top - plot.y;
      if (zoomModeRef.current === "linked" && px >= 0 && px <= plot.width && py >= 0 && py <= plot.height) {
        hud.setCursor({ x: px, y: py });
        const ppm = compositor.camera.screenToPpm(px, py);
        if (readoutRef.current && Number.isFinite(ppm.x) && Number.isFinite(ppm.y)) {
          const nuclei = layersRef.current.map((cfg) => loadedRef.current.get(cfg.id)?.nuclei).find((n) => n) ?? ["X", "Y"];
          const parts: string[] = [`${nuclei[0]}: ${ppm.x.toFixed(3)} ppm | ${nuclei[1]}: ${ppm.y.toFixed(2)} ppm`];
          for (const cfg of layersRef.current) {
            if (!cfg.visible) {
              continue;
            }
            const ld = loadedRef.current.get(cfg.id);
            if (!ld) {
              continue;
            }
            const val = sampleAtPpm(ld, ppm.x, ppm.y);
            if (val !== null) {
              parts.push(`${cfg.path}: ${val.toExponential(2)}`);
            }
          }
          readoutRef.current.textContent = parts.join(" | ");
        }
      } else if (zoomModeRef.current === "independent") {
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const hit = indepPanesRef.current.find(
          (p) => sx >= p.pane.rect.x && sx <= p.pane.rect.x + p.pane.rect.width && sy >= p.pane.rect.y && sy <= p.pane.rect.y + p.pane.rect.height,
        );
        if (hit) {
          const ppm = hit.camera.screenToPpm(sx - hit.pane.rect.x, sy - hit.pane.rect.y);
          bus.emit(Number.isFinite(ppm.x) && Number.isFinite(ppm.y) ? ppm : null);
          if (readoutRef.current && Number.isFinite(ppm.x)) {
            readoutRef.current.textContent = `${ppm.x.toFixed(3)}, ${ppm.y.toFixed(2)} ppm`;
          }
        }
      } else {
        hud.setCursor(null);
      }
    };

    const onUp = (e: PointerEvent) => {
      if (pan && pan.id === e.pointerId) {
        stage.releasePointerCapture?.(e.pointerId);
        pan = null;
      }
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = stage.getBoundingClientRect();
      const plot = hud.plotRect();
      const px = e.clientX - rect.left - plot.x;
      const py = e.clientY - rect.top - plot.y;
      const factor = Math.exp(-e.deltaY * 0.0015);
      compositor.camera.zoomAt(px, py, factor);
    };

    stage.addEventListener("pointerdown", onDown);
    stage.addEventListener("pointermove", onMove);
    stage.addEventListener("pointerup", onUp);
    stage.addEventListener("pointercancel", onUp);
    stage.addEventListener("wheel", onWheel, { passive: false });

    const ro = new ResizeObserver(() => syncCanvas());
    ro.observe(stage);

    if (debugHandle) {
      window.spexOverlay = {
        addLayer: (p) => addLayerByPath(p),
        layerIds: () => layersRef.current.map((l) => l.id),
        layerCount: () => compositor.layerCount,
        ppmToLayerScreen: (layerId, xPpm, yPpm) => compositor.ppmToLayerScreen(layerId, xPpm, yPpm),
        panBy: (dx, dy) => compositor.camera.panBy(dx, dy),
        zoomBy: (factor) => {
          const p = hud.plotRect();
          compositor.camera.zoomAt(p.width / 2, p.height / 2, factor);
        },
        view: () => compositor.camera.view,
        lastFrameMs: () => lastFrameMsRef.current,
      };
    }

    return () => {
      unsubBus();
      ro.disconnect();
      stage.removeEventListener("pointerdown", onDown);
      stage.removeEventListener("pointermove", onMove);
      stage.removeEventListener("pointerup", onUp);
      stage.removeEventListener("pointercancel", onUp);
      stage.removeEventListener("wheel", onWheel);
      for (const entry of indepPanesRef.current) {
        entry.pane.dispose();
      }
      indepPanesRef.current = [];
      hud.dispose();
      compositor.dispose();
      manager.dispose();
      managerRef.current = null;
      compositorRef.current = null;
      hudRefObj.current = null;
      if (debugHandle) {
        delete window.spexOverlay;
      }
    };
  }, [syncCanvas, debugHandle, addLayerByPath]);

  useEffect(() => {
    themeRef.current = theme;
    syncCanvas();
  }, [layers, zoomMode, theme, syncCanvas]);

  // Seed initial layers from props or currently active spectrum in the store.
  const seededRef = useRef(false);
  useEffect(() => {
    if (seededRef.current) {
      return;
    }
    seededRef.current = true;
    const paths =
      initialPaths && initialPaths.length > 0
        ? initialPaths
        : Object.values(store.getState().spectra)
            .filter((m) => m.dims >= 2)
            .slice(0, 2)
            .map((m) => m.path);
    void (async () => {
      for (const p of paths) {
        try {
          await addLayerByPath(p);
        } catch {
          // ignore incompatible seed spectra
        }
      }
    })();
  }, [initialPaths, store, addLayerByPath]);

  const updateLayer = (id: string, patch: Partial<OverlayLayerConfig>) => {
    setLayers((prev) => prev.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  };

  // Each layer has a slot of its own, so that what the wheel still holds back goes to its layer.
  const contourId = chosen?.id;
  const contours = useMemo(() => ({ layer: contourId, slot: new ContourSlot() }), [contourId]);
  useEffect(() => {
    const { layer: id, slot } = contours;
    const signs = chosen?.signs ?? BOTH_SIGNS;
    const patch = (change: (l: OverlayLayerConfig) => Partial<OverlayLayerConfig>) =>
      setLayers((prev) => prev.map((l) => (l.id === id ? { ...l, ...change(l) } : l)));
    // The toolbar shows the First that is drawn: the layer's own times its multiplier.
    const multiplier = chosen?.thresholdMultiplier ?? 1;
    slot.show(
      { levels: chosen?.levels ? scaledLevels(chosen.levels, multiplier) : null, signs },
      {
        preview: (levels) => {
          const drawn = drawnLevels(levels, signs);
          if (id) {
            compositorRef.current?.updateLayerStyle(id, { levels: scaledLevels(drawn, 1 / multiplier) });
          }
          indepPanesRef.current.find((p) => p.id === id)?.pane.setContourLevels(drawn);
        },
        setLevels: (levels) => patch((l) => ({ levels: scaledLevels(levels, 1 / l.thresholdMultiplier) })),
        setSigns: (next) => patch(() => ({ signs: next })),
      },
    );
  }, [contours, chosen?.levels, chosen?.signs, chosen?.thresholdMultiplier]);

  const estimateNoise = () => {
    const { levels } = contours.slot.get();
    const frame = contourId ? loadedRef.current.get(contourId)?.frame : undefined;
    const next = levels && frame && estimateNoiseLevels(levels, frame.noiseMad || madNoise(frame.data));
    if (next) {
      contours.slot.setLevels(next);
    }
  };

  const fullView = () => {
    compositorRef.current?.camera.fullView();
    indepPanesRef.current.forEach((p) => p.camera.fullView());
  };

  const removeLayer = (id: string) => {
    loadedRef.current.delete(id);
    setLayers((prev) => prev.filter((l) => l.id !== id));
  };

  const loadSessionJson = async (text: string) => {
    try {
      const parsed = parseOverlaySession(text);
      loadedRef.current.clear();
      setLayers([]);
      setZoomMode(parsed.zoomMode);
      setLinkCrosshair(parsed.linkCrosshair);
      for (const item of parsed.layers) {
        await addLayerByPath(item.path, item);
      }
      setSessionDialog(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const basePpmText = baseSummary;

  return (
    <div style={styles.root} data-testid="spex-overlay-workspace">
      <CommandRow>
        <ToolbarGroup label="Layer" first>
          <label style={styles.check} title="The layer the contour fields work on">
            Layer
            <select
              aria-label="Contour layer"
              style={styles.layerSelect}
              value={contourId ?? ""}
              disabled={layers.length === 0}
              onChange={(e) => setChosenId(e.target.value)}
            >
              {layers.length === 0 && <option value="">none</option>}
              {layers.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.path}
                </option>
              ))}
            </select>
          </label>
        </ToolbarGroup>
        <ContourToolbar source={contours.slot} onEstimateNoise={estimateNoise} why={chosen ? null : "Add a layer first"} />
        <ToolbarGroup label="View">
          <button type="button" onClick={fullView} disabled={layers.length === 0} title="Show the whole plot">
            Full
          </button>
          <CanvasToggle />
        </ToolbarGroup>
      </CommandRow>
      <div style={styles.columns}>
        <aside style={styles.sidebar} aria-label="Overlay layers">
          <div style={styles.bar}>
            <strong>Layers ({layers.length})</strong>
            <div style={styles.row}>
              <button
                type="button"
                style={styles.btn}
                onClick={() => setSessionDialog(serializeOverlaySession(layers, zoomMode, linkCrosshair))}
              >
                Session…
              </button>
              <button
                type="button"
                style={styles.btn}
                disabled={layers.length === 0}
                onClick={() => {
                  const comp = compositorRef.current;
                  const base = layers[0] ? loadedRef.current.get(layers[0].id) : undefined;
                  if (!comp || !base) {
                    return;
                  }
                  const exportLayers: VectorExportLayer[] = [];
                  for (const cfg of layers) {
                    const levels = layerLevels(cfg);
                    if (!cfg.visible || !levels) {
                      continue;
                    }
                    const ld = loadedRef.current.get(cfg.id);
                    if (!ld) {
                      continue;
                    }
                    exportLayers.push({
                      id: cfg.id,
                      plane: ld.frame,
                      calibration: ld.cal,
                      levels: scaledLevels(levels, cfg.thresholdMultiplier),
                      positiveRamp: hexToHsvRamp(shownColor(cfg.color, theme)),
                      negativeRamp: hexToHsvRamp(shownColor(cfg.negColor, theme)),
                      opacity: cfg.opacity,
                    });
                  }
                  setExportScene({
                    view: { ...comp.camera.view },
                    calibration: base.cal,
                    axisLabels: base.nuclei,
                    layers: exportLayers,
                  });
                }}
              >
                Export…
              </button>
            </div>
          </div>

          <div style={styles.section}>
            <div style={styles.row}>
              <label style={styles.check}>
                <input
                  type="radio"
                  name={zoomGroup}
                  checked={zoomMode === "linked"}
                  onChange={() => setZoomMode("linked")}
                />
                <span>Linked</span>
              </label>
              <label style={styles.check}>
                <input
                  type="radio"
                  name={zoomGroup}
                  checked={zoomMode === "independent"}
                  onChange={() => setZoomMode("independent")}
                />
                <span>Side-by-side</span>
              </label>
              {zoomMode === "independent" && (
                <label style={styles.check}>
                  <input
                    type="checkbox"
                    checked={linkCrosshair}
                    onChange={(e) => setLinkCrosshair(e.target.checked)}
                  />
                  <span>Link cursor</span>
                </label>
              )}
            </div>
          </div>

          {/* Add layer controls */}
          <div style={styles.section}>
            <div style={styles.row}>
              <input
                aria-label="Overlay spectrum path"
                style={styles.input}
                value={addPath}
                onChange={(e) => setAddPath(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && addPath.trim()) {
                    void addLayerByPath(addPath.trim()).catch(() => undefined);
                  }
                }}
              />
              <FileChooserButton provider={provider} label="Choose overlay spectrum" dir={dirname(addPath || (openSpectra[0]?.path ?? ""))} current={baseName(addPath)} onChoose={(p) => setAddPath(p)} />
              <button
                type="button"
                style={styles.btnPrimary}
                disabled={busy || !addPath.trim()}
                onClick={() => void addLayerByPath(addPath.trim()).catch(() => undefined)}
              >
                Add
              </button>
            </div>
            {openSpectra.filter((s) => s.dims >= 2).length > 0 && (
              <select
                aria-label="Add open spectrum"
                style={styles.select}
                value=""
                onChange={(e) => {
                  if (e.target.value) {
                    void addLayerByPath(e.target.value).catch(() => undefined);
                  }
                }}
              >
                <option value="">+ Add from open spectra…</option>
                {openSpectra
                  .filter((s) => s.dims >= 2)
                  .map((s) => (
                    <option key={s.id} value={s.path}>
                      {s.path}
                    </option>
                  ))}
              </select>
            )}
            {error && (
              <div style={styles.err} role="alert">
                {error}
              </div>
            )}
          </div>

          {/* Layer stack */}
          <div style={styles.stack}>
            {layers.map((layer, idx) => (
              <div
                key={layer.id}
                draggable
                onDragStart={() => setDragIdx(idx)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (dragIdx !== null && dragIdx !== idx) {
                    setLayers((prev) => reorderList(prev, dragIdx, idx));
                  }
                  setDragIdx(null);
                }}
                onClick={() => setChosenId(layer.id)}
                style={layer.id === contourId && layers.length > 1 ? { ...styles.card, ...styles.cardChosen } : styles.card}
                data-overlay-layer={layer.id}
              >
                <div style={styles.cardHead}>
                  <button
                    type="button"
                    style={styles.btn}
                    aria-label={layer.visible ? `Hide ${layer.path}` : `Show ${layer.path}`}
                    onClick={() => updateLayer(layer.id, { visible: !layer.visible })}
                  >
                    {layer.visible ? "👁" : "—"}
                  </button>
                  <span style={styles.layerName} title={layer.path}>
                    {layer.path}
                  </span>
                  <button
                    type="button"
                    style={styles.btn}
                    disabled={idx === 0}
                    aria-label={`Move ${layer.path} up`}
                    onClick={() => setLayers((prev) => reorderList(prev, idx, idx - 1))}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    style={styles.btn}
                    disabled={idx === layers.length - 1}
                    aria-label={`Move ${layer.path} down`}
                    onClick={() => setLayers((prev) => reorderList(prev, idx, idx + 1))}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    style={styles.btnDanger}
                    aria-label={`Remove ${layer.path}`}
                    onClick={() => removeLayer(layer.id)}
                  >
                    ×
                  </button>
                </div>
                <div style={styles.cardRow}>
                  <label style={styles.miniLabel}>
                    <span>+</span>
                    <input
                      type="color"
                      aria-label={`Positive color ${layer.path}`}
                      value={shownColor(layer.color, theme)}
                      onChange={(e) => updateLayer(layer.id, { color: e.target.value })}
                    />
                  </label>
                  <label style={styles.miniLabel}>
                    <span>−</span>
                    <input
                      type="color"
                      aria-label={`Negative color ${layer.path}`}
                      value={shownColor(layer.negColor, theme)}
                      onChange={(e) => updateLayer(layer.id, { negColor: e.target.value })}
                    />
                  </label>
                  <label style={styles.miniLabel}>
                    <span>×</span>
                    <input
                      type="number"
                      step="0.1"
                      min="0.05"
                      aria-label={`Multiplier ${layer.path}`}
                      style={styles.numInput}
                      value={layer.thresholdMultiplier}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (Number.isFinite(v) && v > 0) {
                          updateLayer(layer.id, { thresholdMultiplier: v });
                        }
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    style={styles.btn}
                    title="Raise contour levels"
                    onClick={() => setLayers((prev) => prev.map((l) => (l.id === layer.id ? stepLayerLevels(l, 1) : l)))}
                  >
                    +
                  </button>
                  <button
                    type="button"
                    style={styles.btn}
                    title="Lower contour levels"
                    onClick={() => setLayers((prev) => prev.map((l) => (l.id === layer.id ? stepLayerLevels(l, -1) : l)))}
                  >
                    −
                  </button>
                  <select
                    aria-label={`Mode ${layer.path}`}
                    style={styles.modeSelect}
                    value={layer.drawMode}
                    onChange={(e) => updateLayer(layer.id, { drawMode: e.target.value as PlaneDrawMode })}
                  >
                    <option value="contour">Contour</option>
                    <option value="pixmap">PixMap</option>
                    <option value="both">Both</option>
                  </select>
                </div>
              </div>
            ))}
          </div>

          {basePpmText && <div style={styles.footerInfo}>{basePpmText}</div>}
        </aside>

        <div style={styles.main}>
          <div ref={stageRef} data-canvas={theme} style={{ ...styles.stage, background: PALETTE[theme].bg }} data-testid="spex-overlay-stage">
            <canvas ref={glRef} data-testid="spex-overlay-canvas" data-state="idle" style={styles.canvas} />
            <canvas ref={hudRef} data-testid="spex-overlay-hud" style={styles.canvas} />
          </div>
          <div ref={readoutRef} data-testid="spex-overlay-readout" style={styles.readout}>
            Move cursor over spectrum for multi-layer intensities
          </div>
        </div>
      </div>

      {sessionDialog !== null && (
        <div style={styles.backdrop} role="dialog" aria-label="Overlay session JSON">
          <div style={styles.modal}>
            <header style={styles.bar}>
              <strong>Overlay Session JSON</strong>
              <button type="button" style={styles.btn} onClick={() => setSessionDialog(null)}>
                Close
              </button>
            </header>
            <textarea
              aria-label="Session JSON text"
              style={styles.textarea}
              value={sessionDialog}
              onChange={(e) => setSessionDialog(e.target.value)}
            />
            <div style={styles.modalFoot}>
              <button type="button" style={styles.btnPrimary} onClick={() => void loadSessionJson(sessionDialog)}>
                Load Session
              </button>
            </div>
          </div>
        </div>
      )}
      <ExportDialog
        open={exportScene !== null}
        onClose={() => setExportScene(null)}
        title="Export Overlay Vector"
        baseScene={exportScene}
      />
    </div>
  );
}

const styles = {
  root: { display: "flex", flexDirection: "column", flex: 1, minHeight: 0, background: color.bg, color: color.text, fontFamily: font.ui, fontSize: font.size.md },
  columns: { display: "flex", flex: 1, minHeight: 0 },
  sidebar: { width: 320, flexShrink: 0, display: "flex", flexDirection: "column", borderRight: `1px solid ${color.border}`, background: color.surface },
  bar: { display: "flex", alignItems: "center", justifyContent: "space-between", padding: `${space.sm}px ${space.md}px`, background: color.chrome, borderBottom: `1px solid ${color.border}` },
  section: { padding: `${space.sm}px ${space.md}px`, borderBottom: `1px solid ${color.border}`, display: "flex", flexDirection: "column", gap: space.xs },
  row: { display: "flex", alignItems: "center", gap: space.xs, flexWrap: "wrap" },
  check: { display: "flex", alignItems: "center", gap: 4, cursor: "pointer" },
  input: { flex: 1, minWidth: 100, padding: "2px 6px", background: color.bg, color: color.text, border: `1px solid ${color.border}`, borderRadius: radius.sm, fontFamily: font.mono },
  select: { width: "100%", padding: "2px 4px", background: color.bg, color: color.text, border: `1px solid ${color.border}`, borderRadius: radius.sm },
  layerSelect: { maxWidth: 220, fontFamily: font.mono, fontSize: font.size.sm },
  modeSelect: { padding: "1px 4px", background: color.bg, color: color.text, border: `1px solid ${color.border}`, borderRadius: radius.sm, fontSize: font.size.sm },
  numInput: { width: 48, padding: "1px 4px", background: color.bg, color: color.text, border: `1px solid ${color.border}`, borderRadius: radius.sm, fontFamily: font.mono },
  stack: { flex: 1, minHeight: 0, overflow: "auto", padding: space.sm, display: "flex", flexDirection: "column", gap: space.sm },
  card: { padding: space.sm, background: color.bg, border: `1px solid ${color.border}`, borderRadius: radius.sm, display: "flex", flexDirection: "column", gap: space.xs },
  cardChosen: { border: `1px solid ${color.accent}` },
  cardHead: { display: "flex", alignItems: "center", gap: 4 },
  layerName: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontFamily: font.mono, fontSize: font.size.sm },
  cardRow: { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" },
  miniLabel: { display: "flex", alignItems: "center", gap: 2, fontSize: font.size.sm },
  btn: { padding: "2px 6px", background: color.chrome, color: color.text, border: `1px solid ${color.border}`, borderRadius: radius.sm, cursor: "pointer", fontSize: font.size.sm },
  btnPrimary: { padding: "2px 10px", background: color.accent, color: color.onAccent, border: `1px solid ${color.accent}`, borderRadius: radius.sm, cursor: "pointer", fontWeight: 600 },
  btnDanger: { padding: "2px 6px", background: color.dangerBg, color: color.onDanger, border: `1px solid ${color.dangerBorder}`, borderRadius: radius.sm, cursor: "pointer", fontSize: font.size.sm },
  err: { color: color.danger, fontSize: font.size.sm },
  footerInfo: { padding: `${space.xs}px ${space.md}px`, borderTop: `1px solid ${color.border}`, color: color.textMuted, fontFamily: font.mono, fontSize: font.size.sm },
  main: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column" },
  stage: { position: "relative", flex: 1, minHeight: 0, overflow: "hidden" },
  canvas: { position: "absolute", inset: 0, display: "block" },
  readout: { height: 24, flexShrink: 0, display: "flex", alignItems: "center", padding: `0 ${space.md}px`, background: color.chrome, borderTop: `1px solid ${color.border}`, fontFamily: font.mono, fontSize: font.size.sm, color: color.textMuted, overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" },
  backdrop: { position: "fixed", inset: 0, zIndex: 90, background: color.backdrop, display: "flex", alignItems: "center", justifyContent: "center" },
  modal: { width: 520, background: color.surface, border: `1px solid ${color.border}`, borderRadius: radius.md, display: "flex", flexDirection: "column" },
  textarea: { height: 260, margin: space.md, padding: space.sm, background: color.bg, color: color.text, border: `1px solid ${color.border}`, fontFamily: font.mono, fontSize: font.size.sm },
  modalFoot: { display: "flex", justifyContent: "flex-end", padding: `0 ${space.md}px ${space.md}px` },
} satisfies Record<string, CSSProperties>;
