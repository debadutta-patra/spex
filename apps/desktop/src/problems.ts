// Errors that nothing in the interface caught go to the app's log file: an
// installed app has no console to look at. A workspace that fails to render
// is reported by its error screen (@spex/ui).
//
// The listeners are here, not in @spex/ui, which does not own the page.

import type { SpectrumDataProvider } from "@spex/protocol";

/** The browser's note that a size changed twice in one frame: harmless. */
const HARMLESS = /^ResizeObserver loop/;

/** Reports each different error of `page` once. Returns a function that stops it. */
export function logProblems(page: EventTarget, provider: Pick<SpectrumDataProvider, "writeLog">): () => void {
  const seen = new Set<string>();
  const report = (what: string, reason: unknown, where = "") => {
    const message = messageOf(reason);
    const key = `${what}: ${message}`;
    // One that comes back on every frame must not cost a call each time.
    if (HARMLESS.test(message) || seen.has(key) || seen.size >= 100) {
      return;
    }
    seen.add(key);
    const stack = reason instanceof Error ? (reason.stack ?? "") : "";
    // A failure to report it must not become the next error.
    void provider.writeLog?.("error", key, stack || where).catch(() => undefined);
  };
  const onError = (ev: Event) => {
    const { error, message, filename, lineno, colno } = ev as ErrorEvent;
    report("error", error ?? message, filename ? `at ${filename}:${lineno}:${colno}` : "");
  };
  const onRejection = (ev: Event) => report("unhandled rejection", (ev as PromiseRejectionEvent).reason);
  // It does not bubble: heard on its way down to the canvas.
  const onContextLost = () => report("error", "a plot lost its graphics context");

  page.addEventListener("error", onError);
  page.addEventListener("unhandledrejection", onRejection);
  page.addEventListener("webglcontextlost", onContextLost, true);
  return () => {
    page.removeEventListener("error", onError);
    page.removeEventListener("unhandledrejection", onRejection);
    page.removeEventListener("webglcontextlost", onContextLost, true);
  };
}

function messageOf(reason: unknown): string {
  if (reason instanceof Error) {
    return `${reason.name}: ${reason.message}`;
  }
  const message = typeof reason === "object" && reason !== null && "message" in reason ? reason.message : reason;
  return String(message);
}
