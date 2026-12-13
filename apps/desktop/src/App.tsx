import { TauriDataProvider } from "@spex/protocol/tauri";
import { DevProfiler, NmrDrawWorkspace } from "@spex/ui";
import { Fragment } from "react";

import { DEFAULT_SPECTRUM, desktopBootInfo } from "./boot";

const provider = new TauriDataProvider();

// Dev builds count React commits for the e2e hot-path checks.
const Root = import.meta.env.DEV ? DevProfiler : Fragment;

export function App() {
  return (
    <main>
      <h1>{desktopBootInfo()}</h1>
      <Root>
        <NmrDrawWorkspace provider={provider} initialPath={DEFAULT_SPECTRUM} debugHandle={import.meta.env.DEV} />
      </Root>
    </main>
  );
}
