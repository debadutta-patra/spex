import { TauriDataProvider } from "@spex/protocol/tauri";
import { createSpexStore, DevProfiler, persistSpexStore, SpexViewer } from "@spex/ui";
import { Fragment, useEffect, useLayoutEffect, useState } from "react";

import { startView } from "./boot";

const provider = new TauriDataProvider();

// Dev builds count React commits for the e2e hot-path checks.
const Root = import.meta.env.DEV ? DevProfiler : Fragment;

export function App() {
  const [store] = useState(() => createSpexStore());
  // Recent files, panel sizes and the theme are kept between sessions.
  useLayoutEffect(() => persistSpexStore(store, window.localStorage), [store]);
  // The viewer waits for the answer, or it would show something else first.
  const [start, setStart] = useState<Awaited<ReturnType<typeof startView>> | null>(null);
  useEffect(() => {
    void startView(provider).then(setStart);
  }, []);
  return (
    <main>
      <Root>
        {start && <SpexViewer provider={provider} store={store} {...start} documentTitle debugHandle={import.meta.env.DEV} />}
      </Root>
    </main>
  );
}
