// SpexApp: the whole window, as the web and desktop apps show it. Hosts the
// shared workspaces (`spectrum` / NmrDrawWorkspace, `overlay`, `strips`,
// `conversion`) with an inline switcher in the menu bar (zero vertical height
// change on NmrDrawWorkspace) and a unified top header on secondary workspaces.

import type { JobInfo, SpectrumDataProvider } from "@spex/protocol";
import { type CSSProperties, useEffect, useState } from "react";

import { hasUnsavedWork, unsavedWork } from "../state/drafts";
import { SpexStoreProvider } from "../state/react";
import { activeSpectrum, createSpexStore, type SpexStore } from "../state/store";
import { ConversionWorkspace } from "../workspaces/conversion/ConversionWorkspace";
import { CouplingWorkspace } from "../workspaces/coupling/CouplingWorkspace";
import { ImageStackWorkspace } from "../workspaces/imagestack/ImageStackWorkspace";
import { NmrDrawWorkspace } from "../workspaces/nmrdraw/NmrDrawWorkspace";
import { OverlayWorkspace } from "../workspaces/overlay/OverlayWorkspace";
import { PlotTabWorkspace } from "../workspaces/plottab/PlotTabWorkspace";
import { SeriesFitWorkspace } from "../workspaces/seriesfit/SeriesFitWorkspace";
import { type StripJumpTarget, StripWorkspace } from "../workspaces/strips/StripWorkspace";
import { useConfirm } from "./ConfirmDialog";
import { ErrorScreen } from "./ErrorScreen";
import { color, font, radius, size, space } from "./tokens";

export type SpexView =
  | "spectrum"
  | "overlay"
  | "strips"
  | "plotTab"
  | "seriesFit"
  | "coupling"
  | "imageStack"
  | "conversion";

export interface SpexAppProps {
  provider: SpectrumDataProvider;
  /** Shared with the host; one is created otherwise. */
  store?: SpexStore;
  /** Opened on start. */
  initialPath?: string;
  initialView?: SpexView;
  /** Scanned when the conversion view first opens. */
  initialConversionDir?: string | undefined;
  /** Opened when the Table/XY Plot view first opens. */
  initialTabPath?: string | undefined;
  /** Dev/test only (see NmrDrawWorkspace). */
  debugHandle?: boolean;
  /** Application name in the window title. */
  appName?: string;
}

const WORKSPACE_TABS: readonly { id: SpexView; label: string }[] = [
  { id: "spectrum", label: "Spectrum" },
  { id: "overlay", label: "Overlay" },
  { id: "strips", label: "Strips" },
  { id: "plotTab", label: "Table" },
  { id: "seriesFit", label: "Series" },
  { id: "coupling", label: "Coupling" },
  { id: "imageStack", label: "Stack" },
];

/** The window title: the open file, then the application. */
export function windowTitle(view: SpexView, path: string | null, appName = "spex"): string {
  if (view === "conversion") {
    return `Convert spectrometer data — ${appName}`;
  }
  if (view === "overlay") {
    return `Overlay — ${appName}`;
  }
  if (view === "strips") {
    return `Strips — ${appName}`;
  }
  if (view === "plotTab") {
    return `Table & XY Plot — ${appName}`;
  }
  if (view === "seriesFit") {
    return `Series Fit & DOSY — ${appName}`;
  }
  if (view === "coupling") {
    return `Coupling & RDC — ${appName}`;
  }
  if (view === "imageStack") {
    return `Image Stack & PCA — ${appName}`;
  }
  return path ? `${path} — ${appName}` : appName;
}

/** The jobs closing the window would stop. A backend that does not answer must not keep it open. */
async function runningJobs(provider: SpectrumDataProvider): Promise<string[]> {
  const jobs = await Promise.race([
    provider.listJobs().catch(() => []),
    new Promise<JobInfo[]>((resolve) => setTimeout(resolve, 1000, [])),
  ]);
  return jobs.filter((j) => j.state === "running").map((j) => `running job ${j.scriptPath ?? `in ${j.cwd}`}`);
}

function WorkspaceNav({ active, onSelect }: { active: SpexView; onSelect(view: SpexView): void }) {
  return (
    <nav aria-label="Workspaces" data-testid="spex-workspace-nav" style={styles.nav}>
      {WORKSPACE_TABS.map((tab) => {
        const current = active === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            aria-pressed={current}
            data-workspace={tab.id}
            style={{ ...styles.navButton, ...(current ? styles.navButtonActive : {}) }}
            onClick={() => onSelect(tab.id)}
          >
            {tab.label}
          </button>
        );
      })}
    </nav>
  );
}

export function SpexApp({
  provider,
  store: given,
  initialPath,
  initialView = "spectrum",
  initialConversionDir,
  initialTabPath,
  debugHandle = false,
  appName = "spex",
}: SpexAppProps) {
  const [store] = useState(() => given ?? createSpexStore());
  const [view, setView] = useState<SpexView>(initialView);
  const [spectrumPath, setSpectrumPath] = useState(initialPath);
  const [overlayPaths, setOverlayPaths] = useState<string[] | undefined>(undefined);
  const [stripOpts, setStripOpts] = useState<{ spectrumPath?: string; stripArgs?: string }>({});
  const [path, setPath] = useState<string | null>(() => activeSpectrum(store.getState())?.path ?? null);

  useEffect(
    () =>
      store.subscribe((s, prev) => {
        if (s.activeId !== prev.activeId || s.spectra !== prev.spectra) {
          setPath(activeSpectrum(s)?.path ?? null);
        }
      }),
    [store],
  );

  useEffect(() => {
    const title = windowTitle(view, path, appName);
    document.title = title;
    void provider.setWindowTitle?.(title).catch(() => undefined);
  }, [provider, view, path, appName]);

  // The browser asks before it closes or reloads a page with unsaved peaks, scripts or tables.
  useEffect(() => {
    const ask = (ev: BeforeUnloadEvent) => {
      if (hasUnsavedWork(store)) {
        ev.preventDefault();
      }
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [store]);

  // The desktop window: closing it also stops running jobs.
  const { ask, dialog } = useConfirm();
  useEffect(
    () =>
      provider.onCloseRequested?.(async () => {
        const lost = [...unsavedWork(store), ...(await runningJobs(provider))];
        return (
          lost.length === 0 ||
          ask({ title: `Close ${appName} and lose this?`, items: lost, confirm: "Close anyway", cancel: "Keep it open" })
        );
      }),
    [provider, store, ask, appName],
  );

  const backToSpectrum = (open?: string) => {
    // The spectrum view mounts again and opens what was last shown.
    setSpectrumPath(open ?? activeSpectrum(store.getState())?.path ?? spectrumPath);
    setView("spectrum");
  };

  const jumpFromStrip = (target: StripJumpTarget) => {
    if (target.z !== undefined) {
      store.getState().actions.selectPlane({ z: target.z });
    }
    backToSpectrum(target.path);
  };

  const nav = <WorkspaceNav active={view} onSelect={(next) => (next === "spectrum" ? backToSpectrum() : setView(next))} />;

  return (
    <SpexStoreProvider store={store}>
      {dialog}
      <ErrorScreen key={view} nav={nav}>
        {view === "spectrum" ? (
          <NmrDrawWorkspace
            provider={provider}
            store={store}
            {...(spectrumPath ? { initialPath: spectrumPath } : {})}
            debugHandle={debugHandle}
            workspaceNav={nav}
            onConvert={() => setView("conversion")}
            onOpenOverlay={(paths) => {
              if (paths && paths.length > 0) {
                setOverlayPaths(paths);
              }
              setView("overlay");
            }}
            onOpenStrips={(opts) => {
              if (opts) {
                setStripOpts(opts);
              }
              setView("strips");
            }}
          />
        ) : view === "conversion" ? (
          <div style={styles.conversion} data-testid="spex-conversion-view">
            <header style={styles.header}>
              <button type="button" onClick={() => backToSpectrum()} title="Back to the spectrum (keeps the open file)">
                ← Back to spectrum
              </button>
              <h1 style={styles.title}>Convert spectrometer data</h1>
              <div style={styles.headerRight}>{nav}</div>
            </header>
            <div style={styles.body}>
              <ConversionWorkspace
                provider={provider}
                store={store}
                initialDir={initialConversionDir}
                onOpenResult={(p) => backToSpectrum(p)}
              />
            </div>
          </div>
        ) : view === "overlay" ? (
          <div style={styles.conversion} data-testid="spex-overlay-view">
            <header style={styles.header}>
              <button type="button" onClick={() => backToSpectrum()} title="Back to the spectrum (keeps the open file)">
                ← Back to spectrum
              </button>
              <h1 style={styles.title}>2D Overlay</h1>
              <div style={styles.headerRight}>{nav}</div>
            </header>
            <div style={styles.fullBody}>
              <OverlayWorkspace
                provider={provider}
                store={store}
                initialPaths={overlayPaths}
                debugHandle={debugHandle}
              />
            </div>
          </div>
        ) : view === "plotTab" ? (
          <div style={styles.conversion} data-testid="spex-plottab-view">
            <header style={styles.header}>
              <button type="button" onClick={() => backToSpectrum()} title="Back to the spectrum (keeps the open file)">
                ← Back to spectrum
              </button>
              <h1 style={styles.title}>Table &amp; XY Plot</h1>
              <div style={styles.headerRight}>{nav}</div>
            </header>
            <div style={styles.fullBody}>
              <PlotTabWorkspace provider={provider} initialTabPath={initialTabPath} debugHandle={debugHandle} />
            </div>
          </div>
        ) : view === "seriesFit" ? (
          <div style={styles.conversion} data-testid="spex-seriesfit-view">
            <header style={styles.header}>
              <button type="button" onClick={() => backToSpectrum()} title="Back to the spectrum (keeps the open file)">
                ← Back to spectrum
              </button>
              <h1 style={styles.title}>Series Fit &amp; DOSY</h1>
              <div style={styles.headerRight}>{nav}</div>
            </header>
            <div style={styles.fullBody}>
              <SeriesFitWorkspace provider={provider} initialTablePath={initialTabPath} debugHandle={debugHandle} />
            </div>
          </div>
        ) : view === "coupling" ? (
          <div style={styles.conversion} data-testid="spex-coupling-view">
            <header style={styles.header}>
              <button type="button" onClick={() => backToSpectrum()} title="Back to the spectrum (keeps the open file)">
                ← Back to spectrum
              </button>
              <h1 style={styles.title}>Coupling &amp; RDC</h1>
              <div style={styles.headerRight}>{nav}</div>
            </header>
            <div style={styles.fullBody}>
              <CouplingWorkspace provider={provider} debugHandle={debugHandle} />
            </div>
          </div>
        ) : view === "imageStack" ? (
          <div style={styles.conversion} data-testid="spex-imagestack-view">
            <header style={styles.header}>
              <button type="button" onClick={() => backToSpectrum()} title="Back to the spectrum (keeps the open file)">
                ← Back to spectrum
              </button>
              <h1 style={styles.title}>Image Stack &amp; PCA</h1>
              <div style={styles.headerRight}>{nav}</div>
            </header>
            <div style={styles.fullBody}>
              <ImageStackWorkspace provider={provider} debugHandle={debugHandle} />
            </div>
          </div>
        ) : (
          <div style={styles.conversion} data-testid="spex-strips-view">
            <header style={styles.header}>
              <button type="button" onClick={() => backToSpectrum()} title="Back to the spectrum (keeps the open file)">
                ← Back to spectrum
              </button>
              <h1 style={styles.title}>3D/4D Strips</h1>
              <div style={styles.headerRight}>{nav}</div>
            </header>
            <div style={styles.fullBody}>
              <StripWorkspace
                provider={provider}
                initialSpectrumPath={stripOpts.spectrumPath ?? activeSpectrum(store.getState())?.path}
                initialStripArgs={stripOpts.stripArgs}
                onJumpToPeak={jumpFromStrip}
                debugHandle={debugHandle}
              />
            </div>
          </div>
        )}
      </ErrorScreen>
    </SpexStoreProvider>
  );
}

const styles = {
  conversion: { display: "flex", flexDirection: "column", height: "100%", minHeight: 0, background: color.bg, color: color.text, fontFamily: font.ui },
  header: {
    display: "flex",
    alignItems: "center",
    gap: space.lg,
    height: size.menuBar + 4,
    flexShrink: 0,
    padding: `0 ${space.md}px`,
    background: color.chrome,
    borderBottom: `1px solid ${color.border}`,
  },
  headerRight: { marginLeft: "auto", display: "flex", alignItems: "center" },
  title: { margin: 0, fontSize: font.size.lg, fontWeight: 600 },
  body: { flex: 1, minHeight: 0, display: "flex", flexDirection: "column", padding: `${space.md}px ${space.xl}px` },
  fullBody: { flex: 1, minHeight: 0, display: "flex", flexDirection: "column" },
  nav: { display: "flex", alignItems: "center", gap: space.xs },
  navButton: {
    background: "transparent",
    color: color.textMuted,
    border: `1px solid transparent`,
    borderRadius: radius.sm,
    padding: `1px 5px`,
    fontSize: font.size.sm,
    fontFamily: font.ui,
    cursor: "pointer",
    lineHeight: "18px",
  },
  navButtonActive: {
    background: color.surface,
    color: color.text,
    borderColor: color.border,
  },
} satisfies Record<string, CSSProperties>;
