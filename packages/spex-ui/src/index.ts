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

export { PlaneWorkspace, type PlaneWorkspaceProps } from "./PlaneWorkspace";
