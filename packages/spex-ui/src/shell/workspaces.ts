// The workspaces of SpexViewer, and which of them a host shows.

export type SpexWorkspaceId =
  | "nmrDraw"
  | "overlay"
  | "strips"
  | "plotTab"
  | "seriesFit"
  | "coupling"
  | "imageStack"
  | "conversion";

export interface WorkspaceInfo {
  /** In the switcher. */
  label: string;
  /** Over the workspace, and in the window title. */
  title: string;
  /** The tooltip in the switcher. */
  hint: string;
}

export const WORKSPACES: Readonly<Record<SpexWorkspaceId, WorkspaceInfo>> = {
  nmrDraw: { label: "Spectrum", title: "Spectrum", hint: "FIDs and spectra as in nmrDraw, with processing" },
  overlay: { label: "Overlay", title: "2D Overlay", hint: "Several 2D spectra on one plot" },
  strips: { label: "Strips", title: "3D/4D Strips", hint: "Strips of a 3D or 4D spectrum at the peaks of a table" },
  plotTab: { label: "Table", title: "Table & XY Plot", hint: "A table (.tab) as a grid and an XY plot" },
  seriesFit: { label: "Series", title: "Series Fit & DOSY", hint: "Fits of relaxation and other series, and DOSY" },
  coupling: { label: "Coupling", title: "Coupling & RDC", hint: "Couplings and RDCs from IP/AP, HSQC/TROSY and COSY spectra" },
  imageStack: { label: "Stack", title: "Image Stack & PCA", hint: "A series as frames, with regions and PCA" },
  conversion: { label: "Convert", title: "Convert spectrometer data", hint: "Bruker, Varian or Delta data to an NMRPipe FID" },
};

/** Every workspace, in the switcher's order. */
export const ALL_WORKSPACES = Object.keys(WORKSPACES) as readonly SpexWorkspaceId[];

export function isWorkspaceId(id: unknown): id is SpexWorkspaceId {
  return typeof id === "string" && Object.hasOwn(WORKSPACES, id);
}

/** What a host asked for: known names once each, in its order; all of them when it named none. */
export function offeredWorkspaces(asked: readonly SpexWorkspaceId[] | undefined): readonly SpexWorkspaceId[] {
  const known = [...new Set(asked ?? [])].filter(isWorkspaceId);
  return known.length ? known : ALL_WORKSPACES;
}

/**
 * The switcher's buttons. The spectrum workspace opens the conversion one
 * from its File menu, so that has a button only without it. One button is no
 * choice, so then there are none.
 */
export function switcherWorkspaces(offered: readonly SpexWorkspaceId[]): readonly SpexWorkspaceId[] {
  const shown = offered.includes("nmrDraw") ? offered.filter((id) => id !== "conversion") : offered;
  return shown.length > 1 ? shown : [];
}

/** The window title: the open file or the workspace, then the application. */
export function windowTitle(view: SpexWorkspaceId, path: string | null, appName = "spex"): string {
  if (view === "nmrDraw") {
    return path ? `${path} — ${appName}` : appName;
  }
  return `${WINDOW_TITLES[view] ?? WORKSPACES[view].title} — ${appName}`;
}

/** Shorter than the heading over the workspace. */
const WINDOW_TITLES: Partial<Record<SpexWorkspaceId, string>> = { overlay: "Overlay", strips: "Strips" };
