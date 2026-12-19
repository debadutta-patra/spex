// OpenDialog: File ▸ Open…. A path field with the recent files, and a
// "Browse…" button: the native file dialog on the desktop (the provider's
// optional `pickPath`), the server's sandboxed file list on the web
// (`listDirectory`, FileBrowser).

import { type CSSProperties, type FormEvent, useEffect, useRef, useState } from "react";

import { FileBrowser, type FileChooserProvider } from "./FileChooser";
import { color, radius, space } from "./tokens";

export interface OpenDialogProps {
  initialPath: string;
  recentFiles: readonly string[];
  busy: boolean;
  /** The native "Open…" dialog, when the host has one. */
  pickPath?: (() => Promise<string | null>) | undefined;
  /** The web's file list: a provider with `listDirectory` (used when there is no `pickPath`). */
  chooser?: FileChooserProvider | undefined;
  onOpen(path: string): void;
  onClose(): void;
}

export function OpenDialog({ initialPath, recentFiles, busy, pickPath, chooser, onOpen, onClose }: OpenDialogProps) {
  const [path, setPath] = useState(initialPath);
  const [browsing, setBrowsing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (path.trim()) {
      onOpen(path.trim());
    }
  };

  const browse = async () => {
    if (!pickPath) {
      setBrowsing(true);
      return;
    }
    const chosen = await pickPath();
    if (chosen) {
      onOpen(chosen);
    }
  };

  return (
    <div
      role="dialog"
      aria-label="Open spectrum"
      data-testid="spex-open-dialog"
      style={styles.dialog}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <form onSubmit={submit} style={styles.form}>
        <label style={styles.label}>
          Path
          <input
            ref={inputRef}
            aria-label="Spectrum path"
            value={path}
            list="spex-recent-files"
            onChange={(e) => setPath(e.target.value)}
            placeholder="path/to/spectrum.ft2 or ft/test%03d.ft3"
            style={styles.input}
          />
          <datalist id="spex-recent-files">
            {recentFiles.map((f) => (
              <option key={f} value={f} />
            ))}
          </datalist>
        </label>
        {(pickPath || chooser?.listDirectory) && (
          <button
            type="button"
            onClick={() => void browse()}
            title={pickPath ? "Choose a file with the system dialog" : "Choose a file in the server's workspace"}
          >
            Browse…
          </button>
        )}
        <button type="submit" disabled={!path.trim() || busy}>
          Open
        </button>
        <button type="button" onClick={onClose}>
          Cancel
        </button>
      </form>
      {browsing && chooser && (
        <FileBrowser
          title="Open spectrum"
          provider={chooser}
          dir={path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ""}
          current={path.includes("/") ? path.slice(path.lastIndexOf("/") + 1) : path}
          onChoose={(chosen) => {
            setBrowsing(false);
            onOpen(chosen);
          }}
          onClose={() => setBrowsing(false)}
        />
      )}
    </div>
  );
}

const styles = {
  dialog: {
    position: "absolute",
    top: space.sm,
    left: space.md,
    zIndex: 40,
    padding: space.md,
    background: color.surface,
    border: `1px solid ${color.border}`,
    borderRadius: radius.md,
    boxShadow: "0 8px 24px rgba(0, 0, 0, 0.45)",
  },
  form: { display: "flex", alignItems: "center", gap: space.md },
  label: { display: "flex", alignItems: "center", gap: space.sm },
  input: { width: "28rem", maxWidth: "60vw", fontFamily: "monospace" },
} satisfies Record<string, CSSProperties>;
