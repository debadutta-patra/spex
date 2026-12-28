import type { SystemDetails } from "@spex/protocol";

export interface AboutInfo {
  /** Of this interface. */
  version: string;
  /** What it was built from; empty when that is not known. */
  commit: string;
  /** Null when the server did not answer. */
  serverVersion: string | null;
  /** The desktop app's computer, or why it is not known; null in a web page. */
  system: SystemDetails | { problem: string } | null;
  /** The browser's own name for itself; it says nothing new in the desktop app. */
  browser: string;
  graphics: string;
}

/** `0.1.0 (a406a3c)`: builds between two releases have the same version. */
export function buildName(version: string, commit: string): string {
  return commit ? `${version} (${commit})` : version;
}

/** What Copy details puts on the clipboard, one fact in each line. */
export function aboutText({ version, commit, serverVersion, system, browser, graphics }: AboutInfo): string {
  const known = system && !("problem" in system) ? system : null;
  const lines = [`spex ${buildName(version, commit)}, ${system ? "desktop app" : "web app"}${known?.appImage ? " (AppImage)" : ""}`];
  if (serverVersion !== version) {
    lines.push(`Server: ${serverVersion === null ? "no answer" : `spex ${serverVersion}`}`);
  }
  if (known) {
    lines.push(`System: ${known.system}`, `Web view: ${known.webView}`, `NMRPipe: ${known.nmrPipe}`);
  } else if (system && "problem" in system) {
    lines.push(`System: unknown (${system.problem})`);
  }
  if (!known) {
    lines.push(`Browser: ${browser}`);
  }
  lines.push(`Graphics: ${graphics}`);
  return lines.join("\n");
}
