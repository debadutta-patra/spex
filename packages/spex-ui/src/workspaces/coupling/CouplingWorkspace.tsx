// CouplingWorkspace: IP/AP Doublet & RDC Pairing (`ipap.tcl`) and COSY ACME
// Constrained Multiplet Fitting (`acme2D`) — P3-03.

import {
  type AcmeFitResult,
  type IpapOrder,
  type IpapPair,
  loadDsp,
  type PeakCoord,
} from "@spex/dsp-wasm";
import type { GdbTable, SpectrumDataProvider } from "@spex/protocol";
import { type CSSProperties, useCallback, useEffect, useRef, useState } from "react";

import { color, font, radius, space } from "../../shell/tokens";

export interface CouplingWorkspaceProps {
  provider: SpectrumDataProvider;
  debugHandle?: boolean | undefined;
}

export interface CouplingDebugHandle {
  mode(): CouplingMode;
  setMode(m: CouplingMode): void;
  pairs(): IpapPair[];
  rePair(pairId: number, newDifIndex: number): void;
  exportTab(path: string): Promise<void>;
  acme(): AcmeFitResult | null;
}

declare global {
  interface Window {
    spexCoupling?: CouplingDebugHandle;
  }
}

export type CouplingMode = "ipap" | "acme";

const SUM_ISO_SPEC = "ipap/sum_iso.ft2";
const DIF_ISO_SPEC = "ipap/dif_iso.ft2";
const SUM_ISO_TAB = "ipap/sum_iso.tab";
const DIF_ISO_TAB = "ipap/dif_iso.tab";
const SUM_ALN_TAB = "ipap/sum_aln.tab";
const DIF_ALN_TAB = "ipap/dif_aln.tab";
const COSY_ACME_SPEC = "ipap/cosy_acme.ft2";

function gdbToPeaks(table: GdbTable): PeakCoord[] {
  const idxCol = table.vars.indexOf("INDEX");
  const assCol = table.vars.indexOf("ASS");
  const xCol = table.vars.indexOf("X_PPM");
  const yCol = table.vars.indexOf("Y_PPM");
  const hCol = table.vars.indexOf("HEIGHT");
  return table.rows.map((row, i) => ({
    index: Number(row[idxCol] ?? i + 1),
    assignment: String(row[assCol] ?? `P${i + 1}`),
    xPpm: Number(row[xCol] ?? 0),
    yPpm: Number(row[yCol] ?? 0),
    height: Number(row[hCol] ?? 1e5),
  }));
}

export function CouplingWorkspace({ provider, debugHandle = false }: CouplingWorkspaceProps) {
  const [mode, setMode] = useState<CouplingMode>("ipap");
  const [order, setOrder] = useState<IpapOrder>("sumDif");
  const [yObsMhz, setYObsMhz] = useState(60.818);
  const [sumPeaks, setSumPeaks] = useState<PeakCoord[]>([]);
  const [difPeaks, setDifPeaks] = useState<PeakCoord[]>([]);
  const [pairs, setPairs] = useState<IpapPair[]>([]);
  const [status, setStatus] = useState("Loading IP/AP spectra…");
  const [exportPath, setExportPath] = useState("ipap/rdc_export.tab");

  // 2D plane data for IP/AP overlay visualization
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const planesRef = useRef<{
    nx: number;
    ny: number;
    sum: Float32Array;
    dif: Float32Array;
    xLeft: number;
    xRight: number;
    yBottom: number;
    yTop: number;
  } | null>(null);

  // COSY ACME state
  const [acmeResult, setAcmeResult] = useState<AcmeFitResult | null>(null);
  const acmeCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const loadIpap = useCallback(
    async (signOrder: IpapOrder) => {
      try {
        setStatus("Loading IP/AP planes & peak tables…");
        const [sumMeta, difMeta, sumTab, difTab, sumAln, difAln, dsp] = await Promise.all([
          provider.openSpectrum(SUM_ISO_SPEC),
          provider.openSpectrum(DIF_ISO_SPEC),
          provider.readGdbTable(SUM_ISO_TAB),
          provider.readGdbTable(DIF_ISO_TAB),
          provider.readGdbTable(SUM_ALN_TAB).catch(() => null),
          provider.readGdbTable(DIF_ALN_TAB).catch(() => null),
          loadDsp(),
        ]);

        const [sumPlane, difPlane] = await Promise.all([
          provider.fetchPlane(sumMeta.id, { xAxis: 0, yAxis: 1, fixedIndices: [0, 0, 0, 0], component: "real" }),
          provider.fetchPlane(difMeta.id, { xAxis: 0, yAxis: 1, fixedIndices: [0, 0, 0, 0], component: "real" }),
        ]);

        const axX = sumMeta.axes[0];
        const axY = sumMeta.axes[1];
        const obs = axY && axY.obsMhz > 0 ? axY.obsMhz : 60.818;
        setYObsMhz(obs);
        const xLeft = axX ? (axX.origHz + (axX.swHz * (sumPlane.width - 1)) / sumPlane.width) / axX.obsMhz : 10;
        const xRight = axX ? axX.origHz / axX.obsMhz : 7;
        const yBottom = axY ? (axY.origHz + (axY.swHz * (sumPlane.height - 1)) / sumPlane.height) / axY.obsMhz : 130;
        const yTop = axY ? axY.origHz / axY.obsMhz : 110;
        planesRef.current = {
          nx: sumPlane.width,
          ny: sumPlane.height,
          sum: sumPlane.data,
          dif: difPlane.data,
          xLeft,
          xRight,
          yBottom,
          yTop,
        };

        const sp = gdbToPeaks(sumTab);
        const dp = gdbToPeaks(difTab);
        setSumPeaks(sp);
        setDifPeaks(dp);

        const isoPaired = dsp.pairIpapDoublets(sp, dp, obs, 0.08, 60, 130, signOrder);
        if (sumAln && difAln) {
          const alnPaired = dsp.pairIpapDoublets(
            gdbToPeaks(sumAln),
            gdbToPeaks(difAln),
            obs,
            0.08,
            60,
            140,
            signOrder,
          );
          const alnMap = new Map(alnPaired.map((p) => [p.assignment, p.jHz]));
          for (const p of isoPaired) {
            const jAln = alnMap.get(p.assignment);
            if (jAln !== undefined) {
              p.rdcHz = jAln - p.jHz;
              p.drdcHz = 0.25;
            }
          }
        }
        setPairs(isoPaired);
        setStatus(`Paired ${isoPaired.length} IP/AP doublets (${signOrder})`);
      } catch (err) {
        setStatus(`Error: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [provider],
  );

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) void loadIpap(order);
    });
    return () => {
      active = false;
    };
  }, [loadIpap, order]);

  // Draw 2-layer IP/AP overlay + doublet brackets on canvas.
  useEffect(() => {
    const canvas = overlayCanvasRef.current;
    const pl = planesRef.current;
    if (!canvas || !pl) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const w = 480;
    const h = 360;
    canvas.width = w;
    canvas.height = h;
    ctx.fillStyle = "#0d1117";
    ctx.fillRect(0, 0, w, h);

    const { nx, ny, sum, dif, xLeft, xRight, yBottom, yTop } = pl;
    let maxV = 1e-9;
    for (let i = 0; i < sum.length; i++) {
      maxV = Math.max(maxV, Math.abs(sum[i] ?? 0), Math.abs(dif[i] ?? 0));
    }
    const cw = w / nx;
    const ch = h / ny;
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        const s = Math.max(0, (sum[iy * nx + ix] ?? 0) / maxV);
        const d = Math.max(0, (dif[iy * nx + ix] ?? 0) / maxV);
        if (s < 0.08 && d < 0.08) continue;
        const r = Math.min(255, Math.round(d * 255));
        const g = Math.min(255, Math.round((s * 0.65 + d * 0.35) * 200));
        const b = Math.min(255, Math.round(s * 255));
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fillRect(ix * cw, (ny - 1 - iy) * ch, Math.ceil(cw), Math.ceil(ch));
      }
    }

    // Draw doublet pairing brackets.
    const toPx = (xPpm: number, yPpm: number): [number, number] => {
      const fx = (xPpm - xLeft) / (xRight - xLeft);
      const fy = (yPpm - yBottom) / (yTop - yBottom);
      return [fx * w, (1 - fy) * h];
    };
    ctx.strokeStyle = "#facc15";
    ctx.lineWidth = 1.5;
    ctx.font = "11px monospace";
    ctx.fillStyle = "#fef08a";
    for (const p of pairs) {
      const [xs, ys] = toPx(p.xPpm, p.ySumPpm);
      const [xd, yd] = toPx(p.xPpm, p.yDifPpm);
      ctx.beginPath();
      ctx.moveTo(xs, ys);
      ctx.lineTo(xd, yd);
      ctx.stroke();
      ctx.fillText(`${p.assignment} (${p.jHz.toFixed(1)}Hz)`, xs + 6, 0.5 * (ys + yd));
    }
  }, [pairs]);

  const handleRePair = useCallback(
    (pairId: number, newDifIndex: number) => {
      const sign = order === "sumDif" ? 1 : -1;
      const newDif = difPeaks.find((d) => d.index === newDifIndex);
      if (!newDif) return;
      setPairs((prev) =>
        prev.map((p) => {
          if (p.id !== pairId) return p;
          const sp = sumPeaks.find((s) => s.index === p.sumIndex);
          const ySum = sp ? sp.yPpm : p.ySumPpm;
          const jHz = sign * (newDif.yPpm - ySum) * yObsMhz;
          return {
            ...p,
            difIndex: newDif.index,
            yDifPpm: newDif.yPpm,
            yMidPpm: 0.5 * (ySum + newDif.yPpm),
            jHz,
            manual: true,
          };
        }),
      );
      setStatus(`Re-paired doublet #${pairId} → DIF #${newDifIndex}`);
    },
    [difPeaks, sumPeaks, order, yObsMhz],
  );

  const exportTab = useCallback(
    async (targetPath: string) => {
      const table: GdbTable = {
        vars: ["INDEX", "ASS", "X_PPM", "Y_SUM_PPM", "Y_DIF_PPM", "Y_PPM", "J", "DJ", "RDC", "DRDC"],
        formats: ["%5d", "%-10s", "%8.3f", "%8.3f", "%8.3f", "%8.3f", "%8.3f", "%7.3f", "%8.3f", "%7.3f"],
        remarks: ["REMARK Exported by spex CouplingWorkspace (P3-03)"],
        data: [],
        rows: pairs.map((p) => [
          p.id,
          p.assignment,
          p.xPpm,
          p.ySumPpm,
          p.yDifPpm,
          p.yMidPpm,
          p.jHz,
          p.djHz,
          p.rdcHz ?? null,
          p.drdcHz ?? null,
        ]),
      };
      await provider.writeGdbTable(targetPath, table);
      setStatus(`Exported ${pairs.length} couplings to ${targetPath}`);
    },
    [pairs, provider],
  );

  const runAcmeFit = useCallback(async () => {
    try {
      setStatus("Fitting COSY ACME multiplet…");
      const [meta, dsp] = await Promise.all([provider.openSpectrum(COSY_ACME_SPEC), loadDsp()]);
      const plane = await provider.fetchPlane(meta.id, {
        xAxis: 0,
        yAxis: 1,
        fixedIndices: [0, 0, 0, 0],
        component: "real",
      });
      const axX = meta.axes[0];
      const axY = meta.axes[1];
      const xHz = new Float64Array(plane.width);
      const yHz = new Float64Array(plane.height);
      for (let i = 0; i < plane.width; i++) {
        xHz[i] = axX ? axX.origHz + (axX.swHz / plane.width) * (plane.width - 1 - i) : i;
      }
      for (let j = 0; j < plane.height; j++) {
        yHz[j] = axY ? axY.origHz + (axY.swHz / plane.height) * (plane.height - 1 - j) : j;
      }
      const xMid = ((xHz[0] ?? 0) + (xHz[plane.width - 1] ?? 0)) * 0.5;
      const yMid = ((yHz[0] ?? 0) + (yHz[plane.height - 1] ?? 0)) * 0.5;
      const res = dsp.fitAcmeRegion(plane.data, xHz, yHz, {
        signal: 1,
        jActive: 7.0,
        xPos: xMid,
        xWidth: 3.5,
        xPassive: [0, 0, 0],
        jHi: 7.0,
        yPos: yMid,
        yWidth: 3.5,
        yPassive: [0, 0, 0],
        amp: 95.0,
      });
      setAcmeResult(res);
      setStatus(`ACME fit: J_active = ${res.signal.jActive.toFixed(2)} ± ${res.jActiveErr.toFixed(2)} Hz`);
    } catch (err) {
      setStatus(`ACME error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [provider]);

  useEffect(() => {
    if (mode !== "acme" || acmeResult) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (active) void runAcmeFit();
    });
    return () => {
      active = false;
    };
  }, [mode, acmeResult, runAcmeFit]);

  useEffect(() => {
    const canvas = acmeCanvasRef.current;
    if (!canvas || !acmeResult) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const { nx, ny, model2d } = acmeResult;
    canvas.width = nx;
    canvas.height = ny;
    const img = ctx.createImageData(nx, ny);
    let maxV = 1e-9;
    for (const v of model2d) maxV = Math.max(maxV, Math.abs(v));
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const v = (model2d[(ny - 1 - y) * nx + x] ?? 0) / maxV;
        const idx = (y * nx + x) * 4;
        img.data[idx] = v < 0 ? Math.round(-v * 255) : 20;
        img.data[idx + 1] = Math.round(Math.abs(v) * 140);
        img.data[idx + 2] = v > 0 ? Math.round(v * 255) : 30;
        img.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }, [acmeResult]);

  const stateRef = useRef({ mode, pairs, acmeResult, handleRePair, exportTab });
  useEffect(() => {
    stateRef.current = { mode, pairs, acmeResult, handleRePair, exportTab };
  }, [mode, pairs, acmeResult, handleRePair, exportTab]);

  useEffect(() => {
    if (!debugHandle) return;
    window.spexCoupling = {
      mode: () => stateRef.current.mode,
      setMode: (m) => setMode(m),
      pairs: () => stateRef.current.pairs,
      rePair: (id, difIdx) => stateRef.current.handleRePair(id, difIdx),
      exportTab: (path) => stateRef.current.exportTab(path),
      acme: () => stateRef.current.acmeResult,
    };
    return () => {
      delete window.spexCoupling;
    };
  }, [debugHandle]);

  return (
    <div style={styles.root} data-testid="coupling-workspace">
      <div style={styles.toolbar}>
        <div style={styles.tabGroup}>
          <button
            type="button"
            data-testid="coupling-tab-ipap"
            style={{ ...styles.tabBtn, ...(mode === "ipap" ? styles.tabBtnActive : {}) }}
            onClick={() => setMode("ipap")}
          >
            IP/AP &amp; RDC
          </button>
          <button
            type="button"
            data-testid="coupling-tab-acme"
            style={{ ...styles.tabBtn, ...(mode === "acme" ? styles.tabBtnActive : {}) }}
            onClick={() => setMode("acme")}
          >
            COSY ACME
          </button>
        </div>

        {mode === "ipap" && (
          <>
            <label style={styles.label}>
              Order:
              <select
                value={order}
                onChange={(e) => setOrder(e.target.value as IpapOrder)}
                style={styles.select}
                data-testid="coupling-order"
              >
                <option value="sumDif">Sum − Dif (ipap.tcl)</option>
                <option value="difSum">Dif − Sum</option>
              </select>
            </label>
            <input
              type="text"
              value={exportPath}
              onChange={(e) => setExportPath(e.target.value)}
              style={styles.input}
              data-testid="coupling-export-path"
            />
            <button type="button" data-testid="coupling-export-btn" onClick={() => void exportTab(exportPath)}>
              Export .tab
            </button>
          </>
        )}
        <span style={styles.status} data-testid="coupling-status">
          {status}
        </span>
      </div>

      {mode === "ipap" ? (
        <div style={styles.split}>
          <div style={styles.canvasWrap}>
            <canvas ref={overlayCanvasRef} data-testid="coupling-overlay-canvas" style={styles.canvas} />
          </div>
          <div style={styles.tableWrap}>
            <table style={styles.table} data-testid="coupling-pairs-table">
              <thead>
                <tr>
                  <th>Ass</th>
                  <th>J (Hz)</th>
                  <th>RDC (Hz)</th>
                  <th>DIF Partner</th>
                </tr>
              </thead>
              <tbody>
                {pairs.map((p) => (
                  <tr key={p.id} data-testid={`coupling-row-${p.assignment}`}>
                    <td>
                      {p.assignment}
                      {p.manual ? " *" : ""}
                    </td>
                    <td data-testid={`coupling-j-${p.assignment}`}>{p.jHz.toFixed(2)}</td>
                    <td>{p.rdcHz !== null && p.rdcHz !== undefined ? p.rdcHz.toFixed(2) : "—"}</td>
                    <td>
                      <select
                        value={p.difIndex}
                        data-testid={`coupling-repair-${p.assignment}`}
                        onChange={(e) => handleRePair(p.id, Number(e.target.value))}
                        style={styles.select}
                      >
                        {difPeaks.map((d) => (
                          <option key={d.index} value={d.index}>
                            #{d.index} {d.assignment} ({d.yPpm.toFixed(2)})
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div style={styles.split} data-testid="coupling-acme-view">
          <div style={styles.canvasWrap}>
            <canvas
              ref={acmeCanvasRef}
              data-testid="coupling-acme-canvas"
              style={{ width: 320, height: 320, imageRendering: "pixelated", borderRadius: 6, background: "#0d1117" }}
            />
          </div>
          <div style={styles.tableWrap}>
            <h3 style={{ marginTop: 0 }}>COSY ACME Fitted Multiplet</h3>
            {acmeResult ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: font.size.md }}>
                <div data-testid="acme-j-active">
                  J_active: <strong>{acmeResult.signal.jActive.toFixed(2)} Hz</strong> (±{" "}
                  {acmeResult.jActiveErr.toFixed(2)} Hz)
                </div>
                <div>X Width: {acmeResult.signal.xWidth.toFixed(2)} Hz</div>
                <div>Y Width: {acmeResult.signal.yWidth.toFixed(2)} Hz</div>
                <div>Residual RMS: {acmeResult.rms.toFixed(4)}</div>
              </div>
            ) : (
              <div>Fitting…</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

const styles = {
  root: {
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
    borderColor: "#38bdf8",
  },
  label: { display: "flex", alignItems: "center", gap: 4, fontSize: font.size.sm },
  input: {
    width: 170,
    background: color.bg,
    color: color.text,
    border: `1px solid ${color.border}`,
    borderRadius: radius.sm,
    padding: "2px 6px",
    fontSize: font.size.sm,
  },
  select: {
    background: color.bg,
    color: color.text,
    border: `1px solid ${color.border}`,
    borderRadius: radius.sm,
    padding: "2px 6px",
    fontSize: font.size.sm,
  },
  status: { marginLeft: "auto", fontSize: font.size.sm, color: color.textMuted },
  split: { flex: 1, minHeight: 0, display: "flex", gap: space.md, padding: space.md },
  canvasWrap: { flex: 1, display: "flex", alignItems: "flex-start", justifyContent: "center" },
  canvas: { width: 480, height: 360, borderRadius: 6, border: `1px solid ${color.border}` },
  tableWrap: {
    width: 380,
    flexShrink: 0,
    background: color.surface,
    border: `1px solid ${color.border}`,
    borderRadius: radius.md,
    padding: space.md,
    overflowY: "auto",
  },
  table: { width: "100%", borderCollapse: "collapse", fontSize: font.size.sm },
} satisfies Record<string, CSSProperties>;
