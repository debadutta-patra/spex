// Special: the NUS method, exchanged axes, one plane, pseudo-3D, NUS
// Resampling and NUS-style extrapolation.

import type { ProcNusMethod, ProcParams, ProcPlaneAxes, ProcXyPlane } from "@spex/protocol";

import { canExtrapolate, EXTRAP_LABELS, EXTRAP_WRITTEN, NUS_METHODS, setExtrap, setNusZf, withNusChoice } from "../nus-form";
import {
  canTakeXyPlane,
  formatCount,
  intText,
  optionalInt,
  PLANE_CHOICES,
  planeAxes,
  planeCoords,
  shapeOf,
  toXyPlane,
} from "../proc-form";
import { Check, Field, Section } from "./fields";
import { styles } from "./styles";
import { type MethodStates, OPTIONAL_METHODS } from "./types";
import type { ProcForm } from "./use-proc-form";

const AUX_TOOLTIP = "Other Options: extra basicFT arguments, which spex does not pass yet";

export function SpecialSection({ form, params }: { form: ProcForm; params: ProcParams }) {
  const { nusForm, setNusForm, methods, resample, busy, edit, setPseudo3d, setPlaneAxes, toggleResample } = form;
  const shape = shapeOf(params);
  const nd = shape === "3D" || shape === "4D";
  return (
    <Section title="Special" testId="spex-proc-special">
      {nusForm && (
        <>
          <Field label="NUS" title="NUS Reconstruction: the method nmr_nus.com runs">
            <select
              aria-label="NUS Reconstruction"
              style={styles.input}
              value={nusForm.method}
              onChange={(e) => setNusForm((f) => (f ? withNusChoice(f, { method: e.target.value as ProcNusMethod }) : f))}
            >
              {NUS_METHODS.map((m) => {
                const why = methods[m.value];
                const off = OPTIONAL_METHODS.includes(m.value) && why !== null;
                return (
                  <option
                    key={m.value}
                    value={m.value}
                    disabled={off}
                    title={off ? (why ?? `${m.label}: not installed`) : (why ?? `${m.label} (${m.program})`)}
                  >
                    {m.label}
                    {off ? " (not installed)" : ""}
                  </option>
                );
              })}
            </select>
          </Field>
          <Check
            label="Extrapolate"
            title="Extrapolate: NUS zero-fill extrapolation of the indirect axes (-nusZF); off writes -nonusZF and the output _nonuszf"
            checked={nusForm.extrapolate}
            onChange={(on) => setNusForm((f) => (f ? withNusChoice(f, { extrapolate: on }) : f))}
          />
        </>
      )}
      <Check
        label="Exchange Y and Z Axis"
        title={nd ? "Write the result with Y and Z exchanged (basicFT -yz)" : "Exchange Y and Z applies to 3D and 4D data"}
        checked={params.exchangeYz}
        disabled={!nd || !!params.extrap}
        onChange={(on) => edit((p) => ({ ...p, exchangeYz: on, exchangeYa: on ? false : p.exchangeYa }))}
      />
      {shape === "4D" && (
        <Check
          label="Exchange Y and A Axis"
          title="Write the result with Y and A exchanged (basicFT4.com -ya)"
          checked={params.exchangeYa}
          onChange={(on) => edit((p) => ({ ...p, exchangeYa: on, exchangeYz: on ? false : p.exchangeYz }))}
        />
      )}
      {canTakeXyPlane(params) && (
        <Check
          label="One Plane Only"
          title="Process one plane of the plane-series FID as 2D (basicFT2.com -xy, -xz or -xa); X and the plane's other axis keep their settings, switching back starts from the defaults"
          checked={!!params.xyPlane}
          disabled={busy !== null}
          onChange={(on) => (on ? edit((p) => toXyPlane(p)) : void setPseudo3d(false))}
        />
      )}
      {params.xyPlane && (
        <XyPlaneFields
          plane={params.xyPlane}
          fourD={formatCount(params.input) === 2}
          disabled={busy !== null}
          onAxes={(axes) => void setPlaneAxes(axes)}
          onChange={(patch) => edit((p) => (p.xyPlane ? { ...p, xyPlane: { ...p.xyPlane, ...patch } } : p))}
        />
      )}
      {(shape === "3D" || shape === "pseudo-3D") && (
        <Check
          label="Pseudo-3D"
          title="Process the 3D FID as a series of 2D planes (basicFT2.com -pseudo3D); switching starts from the defaults"
          checked={params.pseudo3d}
          disabled={busy !== null}
          onChange={(on) => void setPseudo3d(on)}
        />
      )}
      {(!nusForm || resample) && canExtrapolate(params) && (
        <Check
          label="NUS Resampling"
          title="NUS Resampling Mode (nmrDraw -resample): subsample this uniform data with a schedule, reconstruct it as NUS data, and compare with the full data"
          checked={!!resample}
          disabled={busy !== null}
          onChange={toggleResample}
        />
      )}
      {!nusForm && (
        <ExtrapFields
          params={params}
          methods={methods}
          onMethod={(m) => edit((p) => setExtrap(p, m))}
          onZf={(key, text) => edit((p) => setNusZf(p, key, text))}
        />
      )}
      <Field label="Other" title={AUX_TOOLTIP}>
        <input aria-label="Other Options" style={styles.input} disabled placeholder="Other Options" />
      </Field>
    </Section>
  );
}

// ---- NUS-style extrapolation (normal panel) ----

/** Special ▸ NUS-Style Extrapolation (nmrDraw's menu) and spex's `-yNUSZF/-zNUSZF` fields. */
function ExtrapFields({
  params,
  methods,
  onMethod,
  onZf,
}: {
  params: ProcParams;
  methods: MethodStates;
  onMethod(m: ProcNusMethod | null): void;
  onZf(key: "yZf" | "zZf", text: string): void;
}) {
  const applies = canExtrapolate(params);
  const e = params.extrap;
  const threeD = shapeOf(params) === "3D";
  return (
    <>
      <Field
        label="NUS Ext."
        title={
          applies
            ? "NUS-Style Extrapolation: reconstruct the indirect axes as NUS data zero-filled once more (basicFT -nusZF); the output is renamed after the method"
            : "NUS-Style Extrapolation applies to 2D and 3D processing"
        }
      >
        <select
          aria-label="NUS-Style Extrapolation"
          style={styles.input}
          value={e?.method ?? ""}
          disabled={!applies}
          onChange={(ev) => onMethod(ev.target.value === "" ? null : (ev.target.value as ProcNusMethod))}
        >
          <option value="">None</option>
          {NUS_METHODS.map((m) => {
            const why = methods[m.value];
            const installed = !OPTIONAL_METHODS.includes(m.value) || why === null;
            const written = EXTRAP_WRITTEN.includes(m.value);
            const title = !installed
              ? (why ?? `${m.label}: not installed`)
              : !written
                ? `${m.label}: spex writes IST, RIST and SMILE extrapolation only`
                : (why ?? `basicFT -nusZF ${m.value === "rist" ? "-ist -retain" : `-${m.value}`}`);
            return (
              <option key={m.value} value={m.value} disabled={!installed || !written} title={title}>
                {EXTRAP_LABELS[m.value]}
                {!installed ? " (not installed)" : ""}
              </option>
            );
          })}
        </select>
      </Field>
      {e && (
        <div style={styles.triple}>
          <label style={styles.mini} title="-yNUSZF zf=N: how many times SMILE/IST extends Y (empty is basicFT's zf=1)">
            <span style={styles.miniLabel}>Y NUS ZF</span>
            <input
              aria-label="Y NUS zero fill"
              style={styles.input}
              placeholder="1"
              value={intText(e.yZf)}
              onChange={(ev) => onZf("yZf", ev.target.value)}
            />
          </label>
          {threeD && (
            <label style={styles.mini} title="-zNUSZF zf=N: how many times SMILE/IST extends Z (empty is basicFT's zf=1)">
              <span style={styles.miniLabel}>Z NUS ZF</span>
              <input
                aria-label="Z NUS zero fill"
                style={styles.input}
                placeholder="1"
                value={intText(e.zZf)}
                onChange={(ev) => onZf("zZf", ev.target.value)}
              />
            </label>
          )}
        </div>
      )}
    </>
  );
}

// ---- One plane (basicFT2.com -xy/-xz/-xa) ----

const PLANE_COORD_TITLES: Record<"y" | "z" | "a", [string, string]> = {
  y: ["Y Plane", "FID record of the plane on Y, from 1 (1 and 2: the real and imaginary parts of the first Y increment); basicFT2.com -yPlane"],
  z: ["Z Plane", "FID plane to process, from 1 (1 and 2: the real and imaginary parts of the first Z increment); basicFT2.com -zPlane"],
  a: ["A Plane", "A coordinate of the plane, from 1; basicFT2.com -aPlane"],
};

function XyPlaneFields({
  plane,
  fourD,
  disabled,
  onAxes,
  onChange,
}: {
  plane: ProcXyPlane;
  fourD: boolean;
  disabled: boolean;
  onAxes: (axes: ProcPlaneAxes) => void;
  onChange: (patch: Partial<ProcXyPlane>) => void;
}) {
  const axes = planeAxes(plane);
  return (
    <>
      <Field label="Plane" title="Which plane to process: basicFT2.com -xy, -xz or -xa (XA for 4D only); changing it starts that plane from the defaults, X keeping its settings">
        <select aria-label="Plane axes" style={styles.input} value={axes} disabled={disabled} onChange={(e) => onAxes(e.target.value as ProcPlaneAxes)}>
          {PLANE_CHOICES.filter((c) => fourD || !c.fourD).map((c) => (
            <option key={c.value} value={c.value} title={c.title}>
              {c.label}
            </option>
          ))}
        </select>
      </Field>
      {planeCoords(axes, fourD).map((key) => {
        const [label, title] = PLANE_COORD_TITLES[key];
        return (
          <Field key={key} label={label} title={title}>
            <input
              aria-label={`Plane ${label}`}
              style={styles.input}
              value={intText(plane[key] ?? 1)}
              onChange={(e) => onChange({ [key]: optionalInt(e.target.value) ?? 0 })}
            />
          </Field>
        );
      })}
    </>
  );
}
