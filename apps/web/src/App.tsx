import { HttpDataProvider } from "@spex/protocol/http";
import { PlaneWorkspace } from "@spex/ui";

import { bootInfo, initialSpectrumPath } from "./boot";

// Same origin by default: the Vite dev server proxies /api to spex-server.
const provider = new HttpDataProvider({ baseUrl: import.meta.env.VITE_SPEX_SERVER_URL ?? "" });

export function App() {
  return (
    <main>
      <h1>{bootInfo()}</h1>
      <PlaneWorkspace provider={provider} initialPath={initialSpectrumPath(window.location.search)} />
    </main>
  );
}
