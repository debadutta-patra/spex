// CouplingWorkspace: IP/AP Doublet & RDC Pairing (`ipap.tcl`), HSQC/TROSY
// couplings and RDCs (HsqcTrosyView) and COSY ACME
// Constrained Multiplet Fitting (`acme2D`) — P3-03.

import {
  type AcmeFitResult,
  type IpapOrder,
  type IpapPair,
  loadDsp,
  type PeakCoord,
} from "@spex/dsp-wasm";
import type { AxisMetadata, GdbTable, SpectrumDataProvider, SpectrumMetadata } from "@spex/protocol";
import { type CSSProperties, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { inks } from "../../shell/inks";
import { PathField } from "../../shell/PathField";
import { color, font, PALETTE, radius, space } from "../../shell/tokens";
import { useKeptState } from "../../state/drafts";
import { besideFile } from "../../state/paths";
import { useOptionalSpexStoreApi, useTheme } from "../../state/react";
import { unless, useLimits } from "../../state/limits";
import { useQuantRunner } from "../quant/quant-job";
import { QuantNote } from "../quant/QuantNote";
import { HsqcTrosyView } from "./HsqcTrosyView";
import { byAssignment, gdbToPeaks, isAssigned, messageOf, parseJRange, parsePercent, shortList, withoutWeak } from "./peaks";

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

export type CouplingMode = "ipap" | "hsqcTrosy" | "acme";

/** The files and limits of an IP/AP pairing. Empty peak tables are picked. */
interface IpapInputs {
  sum: string;
  dif: string;
  sumTab: string;
  difTab: string;
  /** Peaks of the aligned sample, for RDCs; empty for none. */
  alnSumTab: string;
  alnDifTab: string;
  /** Range of |J| in Hz. */
  jMin: string;
  jMax: string;
  /** Largest |RDC| in Hz: widens the range for the aligned sample. */
  maxRdc: string;
  /** Picked peaks below this percentage of the tenth strongest are left out. */
  weakest: string;
}

const DEFAULT_IPAP: IpapInputs = {
  sum: "",
  dif: "",
  sumTab: "",
  difTab: "",
  alnSumTab: "",
  alnDifTab: "",
  jMin: "60",
  jMax: "130",
  maxRdc: "40",
  weakest: "5",
};

/** This repository's fixtures, for development and tests. */
const SAMPLE_IPAP: IpapInputs = {
  ...DEFAULT_IPAP,
  sum: "ipap/sum_iso.ft2",
  dif: "ipap/dif_iso.ft2",
  sumTab: "ipap/sum_iso.tab",
  difTab: "ipap/dif_iso.tab",
  alnSumTab: "ipap/sum_aln.tab",
  alnDifTab: "ipap/dif_aln.tab",
};
const SAMPLE_COSY = "ipap/cosy_acme.ft2";

const X_TOL_PPM = 0.08;

interface AcmeInputs {
  spectrum: string;
  /** `high low` in ppm; empty for the whole axis. */
  xRange: string;
  yRange: string;
  j: string;
  /** Amplitude to hold, as measured on the diagonal; empty fits it. */
  amplitude: string;
  /** The region is a diagonal peak: measure its amplitude. */
  diagonal: boolean;
}

const DEFAULT_ACME: AcmeInputs = {
  spectrum: "",
  xRange: "",
  yRange: "",
  j: "7",
  amplitude: "",
  diagonal: false,
};
/** The fit runs in the page, so its region is limited. */
const MAX_ACME_POINTS = 128 * 128;
/** Height the data is scaled to for the fit, and the amplitude it starts from. */
const ACME_SCALE = 80;
const ACME_START_AMP = 95;

/** Half-open point range of a `high low` ppm range on an axis. */
export function pointRange(text: string, axis: AxisMetadata): [number, number] {
  const words = text.split(/[\s,]+/).filter(Boolean);
  if (words.length === 0) {
    return [0, axis.size];
  }
  const [a, b] = words.map(Number);
  if (words.length !== 2 || !Number.isFinite(a) || !Number.isFinite(b)) {
    throw new Error("Give a range as two ppm values");
  }
  const point = (ppm: number) => axis.size - 1 - ((ppm * axis.obsMhz - axis.origHz) * axis.size) / axis.swHz;
  const lo = Math.max(0, Math.ceil(point(Math.max(a!, b!))));
  const hi = Math.min(axis.size, Math.floor(point(Math.min(a!, b!))) + 1);
  if (hi - lo < 3) {
    throw new Error(`The range ${text} covers fewer than 3 points`);
  }
  return [lo, hi];
}

export function CouplingWorkspace({ provider, debugHandle = false }: CouplingWorkspaceProps) {
  const limits = useLimits();
  const [mode, setMode] = useState<CouplingMode>("ipap");
  // Kept while another workspace is shown: a running addNMR job puts its result here.
  const store = useOptionalSpexStoreApi();
  const [order, setOrder] = useKeptState<IpapOrder>(store, "coupling:order", "sumDif");
  const [yObsMhz, setYObsMhz] = useState(60.818);
  const [sumPeaks, setSumPeaks] = useState<PeakCoord[]>([]);
  const [difPeaks, setDifPeaks] = useState<PeakCoord[]>([]);
  const [pairs, setPairs] = useState<IpapPair[]>([]);
  const [status, setStatus] = useState("Loading IP/AP spectra…");
  const [exportPath, setExportPath] = useState(debugHandle ? "ipap/rdc_export.tab" : "rdc_export.tab");
  // What is loaded, and the same fields as edited.
  const [inputs, setInputs] = useKeptState(store, "coupling:inputs", debugHandle ? SAMPLE_IPAP : DEFAULT_IPAP);
  const [draft, setDraft] = useKeptState(store, "coupling:draft", debugHandle ? SAMPLE_IPAP : DEFAULT_IPAP);
  const [showInputs, setShowInputs] = useKeptState(store, "coupling:showInputs", !debugHandle);
  const [inPhase, setInPhase] = useKeptState(store, "coupling:inPhase", "");
  const [antiPhase, setAntiPhase] = useKeptState(store, "coupling:antiPhase", "");
  const [outDir, setOutDir] = useKeptState(store, "coupling:outDir", "");
  const quant = useQuantRunner(provider, "coupling");
  const edit = (change: Partial<IpapInputs>) => setDraft((prev) => ({ ...prev, ...change }));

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
  const [acme, setAcme] = useState(() => (debugHandle ? { ...DEFAULT_ACME, spectrum: SAMPLE_COSY } : DEFAULT_ACME));
  const acmeCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      if (!inputs.sum || !inputs.dif) {
        setStatus("Choose the sum and difference spectra");
        return;
      }
      setStatus("Loading IP/AP planes & peak tables…");
      const { jMinHz, jMaxHz, maxRdcHz } = parseJRange(inputs.jMin, inputs.jMax, inputs.maxRdc);
      const weakest = parsePercent(inputs.weakest);
      const [sumMeta, difMeta, dsp] = await Promise.all([
        provider.openSpectrum(inputs.sum),
        provider.openSpectrum(inputs.dif),
        loadDsp(),
      ]);
      const peaks = (table: string, meta: SpectrumMetadata) =>
        table ? provider.readGdbTable(table) : provider.pickPeaks(meta.id, { pickNegative: false });
      const plane = (meta: SpectrumMetadata) =>
        provider.fetchPlane(meta.id, { xAxis: 0, yAxis: 1, fixedIndices: [0, 0, 0, 0], component: "real" });
      const aligned = inputs.alnSumTab && inputs.alnDifTab;
      const [sumTab, difTab, sumPlane, difPlane, sumAln, difAln] = await Promise.all([
        peaks(inputs.sumTab, sumMeta),
        peaks(inputs.difTab, difMeta),
        plane(sumMeta),
        plane(difMeta),
        aligned ? provider.readGdbTable(inputs.alnSumTab) : null,
        aligned ? provider.readGdbTable(inputs.alnDifTab) : null,
      ]);
      if (!active) return;
      const axX = sumMeta.axes[0];
      const axY = sumMeta.axes[1];
      if (!axX || !axY || !(axX.obsMhz > 0 && axY.obsMhz > 0)) {
        throw new Error(`${inputs.sum} is not a calibrated 2D spectrum`);
      }
      if (sumPlane.width !== difPlane.width || sumPlane.height !== difPlane.height) {
        throw new Error("The sum and difference spectra differ in size");
      }
      const obs = axY.obsMhz;
      const list = (table: GdbTable, file: string) => {
        const all = gdbToPeaks(table, axY);
        return file ? all : withoutWeak(all, weakest);
      };
      const sp = list(sumTab, inputs.sumTab);
      const dp = list(difTab, inputs.difTab);
      const range = { xTolPpm: X_TOL_PPM, jMinHz, jMaxHz, order };
      const isoPaired = dsp.pairIpapDoublets(sp, dp, obs, range);
      let rdcs = "";
      if (sumAln && difAln) {
        const alnSum = gdbToPeaks(sumAln, axY);
        const alnDif = gdbToPeaks(difAln, axY);
        // An RDC of either sign must stay in range.
        const alnRange = { ...range, jMinHz: Math.max(0, jMinHz - maxRdcHz), jMaxHz: jMaxHz + maxRdcHz };
        const alnPaired = dsp.pairIpapDoublets(alnSum, alnDif, obs, alnRange);
        // Only a shared assignment says two pairs are the same residue.
        const alnMap = byAssignment(alnPaired, [...alnSum, ...alnDif]);
        for (const [assignment, p] of byAssignment(isoPaired, [...sp, ...dp])) {
          const aln = alnMap.get(assignment);
          if (aln) {
            p.rdcHz = aln.jHz - p.jHz;
            p.drdcHz = p.djHz > 0 && aln.djHz > 0 ? Math.hypot(aln.djHz, p.djHz) : null;
          }
        }
        const got = new Set(isoPaired.filter((p) => typeof p.rdcHz === "number").map((p) => p.assignment));
        const without = [...new Set(alnSum.map((p) => p.assignment))].filter((a) => isAssigned(a) && !got.has(a));
        rdcs = `, ${got.size} RDCs${without.length > 0 ? `; none for ${shortList(without)}` : ""}`;
      }
      planesRef.current = {
        nx: sumPlane.width,
        ny: sumPlane.height,
        sum: sumPlane.data,
        dif: difPlane.data,
        xLeft: (axX.origHz + (axX.swHz * (sumPlane.width - 1)) / sumPlane.width) / axX.obsMhz,
        xRight: axX.origHz / axX.obsMhz,
        yBottom: (axY.origHz + (axY.swHz * (sumPlane.height - 1)) / sumPlane.height) / axY.obsMhz,
        yTop: axY.origHz / axY.obsMhz,
      };
      setYObsMhz(obs);
      setSumPeaks(sp);
      setDifPeaks(dp);
      setPairs(isoPaired);
      setStatus(`Paired ${isoPaired.length} IP/AP doublets (${order})${rdcs}`);
    })().catch((err: unknown) => {
      if (active) {
        planesRef.current = null;
        setSumPeaks([]);
        setDifPeaks([]);
        setPairs([]);
        setStatus(`Error: ${messageOf(err)}`);
      }
    });
    return () => {
      active = false;
    };
  }, [provider, inputs, order]);

  /** Makes the sum and difference spectra with addNMR and pairs them. */
  const combine = () => {
    if (!inPhase || !antiPhase) {
      setStatus("Error: choose the in-phase and anti-phase spectra");
      return;
    }
    quant.start(async (run, note) => {
      note("Combining IP and AP (addNMR)…");
      const plan = await run({ kind: "ipap", inPhase, antiPhase, outDir: outDir || besideFile(inPhase, "spex_ipap") });
      const next = { ...draft, sum: plan.outputs[0]!, dif: plan.outputs[1]!, sumTab: "", difTab: "", alnSumTab: "", alnDifTab: "" };
      setDraft(next);
      setInputs(next);
    });
  };

  const theme = useTheme();
  // Draw 2-layer IP/AP overlay + doublet brackets on canvas.
  useEffect(() => {
    const canvas = overlayCanvasRef.current;
    const pl = planesRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    if (!pl) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }
    const w = 480;
    const h = 360;
    canvas.width = w;
    canvas.height = h;
    ctx.fillStyle = PALETTE[theme].inset;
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
        const [r, g, b] =
          theme === "light" ? inks(d, s) : [d * 255, (s * 0.65 + d * 0.35) * 200, s * 255].map((v) => Math.min(255, Math.round(v)));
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
    ctx.strokeStyle = PALETTE[theme].mark;
    ctx.lineWidth = 1.5;
    ctx.font = "11px monospace";
    ctx.fillStyle = PALETTE[theme].mark;
    for (const p of pairs) {
      const [xs, ys] = toPx(p.xPpm, p.ySumPpm);
      const [xd, yd] = toPx(p.xPpm, p.yDifPpm);
      ctx.beginPath();
      ctx.moveTo(xs, ys);
      ctx.lineTo(xd, yd);
      ctx.stroke();
      ctx.fillText(`${p.assignment} (${p.jHz.toFixed(1)}Hz)`, xs + 6, 0.5 * (ys + yd));
    }
  }, [pairs, mode, theme]);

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
            djHz: Math.hypot(sp?.yErrPpm ?? 0, newDif.yErrPpm ?? 0) * yObsMhz,
            // The RDC belonged to the pair before.
            rdcHz: null,
            drdcHz: null,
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
          p.djHz > 0 ? p.djHz : null,
          p.rdcHz ?? null,
          p.drdcHz ?? null,
        ]),
      };
      await provider.writeGdbTable(targetPath, table);
      setStatus(`Exported ${pairs.length} couplings to ${targetPath}`);
    },
    [pairs, provider],
  );

  // Fits on opening the tab and whenever an input changes.
  useEffect(() => {
    if (mode !== "acme") return;
    let active = true;
    void (async () => {
      if (!acme.spectrum) {
        setStatus("Choose a COSY spectrum");
        return;
      }
      setStatus("Fitting COSY ACME multiplet…");
      const jStart = Number(acme.j);
      if (!(jStart > 0)) {
        throw new Error("the starting J must be a positive number");
      }
      const held = acme.amplitude.trim() === "" || acme.diagonal ? null : Number(acme.amplitude);
      if (held !== null && !(Number.isFinite(held) && held !== 0)) {
        throw new Error("the amplitude must be a number, or empty to fit it");
      }
      const [meta, dsp] = await Promise.all([provider.openSpectrum(acme.spectrum), loadDsp()]);
      const [axX, axY] = meta.axes;
      if (!axX || !axY) {
        throw new Error(`${acme.spectrum} is not a 2D spectrum`);
      }
      const x = pointRange(acme.xRange, axX);
      const y = pointRange(acme.yRange, axY);
      const [nx, ny] = [x[1] - x[0], y[1] - y[0]];
      if (nx * ny > MAX_ACME_POINTS) {
        throw new Error(`the region is ${nx}×${ny} points; choose X and Y ranges around one cross peak`);
      }
      const plane = await provider.fetchPlane(meta.id, {
        xAxis: 0,
        yAxis: 1,
        fixedIndices: [0, 0, 0, 0],
        component: "real",
        region: { x, y },
      });
      const hz = (ax: AxisMetadata, first: number, n: number) =>
        Float64Array.from({ length: n }, (_, i) => ax.origHz + (ax.swHz / ax.size) * (ax.size - 1 - first - i));
      const xHz = hz(axX, x[0], nx);
      const yHz = hz(axY, y[0], ny);
      const top = plane.data.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
      if (!(top > 0)) {
        throw new Error("the region is empty");
      }
      const { timeDomain: tdX } = axX;
      const { timeDomain: tdY } = axY;
      let res: AcmeFitResult;
      if (tdX && tdY) {
        res = dsp.fitAcmeMultiplet(plane.data, xHz, yHz, { x: tdX, y: tdY, jStart, amplitude: held, diagonal: acme.diagonal });
      } else {
        if (held !== null || acme.diagonal) {
          throw new Error("the header does not say how the spectrum was transformed, so its amplitude cannot be used");
        }
        const factor = ACME_SCALE / top;
        const raw = dsp.fitAcmeRegion(plane.data.map((v) => v * factor), xHz, yHz, {
          signal: 1,
          jActive: jStart,
          xPos: (xHz[0]! + xHz[nx - 1]!) / 2,
          xWidth: 3.5,
          xPassive: [0, 0, 0],
          jHi: jStart,
          yPos: (yHz[0]! + yHz[ny - 1]!) / 2,
          yWidth: 3.5,
          yPassive: [0, 0, 0],
          amp: ACME_START_AMP,
        });
        // Back to the data's own scale; the model image is drawn relative.
        res = {
          ...raw,
          rms: raw.rms / factor,
          ampErr: raw.ampErr / factor,
          signal: { ...raw.signal, amp: raw.signal.amp / factor },
        };
      }
      if (!active) return;
      setAcmeResult(res);
      setStatus(
        acme.diagonal
          ? `Diagonal fit: amplitude = ${res.signal.amp.toPrecision(4)} ± ${res.ampErr.toPrecision(2)}`
          : `ACME fit: J_active = ${res.signal.jActive.toFixed(2)} ± ${res.jActiveErr.toFixed(2)} Hz`,
      );
    })().catch((err: unknown) => {
      if (active) {
        setAcmeResult(null);
        setStatus(`ACME error: ${messageOf(err)}`);
      }
    });
    return () => {
      active = false;
    };
  }, [mode, provider, acme]);

  useEffect(() => {
    const canvas = acmeCanvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    if (!acmeResult) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }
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
        const [r, g, b] =
          theme === "light"
            ? inks(Math.max(0, -v), Math.max(0, v))
            : [v < 0 ? Math.round(-v * 255) : 20, Math.round(Math.abs(v) * 140), v > 0 ? Math.round(v * 255) : 30];
        img.data[idx] = r;
        img.data[idx + 1] = g;
        img.data[idx + 2] = b;
        img.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }, [acmeResult, mode, theme]);

  // Each row lists every partner: hundreds of picked pairs are slow to draw,
  // so typing in the fields must not draw them again.
  const pairRows = useMemo(
    () =>
      pairs.map((p) => (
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
      )),
    [pairs, difPeaks, handleRePair],
  );

  // What the debug handle reports. Set with the commit itself: a plain effect
  // may run later, and a test that waits for the new status then reads old pairs.
  const stateRef = useRef({ mode, pairs, acmeResult, handleRePair, exportTab });
  useLayoutEffect(() => {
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
            data-testid="coupling-tab-hsqctrosy"
            style={{ ...styles.tabBtn, ...(mode === "hsqcTrosy" ? styles.tabBtnActive : {}) }}
            onClick={() => setMode("hsqcTrosy")}
          >
            HSQC/TROSY &amp; RDC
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
            <button type="button" {...unless(limits.edit)} data-testid="coupling-export-btn" onClick={() => void exportTab(exportPath)}>
              Export .tab
            </button>
            <button type="button" data-testid="coupling-toggle-inputs" aria-expanded={showInputs} onClick={() => setShowInputs((v) => !v)}>
              Spectra and peaks {showInputs ? "▴" : "▾"}
            </button>
          </>
        )}
        {mode === "acme" && (
          <>
            <PathField label="Spectrum" value={acme.spectrum} onCommit={(spectrum) => setAcme({ ...acme, spectrum, xRange: "", yRange: "" })} provider={provider} testId="coupling-acme-spec" />
            <PathField label="X ppm" value={acme.xRange} onCommit={(xRange) => setAcme({ ...acme, xRange })} width={80} placeholder="all" testId="coupling-acme-x" title="Region of one cross peak: high and low ppm" />
            <PathField label="Y ppm" value={acme.yRange} onCommit={(yRange) => setAcme({ ...acme, yRange })} width={80} placeholder="all" testId="coupling-acme-y" title="Region of one cross peak: high and low ppm" />
            <PathField label="J start" value={acme.j} onCommit={(j) => setAcme({ ...acme, j })} width={50} testId="coupling-acme-j" />
            <PathField label="Amplitude" value={acme.amplitude} onCommit={(amplitude) => setAcme({ ...acme, amplitude })} width={70} placeholder="fit" testId="coupling-acme-amp" title="Hold the amplitude measured on the diagonal, as ACME does: J is then measured apart from the line width" />
            <label style={{ fontSize: font.size.sm }} title="Fit one peak of the diagonal-only spectrum, to measure the amplitude">
              <input type="checkbox" data-testid="coupling-acme-diagonal" checked={acme.diagonal} onChange={(e) => setAcme({ ...acme, diagonal: e.target.checked })} />{" "}
              Diagonal peak
            </label>
          </>
        )}
        <span style={styles.status} data-testid="coupling-status">
          {status}
        </span>
        <QuantNote quant={quant} />
      </div>

      {mode === "ipap" && showInputs && (
        <div style={styles.toolbar} data-testid="coupling-inputs">
          {/* A new spectrum starts without the last one's tables. */}
          <PathField label="Sum" value={draft.sum} onCommit={(sum) => edit({ sum, sumTab: "", alnSumTab: "", alnDifTab: "" })} provider={provider} testId="coupling-sum" />
          <PathField label="Difference" value={draft.dif} onCommit={(dif) => edit({ dif, difTab: "", alnSumTab: "", alnDifTab: "" })} provider={provider} testId="coupling-dif" />
          <PathField label="Sum peaks" value={draft.sumTab} onCommit={(sumTab) => edit({ sumTab })} provider={provider} placeholder="pick automatically" testId="coupling-sum-tab" />
          <PathField label="Difference peaks" value={draft.difTab} onCommit={(difTab) => edit({ difTab })} provider={provider} placeholder="pick automatically" testId="coupling-dif-tab" />
          <PathField label="Aligned sum peaks" value={draft.alnSumTab} onCommit={(alnSumTab) => edit({ alnSumTab })} provider={provider} placeholder="none: no RDCs" testId="coupling-aln-sum-tab" title="Matched to the isotropic pairs by assignment (ASS)" />
          <PathField label="Aligned difference peaks" value={draft.alnDifTab} onCommit={(alnDifTab) => edit({ alnDifTab })} provider={provider} placeholder="none: no RDCs" testId="coupling-aln-dif-tab" title="Matched to the isotropic pairs by assignment (ASS)" />
          <PathField label="|J| from" value={draft.jMin} onCommit={(jMin) => edit({ jMin })} width={45} testId="coupling-j-min" />
          <PathField label="to" value={draft.jMax} onCommit={(jMax) => edit({ jMax })} width={45} testId="coupling-j-max" title="Hz" />
          <PathField label="RDC up to ±" value={draft.maxRdc} onCommit={(maxRdc) => edit({ maxRdc })} width={45} testId="coupling-max-rdc" title="Hz: widens the J range of the aligned peaks" />
          <PathField label="Weakest peak %" value={draft.weakest} onCommit={(weakest) => edit({ weakest })} width={45} testId="coupling-weakest" title="Picked peaks below this share of the tenth strongest are left out" />
          <button type="button" disabled={quant.busy} data-testid="coupling-load" onClick={() => setInputs({ ...draft })}>
            Load and pair
          </button>
          <span style={{ flexBasis: "100%" }} />
          <PathField label="In-phase" value={inPhase} onCommit={setInPhase} provider={provider} testId="coupling-in-phase" />
          <PathField label="Anti-phase" value={antiPhase} onCommit={setAntiPhase} provider={provider} testId="coupling-anti-phase" />
          <PathField label="Output folder" value={outDir} onCommit={setOutDir} provider={provider} directory placeholder="spex_ipap" testId="coupling-outdir" title="Created if missing; by default spex_ipap beside the in-phase spectrum" />
          <button type="button" {...unless(limits.jobs, quant.busy, "addNMR: sum and difference")} data-testid="coupling-combine" onClick={combine}>
            Combine and pair
          </button>
        </div>
      )}

      <HsqcTrosyView provider={provider} active={mode === "hsqcTrosy"} setStatus={setStatus} />

      {/* Keys: without them both views would share one canvas and its picture. */}
      {mode === "ipap" ? (
        <div key="ipap" style={styles.split}>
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
                {pairRows}
              </tbody>
            </table>
          </div>
        </div>
      ) : mode === "acme" ? (
        <div key="acme" style={styles.split} data-testid="coupling-acme-view">
          <div style={styles.canvasWrap}>
            <canvas
              ref={acmeCanvasRef}
              data-testid="coupling-acme-canvas"
              style={{ width: 320, height: 320, imageRendering: "pixelated", borderRadius: 6, border: `1px solid ${color.border}`, background: color.inset }}
            />
          </div>
          <div style={styles.tableWrap}>
            <h3 style={{ marginTop: 0 }}>COSY ACME Fitted Multiplet</h3>
            {acmeResult ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: font.size.md }}>
                {!acme.diagonal && (
                  <div data-testid="acme-j-active">
                    J_active: <strong>{acmeResult.signal.jActive.toFixed(2)} Hz</strong> (±{" "}
                    {acmeResult.jActiveErr.toFixed(2)} Hz)
                  </div>
                )}
                <div data-testid="acme-amplitude">
                  Amplitude: <strong>{acmeResult.signal.amp.toPrecision(4)}</strong>{" "}
                  {acmeResult.ampErr > 0 ? `(± ${acmeResult.ampErr.toPrecision(2)})` : "(held)"}
                </div>
                <div>X Width: {acmeResult.signal.xWidth.toFixed(2)} Hz</div>
                <div>Y Width: {acmeResult.signal.yWidth.toFixed(2)} Hz</div>
                <div>
                  Passive J: {acmeResult.signal.xPassive[0].toFixed(2)} Hz (X), {acmeResult.signal.yPassive[0].toFixed(2)} Hz (Y)
                </div>
                <div>Residual RMS: {acmeResult.rms.toFixed(4)}</div>
                {acme.diagonal && (
                  <>
                    <div>Divide by the number of protons in the peak.</div>
                    <button
                      type="button"
                      data-testid="coupling-acme-use-amp"
                      onClick={() => setAcme({ ...acme, amplitude: acmeResult.signal.amp.toPrecision(5), diagonal: false, xRange: "", yRange: "" })}
                    >
                      Hold it for cross peaks
                    </button>
                  </>
                )}
              </div>
            ) : (
              <div>No fit yet</div>
            )}
          </div>
        </div>
      ) : null}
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
    border: `1px solid ${color.chosen}`,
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
