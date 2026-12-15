// CommandRow: the row under the menu bar, where nmrDraw keeps its command
// panel (X/Y/Z/A positions, Plus/Minus/First/Factor, (+)/(-)). For now it
// hosts the Z/A plane sliders and the contour fields; P1-14 replaces the
// contents with the X/Y/Z/A spinners and the one-line contour fields.

import type { CSSProperties, ReactNode } from "react";

import { color, font, size, space } from "./tokens";

export interface CommandRowProps {
  children: ReactNode;
}

export function CommandRow({ children }: CommandRowProps) {
  return (
    <section aria-label="Command row" data-testid="spex-command-row" style={styles.row}>
      {children}
    </section>
  );
}

const styles = {
  row: {
    display: "flex",
    alignItems: "center",
    gap: space.lg,
    minHeight: size.commandRow,
    flexShrink: 0,
    padding: `0 ${space.md}px`,
    background: color.chrome,
    borderBottom: `1px solid ${color.border}`,
    fontSize: font.size.md,
    boxSizing: "border-box",
    position: "relative",
  },
} satisfies Record<string, CSSProperties>;
