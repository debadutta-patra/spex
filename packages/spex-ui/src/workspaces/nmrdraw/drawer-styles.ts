// Styles the dock panels (macro editor, 1D trial) share: a column with a
// header row, a close button at its end and an error line.

import type { CSSProperties } from "react";

import { color } from "../../shell/tokens";

export const drawerStyles = {
  drawer: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    minWidth: 0,
    flex: "1 1 18rem",
    padding: 8,
    border: `1px solid ${color.border}`,
    borderRadius: 6,
    fontSize: 13,
  },
  header: { display: "flex", alignItems: "center", gap: 8 },
  inline: { display: "flex", alignItems: "center", gap: 4 },
  close: { marginLeft: "auto" },
  error: { color: color.danger, margin: 0 },
} satisfies Record<string, CSSProperties>;
