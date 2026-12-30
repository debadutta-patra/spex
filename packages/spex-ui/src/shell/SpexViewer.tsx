// SpexViewer: spex as one React component. The web and desktop apps show it
// over their whole window; another application puts it on a page of its own
// (docs/EMBEDDING.md). It hosts the workspaces, with a switcher in the menu
// bar of the spectrum workspace and in a header over the others.
//
// It belongs to a page it does not own: what reaches outside its root element
// (the page's title, the question on closing the page) is a prop.

import { describeGraphics, type ThemeName } from "@spex/canvas";
import type { DroppedItem, JobInfo, SpectrumDataProvider } from "@spex/protocol";
import {
  type CSSProperties,
  type ReactNode,
  type Ref,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useStore } from "zustand";

import { hasUnsavedWork, subscribeUnsavedWork, unsavedWork } from "../state/drafts";
import { type Limits, LimitsProvider, limitsOf, NO_LIMITS } from "../state/limits";
import { SpexStoreProvider } from "../state/react";
import { activeSpectrum, createSpexStore, type SpexData, type SpexStore } from "../state/store";
import { SPEX_VERSION } from "../version";
import { ConversionRun } from "../workspaces/conversion/conversion-run";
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
import type { MenuCommand } from "./menu-table";
import { PAGE_CSS } from "./page";
import { TabRow } from "./TabRow";
import { color, font, size, space, themeVars } from "./tokens";
import { offeredWorkspaces, type SpexWorkspaceId, switcherWorkspaces, windowTitle, WORKSPACES } from "./workspaces";

export interface SpexViewerProps {
  /** How spex reaches its server. Create it once, outside the component that renders the viewer. */
  provider: SpectrumDataProvider;
  /** The spectrum to show, inside the server's data roots. A new value opens that file. */
  file?: string | undefined;
  /** Default: the first of `workspaces`. */
  initialWorkspace?: SpexWorkspaceId | undefined;
  /** The workspaces a user can reach, in this order. Default: all. */
  workspaces?: readonly SpexWorkspaceId[] | undefined;
  /** Menu commands to leave out, with their keys. What a user may do is the server's to decide. */
  hiddenCommands?: readonly MenuCommand[] | undefined;
  /** Opened when the Table or Series workspace is first shown. */
  initialTable?: string | undefined;
  /** Scanned when the conversion workspace is first shown. */
  initialConversionDir?: string | undefined;
  /**
   * One from `createSpexStore()` that outlives the component keeps unsaved
   * work and running jobs while the host shows another page. Read once.
   */
  store?: SpexStore | undefined;
  /** The spectrum shown now, as the server names it. */
  onFileChange?: ((path: string | null) => void) | undefined;
  onWorkspaceChange?: ((workspace: SpexWorkspaceId) => void) | undefined;
  /** What closing the viewer would lose, in words, each time that changes. */
  onUnsavedChange?: ((unsaved: string[]) => void) | undefined;
  /** Whether spex sets the page's title. */
  documentTitle?: boolean | undefined;
  /** Whether closing or reloading the page asks while work is unsaved. */
  confirmUnload?: boolean | undefined;
  /** Application name in the title and in questions. */
  appName?: string | undefined;
  /**
   * The colours; `auto` follows the system's setting. Without it spex starts
   * dark and the user chooses (Draw ▸ Light theme).
   */
  theme?: ThemeName | "auto" | undefined;
  className?: string | undefined;
  /** For the root element, which fills its parent: the parent needs a height. */
  style?: CSSProperties | undefined;
  ref?: Ref<SpexViewerHandle> | undefined;
  /** Dev/test only (see NmrDrawWorkspace). */
  debugHandle?: boolean | undefined;
}

export interface SpexViewerHandle {
  /** Opens `path` in the spectrum workspace, also when it is the file shown. */
  openFile(path: string): void;
  /** Shows a workspace; one that is not offered is ignored. */
  showWorkspace(workspace: SpexWorkspaceId): void;
  /** What closing the viewer would lose, in words. */
  unsavedWork(): string[];
  /** Gives the keyboard to the viewer: to the plot, where there is one. */
  focus(): void;
}

/** The jobs closing the window would stop. A backend that does not answer must not keep it open. */
async function runningJobs(provider: SpectrumDataProvider): Promise<string[]> {
  const jobs = await Promise.race([
    provider.listJobs().catch(() => []),
    new Promise<JobInfo[]>((resolve) => setTimeout(resolve, 1000, [])),
  ]);
  return jobs.filter((j) => j.state === "running").map((j) => `running job ${j.scriptPath ?? `in ${j.cwd}`}`);
}

const LIGHT = "(prefers-color-scheme: light)";
const systemTheme = (): ThemeName => (window.matchMedia(LIGHT).matches ? "light" : "dark");
function subscribeSystemTheme(listener: () => void): () => void {
  const query = window.matchMedia(LIGHT);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

interface WorkspaceNavProps {
  tabs: readonly SpexWorkspaceId[];
  active: SpexWorkspaceId;
  onSelect(workspace: SpexWorkspaceId): void;
}

function WorkspaceNav({ tabs, active, onSelect }: WorkspaceNavProps) {
  return (
    <nav aria-label="Workspaces" data-testid="spex-workspace-nav" style={styles.nav}>
      {tabs.map((id) => {
        const current = active === id;
        return (
          <button
            key={id}
            type="button"
            aria-pressed={current}
            title={WORKSPACES[id].hint}
            data-workspace={id}
            style={{ ...styles.navButton, ...(current ? styles.navButtonActive : {}) }}
            onClick={() => onSelect(id)}
          >
            {WORKSPACES[id].label}
          </button>
        );
      })}
    </nav>
  );
}

interface FramedProps {
  view: SpexWorkspaceId;
  /** Shown when there is a spectrum workspace to go back to. */
  onBack: (() => void) | undefined;
  nav: ReactNode;
  /** Space around the workspace. */
  padded?: boolean;
  children: ReactNode;
}

/** A workspace other than the spectrum one, under its header. */
function Framed({ view, onBack, nav, padded = false, children }: FramedProps) {
  return (
    <div style={styles.framed} data-testid={`spex-${view.toLowerCase()}-view`}>
      <header style={styles.header}>
        {onBack && (
          <button type="button" onClick={onBack} title="Back to the spectrum (keeps the open file)" style={styles.back}>
            ← Back to spectrum
          </button>
        )}
        <h1 style={styles.title}>{WORKSPACES[view].title}</h1>
      </header>
      {nav && <TabRow nav={nav} />}
      <div style={padded ? styles.paddedBody : styles.body}>{children}</div>
    </div>
  );
}

/** The 3D or 4D spectrum shown, else the one opened last. */
function lastCube(state: SpexData): string | null {
  const active = activeSpectrum(state);
  const cubes = [...state.spectrumOrder.map((id) => state.spectra[id]), active].filter((m) => m && m.dims >= 3 && m.axes.every((a) => a.domain !== "time"));
  return cubes.at(-1)?.path ?? null;
}

export function SpexViewer({
  provider,
  file,
  initialWorkspace,
  workspaces,
  hiddenCommands,
  initialTable,
  initialConversionDir,
  store: given,
  onFileChange,
  onWorkspaceChange,
  onUnsavedChange,
  documentTitle = false,
  confirmUnload = true,
  appName = "spex",
  theme: givenTheme,
  className,
  style,
  ref,
  debugHandle = false,
}: SpexViewerProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [store] = useState(() => given ?? createSpexStore());
  // The host's theme goes into the store, where the plots read it, before they are drawn.
  const system = useSyncExternalStore(subscribeSystemTheme, systemTheme);
  const hostTheme = givenTheme === "auto" ? system : givenTheme;
  const chosenTheme = useStore(store, (s) => s.theme);
  const theme = hostTheme ?? chosenTheme;
  useLayoutEffect(() => store.getState().actions.setTheme(theme), [store, theme]);
  const offered = offeredWorkspaces(workspaces);
  const has = (id: SpexWorkspaceId) => offered.includes(id);
  const [chosen, setChosen] = useState<SpexWorkspaceId | undefined>(initialWorkspace);
  const view = chosen && has(chosen) ? chosen : offered[0]!;
  /**
   * What the spectrum workspace opens; `n` tells a second request for the same file from a repeated render.
   * With `keepView` it is only shown again: its zoom stays while it is the active spectrum, also in a store the host kept.
   */
  const [opening, setOpening] = useState<{ path: string | undefined; n: number; keepView: boolean; z?: number | undefined }>({
    path: file,
    n: 0,
    keepView: true,
  });
  const [overlayPaths, setOverlayPaths] = useState<string[] | undefined>(undefined);
  /** What the Strips button asked for, and the spectrum that was shown then. */
  const [stripOpts, setStripOpts] = useState<{ spectrumPath?: string; stripArgs?: string; from?: string | null }>({});
  const [path, setPath] = useState<string | null>(() => activeSpectrum(store.getState())?.path ?? null);

  // By content: a host may write the list in its JSX, a new array each time.
  const hiddenKey = [...(hiddenCommands ?? []), ...(givenTheme ? ["lightTheme"] : [])].join("\n");
  const hidden = useMemo(() => new Set(hiddenKey.split("\n") as MenuCommand[]), [hiddenKey]);

  /** The spectrum workspace opens `target`, or shows again what was last shown, as it mounts or at once. */
  const showSpectrum = (target?: string, z?: number) => {
    setOpening((o) => ({
      path: target ?? activeSpectrum(store.getState())?.path ?? o.path,
      n: o.n + 1,
      keepView: target === undefined,
      z,
    }));
    setChosen("nmrDraw");
  };
  const show = (id: SpexWorkspaceId) => {
    if (id !== view && has(id)) {
      if (id === "nmrDraw") {
        showSpectrum();
      } else {
        setChosen(id);
      }
    }
  };

  // A new `file` opens. One that only repeats what `onFileChange` reported is already shown.
  const [seenFile, setSeenFile] = useState(file);
  if (file !== seenFile) {
    setSeenFile(file);
    if (file && file !== path && has("nmrDraw")) {
      showSpectrum(file);
    }
  }

  useEffect(
    () =>
      store.subscribe((s, prev) => {
        if (s.activeId !== prev.activeId || s.spectra !== prev.spectra) {
          setPath(activeSpectrum(s)?.path ?? null);
        }
      }),
    [store],
  );

  // What the server allows, and whether it belongs to this interface.
  const [limits, setLimits] = useState<Limits>(NO_LIMITS);
  const [serverVersion, setServerVersion] = useState(SPEX_VERSION);
  useEffect(() => {
    let current = true;
    provider.health().then(
      (health) => {
        if (current) {
          const next = limitsOf(health);
          setLimits((old) => (old.edit === next.edit && old.jobs === next.jobs ? old : next));
          setServerVersion(health.version);
        }
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [provider]);

  // What draws the plots, for the log: it explains many a blank one. Later, as it delays the first plot.
  useEffect(() => {
    if (!provider.writeLog) {
      return;
    }
    const timer = setTimeout(() => {
      void provider.writeLog?.("info", `graphics: ${describeGraphics()}`).catch(() => undefined);
    }, 2000);
    return () => clearTimeout(timer);
  }, [provider]);

  // The host's callbacks, as last rendered: a new function is not a change to report.
  const callbacks = useRef({ onFileChange, onWorkspaceChange, onUnsavedChange });
  useLayoutEffect(() => {
    callbacks.current = { onFileChange, onWorkspaceChange, onUnsavedChange };
  });
  const reported = useRef<{ path: string | null; view: SpexWorkspaceId; unsaved: string }>({ path: null, view, unsaved: "" });
  useEffect(() => {
    if (reported.current.path !== path) {
      reported.current.path = path;
      callbacks.current.onFileChange?.(path);
    }
    if (reported.current.view !== view) {
      reported.current.view = view;
      callbacks.current.onWorkspaceChange?.(view);
    }
  }, [path, view]);
  useEffect(() => {
    const report = () => {
      const now = unsavedWork(store);
      if (now.join("\n") !== reported.current.unsaved) {
        reported.current.unsaved = now.join("\n");
        callbacks.current.onUnsavedChange?.(now);
      }
    };
    // A store the host kept may come with unsaved work.
    report();
    return subscribeUnsavedWork(store, report);
  }, [store]);

  useImperativeHandle(ref, () => ({
    openFile: (target) => {
      if (has("nmrDraw")) {
        showSpectrum(target);
      }
    },
    showWorkspace: show,
    unsavedWork: () => unsavedWork(store),
    focus: () => {
      const root = rootRef.current;
      (root?.querySelector<HTMLElement>("[data-spex-plot]") ?? root)?.focus({ preventScroll: true });
    },
  }));

  // The page had a title of its own before.
  useEffect(() => {
    if (!documentTitle) {
      return;
    }
    const before = document.title;
    return () => {
      document.title = before;
    };
  }, [documentTitle]);
  useEffect(() => {
    if (documentTitle) {
      const title = windowTitle(view, path, appName);
      document.title = title;
      void provider.setWindowTitle?.(title).catch(() => undefined);
    }
  }, [documentTitle, provider, view, path, appName]);

  // The browser asks before it closes or reloads a page with unsaved peaks, scripts or tables.
  useEffect(() => {
    if (!confirmUnload) {
      return;
    }
    const ask = (ev: BeforeUnloadEvent) => {
      if (hasUnsavedWork(store)) {
        ev.preventDefault();
      }
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [store, confirmUnload]);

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

  // Dropped on the desktop window, whatever is shown: a file opens as from File ▸ Open…,
  // a folder of spectrometer data on the conversion page.
  const openDropped = useRef<(dropped: DroppedItem) => void>(() => undefined);
  useLayoutEffect(() => {
    openDropped.current = ({ file: dropped, conversionDir }) => {
      if (conversionDir && has("conversion")) {
        ConversionRun.of(store).requestDir(conversionDir);
        setChosen("conversion");
      } else if (dropped && has("nmrDraw")) {
        showSpectrum(dropped);
      }
    };
  });
  useEffect(() => provider.onFilesDropped?.((dropped) => openDropped.current(dropped)), [provider]);

  const jumpFromStrip = (target: StripJumpTarget) => {
    // Another spectrum opens at its own plane: `z` goes with it.
    if (target.z !== undefined && activeSpectrum(store.getState())?.path === target.path) {
      store.getState().actions.selectPlane({ z: target.z });
    }
    showSpectrum(target.path, target.z);
  };

  // The strips of the 3D last opened, also while one of its projections is shown; those the
  // Strips button asked for until another 3D is.
  const cube = lastCube(store.getState());
  const strips = stripOpts.spectrumPath && (stripOpts.from === path || !cube || cube === stripOpts.spectrumPath) ? stripOpts : null;

  const tabs = switcherWorkspaces(offered);
  const nav = tabs.length > 0 ? <WorkspaceNav tabs={tabs} active={view} onSelect={show} /> : undefined;
  const framed = { view, nav, onBack: has("nmrDraw") ? () => showSpectrum() : undefined };
  /** Without a spectrum workspace to open `file`, the overlay and the strips start with it. */
  const own = has("nmrDraw") ? undefined : file;

  return (
    <div ref={rootRef} data-spex-root="" className={className} data-theme={theme} style={{ ...styles.root, ...themeVars(theme), ...style }} tabIndex={-1}>
      <style>{PAGE_CSS}</style>
      <SpexStoreProvider store={store}>
        <LimitsProvider value={limits}>
          {dialog}
          {serverVersion !== SPEX_VERSION && (
            <div role="status" data-testid="spex-version-notice" style={styles.notice}>
              <span>
                The server is spex {serverVersion}, this interface is {SPEX_VERSION}. Some things may not work until both are from the same
                release.
              </span>
              <button type="button" onClick={() => setServerVersion(SPEX_VERSION)}>
                Hide
              </button>
            </div>
          )}
          <div style={styles.workspace}>
            <ErrorScreen
              key={view}
              nav={nav}
              onError={(error, componentStack) => {
                const where = [error.stack, componentStack.trim() && `in:\n${componentStack.replace(/^\n+/, "")}`].filter(Boolean).join("\n");
                void provider
                  .writeLog?.("error", `the ${WORKSPACES[view].label} workspace stopped working: ${error.message}`, where)
                  .catch(() => undefined);
              }}
              onShowLog={provider.showLogFile && (() => provider.showLogFile!())}
            >
              {view === "nmrDraw" ? (
                <NmrDrawWorkspace
                  provider={provider}
                  store={store}
                  {...(opening.path ? { initialPath: opening.path } : {})}
                  {...(opening.z !== undefined ? { initialZ: opening.z } : {})}
                  openings={opening.n}
                  keepView={opening.keepView}
                  debugHandle={debugHandle}
                  workspaceNav={nav}
                  hiddenCommands={hidden}
                  {...(has("conversion") ? { onConvert: () => setChosen("conversion") } : {})}
                  {...(has("overlay")
                    ? {
                        onOpenOverlay: (paths) => {
                          if (paths && paths.length > 0) {
                            setOverlayPaths(paths);
                          }
                          setChosen("overlay");
                        },
                      }
                    : {})}
                  {...(has("strips")
                    ? {
                        onOpenStrips: (opts) => {
                          if (opts) {
                            setStripOpts({ ...opts, from: path });
                          }
                          setChosen("strips");
                        },
                      }
                    : {})}
                />
              ) : view === "conversion" ? (
                <Framed {...framed} padded>
                  <ConversionWorkspace
                    provider={provider}
                    store={store}
                    initialDir={initialConversionDir}
                    {...(has("nmrDraw") ? { onOpenResult: showSpectrum } : {})}
                  />
                </Framed>
              ) : view === "overlay" ? (
                <Framed {...framed}>
                  <OverlayWorkspace
                    key={own}
                    provider={provider}
                    store={store}
                    initialPaths={overlayPaths ?? (own ? [own] : undefined)}
                    debugHandle={debugHandle}
                  />
                </Framed>
              ) : view === "plotTab" ? (
                <Framed {...framed}>
                  <PlotTabWorkspace provider={provider} initialTabPath={initialTable} debugHandle={debugHandle} />
                </Framed>
              ) : view === "seriesFit" ? (
                <Framed {...framed}>
                  <SeriesFitWorkspace provider={provider} initialTablePath={initialTable} debugHandle={debugHandle} />
                </Framed>
              ) : view === "coupling" ? (
                <Framed {...framed}>
                  <CouplingWorkspace provider={provider} debugHandle={debugHandle} />
                </Framed>
              ) : view === "imageStack" ? (
                <Framed {...framed}>
                  <ImageStackWorkspace provider={provider} debugHandle={debugHandle} />
                </Framed>
              ) : (
                <Framed {...framed}>
                  <StripWorkspace
                    key={own}
                    provider={provider}
                    initialSpectrumPath={strips?.spectrumPath ?? cube ?? path ?? own}
                    loadAtStart={!!strips}
                    initialStripArgs={stripOpts.stripArgs}
                    {...(has("nmrDraw") ? { onJumpToPeak: jumpFromStrip } : {})}
                    debugHandle={debugHandle}
                  />
                </Framed>
              )}
            </ErrorScreen>
          </div>
        </LimitsProvider>
      </SpexStoreProvider>
    </div>
  );
}

const styles = {
  /** spex's fixed windows and layers stay inside the viewer. */
  root: { contain: "layout", isolation: "isolate" },
  workspace: { flex: "1 1 0", minHeight: 0 },
  notice: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
    flexShrink: 0,
    padding: `${space.sm}px ${space.md}px`,
    background: color.surface,
    borderBottom: `1px solid ${color.warning}`,
    fontSize: font.size.md,
  },
  framed: { display: "flex", flexDirection: "column", height: "100%", minHeight: 0, background: color.bg, color: color.text, fontFamily: font.ui },
  header: {
    display: "flex",
    alignItems: "center",
    gap: space.lg,
    height: size.menuBar,
    boxSizing: "border-box",
    flexShrink: 0,
    padding: `0 ${space.md}px`,
    background: color.chrome,
    borderBottom: `1px solid ${color.border}`,
  },
  title: { margin: 0, fontSize: font.size.lg, fontWeight: 600 },
  paddedBody: { flex: 1, minHeight: 0, display: "flex", flexDirection: "column", padding: `${space.md}px ${space.xl}px` },
  body: { flex: 1, minHeight: 0, display: "flex", flexDirection: "column" },
  nav: { display: "flex", alignItems: "stretch", flexShrink: 0 },
  back: { fontFamily: "inherit", fontSize: font.size.lg },
  navButton: {
    background: "transparent",
    color: color.textMuted,
    border: "none",
    borderBottom: "2px solid transparent",
    borderRadius: 0,
    padding: `2px ${space.lg}px 0`,
    fontSize: font.size.md,
    fontFamily: font.ui,
    cursor: "pointer",
  },
  navButtonActive: {
    background: color.surface,
    color: color.text,
    borderBottom: `2px solid ${color.accent}`,
  },
} satisfies Record<string, CSSProperties>;
