// Design tokens for the spex shell: the colours of both themes, spacing, font
// sizes and region sizes. Shell regions and the workspaces that mount into
// them read these instead of repeating hex values.
//
// `color` holds CSS variables, which the viewer's root element sets for the
// theme (`themeVars`): styles made from it need nothing more to follow a
// change. Code that draws on a canvas cannot read a variable and takes its
// colours from `PALETTE[theme]`, or from @spex/canvas's `CANVAS_THEMES`.

import type { ThemeName } from "@spex/canvas";
import type { CSSProperties } from "react";

const dark = {
  /** Window background. */
  bg: "#11151c",
  /** Menu bar, command row, dock tab strip, status bar. */
  chrome: "#161b22",
  /** Popups (menus, dialogs). */
  surface: "#1c2128",
  /** Inset areas (logs, code) and small plots. */
  inset: "#0d1117",
  border: "#2d333b",
  text: "#d8dee9",
  textMuted: "#8b949e",
  accent: "#58a6ff",
  /** Text on `accent`. */
  onAccent: "#0b0f14",
  /** Border of a chosen toggle. */
  chosen: "#38bdf8",
  /** Hovered or focused menu item. */
  hover: "#264f78",
  warning: "#d29922",
  danger: "#f85149",
  success: "#3fb950",
  /** Results and code in a dialog. */
  code: "#7ee787",
  /** nmrDraw's yellow text (Parameters, Info Window). */
  infoText: "#ffd84a",
  stderr: "#f0883e",
  /** A warning over a panel: background and text. */
  warningBg: "#3f2e12",
  onWarning: "#ffd9a0",
  /** A button that deletes: background, border and text. */
  dangerBg: "#5c2026",
  dangerBorder: "#963740",
  onDanger: "#ffd8dc",
  /** Changed lines of a script. */
  addedBg: "rgba(63, 185, 80, 0.12)",
  removedBg: "rgba(248, 81, 73, 0.12)",
  selectedRow: "rgba(63, 185, 80, 0.22)",
  rowLine: "rgba(255, 255, 255, 0.05)",
  badgeBg: "#1e293b",
  onBadge: "#7dd3fc",
  shadow: "rgba(0, 0, 0, 0.45)",
  backdrop: "rgba(0, 0, 0, 0.5)",
  /** Small plots of fits: points, their error bars, the curve, residuals, components. */
  dataPoint: "#38bdf8",
  errorBar: "#60a5fa",
  fitCurve: "#f59e0b",
  residual: "#a78bfa",
  series1: "#60a5fa",
  series2: "#34d399",
  series3: "#c084fc",
  series4: "#f472b6",
  /** Marks over a map: a chosen pair, a doubtful one, the one in focus. */
  mark: "#facc15",
  doubt: "#fb923c",
  focus: "#ffffff",
};

export type ColorName = keyof typeof dark;

const light: Record<ColorName, string> = {
  bg: "#ffffff",
  chrome: "#f3f5f8",
  surface: "#ffffff",
  inset: "#f8fafc",
  border: "#d0d7de",
  text: "#1f2328",
  textMuted: "#59636e",
  accent: "#0969da",
  onAccent: "#ffffff",
  chosen: "#0284c7",
  hover: "#cfe3fb",
  warning: "#8f6000",
  danger: "#cf222e",
  success: "#1a7f37",
  code: "#116329",
  infoText: "#6f4e00",
  stderr: "#bc4c00",
  warningBg: "#fff3cd",
  onWarning: "#664d03",
  dangerBg: "#ffebe9",
  dangerBorder: "#ff8182",
  onDanger: "#a40e26",
  addedBg: "rgba(45, 164, 78, 0.14)",
  removedBg: "rgba(207, 34, 46, 0.1)",
  selectedRow: "rgba(45, 164, 78, 0.2)",
  rowLine: "rgba(31, 35, 40, 0.08)",
  badgeBg: "#ddf4ff",
  onBadge: "#0550ae",
  shadow: "rgba(31, 35, 40, 0.2)",
  backdrop: "rgba(31, 35, 40, 0.35)",
  dataPoint: "#0284c7",
  errorBar: "#3b82f6",
  fitCurve: "#c2410c",
  residual: "#7c3aed",
  series1: "#2563eb",
  series2: "#047857",
  series3: "#9333ea",
  series4: "#db2777",
  mark: "#854d0e",
  doubt: "#c2410c",
  focus: "#000000",
};

/** The colours themselves, for canvases. */
export const PALETTE: Readonly<Record<ThemeName, Readonly<Record<ColorName, string>>>> = { dark, light };

const NAMES = Object.keys(dark) as ColorName[];
const variable = (name: ColorName) => `--spex-${name}`;

/** The colours as CSS variables, for styles. Dark where no viewer around the element has set them. */
export const color = Object.fromEntries(NAMES.map((n) => [n, `var(${variable(n)}, ${dark[n]})`])) as Record<ColorName, string>;

/** What the viewer's root element sets for `theme`. `colorScheme` styles the browser's own fields and scroll bars. */
export function themeVars(theme: ThemeName): CSSProperties {
  return { colorScheme: theme, ...Object.fromEntries(NAMES.map((n) => [variable(n), PALETTE[theme][n]])) };
}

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
  tabRow: 28,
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
