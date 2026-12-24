// Dock: the bottom area with tabs (Script, 1D trial, Job log). Resizable and
// collapsible; its height, open state and tab are cold state in the store
// (`layout.dock`). Panels stay mounted while hidden, so a script being edited
// or a job log being written survives switching tabs or collapsing the dock.

import { type CSSProperties, type ReactNode, useId, useRef } from "react";

import { type DockTab, LAYOUT_LIMITS, type LayoutPatch, type LayoutSettings } from "../state/layout";
import { useKeyHint } from "./key-hint";
import { Splitter } from "./Splitter";
import { color, font, size, space } from "./tokens";

export interface DockPanel {
  id: DockTab;
  label: string;
  /** Tooltip: the nmrDraw command and key. */
  title: string;
  /** A sign after the label. */
  badge?: ReactNode;
  /** Null: not mounted (selecting the tab asks the host to mount it). */
  content: ReactNode | null;
}

export interface DockProps {
  layout: LayoutSettings["dock"];
  setLayout(patch: LayoutPatch): void;
  panels: readonly DockPanel[];
  /** A tab was chosen: the host mounts its panel and opens the dock. */
  onSelect(tab: DockTab): void;
  /** Drawn on the upper edge of the tab strip, which shows when the dock is collapsed too. */
  edge?: ReactNode;
}

export function Dock({ layout, setLayout, panels, onSelect, edge }: DockProps) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const keyHint = useKeyHint();
  return (
    <section aria-label="Dock" data-testid="spex-dock" data-open={String(layout.open)} style={styles.dock}>
      {layout.open && (
        <Splitter
          axis="y"
          invert
          target={() => bodyRef.current}
          size={layout.height}
          min={LAYOUT_LIMITS.dock.min}
          max={LAYOUT_LIMITS.dock.max}
          label="Resize dock"
          onCommit={(height) => setLayout({ dock: { height } })}
        />
      )}
      <div style={styles.strip}>
        {edge}
        <div role="tablist" aria-label="Dock tabs" style={styles.tabs}>
          {panels.map((p) => {
            const selected = layout.open && layout.tab === p.id;
            return (
              <button
                key={p.id}
                type="button"
                role="tab"
                id={`${id}-tab-${p.id}`}
                aria-selected={selected}
                aria-controls={`${id}-panel-${p.id}`}
                title={p.title}
                style={{ ...styles.tab, ...(selected ? styles.tabSelected : {}) }}
                onClick={() => (selected ? setLayout({ dock: { open: false } }) : onSelect(p.id))}
              >
                {p.label}
                {p.badge}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          aria-label={layout.open ? "Collapse dock" : "Expand dock"}
          aria-expanded={layout.open}
          title={keyHint(layout.open ? "Collapse the dock" : "Expand the dock", "toggleDock")}
          style={styles.toggle}
          onClick={() => (layout.open ? setLayout({ dock: { open: false } }) : onSelect(layout.tab))}
        >
          {layout.open ? "▾" : "▴"}
        </button>
      </div>
      <div ref={bodyRef} style={{ ...styles.body, height: layout.height, ...(layout.open ? {} : styles.collapsed) }}>
        {panels.map((p) =>
          p.content === null ? null : (
            <div
              key={p.id}
              role="tabpanel"
              id={`${id}-panel-${p.id}`}
              aria-labelledby={`${id}-tab-${p.id}`}
              hidden={!layout.open || layout.tab !== p.id}
              style={!layout.open || layout.tab !== p.id ? styles.collapsed : styles.panel}
            >
              {p.content}
            </div>
          ),
        )}
      </div>
    </section>
  );
}

const styles = {
  dock: { display: "flex", flexDirection: "column", flex: "0 1 auto", minHeight: 0, background: color.chrome },
  strip: {
    position: "relative",
    display: "flex",
    alignItems: "stretch",
    height: size.dockTabs,
    flexShrink: 0,
    borderTop: `1px solid ${color.border}`,
    boxSizing: "border-box",
  },
  tabs: { display: "flex", alignItems: "stretch" },
  tab: {
    border: "none",
    borderRight: `1px solid ${color.border}`,
    borderRadius: 0,
    background: "transparent",
    color: color.textMuted,
    padding: `0 ${space.lg}px`,
    fontSize: font.size.md,
    cursor: "pointer",
  },
  tabSelected: { color: color.text, background: color.bg, boxShadow: `inset 0 2px 0 ${color.accent}` },
  toggle: { marginLeft: "auto", border: "none", background: "transparent", color: color.textMuted, padding: `0 ${space.md}px` },
  body: { flex: "0 1 auto", minHeight: 0, overflow: "auto", background: color.bg, boxSizing: "border-box" },
  collapsed: { display: "none" },
  panel: { padding: space.md, boxSizing: "border-box", minHeight: "100%", display: "flex", flexDirection: "column" },
} satisfies Record<string, CSSProperties>;
