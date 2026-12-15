// OpenDialog: File ▸ Open…. A path field with the recent files, and on the
// desktop a "Browse…" button for the native file dialog (the provider's
// optional `pickPath`).

import { type CSSProperties, type FormEvent, useEffect, useRef, useState } from "react";

import { color, radius, space } from "./tokens";

export interface OpenDialogProps {
  initialPath: string;
  recentFiles: readonly string[];
  busy: boolean;
  /** The native "Open…" dialog, when the host has one. */
  pickPath?: (() => Promise<string | null>) | undefined;
  onOpen(path: string): void;
  onClose(): void;
}

export function OpenDialog({ initialPath, recentFiles, busy, pickPath, onOpen, onClose }: OpenDialogProps) {
  const [path, setPath] = useState(initialPath);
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
    const chosen = await pickPath?.();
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
        {pickPath && (
          <button type="button" onClick={() => void browse()} title="Choose a file with the system dialog">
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
