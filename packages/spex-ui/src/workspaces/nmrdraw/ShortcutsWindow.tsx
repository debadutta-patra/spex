// The Shortcuts window (status bar, or the Help key `?`): what the mouse
// buttons do in the mode that is on, and the keys of the key map in use.
// The plot keeps the keys while it is open, so that they can be tried.

import { type CSSProperties, type Ref } from "react";

import type { KeyAction, KeymapMode } from "../../keymap/bindings";
import { isMac } from "../../shell/key-hint";
import { shortcutGroups } from "../../shell/shortcuts";
import { color, font, radius, space } from "../../shell/tokens";
import { Frame } from "./MenuWindows";

export interface ShortcutsWindowProps {
  mode: KeymapMode;
  works(action: KeyAction): boolean;
  /** Receives nmrDraw's text for the mouse mode, now and when the mode changes. */
  mouseRef: Ref<HTMLParagraphElement>;
  onClose(): void;
}

export function ShortcutsWindow({ mode, works, mouseRef, onClose }: ShortcutsWindowProps) {
  return (
    <Frame label={`Shortcuts: ${mode === "classic" ? "Classic nmrDraw" : "Modern"} keys`} testId="spex-shortcuts" onClose={onClose} style={styles.window}>
      <section aria-label="Mouse" style={styles.mouse}>
        <strong>Mouse</strong>
        <p ref={mouseRef} style={styles.text} data-testid="spex-shortcuts-mouse" />
        <p style={styles.note}>Buttons are named from left to right. They change with the mouse mode (Mouse menu).</p>
      </section>
      <div style={styles.groups}>
        {shortcutGroups(mode, works, isMac).map((g) => (
          <section key={g.title} aria-label={g.title} style={styles.group}>
            <strong>{g.title}</strong>
            {g.items.map((s) => (
              <div key={s.action} style={styles.item}>
                <span style={styles.keys}>
                  {s.keys.map((k) => (
                    <kbd key={k} style={styles.key}>
                      {k}
                    </kbd>
                  ))}
                </span>
                <span>{s.label}</span>
              </div>
            ))}
          </section>
        ))}
      </div>
      <div>
        <button type="button" onClick={onClose} title="Close this window">
          Done
        </button>
      </div>
    </Frame>
  );
}

const styles = {
  window: { top: "auto", left: "auto", right: space.md, bottom: space.sm, width: "54rem", maxHeight: "calc(100% - 1rem)", boxSizing: "border-box", fontSize: font.size.md },
  mouse: { display: "flex", flexDirection: "column", gap: space.xs, flexShrink: 0 },
  text: { margin: 0 },
  note: { margin: 0, color: color.textMuted, fontSize: font.size.sm },
  groups: { columns: "15rem", columnGap: space.lg, overflow: "auto", minHeight: 0 },
  group: { display: "flex", flexDirection: "column", gap: 2, marginBottom: space.md },
  item: { display: "flex", alignItems: "baseline", gap: space.sm, breakInside: "avoid" },
  keys: { display: "inline-flex", flexWrap: "wrap", gap: 2, minWidth: "2.5rem", flexShrink: 0 },
  key: {
    minWidth: "1.1em",
    padding: "0 4px",
    textAlign: "center",
    fontFamily: font.mono,
    fontSize: font.size.sm,
    background: color.bg,
    border: `1px solid ${color.border}`,
    borderRadius: radius.sm,
  },
} satisfies Record<string, CSSProperties>;
