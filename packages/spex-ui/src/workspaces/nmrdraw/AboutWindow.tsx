// File ▸ About spex: the version, and what a report of a problem should say
// about the computer. The text shown is the text copied.

import { describeGraphics } from "@spex/canvas";
import type { SpectrumDataProvider } from "@spex/protocol";
import { type CSSProperties, useEffect, useRef, useState } from "react";

import { color, font, radius, space } from "../../shell/tokens";
import { SPEX_COMMIT, SPEX_VERSION } from "../../version";
import { aboutText, buildName } from "./about-text";
import { Frame } from "./MenuWindows";
import { errorText } from "./tools";

const ISSUES = "https://github.com/debadutta-patra/spex/issues";

export interface AboutWindowProps {
  provider: Pick<SpectrumDataProvider, "health" | "systemDetails" | "showLogFile">;
  onClose(): void;
}

export function AboutWindow({ provider, onClose }: AboutWindowProps) {
  /** Null until everything is known: half of it is not worth copying. */
  const [details, setDetails] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const doneRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    doneRef.current?.focus();
    let current = true;
    const server = provider.health().then((h) => h.version, () => null);
    const system = provider.systemDetails?.().catch((e: unknown) => ({ problem: errorText(e) })) ?? null;
    void Promise.all([server, system]).then(([serverVersion, about]) => {
      if (current) {
        setDetails(aboutText({ version: SPEX_VERSION, commit: SPEX_COMMIT, serverVersion, system: about, browser: navigator.userAgent, graphics: describeGraphics() }));
      }
    });
    return () => {
      current = false;
    };
  }, [provider]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(details ?? "");
      setMessage("Copied");
    } catch {
      setMessage("Copying is not allowed here. Select the text above and copy it.");
    }
  };

  const showLog = () => {
    setMessage("");
    provider.showLogFile?.().catch((e: unknown) => setMessage(errorText(e)));
  };

  return (
    <Frame label="About spex" testId="spex-about" onClose={onClose} style={styles.window}>
      <p style={styles.text}>spex shows and processes NMR spectra in NMRPipe’s format. It is free software (MIT or Apache-2.0).</p>
      <pre style={styles.details} data-testid="spex-about-details" aria-label="Version and system">
        {details ?? `spex ${buildName(SPEX_VERSION, SPEX_COMMIT)}`}
      </pre>
      <p style={styles.text}>
        Something wrong? Copy these details into a report on{" "}
        <a href={ISSUES} target="_blank" rel="noopener noreferrer" title={ISSUES} style={styles.link}>
          GitHub
        </a>
        .{provider.showLogFile && " The log file often says why. It can name your files: look through it before you send it."}
      </p>
      <div style={styles.row}>
        <button type="button" disabled={details === null} title="Copy the version and system details" onClick={() => void copy()}>
          Copy details
        </button>
        {provider.showLogFile && (
          <button type="button" title="Open the folder of spex.log" onClick={showLog}>
            Show log file
          </button>
        )}
        <button ref={doneRef} type="button" title="Close this window" onClick={onClose}>
          Done
        </button>
        <span role="status" style={styles.message}>
          {message}
        </span>
      </div>
    </Frame>
  );
}

const styles = {
  window: { width: "36rem", boxSizing: "border-box", fontSize: font.size.md },
  text: { margin: 0 },
  details: {
    margin: 0,
    padding: space.md,
    fontFamily: font.mono,
    fontSize: font.size.sm,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    userSelect: "text",
    background: color.bg,
    border: `1px solid ${color.border}`,
    borderRadius: radius.sm,
  },
  link: { color: "inherit" },
  row: { display: "flex", alignItems: "center", gap: space.md },
  message: { color: color.textMuted, fontSize: font.size.sm, overflowWrap: "anywhere" },
} satisfies Record<string, CSSProperties>;
