// TabRow: the workspace tabs, in a row of their own under the menu bar (or
// under a workspace's header), so that they stay in place when another
// workspace is shown. What is open stands at the right end.

import type { CSSProperties, ReactNode } from "react";

import { color, font, radius, size, space } from "./tokens";

export interface TabRowProps {
  /** The workspace tabs. */
  nav: ReactNode;
  /** The open file. */
  title?: ReactNode;
}

export function TabRow({ nav, title }: TabRowProps) {
  return (
    <div style={styles.row} data-testid="spex-tab-row">
      {nav}
      {title !== undefined && (
        <div style={styles.title} data-testid="spex-title">
          {title}
        </div>
      )}
    </div>
  );
}

const styles = {
  row: {
    display: "flex",
    alignItems: "stretch",
    gap: space.lg,
    height: size.tabRow,
    flexShrink: 0,
    padding: `0 ${space.md}px`,
    background: color.chrome,
    borderBottom: `1px solid ${color.border}`,
    boxSizing: "border-box",
  },
  title: {
    alignSelf: "center",
    marginLeft: "auto",
    minWidth: 0,
    padding: `1px ${space.md}px`,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: color.textMuted,
    background: color.surface,
    borderRadius: radius.md,
    fontFamily: font.mono,
    fontSize: font.size.sm,
  },
} satisfies Record<string, CSSProperties>;
