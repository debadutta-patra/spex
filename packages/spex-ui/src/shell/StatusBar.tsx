// StatusBar: what is open, short messages, the job status, the mouse mode and
// the cursor readout. The readout, mode hint, message and job status are
// written by imperative code through refs (the PlaneController, the JobLog),
// never through React state, so pointer moves do not re-render (invariant 5).

import type { CSSProperties, ReactNode, Ref } from "react";

import type { KeymapMode } from "../keymap/bindings";
import { color, font, size, space } from "./tokens";

export interface StatusBarProps {
  /** The open file or the loading/error text (role=status). */
  status: ReactNode;
  messageRef: Ref<HTMLSpanElement>;
  jobStatusRef: Ref<HTMLSpanElement>;
  /** The mouse mode's name; its tooltip has the whole text. */
  modeHintRef: Ref<HTMLSpanElement>;
  readoutRef: Ref<HTMLSpanElement>;
  /** The Shortcuts window is open. */
  shortcuts: boolean;
  shortcutsTitle: string;
  onShortcuts(): void;
  keymapMode: KeymapMode;
  onKeymapMode(mode: KeymapMode): void;
}

export function StatusBar(props: StatusBarProps) {
  const { status, messageRef, jobStatusRef, modeHintRef, readoutRef, shortcuts, shortcutsTitle, onShortcuts, keymapMode, onKeymapMode } = props;
  return (
    <footer style={styles.bar} data-testid="spex-status-bar">
      <span role="status" style={styles.status}>
        {status}
      </span>
      <span ref={messageRef} style={styles.message} data-testid="spex-message" />
      <span ref={jobStatusRef} data-testid="spex-job-status" style={styles.job} title="The last job (Proc menu)" />
      <span ref={modeHintRef} style={styles.hint} data-testid="spex-mouse-mode" />
      <span ref={readoutRef} style={styles.readout} data-testid="spex-cursor-readout" />
      <button type="button" aria-expanded={shortcuts} title={shortcutsTitle} style={styles.shortcuts} onClick={onShortcuts}>
        ? Shortcuts
      </button>
      <label style={styles.keys} title="Key bindings: Classic follows nmrDraw's menu letters">
        Keys
        <select aria-label="Keymap mode" value={keymapMode} onChange={(e) => onKeymapMode(e.target.value as KeymapMode)}>
          <option value="classic">Classic nmrDraw</option>
          <option value="modern">Modern</option>
        </select>
      </label>
    </footer>
  );
}

const styles = {
  bar: {
    display: "flex",
    alignItems: "center",
    gap: space.md,
    height: size.statusBar,
    flexShrink: 0,
    padding: `0 ${space.md}px`,
    background: color.chrome,
    borderTop: `1px solid ${color.border}`,
    fontSize: font.size.md,
    boxSizing: "border-box",
    whiteSpace: "nowrap",
    overflow: "hidden",
  },
  // The file makes room for the message and the job, so much more willingly that they lose no part of a pixel, which
  // would give them an ellipsis. The mouse mode, the readout, Shortcuts and Keys stay whole.
  status: { display: "flex", opacity: 0.85, overflow: "hidden", minWidth: 0, flexShrink: 1000000 },
  message: { color: color.warning, overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 },
  job: { color: color.textMuted, overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 },
  hint: { marginLeft: "auto", opacity: 0.7, flexShrink: 0 },
  // As wide as its longest usual text, so that nothing beside it moves with the cursor.
  readout: { fontFamily: font.mono, fontSize: font.size.sm, minWidth: "48ch", textAlign: "right", flexShrink: 0 },
  shortcuts: { flexShrink: 0, height: size.statusBar - 4, padding: `0 ${space.md}px`, fontSize: font.size.sm },
  keys: { display: "flex", alignItems: "center", flexShrink: 0, gap: space.sm, color: color.textMuted },
} satisfies Record<string, CSSProperties>;
