// nmrDraw's display windows (P1-26): 2D Settings (`t`, "2D Drawing"), 1D
// Settings (`s`, "1D Drawing"), 2D Colors (`k`) and 2D Limits (`L`), with the
// options and defaults nmrDraw 12.6 showed (NMRDRAW_BEHAVIOR.md §5). Options
// spex cannot honour are shown disabled with a tooltip saying why.
//
// All of this is cold state. The colour sliders preview through the
// controller (uniforms) while dragged and commit to the store on release.

import { type AxisUnit, type HsvRamp, pointToUnit, unitText, unitToPoint } from "@spex/canvas";
import { type CSSProperties, useEffect, useRef, useState } from "react";

import { color, font, space } from "../../shell/tokens";
import { canvasThemeOf, CONTOUR_PRESETS, CONTOUR_SCHEMES, type ContourPresetId, DEFAULT_PRESET, presetOf, presetRamps, SHADED_PRESETS } from "../../state/canvas-theme";
import { formatLevel } from "../../state/contour";
import {
  type Color1D,
  COLOR_1D_LABEL,
  COLORS_1D,
  type FreezeMode,
  type Settings1D,
  type Settings2D,
  x11Color,
  X11_COLORS,
} from "../../state/display";
import { useCanvasTheme, useSpexStore } from "../../state/react";
import { hiddenAxes, planeIndices, POSITION_KEYS } from "../../state/plane-axes";
import { activeSpectrum, type PixmapLutName, type SpexData, type SpexStore } from "../../state/store";
import { availableUnits, resolveAxisUnit } from "../../state/units";
import { Frame } from "./MenuWindows";
import type { PlaneController } from "./plane-controller";

const AXIS_NAMES = ["X", "Y", "Z", "A"] as const;

interface ToggleProps {
  label: string;
  checked: boolean;
  onChange?(on: boolean): void;
  /** Why the option is not honoured; the toggle is then disabled. */
  disabled?: string;
}

/** An nmrDraw On/Off pair, as one checkbox. */
function Toggle({ label, checked, onChange, disabled }: ToggleProps) {
  return (
    <label style={styles.row} title={disabled}>
      <span style={disabled ? styles.disabled : undefined}>{label}</span>
      <input
        type="checkbox"
        aria-label={label}
        checked={checked}
        disabled={!!disabled}
        onChange={(e) => onChange?.(e.target.checked)}
      />
    </label>
  );
}

const FREEZE: { value: FreezeMode; label: string }[] = [
  { value: "never", label: "Never" },
  { value: "sometimes", label: "Sometimes" },
  { value: "always", label: "Always" },
];

const UNIT_LABEL: Record<AxisUnit, string> = { pts: "pts", hz: "Hz", ppm: "ppm" };

export interface WindowProps {
  store: SpexStore;
  onClose(): void;
}

/** 2D Settings (`t`): nmrDraw's "2D Drawing". */
export function Settings2DWindow({ store, onClose }: WindowProps) {
  const d = useSpexStore((s) => s.display.settings2D);
  const meta = useSpexStore(activeSpectrum);
  const axisUnits = useSpexStore((s) => s.axisUnits);
  const set = (patch: Partial<Settings2D>) => store.getState().actions.setSettings2D(patch);
  return (
    <Frame label="2D Drawing" testId="spex-settings-2d" onClose={onClose} style={styles.window}>
      <div style={styles.grid}>
        <Toggle label="Auto Read" checked={d.autoRead} onChange={(autoRead) => set({ autoRead })} />
        <Toggle label="Auto Clear" checked={d.autoClear} disabled="spex clears the plot before every draw" />
        <Toggle label="Auto Draw" checked={d.autoDraw} disabled="spex draws every plane it reads" />
        <Toggle label="Grid Lines" checked={d.gridLines} onChange={(gridLines) => set({ gridLines })} />
        <Toggle label="Transpose" checked={d.transpose} disabled="Not available: spex shows X across; Draw ▸ Plane picks the axes of 3D data" />
        <Toggle label="Auto Scale" checked={d.autoScale} onChange={(autoScale) => set({ autoScale })} />
        {(["freezeZoom", "freezeLevels"] as const).map((key) => (
          <label key={key} style={styles.row}>
            {key === "freezeZoom" ? "Freeze Zoom" : "Freeze Levels"}
            <select
              aria-label={key === "freezeZoom" ? "Freeze Zoom" : "Freeze Levels"}
              value={d[key]}
              onChange={(e) => set({ [key]: e.target.value as FreezeMode })}
            >
              {FREEZE.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
        ))}
        {AXIS_NAMES.map((name, axis) => {
          const ax = meta?.axes[axis];
          const units = availableUnits(ax);
          const shown = axis < 2;
          return (
            <label key={name} style={styles.row} title={shown ? undefined : "The Z and A fields show plane numbers"}>
              <span style={shown && ax ? undefined : styles.disabled}>{`${name}-Axis Units`}</span>
              <select
                aria-label={`${name}-Axis Units`}
                disabled={!ax || !shown}
                value={ax ? resolveAxisUnit(ax, axisUnits[axis]) : "ppm"}
                onChange={(e) => store.getState().actions.setAxisUnit(axis, e.target.value as AxisUnit)}
              >
                {(["pts", "hz", "ppm"] as const).map((u) => (
                  <option key={u} value={u} disabled={!!ax && !units.includes(u)}>
                    {UNIT_LABEL[u]}
                  </option>
                ))}
              </select>
            </label>
          );
        })}
      </div>
      <Done onClose={onClose} />
    </Frame>
  );
}

const COLOR_DISABLED: Partial<Record<Color1D, string>> = {
  erase: "The plot background is Draw ▸ Light canvas",
};

/** 1D Settings (`s`): nmrDraw's "1D Drawing", with its twelve colours. */
export function Settings1DWindow({ store, onClose }: WindowProps) {
  const d = useSpexStore((s) => s.display.settings1D);
  const theme = useCanvasTheme();
  const set = (patch: Partial<Omit<Settings1D, "colors">> & { colors?: Partial<Record<Color1D, string>> }) =>
    store.getState().actions.setSettings1D(patch);
  return (
    <Frame label="1D Drawing" testId="spex-settings-1d" onClose={onClose} style={styles.window}>
      <div style={styles.grid}>
        <Toggle label="Vertical 1D Plots" checked={d.vertical1D} disabled="spex always draws a column's slice vertically" />
        <Toggle label="Relative Scaling" checked={d.relativeScaling} onChange={(relativeScaling) => set({ relativeScaling })} />
        <Toggle label="Cursor Bars" checked={d.cursorBars} onChange={(cursorBars) => set({ cursorBars })} />
        <Toggle label="Zero Line" checked={d.zeroLine} onChange={(zeroLine) => set({ zeroLine })} />
        <Toggle label="Phase Pivot Bar" checked={d.phasePivotBar} onChange={(phasePivotBar) => set({ phasePivotBar })} />
        <Toggle label="1D Compression" checked={d.compression} disabled="Not available: spex draws every point of a slice" />
        {COLORS_1D.map((key) => (
          <label key={key} style={styles.row} title={COLOR_DISABLED[key]}>
            <span style={COLOR_DISABLED[key] ? styles.disabled : undefined}>{COLOR_1D_LABEL[key]}</span>
            <select
              aria-label={COLOR_1D_LABEL[key]}
              value={d.colors[key]}
              disabled={!!COLOR_DISABLED[key]}
              onChange={(e) => set({ colors: { [key]: e.target.value } })}
              style={{ ...styles.swatch, borderColor: x11Color(d.colors[key], theme) }}
            >
              {Object.keys(X11_COLORS).map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      <Done onClose={onClose} />
    </Frame>
  );
}

type RampKey = "positiveRamp" | "negativeRamp";
type End = "origin" | "endpoint";
const HSV = ["H", "S", "V"] as const;

/** A ramp end as nmrDraw shows it: H, S, V on 0–100. */
export function rampEnd(ramp: HsvRamp, end: End): [number, number, number] {
  const r = (v: number) => Math.round(v * 100);
  return end === "origin"
    ? [r(ramp.hueStart), r(ramp.saturation), r(ramp.value)]
    : [r(ramp.hueEnd), r(ramp.saturationEnd ?? ramp.saturation), r(ramp.valueEnd ?? ramp.value)];
}

const RAMP_VALUES = {
  origin: { H: "hueStart", S: "saturation", V: "value" },
  endpoint: { H: "hueEnd", S: "saturationEnd", V: "valueEnd" },
} as const satisfies Record<End, Record<(typeof HSV)[number], keyof HsvRamp>>;

export interface Colors2DWindowProps extends WindowProps {
  controller(): PlaneController | null;
}

/**
 * 2D Colors (`k`): sets of contour colours; hue, saturation and value of the
 * first (origin) and last (endpoint) contour level of each sign, 0–100; and
 * spex's PixMap colour options.
 */
export function Colors2DWindow({ store, controller, onClose }: Colors2DWindowProps) {
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    const form = formRef.current;
    if (!form) {
      return;
    }
    const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement | null;
    const write = (s: SpexData, prev: SpexData | null) => {
      for (const key of ["positiveRamp", "negativeRamp"] as const) {
        if (prev && s.contour[key] === prev.contour[key]) {
          continue;
        }
        for (const end of ["origin", "endpoint"] as const) {
          rampEnd(s.contour[key], end).forEach((v, i) => {
            const el = field(`${key}.${end}.${HSV[i]}`);
            if (el) {
              el.value = String(v);
              const out = form.querySelector(`output[data-for="${key}.${end}.${HSV[i]}"]`);
              if (out) {
                out.textContent = String(v);
              }
            }
          });
        }
      }
      if (!prev || s.pixmap !== prev.pixmap) {
        const lut = form.elements.namedItem("lut") as HTMLSelectElement | null;
        if (lut) {
          lut.value = s.pixmap.lut;
        }
        const log = field("log");
        if (log) {
          log.checked = s.pixmap.log;
        }
        const abs = field("abs");
        if (abs) {
          abs.checked = s.pixmap.abs;
        }
        const max = field("maxAbs");
        if (max && max !== document.activeElement) {
          max.value = s.pixmap.maxAbs === null ? "" : formatLevel(s.pixmap.maxAbs);
        }
      }
    };
    // Only the value of the slider that moved: the others show whole numbers, and a scheme's colours are not.
    const moved = (el: HTMLInputElement): Partial<Record<RampKey, HsvRamp>> => {
      const [key, end, c] = el.name.split(".") as [RampKey, End, (typeof HSV)[number]];
      return { [key]: { ...store.getState().contour[key], [RAMP_VALUES[end][c]]: Number(el.value) / 100 } };
    };
    const onInput = (e: Event) => {
      const el = e.target as HTMLInputElement;
      if (el.type === "range") {
        const out = form.querySelector(`output[data-for="${el.name}"]`);
        if (out) {
          out.textContent = el.value;
        }
        controller()?.previewRamps(moved(el));
      }
    };
    const onChange = (e: Event) => {
      const el = e.target as HTMLInputElement | HTMLSelectElement;
      const { actions } = store.getState();
      if (el instanceof HTMLInputElement && el.type === "range") {
        actions.setContourRamps(moved(el));
      } else if (el.name === "lut") {
        actions.setPixmap({ lut: el.value as PixmapLutName });
      } else if (el.name === "log" && el instanceof HTMLInputElement) {
        actions.setPixmap({ log: el.checked });
      } else if (el.name === "abs" && el instanceof HTMLInputElement) {
        actions.setPixmap({ abs: el.checked });
      } else if (el.name === "maxAbs") {
        const v = Number(el.value);
        actions.setPixmap({ maxAbs: el.value.trim() !== "" && v > 0 ? v : null });
      }
    };
    write(store.getState(), null);
    const unsubscribe = store.subscribe((s, prev) => write(s, prev));
    form.addEventListener("input", onInput);
    form.addEventListener("change", onChange);
    return () => {
      unsubscribe();
      form.removeEventListener("input", onInput);
      form.removeEventListener("change", onChange);
    };
  }, [store, controller]);

  const preset = useSpexStore((s) => presetOf(s.contour, canvasThemeOf(s)));
  const choose = (id: ContourPresetId) => {
    const s = store.getState();
    s.actions.setContourRamps(presetRamps(id, canvasThemeOf(s)));
  };

  return (
    <Frame label="2D Colors" testId="spex-colours" onClose={onClose} style={styles.window}>
      <label style={styles.row} title="The colours of positive and negative contours, in Spectrum and Strips">
        Contours
        <select aria-label="Contour colours" value={preset ?? ""} onChange={(e) => choose(e.target.value as ContourPresetId)}>
          {!preset && (
            <option value="" disabled>
              Your own
            </option>
          )}
          {[
            { label: "One colour for each sign", sets: CONTOUR_SCHEMES },
            { label: "Colours that change with the level", sets: SHADED_PRESETS },
          ].map(({ label, sets }) => (
            <optgroup key={label} label={label}>
              {sets.map((p) => (
                <option key={p.id} value={p.id} title={p.hint}>
                  {p.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      <p data-testid="spex-colours-hint" style={styles.hint}>
        {CONTOUR_PRESETS.find((p) => p.id === preset)?.hint ?? "Colours of your own: they stay as they are on either canvas."}
      </p>
      <form ref={formRef} onSubmit={(e) => e.preventDefault()} style={styles.colors}>
        {(["positiveRamp", "negativeRamp"] as const).map((key) =>
          (["origin", "endpoint"] as const).map((end) => {
            const title = `${key === "positiveRamp" ? "Positive" : "Negative"} ${end === "origin" ? "Origin" : "Endpoint"}`;
            return (
              <fieldset key={`${key}.${end}`} style={styles.fieldset}>
                <legend>{title}</legend>
                {HSV.map((c) => {
                  const name = `${key}.${end}.${c}`;
                  return (
                    <label key={c} style={styles.row}>
                      {c}
                      <input name={name} aria-label={`${title} ${c}`} type="range" min="0" max="100" step="1" style={styles.range} />
                      <output data-for={name} style={styles.value} />
                    </label>
                  );
                })}
              </fieldset>
            );
          }),
        )}
        <fieldset style={styles.fieldset}>
          <legend>PixMap</legend>
          <label style={styles.row}>
            Colours
            <select name="lut" aria-label="Pixmap colour table">
              <option value="hsv">HSV</option>
              <option value="diverging">Diverging</option>
              <option value="grayscale">Greyscale</option>
              <option value="classic">Classic</option>
            </select>
          </label>
          <label style={styles.row}>
            Log scale
            <input name="log" aria-label="Pixmap log scale" type="checkbox" />
          </label>
          <label style={styles.row} title="Both signs in the positive colours (the default for time-domain data)">
            Absolute value
            <input name="abs" aria-label="Pixmap absolute value" type="checkbox" />
          </label>
          <label style={styles.row}>
            Max
            <input name="maxAbs" aria-label="Pixmap maximum" inputMode="decimal" placeholder="auto" style={styles.num} />
          </label>
        </fieldset>
      </form>
      <div style={styles.buttons}>
        <button type="button" onClick={() => choose(DEFAULT_PRESET)} title="Back to the contour colours spex starts with">
          Defaults
        </button>
        <button type="button" onClick={onClose}>
          Done
        </button>
      </div>
    </Frame>
  );
}

export interface Limits2DWindowProps extends WindowProps {
  controller(): PlaneController | null;
}

/** The limits of the view as text, in `unit`. */
function limitText(v: number, unit: AxisUnit): string {
  return unit === "pts" ? String(Math.round(v) + 1) : v.toFixed(unit === "hz" ? 1 : 3);
}

/**
 * 2D Limits (`L`, "Display Limits H(1->N) V(1->M)"): the view's horizontal
 * and vertical first and last values in a unit, Z and A; Draw shows them,
 * Reset the whole plane. A 1D file has the horizontal limits only.
 */
export function Limits2DWindow({ store, controller, onClose }: Limits2DWindowProps) {
  const meta = useSpexStore(activeSpectrum);
  const plane = useSpexStore((s) => s.plane);
  const ay = meta?.axes[plane.yAxis];
  // A processed 1D trace stands on an axis of its own, not on the file's.
  const ax = (!ay && controller()?.vectorAxis) || meta?.axes[plane.xAxis];
  const [unit, setUnit] = useState<AxisUnit>(() => (meta ? resolveAxisUnit(ax, store.getState().axisUnits[plane.xAxis]) : "ppm"));
  const [fields, setFields] = useState({ h1: "", h2: "", v1: "", v2: "", z: "", a: "" });
  /** Bumped to read the view again (Reset). */
  const [reread, setReread] = useState(0);

  // The current view, in the chosen unit (read when the window opens or the unit changes).
  useEffect(() => {
    const c = controller();
    const s = store.getState();
    if (!c || !ax) {
      return;
    }
    const v = c.camera.view;
    const u = (axis: typeof ax, p: number) => limitText(unit === "pts" ? p : pointToUnit(p, axis, unit), unit);
    // Z and A are the axes not shown, as in the command row.
    const position = (i: number) => String(planeIndices(s.plane)[hiddenAxes(s.plane)[i]!]! + 1);
    setFields({
      h1: u(ax, v.x0),
      h2: u(ax, v.x1),
      v1: ay ? u(ay, v.y0) : "",
      v2: ay ? u(ay, v.y1) : "",
      z: meta && meta.dims >= 3 ? position(0) : "",
      a: meta && meta.dims >= 4 ? position(1) : "",
    });
  }, [controller, store, unit, ax, ay, meta, reread]);

  const toPoint = (text: string, axis: typeof ax): number | null => {
    const v = Number(text);
    if (!axis || text.trim() === "" || !Number.isFinite(v)) {
      return null;
    }
    return unit === "pts" ? v - 1 : unitToPoint(v, axis, unit);
  };

  const draw = () => {
    const c = controller();
    const s = store.getState();
    const view = c?.camera.view;
    const [x0, x1] = [toPoint(fields.h1, ax), toPoint(fields.h2, ax)];
    // Without a Y axis the height stays as it is.
    const [y0, y1] = ay ? [toPoint(fields.v1, ay), toPoint(fields.v2, ay)] : [view?.y0 ?? null, view?.y1 ?? null];
    if (c && x0 !== null && x1 !== null && y0 !== null && y1 !== null) {
      c.camera.setView(
        { x0: Math.min(x0, x1), x1: Math.max(x0, x1), y0: Math.min(y0, y1), y1: Math.max(y0, y1) },
        { record: true },
      );
      s.actions.commitView(c.camera.view);
    }
    const z = Number(fields.z);
    const a = Number(fields.a);
    const [first, second] = hiddenAxes(s.plane).map((axis) => POSITION_KEYS[axis]!);
    s.actions.selectPlane({
      ...(fields.z.trim() && Number.isFinite(z) ? { [first!]: z - 1 } : {}),
      ...(fields.a.trim() && Number.isFinite(a) ? { [second!]: a - 1 } : {}),
    });
  };

  const reset = () => {
    controller()?.fullView();
    setReread((n) => n + 1);
  };

  const title = `Display Limits H(1->${ax?.size ?? 0})${meta && !ay ? "" : ` V(1->${ay?.size ?? 0})`}`;
  const units = availableUnits(ax).filter((u) => !ay || availableUnits(ay).includes(u));
  const input = (key: keyof typeof fields, label: string, disabled = false) => (
    <label style={styles.row}>
      {label}
      <input
        aria-label={label}
        value={fields[key]}
        disabled={disabled}
        onChange={(e) => setFields((f) => ({ ...f, [key]: e.target.value }))}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            draw();
          }
        }}
        style={styles.num}
      />
    </label>
  );
  return (
    <Frame label={title} testId="spex-limits-2d" onClose={onClose} style={styles.window}>
      <div style={styles.grid}>
        {input("h1", "Horiz First")}
        {input("h2", "Horiz Last")}
        {input("v1", "Vert First", !ay)}
        {input("v2", "Vert Last", !ay)}
        <label style={styles.row}>
          Units
          <select aria-label="Limit units" value={unit} onChange={(e) => setUnit(e.target.value as AxisUnit)}>
            {(["pts", "hz", "ppm"] as const).map((u) => (
              <option key={u} value={u} disabled={!units.includes(u)}>
                {unitText(u)}
              </option>
            ))}
          </select>
        </label>
        {input("z", "Z", !meta || meta.dims < 3)}
        {input("a", "A", !meta || meta.dims < 4)}
      </div>
      <div style={styles.buttons}>
        <button type="button" onClick={draw}>
          Draw
        </button>
        <button type="button" onClick={reset}>
          Reset
        </button>
        <button type="button" onClick={onClose}>
          Done
        </button>
      </div>
    </Frame>
  );
}

function Done({ onClose }: { onClose(): void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <div style={styles.buttons}>
      <button ref={ref} type="button" onClick={onClose}>
        Done
      </button>
    </div>
  );
}

const styles = {
  window: { width: "26rem", maxHeight: "calc(100% - 2rem)", overflowY: "auto", fontSize: font.size.md },
  grid: { display: "grid", gridTemplateColumns: "1fr 1fr", columnGap: space.lg, rowGap: space.xs },
  colors: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: space.sm },
  fieldset: { border: `1px solid ${color.border}`, borderRadius: 4, margin: 0, padding: "4px 8px 8px", display: "grid", gap: 4 },
  row: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: space.sm },
  disabled: { opacity: 0.5 },
  hint: { margin: 0, color: color.textMuted },
  range: { width: 110 },
  value: { width: "2.5em", textAlign: "right", fontFamily: font.mono },
  num: { width: 96, fontFamily: font.mono },
  swatch: { borderWidth: 2, borderStyle: "solid" },
  buttons: { display: "flex", justifyContent: "flex-end", gap: space.sm },
} satisfies Record<string, CSSProperties>;
