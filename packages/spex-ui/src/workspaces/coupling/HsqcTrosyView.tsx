// Couplings and RDCs from HSQC and TROSY spectra: a TROSY peak lies J/2 from
// its HSQC peak, so twice the distance is J, or J + D in an aligned sample.

import { type HsqcTrosyResult, loadDsp, type PeakCoord } from "@spex/dsp-wasm";
import type { AxisMetadata, PlaneFrame, SpectrumDataProvider, SpectrumMetadata } from "@spex/protocol";
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { inks } from "../../shell/inks";
import { PathField } from "../../shell/PathField";
import { color, font, PALETTE, radius, space } from "../../shell/tokens";
import { useTheme } from "../../state/react";
import { unless, useLimits } from "../../state/limits";
import {
  choosePeak,
  type CouplingRow,
  expectedAt,
  nearby,
  type Peaks,
  type SampleName,
  type SpectrumName,
  toGdb,
  toRows,
} from "./hsqc-trosy";
import { gdbToPeaks, isAssigned, messageOf, parseJRange, parsePercent, shortList, strongHeight, withoutWeak } from "./peaks";

type SpectrumKey = "isoHsqc" | "isoTrosy" | "alnHsqc" | "alnTrosy";

const SPECTRA: Array<{ key: SpectrumKey; label: string; sample: SampleName; spectrum: SpectrumName }> = [
  { key: "isoHsqc", label: "HSQC", sample: "isotropic", spectrum: "hsqc" },
  { key: "isoTrosy", label: "TROSY", sample: "isotropic", spectrum: "trosy" },
  { key: "alnHsqc", label: "Aligned HSQC", sample: "aligned", spectrum: "hsqc" },
  { key: "alnTrosy", label: "Aligned TROSY", sample: "aligned", spectrum: "trosy" },
];

interface Inputs {
  files: Record<SpectrumKey, string>;
  /** Peak tables; empty ones are picked. */
  tables: Record<SpectrumKey, string>;
  /** Assigned peaks of the isotropic HSQC. */
  assigned: string;
  jMin: string;
  jMax: string;
  maxRdc: string;
  weakest: string;
}

const EMPTY = { isoHsqc: "", isoTrosy: "", alnHsqc: "", alnTrosy: "" };
const DEFAULTS: Inputs = { files: EMPTY, tables: EMPTY, assigned: "", jMin: "60", jMax: "130", maxRdc: "40", weakest: "5" };

/** One spectrum as drawn. */
interface Layer {
  plane: PlaneFrame;
  x: AxisMetadata;
  y: AxisMetadata;
  /** Height drawn at full colour. */
  full: number;
}

interface Loaded {
  result: HsqcTrosyResult;
  reference: Map<number, PeakCoord>;
  peaks: Peaks;
  layers: Partial<Record<SpectrumKey, Layer>>;
  obsMhz: [number, number];
}

const WIDTH = 480;
const HEIGHT = 360;
/** Half the ppm range shown around one residue. */
const ZOOM: [number, number] = [0.3, 2];
/** Names are written while there are few enough to read. */
const MAX_LABELS = 20;

interface View {
  left: number;
  right: number;
  bottom: number;
  top: number;
}

const ppmAt = (axis: AxisMetadata, i: number) => (axis.origHz + (axis.swHz * (axis.size - 1 - i)) / axis.size) / axis.obsMhz;
const pointAt = (axis: AxisMetadata, ppm: number) => axis.size - 1 - ((ppm * axis.obsMhz - axis.origHz) * axis.size) / axis.swHz;

/** The strongest point under each pixel, from 0 to 1. */
function rasterize({ plane, x, y, full }: Layer, view: View): Float32Array {
  const out = new Float32Array(WIDTH * HEIGHT);
  const span = (axis: AxisMetadata, from: number, to: number, pixels: number) =>
    Array.from({ length: pixels }, (_, k): [number, number] => {
      const a = Math.round(pointAt(axis, from + ((to - from) * k) / pixels));
      const b = Math.round(pointAt(axis, from + ((to - from) * (k + 1)) / pixels));
      return [Math.max(0, a), Math.min(axis.size, Math.max(a + 1, b))];
    });
  const cols = span(x, view.left, view.right, WIDTH);
  const rows = span(y, view.bottom, view.top, HEIGHT);
  rows.forEach(([y0, y1], r) => {
    cols.forEach(([x0, x1], c) => {
      let most = 0;
      for (let iy = y0; iy < y1; iy++) {
        for (let ix = x0; ix < x1; ix++) {
          most = Math.max(most, plane.data[iy * plane.width + ix] ?? 0);
        }
      }
      out[(HEIGHT - 1 - r) * WIDTH + c] = Math.min(1, most / full);
    });
  });
  return out;
}

export interface HsqcTrosyViewProps {
  provider: SpectrumDataProvider;
  /** Hidden, the view keeps what is loaded. */
  active: boolean;
  setStatus(text: string): void;
}

export function HsqcTrosyView({ provider, active, setStatus }: HsqcTrosyViewProps) {
  const limits = useLimits();
  const [inputs, setInputs] = useState(DEFAULTS);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [rows, setRows] = useState<CouplingRow[]>([]);
  const [shown, setShown] = useState<SampleName>("isotropic");
  const [focus, setFocus] = useState<number | null>(null);
  const [exportPath, setExportPath] = useState("rdc_hsqc_trosy.tab");
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const edit = (change: Partial<Inputs>) => setInputs((prev) => ({ ...prev, ...change }));

  const load = async () => {
    const { files, tables, assigned } = inputs;
    if (!files.isoHsqc || !files.isoTrosy) {
      throw new Error("Choose the HSQC and TROSY spectra of the isotropic sample");
    }
    if (!files.alnHsqc !== !files.alnTrosy) {
      throw new Error("RDCs need both spectra of the aligned sample, HSQC and TROSY");
    }
    const limits = parseJRange(inputs.jMin, inputs.jMax, inputs.maxRdc);
    const weakest = parsePercent(inputs.weakest);
    const used = SPECTRA.filter(({ key }) => files[key]);
    const [dsp, metas, assignedTable] = await Promise.all([
      loadDsp(),
      Promise.all(used.map(({ key }) => provider.openSpectrum(files[key]))),
      assigned ? provider.readGdbTable(assigned) : null,
    ]);
    const axes = metas.map((meta, i): [AxisMetadata, AxisMetadata] => {
      const [x, y] = meta.axes;
      if (!x || !y || !(x.obsMhz > 0 && y.obsMhz > 0)) {
        throw new Error(`${files[used[i]!.key]} is not a calibrated 2D spectrum`);
      }
      return [x, y];
    });
    const obsMhz: [number, number] = [axes[0]![0].obsMhz, axes[0]![1].obsMhz];
    axes.forEach((pair, i) => {
      if (pair.some((axis, k) => Math.abs(axis.obsMhz / obsMhz[k]! - 1) > 0.001)) {
        throw new Error(`${files[used[i]!.key]} has other nuclei or another field than ${files.isoHsqc}`);
      }
    });
    const read = async (meta: SpectrumMetadata, i: number) => {
      const table = tables[used[i]!.key];
      const y = axes[i]![1];
      return table
        ? gdbToPeaks(await provider.readGdbTable(table), y)
        : withoutWeak(gdbToPeaks(await provider.pickPeaks(meta.id, { pickNegative: false }), y), weakest);
    };
    const [lists, planes] = await Promise.all([
      Promise.all(metas.map(read)),
      Promise.all(
        metas.map((meta) =>
          provider.fetchPlane(meta.id, { xAxis: 0, yAxis: 1, fixedIndices: [0, 0, 0, 0], component: "real" }),
        ),
      ),
    ]);
    const peaks: Peaks = { isotropic: { hsqc: [], trosy: [] }, aligned: { hsqc: [], trosy: [] } };
    const layers: Loaded["layers"] = {};
    used.forEach(({ key, sample, spectrum }, i) => {
      const list = lists[i]!;
      const plane = planes[i]!;
      peaks[sample][spectrum] = list;
      const full = strongHeight(list) || plane.data.reduce((m, v) => Math.max(m, v), 1e-9);
      layers[key] = { plane, x: axes[i]![0], y: axes[i]![1], full };
    });
    const reference = assignedTable ? gdbToPeaks(assignedTable).filter((p) => isAssigned(p.assignment)) : [];
    if (assignedTable && reference.length === 0) {
      throw new Error(`${assigned} has no assignments (ASS)`);
    }
    const result = dsp.matchHsqcTrosy(
      { reference, isotropic: peaks.isotropic, aligned: files.alnHsqc ? peaks.aligned : null },
      { xObsMhz: obsMhz[0], yObsMhz: obsMhz[1], ...limits },
    );
    const followed = reference.length > 0 ? reference : peaks.isotropic.hsqc;
    return { result, reference: new Map(followed.map((p) => [p.index, p])), peaks, layers, obsMhz };
  };

  const run = () => {
    setBusy(true);
    setStatus("Finding the TROSY partner of each HSQC peak…");
    load()
      .then((next) => {
        if (!alive.current) return;
        const found = toRows(next.result.rows, next.peaks);
        setLoaded(next);
        setRows(found);
        setFocus(null);
        setShown("isotropic");
        setStatus(summary(found, next.result));
      })
      .catch((err: unknown) => {
        if (!alive.current) return;
        setLoaded(null);
        setRows([]);
        setStatus(`Error: ${messageOf(err)}`);
      })
      .finally(() => {
        if (alive.current) setBusy(false);
      });
  };

  const focusRow = rows.find((r) => r.id === focus);
  const centre = focusRow?.[shown].hsqc ?? focusRow?.[shown].trosy ?? null;
  const layers = loaded?.layers;
  const hsqcLayer = layers?.[shown === "isotropic" ? "isoHsqc" : "alnHsqc"];
  const trosyLayer = layers?.[shown === "isotropic" ? "isoTrosy" : "alnTrosy"];
  const view = useMemo((): View | null => {
    if (!hsqcLayer) return null;
    if (centre) {
      return { left: centre.xPpm + ZOOM[0], right: centre.xPpm - ZOOM[0], bottom: centre.yPpm + ZOOM[1], top: centre.yPpm - ZOOM[1] };
    }
    const { x, y } = hsqcLayer;
    return { left: ppmAt(x, 0), right: ppmAt(x, x.size - 1), bottom: ppmAt(y, 0), top: ppmAt(y, y.size - 1) };
  }, [hsqcLayer, centre]);
  const theme = useTheme();
  // Drawn again only for another view or theme, not for every change in the table.
  const picture = useMemo(() => {
    if (!active || !view || !hsqcLayer || !trosyLayer) return null;
    const blue = rasterize(hsqcLayer, view);
    const red = rasterize(trosyLayer, view);
    const image = new ImageData(WIDTH, HEIGHT);
    for (let i = 0; i < blue.length; i++) {
      const b = blue[i]! < 0.08 ? 0 : blue[i]!;
      const r = red[i]! < 0.08 ? 0 : red[i]!;
      const rgb = theme === "light" ? inks(r, b) : [13 + 242 * r, 17 + 130 * b + 70 * r * (1 - b), 23 + 232 * b];
      image.data.set(rgb, 4 * i);
      image.data[4 * i + 3] = 255;
    }
    return image;
  }, [active, view, hsqcLayer, trosyLayer, theme]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    if (!picture || !view) return;
    ctx.putImageData(picture, 0, 0);
    const toPx = (p: PeakCoord): [number, number] => [
      ((p.xPpm - view.left) / (view.right - view.left)) * WIDTH,
      (1 - (p.yPpm - view.bottom) / (view.top - view.bottom)) * HEIGHT,
    ];
    ctx.lineWidth = 1.5;
    ctx.font = "11px monospace";
    const inside = ([x, y]: [number, number]) => x >= 0 && x <= WIDTH && y >= 0 && y <= HEIGHT;
    const lines = rows.flatMap((row) => {
      const { hsqc, trosy, uncertain } = row[shown];
      return hsqc && trosy && inside(toPx(hsqc)) ? [{ row, from: toPx(hsqc), to: toPx(trosy), uncertain }] : [];
    });
    for (const { row, from, to, uncertain } of lines) {
      ctx.strokeStyle = ctx.fillStyle = PALETTE[theme][row.id === focus ? "focus" : uncertain ? "doubt" : "mark"];
      ctx.beginPath();
      ctx.moveTo(...from);
      ctx.lineTo(...to);
      ctx.stroke();
      if (lines.length <= MAX_LABELS || row.id === focus) {
        ctx.fillText(row.assignment, to[0] + 5, to[1]);
      }
    }
  }, [picture, view, rows, shown, focus, theme]);

  const choose = useCallback(
    (id: number, sample: SampleName, spectrum: SpectrumName, value: string) => {
      if (!loaded) return;
      const peak = value === "" ? null : (loaded.peaks[sample][spectrum][Number(value)] ?? null);
      setRows((prev) =>
        prev.map((r) => (r.id === id ? choosePeak(r, sample, spectrum, peak, loaded.obsMhz[1], loaded.result.yWay) : r)),
      );
    },
    [loaded],
  );

  const hasAligned = !!loaded?.layers.alnHsqc;
  // Each row offers its neighbours: typing in the fields must not draw them again.
  const tableRows = useMemo(() => {
    if (!loaded) return null;
    const typicalJ = medianJ(rows) ?? 93;
    const select = (row: CouplingRow, sample: SampleName, spectrum: SpectrumName) => {
      const list = loaded.peaks[sample][spectrum];
      const chosen = row[sample][spectrum];
      const at = expectedAt(row, sample, spectrum, loaded.reference.get(row.id), loaded.result, loaded.obsMhz, typicalJ);
      return (
        <select
          value={chosen ? list.indexOf(chosen) : ""}
          title={`${sample} ${spectrum.toUpperCase()} peak`}
          data-testid={`hsqctrosy-${sample}-${spectrum}-${row.assignment}`}
          onChange={(e) => choose(row.id, sample, spectrum, e.target.value)}
          style={styles.select}
        >
          <option value="">—</option>
          {nearby(list, at, chosen).map((p) => (
            <option key={list.indexOf(p)} value={list.indexOf(p)}>
              #{p.index} ({p.xPpm.toFixed(2)}, {p.yPpm.toFixed(2)})
            </option>
          ))}
        </select>
      );
    };
    return rows.map((row) => {
      const doubt = row.isotropic.uncertain || row.aligned.uncertain;
      return (
        <tr key={row.id} data-testid={`hsqctrosy-row-${row.assignment}`} data-uncertain={doubt} style={doubt ? styles.doubt : undefined}>
          <td>
            <button
              type="button"
              style={{ ...styles.name, ...(row.id === focus ? styles.nameOn : {}) }}
              aria-pressed={row.id === focus}
              title={doubt ? "Uncertain: other peaks fit nearly as well. Click to look at it" : "Click to look at it"}
              onClick={() => setFocus((prev) => (prev === row.id ? null : row.id))}
            >
              {row.assignment}
              {doubt ? " ?" : ""}
              {row.isotropic.manual || row.aligned.manual ? " *" : ""}
            </button>
          </td>
          <td data-testid={`hsqctrosy-j-${row.assignment}`}>{row.isotropic.jHz?.toFixed(2) ?? "—"}</td>
          <td>
            {select(row, "isotropic", "hsqc")} {select(row, "isotropic", "trosy")}
          </td>
          {hasAligned && (
            <>
              <td data-testid={`hsqctrosy-jaln-${row.assignment}`}>{row.aligned.jHz?.toFixed(2) ?? "—"}</td>
              <td>
                {select(row, "aligned", "hsqc")} {select(row, "aligned", "trosy")}
              </td>
              <td data-testid={`hsqctrosy-rdc-${row.assignment}`}>{row.rdcHz?.toFixed(2) ?? "—"}</td>
            </>
          )}
        </tr>
      );
    });
  }, [rows, loaded, hasAligned, focus, choose]);

  const save = () => {
    provider
      .writeGdbTable(exportPath, toGdb(rows))
      .then(() => setStatus(`Exported ${rows.length} residues to ${exportPath}`))
      .catch((err: unknown) => setStatus(`Error: ${messageOf(err)}`));
  };

  return (
    <div style={{ ...styles.root, display: active ? "flex" : "none" }} data-testid="hsqctrosy-view">
      <div style={styles.inputs}>
        <div style={styles.grid}>
          {SPECTRA.map(({ key, label }) => (
            <span key={key} style={styles.pair}>
              <PathField
                label={label}
                value={inputs.files[key]}
                // A new spectrum starts without the last one's peaks.
                onCommit={(v) => edit({ files: { ...inputs.files, [key]: v }, tables: { ...inputs.tables, [key]: "" } })}
                provider={provider}
                placeholder={key.startsWith("aln") ? "none: no RDCs" : undefined}
                testId={`hsqctrosy-${key}`}
              />
              <PathField
                label="peaks"
                value={inputs.tables[key]}
                onCommit={(v) => edit({ tables: { ...inputs.tables, [key]: v } })}
                provider={provider}
                placeholder="pick automatically"
                testId={`hsqctrosy-${key}-tab`}
                title="Peak table (.tab). With assignments (ASS), peaks are followed by name instead of by position"
              />
            </span>
          ))}
        </div>
        <PathField
          label="Assigned peaks"
          value={inputs.assigned}
          onCommit={(assigned) => edit({ assigned })}
          provider={provider}
          placeholder="none"
          testId="hsqctrosy-assigned"
          title="Peak table (.tab) of the isotropic HSQC with assignments (ASS). Its referencing may differ: one shift per spectrum is found and taken out"
        />
        <PathField label="J from" value={inputs.jMin} onCommit={(jMin) => edit({ jMin })} width={40} testId="hsqctrosy-j-min" />
        <PathField label="to" value={inputs.jMax} onCommit={(jMax) => edit({ jMax })} width={40} testId="hsqctrosy-j-max" title="Hz" />
        <PathField label="RDC up to ±" value={inputs.maxRdc} onCommit={(maxRdc) => edit({ maxRdc })} width={40} testId="hsqctrosy-max-rdc" title="Hz" />
        <PathField
          label="Weakest peak %"
          value={inputs.weakest}
          onCommit={(weakest) => edit({ weakest })}
          width={40}
          testId="hsqctrosy-weakest"
          title="Picked peaks below this share of the tenth strongest are left out"
        />
        <button type="button" disabled={busy} data-testid="hsqctrosy-load" onClick={run}>
          Load and match
        </button>
        {rows.length > 0 && (
          <>
            <PathField label="Table" value={exportPath} onCommit={setExportPath} testId="hsqctrosy-export-path" />
            <button type="button" {...unless(limits.edit)} data-testid="hsqctrosy-export" onClick={save}>
              Export .tab
            </button>
          </>
        )}
      </div>
      <div style={styles.split}>
        <div style={styles.canvasWrap}>
          <canvas ref={canvasRef} data-testid="hsqctrosy-canvas" style={styles.canvas} />
          <div style={styles.legend}>
            <span style={{ color: color.series1 }}>HSQC</span> <span style={{ color: color.danger }}>TROSY</span>
            {hasAligned && (
              <select value={shown} data-testid="hsqctrosy-shown" onChange={(e) => setShown(e.target.value as SampleName)} style={styles.select}>
                <option value="isotropic">Isotropic sample</option>
                <option value="aligned">Aligned sample</option>
              </select>
            )}
            {focusRow && (
              <button type="button" onClick={() => setFocus(null)}>
                Show all
              </button>
            )}
          </div>
        </div>
        <div style={styles.tableWrap}>
          {rows.length > 0 ? (
            <table style={styles.table} data-testid="hsqctrosy-table">
              <thead>
                <tr>
                  <th>Ass</th>
                  <th>J (Hz)</th>
                  <th>HSQC and TROSY peak</th>
                  {hasAligned && (
                    <>
                      <th>J+D (Hz)</th>
                      <th>Aligned HSQC and TROSY peak</th>
                      <th title="J+D minus J, both as sizes of the splitting">RDC (Hz)</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody>{tableRows}</tbody>
            </table>
          ) : (
            <p style={{ color: color.textMuted, fontSize: font.size.sm }}>
              Choose an HSQC and a TROSY of the same sample to measure J. Add the same pair of the aligned sample for RDCs, and a table of
              assigned peaks to name the residues.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function medianJ(rows: CouplingRow[]): number | null {
  const j = rows.flatMap((r) => (r.isotropic.jHz === null ? [] : [r.isotropic.jHz])).sort((a, b) => a - b);
  return j[j.length >> 1] ?? null;
}

function summary(rows: CouplingRow[], result: HsqcTrosyResult): string {
  const aligned = !!result.alignedShift;
  const value = (r: CouplingRow) => (aligned ? r.rdcHz : r.isotropic.jHz);
  const missing = rows.filter((r) => value(r) === null).map((r) => r.assignment);
  const uncertain = rows.filter((r) => value(r) !== null && (r.isotropic.uncertain || r.aligned.uncertain)).length;
  const j = medianJ(rows);
  return [
    `${rows.length - missing.length} ${aligned ? "RDCs" : "couplings"}`,
    uncertain > 0 ? `${uncertain} uncertain (?)` : "",
    missing.length > 0 ? `none for ${shortList(missing)}` : "",
    j === null ? "" : `median J ${j.toFixed(1)} Hz`,
  ]
    .filter(Boolean)
    .join("; ");
}

const styles = {
  root: { flex: 1, minHeight: 0, flexDirection: "column" },
  inputs: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: space.md,
    padding: `${space.sm}px ${space.md}px`,
    background: color.surface,
    borderBottom: `1px solid ${color.border}`,
  },
  grid: { display: "flex", flexWrap: "wrap", gap: space.md, flexBasis: "100%" },
  pair: { display: "inline-flex", gap: 6 },
  split: { flex: 1, minHeight: 0, display: "flex", gap: space.md, padding: space.md },
  canvasWrap: { display: "flex", flexDirection: "column", gap: 6 },
  canvas: { width: WIDTH, height: HEIGHT, borderRadius: 6, border: `1px solid ${color.border}`, background: color.inset },
  legend: { display: "flex", alignItems: "center", gap: space.md, fontSize: font.size.sm },
  tableWrap: {
    flex: 1,
    minWidth: 0,
    background: color.surface,
    border: `1px solid ${color.border}`,
    borderRadius: radius.md,
    padding: space.md,
    overflow: "auto",
  },
  table: { width: "100%", borderCollapse: "collapse", fontSize: font.size.sm },
  doubt: { color: color.doubt },
  name: { background: "transparent", color: "inherit", border: "1px solid transparent", borderRadius: radius.sm, cursor: "pointer", padding: "1px 4px", font: "inherit" },
  nameOn: { border: `1px solid ${color.chosen}` },
  select: {
    background: color.bg,
    color: color.text,
    border: `1px solid ${color.border}`,
    borderRadius: radius.sm,
    padding: "2px 4px",
    fontSize: font.size.sm,
  },
} satisfies Record<string, CSSProperties>;
