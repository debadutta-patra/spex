// The entries of the conversion form. Each has a path (`dims.1.swHz`), under
// which the checker reports on it, and shows what it is: wrong, unusual,
// worked out by spex, or changed.

import type { ConversionSpec } from "@spex/protocol";
import { createContext, type ReactNode, useContext, useId, useState } from "react";

import { type ConversionMessage, type Drafts, isWholeEntry, parseNumber, parseWhole } from "./check";

export interface FormContext {
  spec: ConversionSpec;
  /** As read, with the axes in the form's order. */
  inspected: ConversionSpec | null;
  drafts: Drafts;
  /** Paths of the entries that differ from what was read. */
  changed: ReadonlySet<string>;
  /** The first message about each entry. */
  messages: ReadonlyMap<string, ConversionMessage>;
  edit(edit: (spec: ConversionSpec) => ConversionSpec): void;
  setDraft(path: string, text: string | null): void;
}

export const Form = createContext<FormContext | null>(null);

export function useForm(): FormContext {
  const form = useContext(Form);
  if (!form) {
    throw new Error("a conversion entry outside its form");
  }
  return form;
}

export interface Choice {
  value: string;
  label: string;
}

/** `bruker`'s button beside an entry: values to pick from. */
function Values({ name, choices, onPick }: { name: string; choices: readonly Choice[]; onPick(value: string): void }) {
  return (
    <select
      className="spex-values"
      aria-label={`${name} values`}
      title={`Values for ${name}`}
      value=""
      onChange={(e) => e.target.value && onPick(e.target.value)}
    >
      <option value="">▾</option>
      {choices.map((c) => (
        <option key={c.value} value={c.value}>
          {c.label}
        </option>
      ))}
    </select>
  );
}

interface EntryProps {
  path: string;
  /** Accessible name. */
  name: string;
  title: string;
  /** Worked out from other parameters: marked until it is changed. */
  derived?: boolean;
  disabled?: boolean;
  choices?: readonly Choice[];
}

/** What every kind of entry shares: the mark, the tooltip and, for screen readers, the state. */
function useEntry({ path, name, title, derived = false, disabled = false }: EntryProps) {
  const { changed, messages } = useForm();
  const message = messages.get(path);
  const level = message && message.level !== "info" ? message.level : null;
  const mark = level ?? (changed.has(path) ? "changed" : derived ? "derived" : undefined);
  return {
    mark,
    field: {
      "aria-label": name,
      "aria-invalid": level === "error" || undefined,
      "data-entry": path,
      title: level ? message!.text : mark === "derived" ? `${title}. Worked out from other parameters: please check` : title,
      disabled,
    },
  };
}

/** A number: any text can be typed, and what is not a number stays in the entry, marked, until it is corrected. */
export function NumberEntry(
  props: EntryProps & {
    value: number;
    format?: (v: number) => string;
    onValue(v: number): void;
    /** A picked value, when it is not simply entered. */
    onPick?: (value: string) => void;
  },
) {
  const { path, name, value, format = shortNumber, onValue, choices } = props;
  const { drafts, setDraft } = useForm();
  const { mark, field } = useEntry(props);
  /** The text while it is typed: "120." must not become "120". */
  const [typing, setTyping] = useState<string | null>(null);
  const whole = isWholeEntry(path);
  const parse = whole ? parseWhole : parseNumber;
  /** It is out of date once a menu, here or beside another entry, has set the value. */
  const typed = typing !== null && (parse(typing) ?? typing) === (drafts[path] ?? value) ? typing : null;
  const enter = (text: string) => {
    const v = parse(text);
    setDraft(path, v === null ? text : null);
    if (v !== null && v !== value) {
      onValue(v);
    }
  };
  const pick = (text: string) => {
    if (props.onPick) {
      setDraft(path, null);
      props.onPick(text);
    } else {
      enter(text);
    }
  };
  return (
    <span className="spex-entry" data-mark={mark}>
      <input
        {...field}
        inputMode={whole ? "numeric" : "decimal"}
        spellCheck={false}
        value={typed ?? drafts[path] ?? format(value)}
        onChange={(e) => {
          setTyping(e.target.value);
          enter(e.target.value);
        }}
        onBlur={() => setTyping(null)}
      />
      {choices && !props.disabled && <Values name={name} choices={choices} onPick={pick} />}
    </span>
  );
}

/** Three decimals, as the script has them: 1672.77738836504 is 1672.777, 7500 stays 7500. */
export function shortNumber(v: number): string {
  return Math.abs(v) >= 0.001 ? String(Number(v.toFixed(3))) : String(v);
}

export function TextEntry(props: EntryProps & { value: string; onValue(v: string): void; onPick?: (v: string) => void }) {
  const { name, value, onValue, onPick = onValue, choices } = props;
  const { mark, field } = useEntry(props);
  return (
    <span className="spex-entry" data-mark={mark}>
      <input {...field} spellCheck={false} value={value} onChange={(e) => onValue(e.target.value)} />
      {choices && <Values name={name} choices={choices} onPick={onPick} />}
    </span>
  );
}

export function SelectEntry(props: EntryProps & { value: string; onValue(v: string): void }) {
  const { value, onValue, choices = [] } = props;
  const { mark, field } = useEntry(props);
  return (
    <span className="spex-entry" data-mark={mark}>
      <select {...field} value={value} onChange={(e) => onValue(e.target.value)}>
        {choices.map((c) => (
          <option key={c.value} value={c.value}>
            {c.label}
          </option>
        ))}
      </select>
    </span>
  );
}

/** A long text that `parse` reads; what it cannot read stays in the entry, as in `NumberEntry`. */
export function ListEntry<T>(props: EntryProps & { text: string; parse(text: string): T | null; onValue(v: T): void }) {
  const { path, text, parse, onValue } = props;
  const { drafts, setDraft } = useForm();
  const { mark, field } = useEntry(props);
  const [typing, setTyping] = useState<string | null>(null);
  return (
    <span className="spex-entry" data-mark={mark}>
      <textarea
        {...field}
        rows={2}
        spellCheck={false}
        value={typing ?? drafts[path] ?? text}
        onChange={(e) => {
          setTyping(e.target.value);
          const v = parse(e.target.value);
          setDraft(path, v === null ? e.target.value : null);
          if (v !== null) {
            onValue(v);
          }
        }}
        onBlur={() => setTyping(null)}
      />
    </span>
  );
}

/** One of a few choices, side by side, as `bruker` has them. */
export function Radios({
  name,
  value,
  choices,
  onValue,
}: {
  name: string;
  value: string;
  choices: readonly (Choice & { title: string; disabled?: boolean })[];
  onValue(v: string): void;
}): ReactNode {
  const group = useId();
  return choices.map((c) => (
    <label key={c.value} title={c.title} style={{ display: "inline-flex", alignItems: "center", gap: 4, opacity: c.disabled ? 0.55 : 1 }}>
      <input
        type="radio"
        name={`${group}-${name}`}
        value={c.value}
        checked={value === c.value}
        disabled={c.disabled ?? false}
        onChange={() => onValue(c.value)}
      />
      {c.label}
    </label>
  ));
}
