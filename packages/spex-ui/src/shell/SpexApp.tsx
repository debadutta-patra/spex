// SpexApp: the whole window, as the web and desktop apps show it. The
// spectrum view (NmrDrawWorkspace in the shell) fills the window; File ▸
// Convert spectrometer data… replaces it with the conversion view, which has
// "Back to spectrum", and whose "Open result" returns to the spectrum with
// the converted file open. The window title names the open file.

import type { SpectrumDataProvider } from "@spex/protocol";
import { type CSSProperties, useEffect, useState } from "react";

import { SpexStoreProvider } from "../state/react";
import { activeSpectrum, createSpexStore, type SpexStore } from "../state/store";
import { ConversionWorkspace } from "../workspaces/conversion/ConversionWorkspace";
import { NmrDrawWorkspace } from "../workspaces/nmrdraw/NmrDrawWorkspace";
import { color, font, size, space } from "./tokens";

export type SpexView = "spectrum" | "conversion";

export interface SpexAppProps {
  provider: SpectrumDataProvider;
  /** Shared with the host; one is created otherwise. */
  store?: SpexStore;
  /** Opened on start. */
  initialPath?: string;
  initialView?: SpexView;
  /** Scanned when the conversion view first opens. */
  initialConversionDir?: string | undefined;
  /** Dev/test only (see NmrDrawWorkspace). */
  debugHandle?: boolean;
  /** Application name in the window title. */
  appName?: string;
}

/** The window title: the open file, then the application. */
export function windowTitle(view: SpexView, path: string | null, appName = "spex"): string {
  if (view === "conversion") {
    return `Convert spectrometer data — ${appName}`;
  }
  return path ? `${path} — ${appName}` : appName;
}

export function SpexApp({
  provider,
  store: given,
  initialPath,
  initialView = "spectrum",
  initialConversionDir,
  debugHandle = false,
  appName = "spex",
}: SpexAppProps) {
  const [store] = useState(() => given ?? createSpexStore());
  const [view, setView] = useState<SpexView>(initialView);
  const [spectrumPath, setSpectrumPath] = useState(initialPath);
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

  const backToSpectrum = (open?: string) => {
    // The spectrum view mounts again and opens what was last shown.
    setSpectrumPath(open ?? activeSpectrum(store.getState())?.path ?? spectrumPath);
    setView("spectrum");
  };

  return (
    <SpexStoreProvider store={store}>
      {view === "spectrum" ? (
        <NmrDrawWorkspace
          provider={provider}
          store={store}
          {...(spectrumPath ? { initialPath: spectrumPath } : {})}
          debugHandle={debugHandle}
          onConvert={() => setView("conversion")}
        />
      ) : (
        <div style={styles.conversion} data-testid="spex-conversion-view">
          <header style={styles.header}>
            <button type="button" onClick={() => backToSpectrum()} title="Back to the spectrum (keeps the open file)">
              ← Back to spectrum
            </button>
            <h1 style={styles.title}>Convert spectrometer data</h1>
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
      )}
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
  title: { margin: 0, fontSize: font.size.lg, fontWeight: 600 },
  body: { flex: 1, minHeight: 0, display: "flex", flexDirection: "column", padding: `${space.md}px ${space.xl}px` },
} satisfies Record<string, CSSProperties>;
