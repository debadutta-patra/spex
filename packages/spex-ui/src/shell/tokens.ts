// Design tokens for the spex shell: the dark theme as one set of colours,
// spacing, font sizes and region sizes. Shell regions and the workspaces that
// mount into them read these instead of repeating hex values.

export const color = {
  /** Window background. */
  bg: "#11151c",
  /** Menu bar, command row, dock tab strip, status bar. */
  chrome: "#161b22",
  /** Popups (menus, dialogs). */
  surface: "#1c2128",
  /** Inset areas (logs, code). */
  inset: "#0d1117",
  border: "#2d333b",
  text: "#d8dee9",
  textMuted: "#8b949e",
  accent: "#58a6ff",
  /** Hovered or focused menu item. */
  hover: "#264f78",
  warning: "#d29922",
  danger: "#f85149",
  success: "#3fb950",
} as const;

export const space = { xs: 2, sm: 4, md: 8, lg: 12, xl: 16 } as const;

export const font = {
  ui: "system-ui, sans-serif",
  mono: "ui-monospace, SFMono-Regular, Menlo, monospace",
  size: { sm: 11, md: 12, lg: 13 },
} as const;

export const radius = { sm: 3, md: 6 } as const;

/** Heights and widths of the shell regions (px). */
export const size = {
  menuBar: 28,
  commandRow: 32,
  dockTabs: 24,
  statusBar: 22,
  /** Width of a splitter's drag handle. */
  splitter: 4,
  /** Width of the collapsed left panel (its rail). */
  rail: 28,
} as const;

export const tokens = { color, space, font, radius, size } as const;

/**
 * The few rules inline styles cannot express (hover and focus). Rendered once
 * by the workspace inside its root, scoped by `[data-spex-shell]`.
 */
export const SHELL_CSS = `
[data-spex-shell] [data-menu-row]:focus { background: ${color.hover}; }
[data-spex-shell] [data-menu-row][aria-disabled="true"]:focus { background: ${color.chrome}; }
[data-spex-shell] [role="menubar"] > div > [role="menuitem"]:hover,
[data-spex-shell] [role="menubar"] > div > [role="menuitem"]:focus-visible { background: ${color.surface}; }
[data-spex-shell] .spex-splitter:hover,
[data-spex-shell] .spex-splitter:focus-visible { background: ${color.accent}; outline: none; }
`;
