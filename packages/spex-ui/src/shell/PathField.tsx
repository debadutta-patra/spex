// PathField: a labelled file field with the "…" chooser. Typing applies on
// Enter or when the field loses focus, never per keystroke, so half-typed
// paths are not opened.

import { type CSSProperties, useState } from "react";

import { FileChooserButton, type FileChooserProvider } from "./FileChooser";
import { color, font, radius } from "./tokens";

export interface PathFieldProps {
  label: string;
  value: string;
  onCommit(value: string): void;
  /** With a provider, a chooser button follows the field. */
  provider?: FileChooserProvider | undefined;
  /** Choose a folder instead of a file. */
  directory?: boolean | undefined;
  placeholder?: string | undefined;
  title?: string | undefined;
  width?: number | undefined;
  testId?: string | undefined;
}

export function PathField({ label, value, onCommit, provider, directory, placeholder, title, width = 170, testId }: PathFieldProps) {
  // The text being typed; null when the field shows `value`.
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft !== null && draft.trim() !== value) {
      onCommit(draft.trim());
    }
    setDraft(null);
  };
  return (
    <span style={styles.wrap} title={title}>
      <label style={styles.wrap}>
        {label}
        <input
          type="text"
          value={draft ?? value}
          placeholder={placeholder}
          data-testid={testId}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              commit();
            }
          }}
          style={{ ...styles.input, width }}
        />
      </label>
      {provider && (
        <FileChooserButton
          provider={provider}
          label={`Choose ${label}`}
          dir={value.includes("/") ? value.slice(0, value.lastIndexOf("/")) : ""}
          directory={directory}
          onChoose={(chosen) => {
            setDraft(null);
            onCommit(chosen);
          }}
        />
      )}
    </span>
  );
}

const styles = {
  wrap: { display: "inline-flex", alignItems: "center", gap: 4, fontSize: font.size.sm },
  input: {
    background: color.bg,
    color: color.text,
    border: `1px solid ${color.border}`,
    borderRadius: radius.sm,
    padding: "2px 6px",
    fontSize: font.size.sm,
  },
} satisfies Record<string, CSSProperties>;
