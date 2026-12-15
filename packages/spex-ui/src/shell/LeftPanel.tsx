// LeftPanel: the processing panel's place left of the plot (P1-17 mounts the
// form as `children`). Collapsible to a rail and resizable; its width and open
// state are cold state in the store (`layout.leftPanel`).

import { type CSSProperties, type ReactNode, useRef } from "react";

import { LAYOUT_LIMITS, type LayoutPatch, type LayoutSettings } from "../state/layout";
import { Splitter } from "./Splitter";
import { color, font, size, space } from "./tokens";

export interface LeftPanelProps {
  layout: LayoutSettings["leftPanel"];
  setLayout(patch: LayoutPatch): void;
  children?: ReactNode;
}

export function LeftPanel({ layout, setLayout, children }: LeftPanelProps) {
  const panelRef = useRef<HTMLElement>(null);
  if (!layout.open) {
    return (
      <aside aria-label="Processing panel" data-testid="spex-left-panel" data-open="false" style={styles.rail}>
        <button
          type="button"
          aria-label="Expand processing panel"
          title="Processing panel (Proc ▸ Processing panel)"
          style={styles.railButton}
          onClick={() => setLayout({ leftPanel: { open: true } })}
        >
          ▸
        </button>
        {/* Collapsed, the panel keeps its form (and unsaved edits) mounted but hidden. */}
        {children && <div hidden>{children}</div>}
      </aside>
    );
  }
  return (
    <>
      <aside
        ref={panelRef}
        aria-label="Processing panel"
        data-testid="spex-left-panel"
        data-open="true"
        style={{ ...styles.panel, width: layout.width }}
      >
        <header style={styles.header}>
          <span>Processing</span>
          <button
            type="button"
            aria-label="Collapse processing panel"
            title="Collapse the processing panel"
            style={styles.collapse}
            onClick={() => setLayout({ leftPanel: { open: false } })}
          >
            ◂
          </button>
        </header>
        <div style={styles.body}>{children ?? <p style={styles.placeholder}>Processing parameters will appear here.</p>}</div>
      </aside>
      <Splitter
        axis="x"
        target={() => panelRef.current}
        size={layout.width}
        min={LAYOUT_LIMITS.leftPanel.min}
        max={LAYOUT_LIMITS.leftPanel.max}
        label="Resize processing panel"
        onCommit={(width) => setLayout({ leftPanel: { width } })}
      />
    </>
  );
}

const styles = {
  panel: { display: "flex", flexDirection: "column", flexShrink: 0, minHeight: 0, background: color.chrome, boxSizing: "border-box" },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: `${space.sm}px ${space.md}px`,
    fontSize: font.size.md,
    color: color.textMuted,
    textTransform: "uppercase",
    letterSpacing: 0.5,
    borderBottom: `1px solid ${color.border}`,
  },
  collapse: { padding: "0 6px" },
  body: { flex: 1, minHeight: 0, overflow: "auto", padding: space.md },
  placeholder: { margin: 0, color: color.textMuted, fontSize: font.size.md },
  rail: {
    width: size.rail,
    flexShrink: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    paddingTop: space.sm,
    background: color.chrome,
    borderRight: `1px solid ${color.border}`,
    boxSizing: "border-box",
  },
  railButton: { padding: "2px 6px" },
} satisfies Record<string, CSSProperties>;
