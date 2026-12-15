import { TauriDataProvider } from "@spex/protocol/tauri";
import { createSpexStore, DevProfiler, persistSpexStore, SpexApp } from "@spex/ui";
import { Fragment, useEffect, useState } from "react";

import { DEFAULT_SPECTRUM } from "./boot";

const provider = new TauriDataProvider();

// Dev builds count React commits for the e2e hot-path checks.
const Root = import.meta.env.DEV ? DevProfiler : Fragment;

export function App() {
  const [store] = useState(() => createSpexStore());
  // Recent files and panel sizes are kept between sessions.
  useEffect(() => persistSpexStore(store, window.localStorage), [store]);
  return (
    <main>
      <Root>
        <SpexApp provider={provider} store={store} initialPath={DEFAULT_SPECTRUM} debugHandle={import.meta.env.DEV} />
      </Root>
    </main>
  );
}
