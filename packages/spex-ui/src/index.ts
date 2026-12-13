export type SpexWorkspaceId =
  | "nmrDraw"
  | "conversion"
  | "overlay"
  | "strips"
  | "plotTab"
  | "seriesFit"
  | "coupling"
  | "imageStack";

export const SPEX_VERSION = "0.1.0";

export * from "./keymap";
export * from "./state";
export { DevProfiler, type SpexDevStats } from "./dev/DevProfiler";
export {
  type NmrDrawDebugHandle,
  NmrDrawWorkspace,
  type NmrDrawWorkspaceProps,
} from "./workspaces/nmrdraw/NmrDrawWorkspace";
export { ContourPanel, type ContourPanelProps, formatLevel } from "./workspaces/nmrdraw/ContourPanel";
export {
  lutByName,
  MOUSE_MODE_HINT,
  type MouseMode,
  PLOT_MARGINS,
  PlaneController,
  type PlaneControllerOptions,
} from "./workspaces/nmrdraw/plane-controller";
export * from "./workspaces/conversion";
