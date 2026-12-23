// FileChooser: nmrDraw's "…" button beside a file field (P1-33). On the
// desktop it opens the native dialog (the provider's `pickPath`); on the web
// it opens FileBrowser, a list of the server's sandboxed workspace
// (`listDirectory`). Either way the answer is handed back as a path; the
// caller makes it relative to its own directory and applies it as typing
// the path would.

import type { DirectoryListing, SpectrumDataProvider } from "@spex/protocol";
import { type CSSProperties, useCallback, useEffect, useRef, useState } from "react";

import { color, font, radius, space } from "./tokens";

/** The provider calls a chooser can use (either is enough). */
export type FileChooserProvider = Pick<SpectrumDataProvider, "pickPath" | "listDirectory">;

/** True when `provider` offers a way to choose a file. */
export function canChooseFiles(provider: FileChooserProvider): boolean {
  return !!provider.pickPath || !!provider.listDirectory;
}

export interface FileChooserButtonProps {
  provider: FileChooserProvider;
  /** Accessible name, e.g. "Choose NUS Mask". */
  label: string;
  /** The folder shown first (the script's directory, say), in the backend's form. */
  dir: string;
  /** The field's current value, selected in the browser when it lies in `dir`. */
  current?: string;
  /** When true, chooses a directory instead of a file. */
  directory?: boolean | undefined;
  disabled?: boolean;
  onChoose(path: string): void;
}

/** "…": a file or directory for the field beside it. Renders nothing when the host has no chooser. */
export function FileChooserButton({ provider, label, dir, current, directory, disabled, onChoose }: FileChooserButtonProps) {
  const [browsing, setBrowsing] = useState(false);
  if (!canChooseFiles(provider)) {
    return null;
  }
  const open = async () => {
    if (provider.pickPath) {
      const chosen = await provider.pickPath({ directory: Boolean(directory), start: dir });
      if (chosen) {
        onChoose(chosen);
      }
    } else {
      setBrowsing(true);
    }
  };
  return (
    <>
      <button type="button" aria-label={label} title={label} disabled={disabled} style={styles.dots} onClick={() => void open()}>
        …
      </button>
      {browsing && provider.listDirectory && (
        <FileBrowser
          title={label}
          provider={provider}
          dir={dir}
          current={current}
          directory={directory}
          onChoose={(path) => {
            setBrowsing(false);
            onChoose(path);
          }}
          onClose={() => setBrowsing(false)}
        />
      )}
    </>
  );
}

export interface FileBrowserProps {
  title: string;
  /** Lists the directories shown (its `listDirectory`). */
  provider: FileChooserProvider;
  /** The directory shown first; the workspace root if it cannot be listed. */
  dir: string;
  /** A name (relative to `dir`) to select at first. */
  current?: string | undefined;
  /** When true, chooses the navigated directory instead of a file. */
  directory?: boolean | undefined;
  onChoose(path: string): void;
  onClose(): void;
}

/** The web's file chooser: one directory of the server's workspace at a time. */
export function FileBrowser({ title, provider, dir, current, directory = false, onChoose, onClose }: FileBrowserProps) {
  const [listing, setListing] = useState<DirectoryListing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const request = useRef(0);
  const start = useRef({ dir, current, directory });

  const go = useCallback(
    async (path: string): Promise<DirectoryListing | null> => {
      const ticket = ++request.current;
      try {
        if (!provider.listDirectory) {
          throw new Error("This host cannot list directories");
        }
        const l = await provider.listDirectory(path);
        if (ticket === request.current) {
          setListing(l);
          setError(null);
          setSelected(null);
        }
        return l;
      } catch (e) {
        if (ticket !== request.current) {
          return null;
        }
        setError(e instanceof Error ? e.message : String(e));
        return null;
      }
    },
    [provider],
  );

  useEffect(() => {
    const { dir, current, directory } = start.current;
    void go(dir)
      .then((l) => (l || !dir ? l : go("")))
      .then((l) => {
        if (directory) {
          return;
        }
        const name = current?.trim();
        if (l && name && !name.includes("/")) {
          const hit = l.entries.find((e) => !e.dir && e.name === name);
          if (hit) {
            setSelected(hit.path);
          }
        }
      });
  }, [go]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-testid="spex-file-browser"
      style={styles.dialog}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <strong>{title}</strong>
      <div style={styles.where}>
        <button
          type="button"
          aria-label="Up one directory"
          title="Up one directory"
          disabled={listing?.parent == null}
          onClick={() => listing?.parent != null && void go(listing.parent)}
        >
          ↑
        </button>
        <code data-testid="spex-file-browser-dir" style={styles.path}>
          {listing ? `/${listing.path}` : "…"}
        </code>
      </div>
      <ul role="listbox" aria-label="Files" style={styles.list}>
        {listing?.entries.map((e) => {
          const fileDisabled = directory && !e.dir;
          return (
            <li
              key={e.path}
              role="option"
              aria-selected={!fileDisabled && selected === e.path}
              aria-disabled={fileDisabled ? "true" : undefined}
              data-dir={e.dir ? "" : undefined}
              tabIndex={fileDisabled ? -1 : 0}
              style={{
                ...styles.item,
                ...(fileDisabled ? styles.itemDisabled : null),
                ...(!fileDisabled && selected === e.path ? styles.selected : null),
              }}
              onClick={() => {
                if (e.dir) {
                  void go(e.path);
                } else if (!directory) {
                  setSelected(e.path);
                }
              }}
              onDoubleClick={() => !directory && !e.dir && onChoose(e.path)}
              onKeyDown={(k) => {
                if (k.key === "Enter") {
                  k.preventDefault();
                  if (e.dir) {
                    void go(e.path);
                  } else if (!directory) {
                    onChoose(e.path);
                  }
                }
              }}
            >
              {e.dir ? `${e.name}/` : e.name}
            </li>
          );
        })}
        {listing && listing.entries.length === 0 && <li style={styles.empty}>(empty)</li>}
      </ul>
      {error && (
        <p role="alert" style={styles.error}>
          {error}
        </p>
      )}
      <div style={styles.buttons}>
        {directory ? (
          <button
            type="button"
            disabled={!listing}
            title={listing ? `Choose /${listing.path}` : undefined}
            onClick={() => listing && onChoose(listing.path || ".")}
          >
            Choose
          </button>
        ) : (
          <button type="button" disabled={!selected} onClick={() => selected && onChoose(selected)}>
            Choose
          </button>
        )}
        <button type="button" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}

const styles = {
  dots: { padding: `0 ${space.sm}px`, minWidth: 22 },
  dialog: {
    position: "fixed",
    top: "15vh",
    left: "50%",
    transform: "translateX(-50%)",
    zIndex: 100,
    display: "flex",
    flexDirection: "column",
    gap: space.md,
    width: "26rem",
    maxWidth: "90vw",
    padding: space.lg,
    background: color.surface,
    color: color.text,
    border: `1px solid ${color.border}`,
    borderRadius: radius.md,
    boxShadow: `0 8px 24px ${color.shadow}`,
    fontSize: font.size.md,
  },
  where: { display: "flex", alignItems: "center", gap: space.sm },
  path: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: color.textMuted,
  },
  list: {
    margin: 0,
    padding: 0,
    listStyle: "none",
    height: "16rem",
    overflowY: "auto",
    background: color.inset,
    border: `1px solid ${color.border}`,
    borderRadius: radius.sm,
    fontFamily: font.mono,
  },
  item: {
    padding: `${space.xs}px ${space.sm}px`,
    cursor: "pointer",
    whiteSpace: "nowrap",
  },
  itemDisabled: {
    color: color.textMuted,
    cursor: "default",
  },
  selected: { background: color.hover },
  empty: { padding: space.sm, color: color.textMuted },
  error: { margin: 0, color: color.danger },
  buttons: { display: "flex", justifyContent: "flex-end", gap: space.sm },
} satisfies Record<string, CSSProperties>;
