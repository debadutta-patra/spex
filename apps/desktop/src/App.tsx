import { TauriDataProvider } from "@spex/protocol/tauri";
import { createSpexStore, DevProfiler, persistSpexStore, SpexViewer } from "@spex/ui";
import { Fragment, useEffect, useLayoutEffect, useState } from "react";

import { startSpectrum } from "./boot";

const provider = new TauriDataProvider();

// Dev builds count React commits for the e2e hot-path checks.
const Root = import.meta.env.DEV ? DevProfiler : Fragment;

export function App() {
  const [store] = useState(() => createSpexStore());
  // Recent files, panel sizes and the theme are kept between sessions.
  useLayoutEffect(() => persistSpexStore(store, window.localStorage), [store]);
  // The viewer waits for the answer, or it would open another file first.
  const [start, setStart] = useState<{ file: string | undefined } | null>(null);
  useEffect(() => {
    void startSpectrum(provider).then((file) => setStart({ file }));
  }, []);
  return (
    <main>
      <Root>
        {start && <SpexViewer provider={provider} store={store} file={start.file} documentTitle debugHandle={import.meta.env.DEV} />}
      </Root>
    </main>
  );
}
