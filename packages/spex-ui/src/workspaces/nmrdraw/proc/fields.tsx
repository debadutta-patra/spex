// Small pieces of the processing form: a section, a labelled field, a checkbox, a preset menu.

import type { ReactNode } from "react";

import { styles } from "./styles";

export function Section({
  title,
  testId,
  open,
  edge,
  children,
}: {
  title: string;
  testId: string;
  open?: boolean;
  /** Colour of the card's left edge, for an axis. */
  edge?: string;
  children: ReactNode;
}) {
  return (
    <details open={open} style={edge ? { ...styles.section, borderLeft: `3px solid ${edge}` } : styles.section} data-testid={testId}>
      <summary style={styles.summary}>{title}</summary>
      <div style={styles.sectionBody}>{children}</div>
    </details>
  );
}

export function Field({ label, title, children }: { label: string; title: string; children: ReactNode }) {
  return (
    <div style={styles.field} title={title}>
      <span style={styles.fieldLabel}>{label}</span>
      <div style={styles.fieldBody}>{children}</div>
    </div>
  );
}

export function Check({
  label,
  text,
  title,
  checked,
  disabled,
  onChange,
}: {
  /** Accessible name. */
  label: string;
  /** Visible text; the accessible name when omitted. */
  text?: string;
  title: string;
  checked: boolean;
  disabled?: boolean;
  onChange(on: boolean): void;
}) {
  return (
    <label style={{ ...styles.check, ...(disabled ? styles.disabled : null) }} title={title}>
      <input type="checkbox" aria-label={label} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      {text ?? label}
    </label>
  );
}

/** A ▷ preset menu: picking an entry applies it; the menu itself keeps no value. */
export function Preset({
  label,
  title,
  options,
  onPick,
}: {
  label: string;
  title: string;
  options: { value: string; label: string }[];
  onPick(value: string): void;
}) {
  return (
    <select
      aria-label={label}
      title={title}
      style={styles.preset}
      value=""
      onChange={(e) => {
        if (e.target.value) onPick(e.target.value);
      }}
    >
      <option value="">▷</option>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}
