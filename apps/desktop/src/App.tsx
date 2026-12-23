import { TauriDataProvider } from "@spex/protocol/tauri";
import { createSpexStore, DevProfiler, persistSpexStore, SpexViewer } from "@spex/ui";
import { Fragment, useLayoutEffect, useState } from "react";

import { DEFAULT_SPECTRUM } from "./boot";

const provider = new TauriDataProvider();

// Dev builds count React commits for the e2e hot-path checks.
const Root = import.meta.env.DEV ? DevProfiler : Fragment;

export function App() {
  const [store] = useState(() => createSpexStore());
  // Recent files, panel sizes and the theme are kept between sessions.
  useLayoutEffect(() => persistSpexStore(store, window.localStorage), [store]);
  return (
    <main>
      <Root>
        <SpexViewer provider={provider} store={store} file={DEFAULT_SPECTRUM} documentTitle debugHandle={import.meta.env.DEV} />
      </Root>
    </main>
  );
}
