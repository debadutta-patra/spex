// Styles of the conversion page.

import type { CSSProperties } from "react";

import { color, font, radius, space } from "../../shell/tokens";

export const styles = {
  root: { display: "flex", flexDirection: "column", height: "100%", minHeight: 0, gap: space.lg, overflow: "auto", fontSize: font.size.lg },
  toolbar: { display: "flex", alignItems: "center", gap: space.md, flexWrap: "wrap" },
  inline: { display: "inline-flex", alignItems: "center", gap: space.sm + 2, whiteSpace: "nowrap" },
  dir: { width: "28rem", maxWidth: "50vw" },
  vendor: { color: color.textMuted, fontFamily: font.mono, fontSize: font.size.md },
  error: { color: color.danger },
  muted: { color: color.textMuted },
  body: { display: "flex", gap: space.xl, flexWrap: "wrap", alignItems: "flex-start", minHeight: 0 },
  form: { display: "flex", flexDirection: "column", gap: space.lg, flex: "1 1 46rem", maxWidth: "58rem", minWidth: 0 },
  panel: {
    display: "flex",
    flexDirection: "column",
    gap: space.xl,
    padding: space.xl,
    background: color.chrome,
    border: `1px solid ${color.border}`,
    borderRadius: radius.md,
  },
  // bruker's upper part: names on the left, the protocol on the right.
  names: { display: "flex", flexWrap: "wrap", gap: `${space.md}px ${space.xl * 2}px` },
  pairs: { display: "grid", gridTemplateColumns: "max-content minmax(0, 1fr)", gap: `${space.sm + 2}px ${space.lg}px`, alignItems: "center", alignContent: "start" },
  nameColumn: { flex: "1.4 1 22rem" },
  protocolColumn: { flex: "1 1 15rem" },
  choices: { display: "grid", gridTemplateColumns: "max-content minmax(0, 1fr)", gap: `${space.sm + 2}px ${space.lg}px`, alignItems: "center" },
  radios: { display: "flex", flexWrap: "wrap", gap: `${space.xs}px ${space.xl}px`, alignItems: "center" },
  interleave: {
    display: "flex",
    flexDirection: "column",
    gap: space.md,
    paddingTop: space.lg,
    borderTop: `1px solid ${color.border}`,
  },
  question: { padding: `${space.md}px ${space.lg}px`, border: `1px solid ${color.warning}`, borderRadius: radius.md },
  entries: { display: "flex", flexWrap: "wrap", gap: space.md },
  rows: { display: "flex", flexWrap: "wrap", gap: space.sm, alignItems: "center", fontFamily: font.mono, fontSize: font.size.md },
  tableWrap: { overflowX: "auto" },
  legend: { margin: `${space.md}px 0 0`, color: color.textMuted, fontSize: font.size.md },
  derived: { padding: "0 5px", borderRadius: radius.sm, background: color.warningBg, color: color.onWarning },
  actions: { display: "flex", flexWrap: "wrap", gap: space.sm + 2, alignItems: "center" },
  status: { color: color.textMuted },
  side: { display: "flex", flexDirection: "column", gap: space.md, flex: "1 1 32rem", minWidth: 0 },
  sideHead: { display: "flex", alignItems: "center", gap: space.lg, flexWrap: "wrap" },
  code: {
    margin: 0,
    padding: space.md,
    background: color.inset,
    border: `1px solid ${color.border}`,
    borderRadius: radius.md,
    fontFamily: font.mono,
    fontSize: font.size.md,
    overflow: "auto",
    whiteSpace: "pre",
  },
  log: { minHeight: "5rem", maxHeight: "20rem" },
  embedded: { flex: "1 0 24rem", minHeight: "24rem", display: "flex", flexDirection: "column" },
} satisfies Record<string, CSSProperties>;

export const DIFF_STYLE: Record<"same" | "add" | "del", CSSProperties> = {
  same: { opacity: 0.75 },
  add: { color: color.success, background: color.addedBg },
  del: { color: color.danger, background: color.removedBg },
};

/**
 * The rules inline styles cannot express. Rendered once by the page, inside
 * its root; the doubled class outweighs the viewer's reset (shell/page.ts).
 */
export const CONVERSION_CSS = `
.spex-conv.spex-conv button, .spex-conv.spex-conv input, .spex-conv.spex-conv select, .spex-conv.spex-conv textarea { font-family: inherit; font-size: ${font.size.lg}px; }
.spex-conv.spex-conv button.spex-button { padding: 5px 12px; border: 1px solid ${color.border}; border-radius: ${radius.md}px; background: ${color.surface}; color: ${color.text}; cursor: pointer; white-space: nowrap; }
.spex-conv.spex-conv button.spex-button:hover:enabled { background: ${color.hover}; }
.spex-conv.spex-conv button.spex-button[data-next="true"]:enabled { border-color: ${color.accent}; background: ${color.accent}; color: ${color.onAccent}; font-weight: 600; }
.spex-conv.spex-conv button.spex-button[data-next="true"]:hover:enabled { filter: brightness(1.1); }
.spex-conv.spex-conv button.spex-button:disabled { opacity: 0.5; cursor: default; }
.spex-conv.spex-conv button.spex-button:focus-visible, .spex-conv.spex-conv button.spex-message:focus-visible { outline: 2px solid ${color.accent}; outline-offset: 1px; }
.spex-conv.spex-conv .spex-entry { display: flex; min-width: 0; }
.spex-conv.spex-conv .spex-entry > input, .spex-conv.spex-conv .spex-entry > select, .spex-conv.spex-conv .spex-entry > textarea { flex: 1; min-width: 0; width: 100%; box-sizing: border-box; height: 24px; padding: 0 6px; border: 1px solid ${color.border}; border-radius: ${radius.sm}px; background: ${color.inset}; color: ${color.text}; font-family: ${font.mono}; font-size: ${font.size.md}px; }
.spex-conv.spex-conv .spex-entry > select { font-family: inherit; }
.spex-conv.spex-conv .spex-entry > textarea { height: auto; padding: 3px 6px; resize: vertical; }
.spex-conv.spex-conv .spex-entry > :focus { outline: 2px solid ${color.accent}; outline-offset: -1px; }
.spex-conv.spex-conv .spex-entry > :disabled { opacity: 0.55; }
.spex-conv.spex-conv .spex-entry > select.spex-values { flex: none; width: 1.7em; margin-left: 2px; padding: 0 2px; color: ${color.textMuted}; }
.spex-conv.spex-conv select.spex-values > option { color: ${color.text}; font-family: ${font.mono}; }
.spex-conv.spex-conv .spex-entry[data-mark="changed"] > :first-child { border-color: ${color.accent}; }
.spex-conv.spex-conv .spex-entry[data-mark="derived"] > :first-child { background: ${color.warningBg}; color: ${color.onWarning}; }
.spex-conv.spex-conv .spex-entry[data-mark="warning"] > :first-child { border-color: ${color.warning}; }
.spex-conv.spex-conv .spex-entry[data-mark="error"] > :first-child { border-color: ${color.danger}; background: ${color.dangerBg}; color: ${color.onDanger}; }
.spex-conv.spex-conv .spex-row { padding: 0 5px; border: 1px solid ${color.border}; border-radius: ${radius.sm}px; white-space: nowrap; }
.spex-conv.spex-conv .spex-row[data-first="true"] { border-color: ${color.accent}; }
.spex-conv.spex-conv table { border-collapse: collapse; }
.spex-conv.spex-conv thead th { padding: 0 0 4px; font-weight: 600; text-align: left; }
.spex-conv.spex-conv tbody th { padding: 2px 16px 2px 0; font-weight: 400; text-align: left; white-space: nowrap; }
.spex-conv.spex-conv tbody td { padding: 2px 12px 2px 0; }
.spex-conv.spex-conv tbody td > .spex-entry { width: 11rem; }
.spex-conv.spex-conv .spex-flag { margin-left: 6px; color: ${color.textMuted}; font-family: ${font.mono}; font-size: ${font.size.sm}px; }
.spex-conv.spex-conv .spex-messages { display: flex; flex-direction: column; gap: 4px; margin: 0; padding: 8px 12px; border: 1px solid ${color.border}; border-radius: ${radius.md}px; }
.spex-conv.spex-conv .spex-messages[data-level="error"] { border-color: ${color.dangerBorder}; }
.spex-conv.spex-conv .spex-messages ul { display: flex; flex-direction: column; gap: 3px; margin: 0; padding: 0; list-style: none; }
.spex-conv.spex-conv .spex-messages li { color: ${color.textMuted}; }
.spex-conv.spex-conv .spex-messages li[data-level="error"] { color: ${color.danger}; }
.spex-conv.spex-conv .spex-messages li[data-level="warning"] { color: ${color.warning}; }
.spex-conv.spex-conv button.spex-message { padding: 0; border: none; background: none; color: inherit; text-align: left; cursor: pointer; }
.spex-conv.spex-conv button.spex-message:hover { text-decoration: underline; }
`;
