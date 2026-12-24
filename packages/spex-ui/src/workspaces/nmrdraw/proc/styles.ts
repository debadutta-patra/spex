// Styles of the processing panel and its windows.

import type { CSSProperties } from "react";

import { color, font, radius, space } from "../../../shell/tokens";
import type { PillKind } from "./run-state";

const input: CSSProperties = {
  flex: 1,
  minWidth: 0,
  width: "100%",
  boxSizing: "border-box",
  fontSize: font.size.md,
  fontFamily: font.mono,
};

export const styles = {
  root: { display: "flex", flexDirection: "column", gap: space.sm, fontSize: font.size.md, minWidth: 0 },
  mode: { color: color.text, fontSize: font.size.md },
  schedule: { width: "100%", boxSizing: "border-box", fontFamily: font.mono, fontSize: font.size.sm, resize: "vertical" },
  buttons: { display: "flex", gap: space.sm, flexWrap: "wrap" },
  small: { flex: 1, minWidth: 0, padding: "1px 2px" },
  // Execute NUS / Execute FT.
  grid2: { display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: space.sm },
  compare: { flex: 2, minWidth: 0 },
  pills: { display: "flex", flexWrap: "wrap", gap: space.sm },
  gear: { padding: "0 6px" },
  preset: { flex: "0 0 2.4em", minWidth: 0, fontSize: font.size.md },
  script: {
    display: "flex",
    alignItems: "center",
    color: color.textMuted,
    fontFamily: font.mono,
    fontSize: font.size.sm,
    whiteSpace: "nowrap",
    minWidth: 0,
  },
  // The head gives way first: /home/me/da…/N-HSQC/nmrproc.com.
  pathHead: { flex: "0 1000 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" },
  pathTail: { flex: "0 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" },
  firstIcon: { marginLeft: "auto" },
  warning: { margin: 0, color: color.warning, fontSize: font.size.sm },
  error: { margin: 0, color: color.danger, fontSize: font.size.sm, whiteSpace: "pre-wrap" },
  info: { margin: 0, color: color.textMuted, fontSize: font.size.sm },
  section: { background: color.surface, border: `1px solid ${color.border}`, borderRadius: radius.md, padding: `${space.sm}px ${space.md}px` },
  summary: { cursor: "pointer", color: color.text, fontWeight: 600 },
  sectionBody: { display: "flex", flexDirection: "column", gap: space.sm, paddingTop: space.sm },
  group: { display: "flex", flexDirection: "column", gap: space.xs },
  field: { display: "flex", alignItems: "center", gap: space.sm, minWidth: 0 },
  fieldLabel: { flex: "0 0 4.2em", color: color.textMuted },
  fieldBody: { flex: 1, minWidth: 0, display: "flex" },
  triple: { display: "flex", gap: space.sm, minWidth: 0 },
  // Window parameters: two by two, the name before the field.
  pairs: { display: "grid", gridTemplateColumns: "1fr 1fr", columnGap: space.md, rowGap: space.sm },
  pair: { minWidth: 0, display: "flex", alignItems: "center", gap: space.sm },
  pairLabel: { flex: "0 0 2.6em", color: color.textMuted, fontSize: font.size.sm },
  mini: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column" },
  miniLabel: { color: color.textMuted, fontSize: font.size.sm },
  inline: { display: "flex", alignItems: "center", flexWrap: "wrap", gap: space.sm, minWidth: 0, flex: 1 },
  check: { display: "inline-flex", alignItems: "center", gap: 2, whiteSpace: "nowrap" },
  disabled: { opacity: 0.5 },
  disabledWrap: { display: "inline-block" },
  input,
  dialog: {
    position: "fixed",
    left: "50%",
    top: "15%",
    transform: "translateX(-50%)",
    width: "min(40rem, 90vw)",
    maxHeight: "70vh",
    display: "flex",
    flexDirection: "column",
    gap: space.md,
    padding: space.lg,
    background: color.surface,
    border: `1px solid ${color.border}`,
    borderRadius: radius.md,
    boxShadow: `0 8px 24px ${color.shadow}`,
    zIndex: 20,
  },
  diff: {
    margin: 0,
    overflow: "auto",
    flex: 1,
    minHeight: 0,
    background: color.inset,
    border: `1px solid ${color.border}`,
    padding: space.sm,
    fontFamily: font.mono,
    fontSize: font.size.sm,
  },
  add: { color: color.success },
  del: { color: color.danger },
} satisfies Record<string, CSSProperties>;

const PILL_COLOR: Record<PillKind, string> = {
  notWritten: color.warning,
  notRun: color.warning,
  running: color.accent,
  upToDate: color.success,
  failed: color.danger,
  idle: color.textMuted,
};

export const pillStyle = (kind: PillKind): CSSProperties => ({ color: PILL_COLOR[kind], borderColor: PILL_COLOR[kind] });

/** The rules inline styles cannot express. Rendered once by the panel, inside its root. */
export const PROC_CSS = `
[data-spex-shell] .spex-proc .spex-button { flex: 1; min-width: 0; padding: 3px 6px; border: 1px solid ${color.border}; border-radius: ${radius.md}px; background: transparent; color: ${color.text}; font: inherit; font-size: ${font.size.md}px; cursor: pointer; }
[data-spex-shell] .spex-proc .spex-button:hover:enabled { background: ${color.hover}; }
[data-spex-shell] .spex-proc .spex-button.spex-primary { flex: none; padding: 5px 6px; border-color: ${color.accent}; background: ${color.accent}; color: ${color.onAccent}; font-weight: 600; }
[data-spex-shell] .spex-proc .spex-button.spex-primary:hover:enabled { background: ${color.accent}; filter: brightness(1.1); }
[data-spex-shell] .spex-proc .spex-button:disabled, [data-spex-shell] .spex-proc .spex-segments > button:disabled { opacity: 0.5; cursor: default; }
[data-spex-shell] .spex-proc .spex-segments { flex: 2; display: flex; min-width: 0; border: 1px solid ${color.border}; border-radius: ${radius.md}px; overflow: hidden; }
[data-spex-shell] .spex-proc .spex-segments > button { flex: 1 1 auto; min-width: 0; padding: 3px 4px; border: none; border-radius: 0; background: transparent; color: ${color.textMuted}; font: inherit; font-size: ${font.size.md}px; cursor: pointer; }
[data-spex-shell] .spex-proc .spex-segments > button + button { border-left: 1px solid ${color.border}; }
[data-spex-shell] .spex-proc .spex-segments > button:not([aria-pressed="true"]):hover:enabled { color: ${color.text}; background: ${color.surface}; }
[data-spex-shell] .spex-proc .spex-segments > button[aria-pressed="true"] { background: ${color.hover}; color: ${color.text}; font-weight: 600; }
[data-spex-shell] .spex-proc .spex-segments > button:focus-visible { outline: 2px solid ${color.accent}; outline-offset: -2px; }
[data-spex-shell] .spex-proc .spex-icon { padding: 0 4px; border: none; background: transparent; color: ${color.textMuted}; cursor: pointer; }
[data-spex-shell] .spex-proc .spex-icon:hover:enabled { color: ${color.text}; }
[data-spex-shell] .spex-proc .spex-pill { display: inline-flex; align-items: center; gap: 4px; max-width: 100%; padding: 1px 8px; border-width: 1px; border-style: solid; border-radius: 999px; background: ${color.inset}; font-family: inherit; font-size: ${font.size.sm}px; }
[data-spex-shell] .spex-proc button.spex-pill { cursor: pointer; }
[data-spex-shell] .spex-proc .spex-pill-dot { font-size: 8px; }
@media (prefers-reduced-motion: no-preference) {
  [data-spex-shell] .spex-proc .spex-pill[data-kind="running"] .spex-pill-dot { animation: spex-pulse 1.2s ease-in-out infinite; }
}
@keyframes spex-pulse { 50% { opacity: 0.2; } }
`;
