// Small windows of nmrDraw's menu commands (P1-25): the Information window
// (Info Window `I`, Parameters `q`), NMRPipe Command (`N`) and Write (`w`).
// They float over the plot like the Open dialog; Escape or Done closes them.

import { type CSSProperties, type FormEvent, type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";

import { color, font, radius, space } from "../../shell/tokens";
import { NMRPIPE_PRESETS } from "./menu-commands";

export interface FrameProps {
  label: string;
  testId: string;
  onClose(): void;
  children: ReactNode;
  style?: CSSProperties;
  /** Stays behind the other windows, the Open dialog and the menus: for one as large as the plot. */
  behind?: boolean;
}

/** Above the peaks panel (35), below the Open dialog (40). */
const BEHIND = 36;

/** Stacking order of the windows: the last one opened or clicked is on top, as X windows are. */
let topWindow = 40;

export function Frame({ label, testId, onClose, children, style, behind }: FrameProps) {
  const [z, setZ] = useState(() => ++topWindow);
  const raise = () => {
    if (z !== topWindow) {
      setZ(++topWindow);
    }
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };
  return (
    <div
      role="dialog"
      aria-label={label}
      data-testid={testId}
      style={{ ...styles.dialog, ...style, zIndex: behind ? BEHIND : z }}
      onKeyDown={onKeyDown}
      onPointerDownCapture={raise}
    >
      <strong style={styles.title}>{label}</strong>
      {children}
    </div>
  );
}

export interface InfoWindowProps {
  text: string;
  onClear(): void;
  onClose(): void;
}

/** nmrDraw's "NMRDraw Information" window: text, Clear, Done. */
export function InfoWindow({ text, onClear, onClose }: InfoWindowProps) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <Frame label="NMRDraw Information" testId="spex-info-window" onClose={onClose} style={styles.info}>
      <pre style={styles.text} data-testid="spex-info-text" aria-label="Information text">
        {text}
      </pre>
      <div style={styles.row}>
        <button type="button" onClick={onClear}>
          Clear
        </button>
        <button ref={ref} type="button" onClick={onClose}>
          Done
        </button>
      </div>
    </Frame>
  );
}

export interface NmrPipeCommandWindowProps {
  busy: boolean;
  error: string | null;
  onExecute(command: string): void;
  onClose(): void;
}

/** NMRPipe Command (`N`): one `nmrPipe -fn` stage on the 1D slice shown. */
export function NmrPipeCommandWindow({ busy, error, onExecute, onClose }: NmrPipeCommandWindowProps) {
  const [command, setCommand] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus(), []);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (command.trim()) {
      onExecute(command.trim());
    }
  };
  return (
    <Frame label="NMRPipe Command" testId="spex-nmrpipe-command" onClose={onClose}>
      <form onSubmit={submit} style={styles.row}>
        <label style={styles.label}>
          Command
          <input
            ref={inputRef}
            aria-label="NMRPipe command"
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            placeholder="FT -auto"
            style={styles.input}
          />
        </label>
        <select
          aria-label="Functions"
          value=""
          onChange={(e) => {
            if (e.target.value) {
              setCommand(e.target.value);
              inputRef.current?.focus();
            }
          }}
        >
          <option value="">Functions…</option>
          {NMRPIPE_PRESETS.map((p) => (
            <option key={p.label} value={p.command}>
              {p.label}
            </option>
          ))}
        </select>
        <button type="submit" disabled={busy || !command.trim()}>
          Execute
        </button>
        <button type="button" onClick={onClose}>
          Done
        </button>
      </form>
      {error && (
        <p role="alert" style={styles.error}>
          {error}
        </p>
      )}
    </Frame>
  );
}

export interface WriteDialogProps {
  /** What is written: "the 1D slice" or "the 2D plane". */
  what: string;
  initialPath: string;
  busy: boolean;
  error: string | null;
  onWrite(path: string): void;
  onClose(): void;
}

/** Write (`w`): the 1D slice or 2D plane shown, as an NMRPipe file. */
export function WriteDialog({ what, initialPath, busy, error, onWrite, onClose }: WriteDialogProps) {
  const [path, setPath] = useState(initialPath);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (path.trim()) {
      onWrite(path.trim());
    }
  };
  return (
    <Frame label="Write" testId="spex-write-dialog" onClose={onClose}>
      <form onSubmit={submit} style={styles.row}>
        <label style={styles.label}>
          {`Write ${what} to`}
          <input ref={inputRef} aria-label="Output file" value={path} onChange={(e) => setPath(e.target.value)} style={styles.input} />
        </label>
        <button type="submit" disabled={busy || !path.trim()}>
          Write
        </button>
        <button type="button" onClick={onClose}>
          Cancel
        </button>
      </form>
      {error && (
        <p role="alert" style={styles.error}>
          {error}
        </p>
      )}
    </Frame>
  );
}

const styles = {
  dialog: {
    position: "absolute",
    top: space.sm,
    left: space.md,
    zIndex: 40,
    display: "flex",
    flexDirection: "column",
    gap: space.sm,
    padding: space.md,
    maxWidth: "calc(100% - 2rem)",
    background: color.surface,
    border: `1px solid ${color.border}`,
    borderRadius: radius.md,
    boxShadow: `0 8px 24px ${color.shadow}`,
  },
  info: { width: "40rem", maxHeight: "calc(100% - 2rem)" },
  title: { fontSize: font.size.md },
  text: {
    margin: 0,
    minHeight: "6rem",
    maxHeight: "24rem",
    overflow: "auto",
    padding: space.sm,
    background: color.bg,
    color: color.infoText,
    fontFamily: font.mono,
    fontSize: font.size.md,
    whiteSpace: "pre",
  },
  row: { display: "flex", alignItems: "center", gap: space.md, flexWrap: "wrap" },
  label: { display: "flex", alignItems: "center", gap: space.sm },
  input: { width: "22rem", maxWidth: "50vw", fontFamily: font.mono },
  error: { margin: 0, color: color.danger },
} satisfies Record<string, CSSProperties>;
