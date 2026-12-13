// Test-only React commit counter. Apps mount it in dev builds only
// (`import.meta.env.DEV`); Playwright reads `window.__SPEX_DEV__.commits` to
// prove hot interactions (contour stepping, pan, zoom) commit nothing.

import { Profiler, type ReactNode } from "react";

export interface SpexDevStats {
  commits: number;
}

declare global {
  interface Window {
    __SPEX_DEV__?: SpexDevStats;
  }
}

function stats(): SpexDevStats {
  window.__SPEX_DEV__ ??= { commits: 0 };
  return window.__SPEX_DEV__;
}

const onRender = () => {
  stats().commits++;
};

export function DevProfiler({ children }: { children?: ReactNode }) {
  return (
    <Profiler id="spex" onRender={onRender}>
      {children}
    </Profiler>
  );
}
