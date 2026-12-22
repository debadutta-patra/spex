import { HttpDataProvider } from "@spex/protocol/http";
import { createSpexStore, DevProfiler, persistSpexStore, SpexApp } from "@spex/ui";
import { Fragment, useEffect, useState } from "react";

import { initialConversionDir, initialSpectrumPath, initialTabPath, initialWorkspace } from "./boot";

// Same origin by default: the Vite dev server proxies /api to spex-server.
const provider = new HttpDataProvider({ baseUrl: import.meta.env.VITE_SPEX_SERVER_URL ?? "" });

// Dev builds count React commits for the e2e hot-path checks.
const Root = import.meta.env.DEV ? DevProfiler : Fragment;

export function App() {
  const search = window.location.search;
  const [store] = useState(() => createSpexStore());
  // Recent files and panel sizes are kept between visits.
  useEffect(() => persistSpexStore(store, window.localStorage), [store]);
  const ws = initialWorkspace(search);
  const initialView = ws === "nmrDraw" ? "spectrum" : ws;
  return (
    <main>
      <Root>
        <SpexApp
          provider={provider}
          store={store}
          initialPath={initialSpectrumPath(search)}
          initialView={initialView}
          initialConversionDir={initialConversionDir(search)}
          initialTabPath={initialTabPath(search)}
          debugHandle={import.meta.env.DEV}
        />
      </Root>
    </main>
  );
}
