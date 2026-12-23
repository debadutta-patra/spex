// Proc ▸ NMRPipe folder… (desktop app): which NMRPipe on this computer runs
// the scripts. The backend checks the folder before it keeps it, so what is
// saved works, at once and after a restart.

import type { NmrPipeSettings, SpectrumDataProvider } from "@spex/protocol";
import { type CSSProperties, type FormEvent, useEffect, useRef, useState } from "react";

import { color, font, space } from "../../shell/tokens";
import { Frame } from "./MenuWindows";
import { errorText } from "./tools";

/** The provider calls this window needs; a host without them has no such menu item. */
export type NmrPipeFolderProvider = Pick<SpectrumDataProvider, "pickPath"> &
  Required<Pick<SpectrumDataProvider, "nmrPipeSettings" | "setNmrPipeFolder">>;

export function hasNmrPipeFolder(provider: SpectrumDataProvider): provider is SpectrumDataProvider & NmrPipeFolderProvider {
  return !!provider.nmrPipeSettings && !!provider.setNmrPipeFolder;
}

export interface NmrPipeFolderWindowProps {
  provider: NmrPipeFolderProvider;
  /** Another folder is in use from now on. */
  onChanged(): void;
  onClose(): void;
}

/** What the window says about the folder in use. */
export function folderStatus(s: NmrPipeSettings): { text: string; bad: boolean } {
  if (s.problem) {
    return { text: s.nmrbase ? `No script can run with this folder: ${s.problem}` : s.problem, bad: true };
  }
  if (!s.nmrbase) {
    return { text: "No folder is chosen. Spectra open, but scripts and conversions do not run.", bad: false };
  }
  return { text: `In use: the programs in nmrbin.${s.bintype}.`, bad: false };
}

export function NmrPipeFolderWindow({ provider, onChanged, onClose }: NmrPipeFolderWindowProps) {
  const [settings, setSettings] = useState<NmrPipeSettings | null>(null);
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let current = true;
    inputRef.current?.focus();
    provider.nmrPipeSettings().then(
      (s) => {
        if (current) {
          setSettings(s);
          setFolder(s.nmrbase ?? "");
        }
      },
      (e) => {
        if (current) {
          setError(errorText(e));
        }
      },
    );
    return () => {
      current = false;
    };
  }, [provider]);

  const fixed = !settings || settings.fromEnvironment;
  const changed = !!settings && (folder.trim() !== (settings.nmrbase ?? "") || !!settings.problem);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (fixed || busy || !changed) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const now = await provider.setNmrPipeFolder(folder.trim());
      setSettings(now);
      setFolder(now.nmrbase ?? "");
      onChanged();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const browse = async () => {
    try {
      const chosen = await provider.pickPath?.({ directory: true, start: folder.trim() });
      if (chosen) {
        setFolder(chosen);
        setError(null);
      }
    } catch (err) {
      setError(errorText(err));
    }
  };

  const status = settings && folderStatus(settings);
  return (
    <Frame label="NMRPipe folder" testId="spex-nmrpipe-folder" onClose={onClose} style={styles.window}>
      <p style={styles.text}>
        Scripts and conversions run with the NMRPipe installed on this computer. Choose the folder that holds its <code>com</code> and{" "}
        <code>nmrbin</code> folders.
      </p>
      <form onSubmit={(e) => void save(e)} style={styles.row}>
        <input
          ref={inputRef}
          aria-label="NMRPipe folder"
          value={folder}
          readOnly={fixed}
          placeholder="/path/to/nmrpipe"
          spellCheck={false}
          onChange={(e) => setFolder(e.target.value)}
          style={styles.input}
        />
        {provider.pickPath && (
          <button type="button" onClick={() => void browse()} disabled={fixed || busy}>
            Browse…
          </button>
        )}
        <button type="submit" disabled={fixed || busy || !changed} title="Check the folder and use it from now on">
          Save
        </button>
        <button type="button" onClick={onClose}>
          Close
        </button>
      </form>
      {error ? (
        <p role="alert" style={styles.error}>
          {error}
        </p>
      ) : (
        status && (
          <p role="status" data-testid="spex-nmrpipe-status" style={status.bad ? styles.error : styles.text}>
            {status.text}
          </p>
        )
      )}
      {settings?.fromEnvironment ? (
        <p style={styles.hint}>SPEX_NMRBASE is set, and its folder is used. To choose one here, start spex without it.</p>
      ) : (
        settings?.file && <p style={styles.hint}>Kept in {settings.file}</p>
      )}
    </Frame>
  );
}

const styles = {
  window: { width: "38rem", fontSize: font.size.md },
  row: { display: "flex", alignItems: "center", gap: space.md },
  input: { flex: 1, minWidth: "8rem", fontFamily: font.mono },
  text: { margin: 0 },
  // What the backend says may be long, and in lines (a mistake in the file).
  error: { margin: 0, color: color.danger, whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
  hint: { margin: 0, color: color.textMuted, fontSize: font.size.sm, overflowWrap: "anywhere" },
} satisfies Record<string, CSSProperties>;
