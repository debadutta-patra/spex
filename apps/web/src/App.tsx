import { HttpDataProvider } from "@spex/protocol/http";
import { ConversionWorkspace, createSpexStore, DevProfiler, NmrDrawWorkspace } from "@spex/ui";
import { type CSSProperties, Fragment, useState } from "react";

import { bootInfo, initialConversionDir, initialSpectrumPath, initialWorkspace, type ShellWorkspace } from "./boot";

// Same origin by default: the Vite dev server proxies /api to spex-server.
const provider = new HttpDataProvider({ baseUrl: import.meta.env.VITE_SPEX_SERVER_URL ?? "" });

// Dev builds count React commits for the e2e hot-path checks.
const Root = import.meta.env.DEV ? DevProfiler : Fragment;

export function App() {
  const search = window.location.search;
  // One store for both workspaces, so switching keeps their state.
  const [store] = useState(() => createSpexStore());
  const [workspace, setWorkspace] = useState<ShellWorkspace>(() => initialWorkspace(search));
  const [spectrumPath, setSpectrumPath] = useState(() => initialSpectrumPath(search));
  const openResult = (path: string) => {
    setSpectrumPath(path);
    setWorkspace("nmrDraw");
  };
  return (
    <main>
      <h1>{bootInfo()}</h1>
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
          <ConversionWorkspace
            provider={provider}
            store={store}
            initialDir={initialConversionDir(search)}
            onOpenResult={openResult}
          />
        )}
      </Root>
    </main>
  );
}

// Out of the layout flow, so the workspace keeps the same size as without it.
const navStyle: CSSProperties = { position: "absolute", top: 8, right: 16, display: "flex", gap: 4 };
const tabStyle = (active: boolean): CSSProperties => (active ? { outline: "1px solid #58a6ff", fontWeight: 600 } : {});
