import { TauriDataProvider } from "@spex/protocol/tauri";
import { PlaneWorkspace } from "@spex/ui";

import { DEFAULT_SPECTRUM, desktopBootInfo } from "./boot";

const provider = new TauriDataProvider();

export function App() {
  return (
    <main>
      <h1>{desktopBootInfo()}</h1>
      <PlaneWorkspace provider={provider} initialPath={DEFAULT_SPECTRUM} />
    </main>
  );
}
