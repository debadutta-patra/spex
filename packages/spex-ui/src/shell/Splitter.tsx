// Splitter: a drag handle that resizes a shell region. Dragging writes the
// region's size to the DOM directly (no React render per pointer move); the
// settled size is committed once on release (invariant 5). Arrow keys resize
// in 16 px steps for keyboard users.

import { type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, useRef } from "react";

import { color, size as sizes } from "./tokens";

export interface SplitterProps {
  /** "x" resizes a width (a vertical handle); "y" a height. */
  axis: "x" | "y";
  /** The element whose width or height changes. */
  target(): HTMLElement | null;
  /** The committed size. */
  size: number;
  min: number;
  max: number;
  /** Dragging towards negative coordinates grows the region (a dock below the plot). */
  invert?: boolean;
  label: string;
  onCommit(size: number): void;
}

const STEP = 16;

export function Splitter({ axis, target, size, min, max, invert = false, label, onCommit }: SplitterProps) {
  const drag = useRef<{ start: number; from: number; last: number } | null>(null);
  const prop = axis === "x" ? "width" : "height";
  const clamp = (v: number) => Math.min(max, Math.max(min, Math.round(v)));

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = target();
    if (!el || e.button !== 0) {
      return;
    }
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const from = axis === "x" ? el.getBoundingClientRect().width : el.getBoundingClientRect().height;
    drag.current = { start: axis === "x" ? e.clientX : e.clientY, from, last: from };
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    const el = target();
    if (!d || !el) {
      return;
    }
    const delta = (axis === "x" ? e.clientX : e.clientY) - d.start;
    d.last = clamp(d.from + (invert ? -delta : delta));
    el.style[prop] = `${d.last}px`;
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (d && d.last !== size) {
      onCommit(d.last);
    }
  };

  const onKeyDown = (e: ReactKeyboardEvent) => {
    const grow = axis === "x" ? "ArrowRight" : invert ? "ArrowUp" : "ArrowDown";
    const shrink = axis === "x" ? "ArrowLeft" : invert ? "ArrowDown" : "ArrowUp";
    const next = e.key === grow ? size + STEP : e.key === shrink ? size - STEP : e.key === "Home" ? min : e.key === "End" ? max : null;
    if (next === null) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    onCommit(clamp(next));
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={axis === "x" ? "vertical" : "horizontal"}
      aria-valuenow={size}
      aria-valuemin={min}
      aria-valuemax={max}
      title={`${label}: drag or use the arrow keys`}
      className="spex-splitter"
      style={axis === "x" ? styles.x : styles.y}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
    />
  );
}

const styles = {
  x: { width: sizes.splitter, flexShrink: 0, cursor: "col-resize", background: color.border, touchAction: "none" },
  y: { height: sizes.splitter, flexShrink: 0, cursor: "row-resize", background: color.border, touchAction: "none" },
} satisfies Record<string, CSSProperties>;
