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
  modeHintRef: Ref<HTMLSpanElement>;
  readoutRef: Ref<HTMLSpanElement>;
  keymapMode: KeymapMode;
  onKeymapMode(mode: KeymapMode): void;
}

export function StatusBar(props: StatusBarProps) {
  const { status, messageRef, jobStatusRef, modeHintRef, readoutRef, keymapMode, onKeymapMode } = props;
  return (
    <footer style={styles.bar} data-testid="spex-status-bar">
      <span role="status" style={styles.status}>
        {status}
      </span>
      <span ref={messageRef} style={styles.message} data-testid="spex-message" />
      <span ref={jobStatusRef} data-testid="spex-job-status" style={styles.job} title="The last job (Proc menu)" />
      <span ref={modeHintRef} style={styles.hint} data-testid="spex-mouse-mode" />
      <span ref={readoutRef} style={styles.readout} data-testid="spex-cursor-readout" />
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
    gap: space.lg,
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
  status: { opacity: 0.85, overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 },
  message: { color: color.warning, overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 },
  job: { color: color.textMuted, overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 },
  // In a narrow window the hint gives way first (its tooltip has all of it); the readout and Keys stay whole.
  hint: { marginLeft: "auto", opacity: 0.7, overflow: "hidden", textOverflow: "ellipsis", minWidth: 0, flexShrink: 20 },
  readout: { fontFamily: font.mono, minWidth: "16rem", textAlign: "right", flexShrink: 0 },
  keys: { display: "flex", alignItems: "center", flexShrink: 0, gap: space.sm, color: color.textMuted },
} satisfies Record<string, CSSProperties>;
