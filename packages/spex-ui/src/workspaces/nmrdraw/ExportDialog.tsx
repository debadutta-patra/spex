// ExportDialog: publication vector export (SVG, PDF 1.4, PostScript EPS Level 2)
// preserving exact active contours, colors, ticks, peaks, edge projections, and
// multi-spectrum overlays (File ▸ Print/Export…, P; P2-04). A 1D file's plot is
// exported as its traces, without the options that need a plane.

import {
  exportSvg,
  exportVector,
  prepareVectorScene,
  type Rgba,
  type ThemeName,
  type TraceVectorExportScene,
  type VectorExportFormat,
  type VectorExportLayer,
  type VectorExportProjections,
  type VectorExportScene,
  type VectorExportTrace,
} from "@spex/canvas";
import { type CSSProperties, useMemo, useState } from "react";

import { color, font, radius, space } from "../../shell/tokens";

type PageOption = "widthPt" | "heightPt" | "lineWidth" | "fontSize" | "background" | "foreground";

/** A plane to export; the dialog adds the page. */
export type PlaneExportBase = Omit<VectorExportScene, PageOption | "includePeaks" | "includeLabels" | "projections">;

/** A 1D file's plot to export; its colours depend on the page. */
export interface TraceExportBase extends Omit<TraceVectorExportScene, PageOption | "traces"> {
  traces: readonly (Omit<VectorExportTrace, "color"> & { color: Record<ThemeName, Rgba> })[];
}

export interface ExportDialogProps {
  open: boolean;
  onClose(): void;
  title?: string;
  baseScene: PlaneExportBase | TraceExportBase | null;
  availableProjections?: VectorExportProjections | undefined;
  /** Optional hook to supply extra layers (e.g. from OverlayWorkspace). */
  extraLayers?: readonly VectorExportLayer[];
}

const PAGE_PRESETS = {
  standard: { label: "Standard (640 × 480 pt)", w: 640, h: 480 },
  a4: { label: "A4 Landscape (842 × 595 pt)", w: 842, h: 595 },
  letter: { label: "Letter Landscape (792 × 612 pt)", w: 792, h: 612 },
  square: { label: "Square (540 × 540 pt)", w: 540, h: 540 },
} as const;

type PagePresetKey = keyof typeof PAGE_PRESETS | "custom";

function triggerDownload(filename: string, data: string | Uint8Array, mime: string): void {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ExportDialog({
  open,
  onClose,
  title = "Export Publication Vector",
  baseScene,
  availableProjections,
  extraLayers,
}: ExportDialogProps) {
  const [format, setFormat] = useState<VectorExportFormat>("svg");
  const [preset, setPreset] = useState<PagePresetKey>("standard");
  const [widthText, setWidthText] = useState("640");
  const [heightText, setHeightText] = useState("480");
  const [lineWidthText, setLineWidthText] = useState("0.9");
  const [fontSizeText, setFontSizeText] = useState("10");
  const [lightTheme, setLightTheme] = useState(true);
  const [includePeaks, setIncludePeaks] = useState(true);
  const [includeLabels, setIncludeLabels] = useState(true);
  const [includeProjections, setIncludeProjections] = useState(true);
  const [status, setStatus] = useState<string | null>(null);

  const widthPt = Math.max(120, Number(widthText) || 640);
  const heightPt = Math.max(120, Number(heightText) || 480);
  const lineWidth = Math.max(0.2, Number(lineWidthText) || 0.9);
  const fontSize = Math.max(6, Number(fontSizeText) || 10);

  const scene: VectorExportScene | TraceVectorExportScene | null = useMemo(() => {
    if (!open || !baseScene) {
      return null;
    }
    const page = {
      widthPt,
      heightPt,
      lineWidth,
      fontSize,
      background: lightTheme ? "#ffffff" : "#0d1117",
      foreground: lightTheme ? "#111827" : "#e6edf3",
    };
    if (baseScene.kind === "trace1d") {
      const theme = lightTheme ? "light" : "dark";
      return { ...baseScene, ...page, traces: baseScene.traces.map((t) => ({ ...t, color: t.color[theme] })) };
    }
    const layers = extraLayers && extraLayers.length > 0 ? extraLayers : baseScene.layers;
    return {
      ...baseScene,
      ...page,
      layers,
      includePeaks,
      includeLabels,
      ...(includeProjections && availableProjections ? { projections: availableProjections } : {}),
    };
  }, [
    open,
    baseScene,
    extraLayers,
    widthPt,
    heightPt,
    lineWidth,
    fontSize,
    lightTheme,
    includePeaks,
    includeLabels,
    includeProjections,
    availableProjections,
  ]);

  const preview = useMemo(() => {
    if (!scene) {
      return null;
    }
    const prepared = prepareVectorScene(scene);
    const svg = exportSvg(scene);
    const points = prepared.contourGroups.reduce((n, g) => n + g.polylines.reduce((m, l) => m + l.points.length, 0), 0);
    return { svg, polylines: prepared.totalPolylines, points };
  }, [scene]);

  if (!open || !scene || !preview) {
    return null;
  }

  const plane = scene.kind !== "trace1d";
  const drawn = plane
    ? `${scene.layers.length} layer(s) • ${preview.polylines} polylines`
    : `${scene.traces.length} line(s) • ${preview.points} points`;

  const onPresetChange = (key: PagePresetKey) => {
    setPreset(key);
    if (key !== "custom") {
      setWidthText(String(PAGE_PRESETS[key].w));
      setHeightText(String(PAGE_PRESETS[key].h));
    }
  };

  const doDownload = () => {
    const out = exportVector(scene, format);
    const mime =
      format === "svg"
        ? "image/svg+xml;charset=utf-8"
        : format === "pdf"
          ? "application/pdf"
          : "application/postscript";
    const filename = `spex-spectrum.${format}`;
    triggerDownload(filename, out, mime);
    const sizeBytes = typeof out === "string" ? out.length : out.byteLength;
    setStatus(`Exported ${filename} (${preview.polylines} ${plane ? "contour polylines" : "lines"}, ${sizeBytes} bytes)`);
  };

  return (
    <div style={styles.backdrop} role="dialog" aria-label="Export Vector" data-testid="spex-export-dialog">
      <div style={styles.dialog} data-polylines={String(preview.polylines)}>
        <header style={styles.header}>
          <strong>{title}</strong>
          <button type="button" style={styles.btn} onClick={onClose}>
            Done
          </button>
        </header>

        <div style={styles.content}>
          <div style={styles.controls}>
            <label style={styles.field}>
              <span>Format</span>
              <select aria-label="Export format" style={styles.select} value={format} onChange={(e) => setFormat(e.target.value as VectorExportFormat)}>
                <option value="svg">SVG (Scalable Vector Graphics)</option>
                <option value="pdf">PDF (Vector PDF 1.4)</option>
                <option value="eps">EPS (PostScript Level 2)</option>
              </select>
            </label>

            <label style={styles.field}>
              <span>Page Size</span>
              <select aria-label="Page size" style={styles.select} value={preset} onChange={(e) => onPresetChange(e.target.value as PagePresetKey)}>
                {Object.entries(PAGE_PRESETS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v.label}
                  </option>
                ))}
                <option value="custom">Custom…</option>
              </select>
            </label>

            <div style={styles.row}>
              <label style={styles.mini}>
                <span>Width (pt)</span>
                <input
                  aria-label="Export width"
                  style={styles.numInput}
                  value={widthText}
                  onChange={(e) => {
                    setPreset("custom");
                    setWidthText(e.target.value);
                  }}
                />
              </label>
              <label style={styles.mini}>
                <span>Height (pt)</span>
                <input
                  aria-label="Export height"
                  style={styles.numInput}
                  value={heightText}
                  onChange={(e) => {
                    setPreset("custom");
                    setHeightText(e.target.value);
                  }}
                />
              </label>
            </div>

            <div style={styles.row}>
              <label style={styles.mini}>
                <span>Line width</span>
                <input aria-label="Line width" style={styles.numInput} value={lineWidthText} onChange={(e) => setLineWidthText(e.target.value)} />
              </label>
              <label style={styles.mini}>
                <span>Font size</span>
                <input aria-label="Font size" style={styles.numInput} value={fontSizeText} onChange={(e) => setFontSizeText(e.target.value)} />
              </label>
            </div>

            <label style={styles.check}>
              <input type="checkbox" checked={lightTheme} onChange={(e) => setLightTheme(e.target.checked)} />
              <span>White publication background</span>
            </label>
            {plane && (
              <>
                <label style={styles.check}>
                  <input type="checkbox" checked={includePeaks} onChange={(e) => setIncludePeaks(e.target.checked)} />
                  <span>Include peak markers</span>
                </label>
                <label style={styles.check}>
                  <input type="checkbox" checked={includeLabels} onChange={(e) => setIncludeLabels(e.target.checked)} />
                  <span>Include peak labels</span>
                </label>
                <label style={styles.check}>
                  <input
                    type="checkbox"
                    checked={includeProjections}
                    disabled={!availableProjections}
                    onChange={(e) => setIncludeProjections(e.target.checked)}
                  />
                  <span>Include 1D edge projections</span>
                </label>
              </>
            )}

            <div style={styles.meta}>{drawn}</div>
            {status && (
              <div style={styles.status} data-testid="spex-export-status">
                {status}
              </div>
            )}

            <button type="button" style={styles.btnPrimary} onClick={doDownload}>
              Download .{format.toUpperCase()}
            </button>
          </div>

          <div style={styles.previewBox} data-testid="spex-export-preview">
            <img
              alt="Vector export preview"
              style={styles.previewImg}
              src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(preview.svg)}`}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

const styles = {
  backdrop: { position: "fixed", inset: 0, zIndex: 85, background: color.backdrop, display: "flex", alignItems: "center", justifyContent: "center" },
  dialog: { width: 820, maxWidth: "95vw", maxHeight: "90vh", background: color.surface, border: `1px solid ${color.border}`, borderRadius: radius.md, display: "flex", flexDirection: "column", color: color.text, fontFamily: font.ui, fontSize: font.size.md },
  header: { display: "flex", justifyContent: "space-between", alignItems: "center", padding: `${space.sm}px ${space.md}px`, background: color.chrome, borderBottom: `1px solid ${color.border}` },
  content: { display: "flex", gap: space.md, padding: space.md, minHeight: 0, flex: 1, overflow: "auto" },
  controls: { width: 250, flexShrink: 0, display: "flex", flexDirection: "column", gap: space.sm },
  field: { display: "flex", flexDirection: "column", gap: 3, fontSize: font.size.sm },
  row: { display: "flex", gap: space.sm },
  mini: { flex: 1, display: "flex", flexDirection: "column", gap: 3, fontSize: font.size.sm },
  select: { padding: "3px 6px", background: color.bg, color: color.text, border: `1px solid ${color.border}`, borderRadius: radius.sm },
  numInput: { width: "100%", boxSizing: "border-box", padding: "3px 6px", background: color.bg, color: color.text, border: `1px solid ${color.border}`, borderRadius: radius.sm, fontFamily: font.mono },
  check: { display: "flex", alignItems: "center", gap: 6, fontSize: font.size.sm, cursor: "pointer" },
  meta: { color: color.textMuted, fontFamily: font.mono, fontSize: font.size.sm },
  status: { color: color.code, fontFamily: font.mono, fontSize: font.size.sm },
  btn: { padding: "3px 10px", background: color.chrome, color: color.text, border: `1px solid ${color.border}`, borderRadius: radius.sm, cursor: "pointer" },
  btnPrimary: { padding: "6px 12px", background: color.accent, color: color.onAccent, border: `1px solid ${color.accent}`, borderRadius: radius.sm, cursor: "pointer", fontWeight: 600 },
  previewBox: { flex: 1, minHeight: 340, background: color.inset, border: `1px solid ${color.border}`, borderRadius: radius.sm, display: "flex", alignItems: "center", justifyContent: "center", padding: space.sm, overflow: "hidden" },
  previewImg: { maxWidth: "100%", maxHeight: "100%", objectFit: "contain", boxShadow: `0 4px 16px ${color.shadow}` },
} satisfies Record<string, CSSProperties>;
