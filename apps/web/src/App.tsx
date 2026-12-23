import { HttpDataProvider } from "@spex/protocol/http";
import { createSpexStore, DevProfiler, persistSpexStore, SpexViewer } from "@spex/ui";
import { Fragment, useLayoutEffect, useState } from "react";

import { initialConversionDir, initialSpectrumPath, initialTabPath, initialWorkspace } from "./boot";

// Same origin by default: the Vite dev server proxies /api to spex-server.
const provider = new HttpDataProvider({ baseUrl: import.meta.env.VITE_SPEX_SERVER_URL ?? "" });

// Dev builds count React commits for the e2e hot-path checks.
const Root = import.meta.env.DEV ? DevProfiler : Fragment;

export function App() {
  const search = window.location.search;
  const [store] = useState(() => createSpexStore());
  // Recent files, panel sizes and the theme are kept between visits.
  useLayoutEffect(() => persistSpexStore(store, window.localStorage), [store]);
  return (
    <main>
      <Root>
        <SpexViewer
          provider={provider}
          store={store}
          file={initialSpectrumPath(search)}
          initialWorkspace={initialWorkspace(search)}
          initialConversionDir={initialConversionDir(search)}
          initialTable={initialTabPath(search)}
          documentTitle
          debugHandle={import.meta.env.DEV}
        />
      </Root>
    </main>
  );
}
