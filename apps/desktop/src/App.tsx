import { TauriDataProvider } from "@spex/protocol/tauri";
import { ConversionWorkspace, createSpexStore, DevProfiler, NmrDrawWorkspace } from "@spex/ui";
import { type CSSProperties, Fragment, useState } from "react";

import { DEFAULT_SPECTRUM, desktopBootInfo } from "./boot";

const provider = new TauriDataProvider();

// Dev builds count React commits for the e2e hot-path checks.
const Root = import.meta.env.DEV ? DevProfiler : Fragment;

type ShellWorkspace = "nmrDraw" | "conversion";

export function App() {
  // One store for both workspaces, so switching keeps their state.
  const [store] = useState(() => createSpexStore());
  const [workspace, setWorkspace] = useState<ShellWorkspace>("nmrDraw");
  const [spectrumPath, setSpectrumPath] = useState(DEFAULT_SPECTRUM);
  const openResult = (path: string) => {
    setSpectrumPath(path);
    setWorkspace("nmrDraw");
  };
  return (
    <main>
      <h1>{desktopBootInfo()}</h1>
      <nav aria-label="Workspaces" style={navStyle}>
        <button type="button" aria-pressed={workspace === "nmrDraw"} style={tabStyle(workspace === "nmrDraw")} onClick={() => setWorkspace("nmrDraw")}>
          nmrDraw
        </button>
        <button type="button" aria-pressed={workspace === "conversion"} style={tabStyle(workspace === "conversion")} onClick={() => setWorkspace("conversion")}>
          Conversion
        </button>
      </nav>
      <Root>
        {workspace === "nmrDraw" ? (
          <NmrDrawWorkspace provider={provider} store={store} initialPath={spectrumPath} debugHandle={import.meta.env.DEV} />
        ) : (
          <ConversionWorkspace provider={provider} store={store} onOpenResult={openResult} />
        )}
      </Root>
    </main>
  );
}

// Out of the layout flow, so the workspace keeps the same size as without it.
const navStyle: CSSProperties = { position: "absolute", top: 8, right: 16, display: "flex", gap: 4 };
const tabStyle = (active: boolean): CSSProperties => (active ? { outline: "1px solid #58a6ff", fontWeight: 600 } : {});
