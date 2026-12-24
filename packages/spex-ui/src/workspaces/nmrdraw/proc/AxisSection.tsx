// One axis of the processing form, and the linear prediction of the indirect axes.

import type { ProcAxis, ProcLpMode, ProcParams, ProcSolvent, ProcWindow } from "@spex/protocol";

import { color } from "../../../shell/tokens";
import {
  type AxisKey,
  axisKeys,
  axisOf,
  type BaselineChoice,
  baselineChoice,
  BASELINES,
  intText,
  LP_MODES,
  mirrorMode,
  optionalInt,
  phasePresets,
  REGION_PRESETS,
  setBaselineChoice,
  setExtract,
  setFirstPoint,
  setLp,
  setRegion,
  setWindow,
  SOLVENTS,
  updateApod,
  WINDOW_PARAMS,
  WINDOWS,
} from "../proc-form";
import { Check, Field, Preset, Section } from "./fields";
import { styles } from "./styles";

interface AxisSectionProps {
  axisKey: AxisKey;
  label: string | undefined;
  axis: ProcAxis;
  edit(f: (p: ProcParams) => ProcParams): void;
  editAxis(key: AxisKey, f: (a: ProcAxis) => ProcAxis): void;
  editPhase(key: AxisKey, field: "p0" | "p1", value: string): void;
}

/** An axis keeps its colour while the form scrolls. */
const AXIS_EDGE: Record<AxisKey, string> = { x: color.series1, y: color.series2, z: color.series3, a: color.series4 };

export function AxisSection({ axisKey: key, label, axis: a, edit, editAxis, editPhase }: AxisSectionProps) {
  const K = key.toUpperCase();
  const direct = key === "x";
  const q = WINDOW_PARAMS[a.apod.window];
  const qFields = (["q1", "q2", "q3"] as const).flatMap((field, i) => {
    const name = q[i];
    return name ? [{ field, name }] : [];
  });
  return (
    <Section title={`${K} axis${label ? `: ${label}` : ""}`} testId={`spex-proc-axis-${key}`} open edge={AXIS_EDGE[key]}>
      {direct && (
        <Field label="Solvent" title="Solvent Filter: time-domain solvent filter before the window (basicFT -xSOL)">
          <select
            aria-label={`${K} solvent filter`}
            style={styles.input}
            value={a.sol}
            onChange={(e) => editAxis(key, (x) => ({ ...x, sol: e.target.value as ProcSolvent }))}
          >
            {SOLVENTS.map((o) => (
              <option key={o.value} value={o.value} title={o.title}>
                {o.label}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field label="Window" title={`${K} window function (basicFT -${key}APOD)`}>
        <select
          aria-label={`${K} window`}
          style={styles.input}
          value={a.apod.window}
          onChange={(e) => edit((p) => setWindow(p, key, e.target.value as ProcWindow))}
        >
          {WINDOWS.map((w) => (
            <option key={w} value={w}>
              {w}
            </option>
          ))}
        </select>
      </Field>
      <div style={styles.pairs}>
        {qFields.map(({ field, name }) => (
          <label key={field} style={styles.pair} title={`${a.apod.window} -${a.apod.window === "SP" ? name : field} (${name})`}>
            <span style={styles.pairLabel}>{name}</span>
            <input
              aria-label={`${K} ${name}`}
              style={styles.input}
              value={a.apod[field]}
              onChange={(e) => edit((p) => updateApod(p, key, { [field]: e.target.value }))}
            />
          </label>
        ))}
        <label style={styles.pair} title="-c: first-point scale; empty is basicFT's Auto (0.5, or 1.0 when |P1| ≥ 10)">
          <span style={styles.pairLabel}>c</span>
          <input
            aria-label={`${K} first point`}
            style={styles.input}
            placeholder="Auto"
            value={a.apod.c ?? ""}
            onChange={(e) => edit((p) => setFirstPoint(p, key, e.target.value))}
          />
        </label>
      </div>
      <div style={styles.triple}>
        {(
          [
            ["elb", "Exp Hz", "-elb: exponential line broadening in Hz"],
            ["glb", "Gauss Hz", "-glb: inverse Gaussian broadening in Hz"],
            ["goff", "Gauss Off", "-goff: Gaussian offset, 0 to 1"],
          ] as const
        ).map(([field, name, title]) => (
          <label key={field} style={styles.mini} title={title}>
            <span style={styles.miniLabel}>{name}</span>
            <input
              aria-label={`${K} ${name}`}
              style={styles.input}
              value={a.apod[field]}
              onChange={(e) => edit((p) => updateApod(p, key, { [field]: e.target.value }))}
            />
          </label>
        ))}
      </div>
      <Field label="Zero fill" title={`${K} ZF: -zf doubles N times, -size sets the size, -pad adds points`}>
        <div style={styles.inline}>
          <select
            aria-label={`${K} zero fill mode`}
            style={{ ...styles.input, flex: "0 0 4.2em" }}
            value={a.zf.mode}
            onChange={(e) => editAxis(key, (x) => ({ ...x, zf: { ...x.zf, mode: e.target.value as ProcAxis["zf"]["mode"] } }))}
          >
            <option value="zf">-zf</option>
            <option value="size">-size</option>
            <option value="pad">-pad</option>
          </select>
          <input
            aria-label={`${K} zero fill`}
            style={styles.input}
            type="number"
            min={0}
            step={1}
            value={a.zf.count}
            onChange={(e) => {
              const n = optionalInt(e.target.value);
              if (n !== null) editAxis(key, (x) => ({ ...x, zf: { ...x.zf, count: n } }));
            }}
          />
          <Check
            label={`${K} zero fill auto`}
            text="Pow 2"
            title="Round to Power of 2 (-auto)"
            checked={a.zf.auto}
            onChange={(on) => editAxis(key, (x) => ({ ...x, zf: { ...x.zf, auto: on } }))}
          />
        </div>
      </Field>
      <Field label="FT" title={`${K} FT flags`}>
        <div style={styles.inline}>
          {(["neg", "alt", "auto"] as const).map((flag) => (
            <Check
              key={flag}
              label={`${K} FT -${flag}`}
              text={flag === "neg" ? "Reverse" : flag === "alt" ? "Rotate" : "-auto"}
              title={
                flag === "neg"
                  ? "Reverse (-neg): negate imaginaries (reverse the spectrum)"
                  : flag === "alt"
                    ? "Rotate Halves (-alt): sign-alternate the data (centre the spectrum)"
                    : "-auto: choose the FT mode from the header"
              }
              checked={a.ft[flag]}
              onChange={(on) => editAxis(key, (x) => ({ ...x, ft: { ...x.ft, [flag]: on } }))}
            />
          ))}
        </div>
      </Field>
      <Field label="Phase" title={`${K} PS: P0 and P1 in degrees; follows the phasing row for the phased axis`}>
        <div style={styles.inline}>
          <input aria-label={`${K} P0`} title="P0 (degrees)" style={styles.input} value={a.p0} onChange={(e) => editPhase(key, "p0", e.target.value)} />
          <input aria-label={`${K} P1`} title="P1 (degrees)" style={styles.input} value={a.p1} onChange={(e) => editPhase(key, "p1", e.target.value)} />
          <Preset
            label={`${K} phase presets`}
            title={direct ? "P0/P1 presets (Auto: auto-phase P0 when the script runs)" : "P0/P1 presets"}
            options={phasePresets(key).map(([p0, p1]) => ({ value: `${p0} ${p1}`, label: `${p0} ${p1}` }))}
            onPick={(v) => {
              const [p0, p1] = v.split(" ") as [string, string];
              editPhase(key, "p1", p1);
              editPhase(key, "p0", p0);
            }}
          />
        </div>
      </Field>
      {direct && (
        <>
          <div style={styles.inline}>
            <Check
              label={`${K} extract`}
              text="Region (EXT)"
              title="EXT: keep part of the spectrum (basicFT -xEXTX1/-xEXTXN)"
              checked={!!a.ext}
              onChange={(on) => edit((p) => setExtract(p, on))}
            />
            <Preset
              label={`${K} region presets`}
              title="Region presets"
              options={REGION_PRESETS.map(([x1, xn]) => ({ value: `${x1} ${xn}`, label: `${x1} – ${xn}` }))}
              onPick={(v) => {
                const [x1, xn] = v.split(" ") as [string, string];
                edit((p) => setRegion(p, x1, xn));
              }}
            />
          </div>
          {a.ext && (
            <div style={styles.inline}>
              <input
                aria-label={`${K} extract x1`}
                title="-x1: first point, with an optional %, ppm, Hz or pts unit"
                style={styles.input}
                value={a.ext.x1}
                onChange={(e) => editAxis(key, (x) => ({ ...x, ext: x.ext ? { ...x.ext, x1: e.target.value } : null }))}
              />
              <input
                aria-label={`${K} extract xn`}
                title="-xn: last point, with an optional %, ppm, Hz or pts unit"
                style={styles.input}
                value={a.ext.xn}
                onChange={(e) => editAxis(key, (x) => ({ ...x, ext: x.ext ? { ...x.ext, xn: e.target.value } : null }))}
              />
              <Check
                label={`${K} extract -sw`}
                text="-sw"
                title="-sw: adjust the spectral width and origin"
                checked={a.ext.sw}
                onChange={(on) => editAxis(key, (x) => ({ ...x, ext: x.ext ? { ...x.ext, sw: on } : null }))}
              />
            </div>
          )}
        </>
      )}
      <Field
        label="Baseline"
        title={`Baseline Correction: POLY -auto after the transform${direct ? " (runs last, after the indirect axes)" : ""} (basicFT -${key}BASEARG)`}
      >
        <select
          aria-label={`${K} baseline`}
          style={styles.input}
          value={baselineChoice(a)}
          onChange={(e) => edit((p) => setBaselineChoice(p, key, e.target.value as BaselineChoice))}
        >
          {BASELINES.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </Field>
    </Section>
  );
}

/** Linear prediction per indirect axis. */
export function LpSection({
  params,
  edit,
  editAxis,
}: Pick<AxisSectionProps, "edit" | "editAxis"> & {
  params: ProcParams;
}) {
  return (
    <Section title="Linear Prediction" testId="spex-proc-lp">
      {axisKeys(params)
        .filter((key) => key !== "x")
        .map((key) => {
          const a = axisOf(params, key)!;
          const K = key.toUpperCase();
          return (
            <div key={key} style={styles.group}>
              <Check
                label={`Use ${K}-Axis Linear Prediction`}
                title={
                  params.extrap
                    ? "LP is not used with NUS-Style Extrapolation (basicFT -nusZF)"
                    : `LP on ${K}: linear prediction before the window (basicFT -${key}LP)`
                }
                checked={!!a.lp}
                disabled={!!params.extrap}
                onChange={(on) => edit((p) => setLp(p, key, on))}
              />
              {a.lp && <LpFields axisKey={key} lp={a.lp} p1={a.p1} editAxis={editAxis} />}
            </div>
          );
        })}
    </Section>
  );
}

function LpFields({
  axisKey: key,
  lp,
  p1,
  editAxis,
}: {
  axisKey: AxisKey;
  lp: NonNullable<ProcAxis["lp"]>;
  /** The axis' P1: nmrDraw picks the mirror mode from it. */
  p1: string;
  editAxis(key: AxisKey, f: (a: ProcAxis) => ProcAxis): void;
}) {
  const K = key.toUpperCase();
  const set = (patch: Partial<typeof lp>) => editAxis(key, (a) => ({ ...a, lp: a.lp ? { ...a.lp, ...patch } : null }));
  const mode = lp.mode ?? "";
  const mirror = mode === "ps90-180" || mode === "ps0-0";
  return (
    <div style={styles.inline}>
      <input
        aria-label={`${K} LP order`}
        title="LP order (-ord); empty is NMRPipe's default"
        placeholder="ord"
        style={styles.input}
        value={intText(lp.ord)}
        onChange={(e) => set({ ord: optionalInt(e.target.value) })}
      />
      <select
        aria-label={`${K} LP mode`}
        title={mirror && mode !== mirrorMode(p1) ? `nmrDraw would pick ${mirrorMode(p1)} for P1 ${p1}` : "LP mode"}
        style={styles.input}
        value={mode}
        onChange={(e) => set({ mode: e.target.value === "" ? null : (e.target.value as ProcLpMode) })}
      >
        {LP_MODES.map((o) => (
          <option key={o.value} value={o.value} title={o.title}>
            {o.label}
          </option>
        ))}
      </select>
      <input
        aria-label={`${K} LP points`}
        title="-pred: points to predict; empty is NMRPipe's default"
        placeholder="pred"
        style={styles.input}
        value={intText(lp.pred)}
        onChange={(e) => set({ pred: optionalInt(e.target.value) })}
      />
    </div>
  );
}
