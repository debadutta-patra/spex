// ContourToolbar: the contour fields of the command row, the same in every
// workspace that draws contours. Groups, with a line between them: levels
// (nmrDraw's Plus, Minus, First, (+), (-), Noise and Factor) and display (which
// signs are drawn, and what the workspace adds). The workspace puts its axes
// group before it and its view group after it, with ToolbarGroup.
//
// The fields are uncontrolled and follow the source by direct DOM writes, so
// stepping the level never re-renders React. Typing and the wheel over First
// preview the change (uniforms only); the settled value goes to the source.

import type { ContourLevels } from "@spex/canvas";
import { stepContourLevels } from "@spex/canvas";
import { type CSSProperties, type ReactNode, type RefObject, useEffect, useRef } from "react";

import { type ContourSigns, type ContourSource, formatLevel } from "../state/contour";
import { wheelSteps } from "../workspaces/nmrdraw/mouse-modes";
import type { KeyHint } from "./key-hint";
import { color, font, space } from "./tokens";

/** Quiet time after the last wheel step before First is kept (ms). */
const WHEEL_SETTLE_MS = 150;
/** Shift+wheel: this part of a whole step. */
const FINE_STEP = 0.1;

type LevelName = "fhi" | "mult" | "plev" | "nlev";
const LEVEL_NAMES: readonly LevelName[] = ["plev", "nlev", "fhi", "mult"];

const fieldText = (name: LevelName, levels: ContourLevels) => (name === "fhi" ? formatLevel(levels.fhi) : String(levels[name]));

/** Parses a level field; null when it is not a usable value. */
export function levelPatch(name: string, raw: string): Partial<Record<LevelName, number>> | null {
  const v = Number(raw);
  if (raw.trim() === "" || !Number.isFinite(v)) {
    return null;
  }
  switch (name) {
    case "fhi":
      return v > 0 ? { fhi: v } : null;
    case "mult":
      return v > 1 ? { mult: v } : null;
    case "plev":
    case "nlev":
      return v >= 0 ? { [name]: Math.min(64, Math.floor(v)) } : null;
    default:
      return null;
  }
}

export interface ToolbarGroupProps {
  label: string;
  /** The first group of the row has no line before it. */
  first?: boolean;
  children: ReactNode;
}

/** Controls that belong together, with a thin line before them. */
export function ToolbarGroup({ label, first = false, children }: ToolbarGroupProps) {
  return (
    <div role="group" aria-label={label} style={first ? styles.group : { ...styles.group, ...styles.divided }}>
      {children}
    </div>
  );
}

export interface ToolbarToggleProps {
  label: string;
  /** Its full name, when `label` is short. */
  name?: string;
  title: string;
  /** Leave out for a toggle whose state is written to the DOM. */
  on?: boolean;
  disabled?: boolean;
  buttonRef?: RefObject<HTMLButtonElement | null>;
  onClick(): void;
}

/** A button that stays pressed. */
export function ToolbarToggle({ label, name, title, on, disabled, buttonRef, onClick }: ToolbarToggleProps) {
  return (
    <button
      ref={buttonRef}
      type="button"
      className="spex-toggle"
      aria-label={name}
      {...(on === undefined ? {} : { "aria-pressed": on })}
      disabled={disabled}
      title={title}
      onClick={onClick}
    >
      {label}
    </button>
  );
}

export interface ContourToolbarProps {
  source: ContourSource;
  /** The Noise button. */
  onEstimateNoise(): void;
  /** Adds the keys to the tooltips, where the workspace has keys for the buttons. */
  keyHint?: KeyHint;
  /** More of the display group, after the two sign toggles. */
  display?: ReactNode;
  /** Why the fields have nothing to act on (a 1D file): greys them out. */
  why?: string | null;
}

export function ContourToolbar({ source, onEstimateNoise, keyHint = (text) => text, display, why = null }: ContourToolbarProps) {
  const formRef = useRef<HTMLFormElement>(null);
  const positiveRef = useRef<HTMLButtonElement>(null);
  const negativeRef = useRef<HTMLButtonElement>(null);
  /** Keeps what the wheel has only previewed so far. */
  const settle = useRef<() => void>(() => undefined);

  useEffect(() => {
    const form = formRef.current;
    if (!form) {
      return;
    }
    /** The field being typed in: it is left alone until its value is entered. */
    let typing: EventTarget | null = null;
    const field = (name: LevelName) => form.elements.namedItem(name) as HTMLInputElement;
    const write = () => {
      const { levels, signs } = source.get();
      for (const name of LEVEL_NAMES) {
        const el = field(name);
        const text = levels ? fieldText(name, levels) : "";
        if (el !== typing && el.value !== text) {
          el.value = text;
        }
      }
      positiveRef.current?.setAttribute("aria-pressed", String(signs.positive));
      negativeRef.current?.setAttribute("aria-pressed", String(signs.negative));
    };

    let pending: ContourLevels | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const keep = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      const levels = pending;
      pending = null;
      if (levels) {
        source.setLevels(levels);
      }
    };
    settle.current = keep;

    const onInput = (event: Event) => {
      typing = event.target;
      keep();
      const el = event.target as HTMLInputElement;
      const patch = levelPatch(el.name, el.value);
      const { levels } = source.get();
      if (patch && levels) {
        source.preview({ ...levels, ...patch });
      }
    };
    const onChange = (event: Event) => {
      typing = null;
      const el = event.target as HTMLInputElement;
      const { levels } = source.get();
      if (!levels || el.value === fieldText(el.name as LevelName, levels)) {
        return;
      }
      const patch = levelPatch(el.name, el.value);
      if (patch) {
        source.setLevels({ ...levels, ...patch });
        return;
      }
      // An unusable value: show and draw the kept one again.
      el.value = fieldText(el.name as LevelName, levels);
      source.preview(levels);
    };

    /** Left without a new value: the field follows the levels again. */
    const onLeave = () => {
      typing = null;
      write();
    };

    let carry = 0;
    const first = field("fhi");
    const onWheel = (event: WheelEvent) => {
      const levels = pending ?? source.get().levels;
      if (first.disabled || first.matches(":disabled") || !levels || event.ctrlKey || event.metaKey) {
        return;
      }
      event.preventDefault();
      // With Shift, browsers turn the wheel sideways.
      const moved = wheelSteps(carry, event.deltaY || event.deltaX, event.deltaMode);
      carry = moved.carry;
      if (!moved.steps) {
        return;
      }
      typing = null;
      pending = stepContourLevels(levels, moved.steps * (event.shiftKey ? FINE_STEP : 1));
      first.value = formatLevel(pending.fhi);
      source.preview(pending);
      if (timer !== null) {
        clearTimeout(timer);
      }
      timer = setTimeout(keep, WHEEL_SETTLE_MS);
    };

    write();
    const unsubscribe = source.subscribe(write);
    form.addEventListener("input", onInput);
    form.addEventListener("change", onChange);
    form.addEventListener("focusout", onLeave);
    first.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      keep();
      unsubscribe();
      form.removeEventListener("input", onInput);
      form.removeEventListener("change", onChange);
      form.removeEventListener("focusout", onLeave);
      first.removeEventListener("wheel", onWheel);
    };
  }, [source]);

  const step = (n: number) => {
    settle.current();
    const { levels } = source.get();
    if (levels) {
      source.setLevels(stepContourLevels(levels, n));
    }
  };
  const toggle = (sign: keyof ContourSigns) => {
    settle.current();
    const { signs } = source.get();
    source.setSigns({ ...signs, [sign]: !signs[sign] });
  };

  return (
    <form ref={formRef} style={styles.form} aria-label="Contour settings" onSubmit={(e) => e.preventDefault()}>
      <fieldset style={why ? { ...styles.fieldset, opacity: 0.5 } : styles.fieldset} disabled={!!why} title={why ?? undefined}>
        <ToolbarGroup label="Contour levels">
          <label style={styles.field} title={why ?? "Number of positive levels"}>
            Plus
            <input name="plev" aria-label="Positive levels" type="number" step="1" min="0" max="64" style={styles.count} />
          </label>
          <label style={styles.field} title={why ?? "Number of negative levels"}>
            Minus
            <input name="nlev" aria-label="Negative levels" type="number" step="1" min="0" max="64" style={styles.count} />
          </label>
          <label style={styles.field} title={why ?? "First (lowest) contour level. The wheel changes it by Factor, finer with Shift"}>
            First
            <input name="fhi" aria-label="First contour" inputMode="decimal" style={styles.num} />
          </label>
          <div style={styles.buttons}>
            <button type="button" onClick={() => step(1)} title={why ?? keyHint("Increment Contour: First × Factor", "contourUp")}>
              (+)
            </button>
            <button type="button" onClick={() => step(-1)} title={why ?? keyHint("Decrement Contour: First ÷ Factor", "contourDown")}>
              (-)
            </button>
            <button
              type="button"
              onClick={() => {
                settle.current();
                onEstimateNoise();
              }}
              title={why ?? keyHint("Estimate Noise: First = 6 × the noise", "estimateNoise")}
            >
              Noise
            </button>
          </div>
          <label style={styles.field} title={why ?? "Factor between contour levels"}>
            Factor
            <input name="mult" aria-label="Contour factor" type="number" step="0.05" min="1.01" style={styles.small} />
          </label>
        </ToolbarGroup>
        <ToolbarGroup label="Display">
          <ToolbarToggle
            buttonRef={positiveRef}
            label="Pos"
            name="Positive contours"
            title={why ?? "Show the positive contours"}
            onClick={() => toggle("positive")}
          />
          <ToolbarToggle
            buttonRef={negativeRef}
            label="Neg"
            name="Negative contours"
            title={why ?? "Show the negative contours"}
            onClick={() => toggle("negative")}
          />
          {display}
        </ToolbarGroup>
      </fieldset>
    </form>
  );
}

const styles = {
  form: { display: "flex", alignItems: "center", fontSize: font.size.md, minWidth: 0 },
  fieldset: { border: "none", margin: 0, padding: 0, minWidth: 0, display: "flex", flexWrap: "wrap", alignItems: "center", gap: space.md },
  group: { display: "flex", alignItems: "center", gap: space.sm + 2, flexShrink: 0 },
  divided: { borderLeft: `1px solid ${color.border}`, paddingLeft: space.md },
  field: { display: "flex", alignItems: "center", gap: space.sm },
  num: { width: 80, fontFamily: font.mono },
  count: { width: 36, fontFamily: font.mono },
  small: { width: 46, fontFamily: font.mono },
  buttons: { display: "flex", gap: space.sm },
} satisfies Record<string, CSSProperties>;
