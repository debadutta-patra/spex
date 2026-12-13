import { HttpDataProvider } from "@spex/protocol/http";
import { DevProfiler, NmrDrawWorkspace } from "@spex/ui";
import { Fragment } from "react";

import { bootInfo, initialSpectrumPath } from "./boot";

// Same origin by default: the Vite dev server proxies /api to spex-server.
const provider = new HttpDataProvider({ baseUrl: import.meta.env.VITE_SPEX_SERVER_URL ?? "" });

// Dev builds count React commits for the e2e hot-path checks.
const Root = import.meta.env.DEV ? DevProfiler : Fragment;

export function App() {
  return (
    <main>
      <h1>{bootInfo()}</h1>
      <Root>
        <NmrDrawWorkspace provider={provider} initialPath={initialSpectrumPath(window.location.search)} debugHandle={import.meta.env.DEV} />
      </Root>
    </main>
  );
}
