// The script editor's side panes: NMRPipe's template menus (nmrDraw's Macro
// Edit, read from the user's installation) with a search field, and the help
// texts.

import type { ScriptTemplate, ScriptTemplates } from "@spex/protocol";
import { type CSSProperties, useId, useState } from "react";

import { color, font, radius, space } from "../../shell/tokens";

export interface TemplatePaneProps {
  /** Null while they are read. */
  templates: ScriptTemplates | null;
  /** Why there are none, such as no NMRPipe. */
  error: string | null;
  /** Null: the header can be added; else why not. */
  headerWhy: string | null;
  onHeader(): void;
  onInsert(template: ScriptTemplate): void;
}

/** nmrDraw's left column: Macro Header, then the menus, one open at a time. */
export function TemplatePane({ templates, error, headerWhy, onHeader, onInsert }: TemplatePaneProps) {
  const id = useId();
  const [open, setOpen] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const wanted = search.trim().toLowerCase();
  const entry = (t: ScriptTemplate, key: string) => (
    <li key={key}>
      <button
        type="button"
        style={styles.entry}
        disabled={!!t.unavailable}
        title={t.unavailable ?? preview(t.text)}
        onClick={() => onInsert(t)}
      >
        {t.label}
      </button>
    </li>
  );
  return (
    <nav aria-label="Templates" style={styles.pane} data-testid="spex-script-templates">
      <button
        type="button"
        style={styles.header}
        disabled={headerWhy !== null}
        title={headerWhy ?? "The phases and file names as variables: $XP0, $INNAME, $OUTNAME …"}
        onClick={onHeader}
      >
        Macro Header
      </button>
      {error && (
        <p style={styles.note} data-testid="spex-script-templates-error">
          No templates: {error}
        </p>
      )}
      {!error && !templates && <p style={styles.note}>Reading the templates…</p>}
      {templates && (
        <>
          <input
            type="search"
            aria-label="Search templates"
            placeholder="Search templates"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && search) {
                e.stopPropagation();
                setSearch("");
              }
            }}
            style={styles.search}
          />
          <div style={styles.menus}>
            {templates.menus.map((menu, m) => {
              const entries = wanted ? menu.entries.filter((t) => matches(menu.label, t, wanted)) : menu.entries;
              const shown = wanted ? entries.length > 0 : open === menu.label;
              if (wanted && !shown) {
                return null;
              }
              return (
                <section key={menu.label}>
                  <button
                    type="button"
                    style={styles.menu}
                    aria-expanded={shown}
                    aria-controls={`${id}-${m}`}
                    disabled={!!wanted}
                    onClick={() => setOpen(shown ? null : menu.label)}
                  >
                    <span aria-hidden="true">{shown ? "▾" : "▸"}</span> {menu.label}
                  </button>
                  <ul id={`${id}-${m}`} hidden={!shown} style={shown ? styles.entries : styles.hidden}>
                    {shown && entries.map((t, i) => entry(t, `${i}`))}
                  </ul>
                </section>
              );
            })}
            {wanted && !templates.menus.some((menu) => menu.entries.some((t) => matches(menu.label, t, wanted))) && (
              <p style={styles.note}>No template has “{search.trim()}”.</p>
            )}
          </div>
        </>
      )}
    </nav>
  );
}

/** Every word of the search in the entry's name, its menu's name or its text. */
function matches(menu: string, t: ScriptTemplate, wanted: string): boolean {
  const all = `${menu} ${t.label} ${t.text}`.toLowerCase();
  return wanted.split(/\s+/).every((w) => all.includes(w));
}

function preview(text: string): string {
  const lines = text.trimEnd().split("\n");
  return lines.length > 12 ? [...lines.slice(0, 12), "…"].join("\n") : lines.join("\n");
}

export interface HelpPaneProps {
  templates: ScriptTemplates | null;
  /** The text shown, by name, or null. */
  name: string | null;
  onName(name: string): void;
}

/** NMRPipe's help text for the function in use, or any other. */
export function HelpPane({ templates, name, onName }: HelpPaneProps) {
  const help = templates?.help ?? [];
  const shown = help.find((h) => h.name === name);
  return (
    <aside aria-label="NMRPipe help" style={styles.help} data-testid="spex-script-help">
      <select aria-label="Help for" value={shown?.name ?? ""} onChange={(e) => onName(e.target.value)} disabled={help.length === 0}>
        <option value="" disabled>
          Help for…
        </option>
        {help.map((h) => (
          <option key={h.name} value={h.name}>
            {h.name.replace(/^nmrPipe\./, "nmrPipe -fn ")}
          </option>
        ))}
      </select>
      {shown ? (
        <pre style={styles.text} tabIndex={0} aria-label={`Help for ${shown.name}`}>
          {shown.text}
        </pre>
      ) : (
        <p style={styles.note}>Put the cursor on a line with a function, or choose one above.</p>
      )}
    </aside>
  );
}

const styles = {
  pane: { display: "flex", flexDirection: "column", gap: space.sm, flex: "0 1 14rem", minWidth: "min(9rem, 22%)", minHeight: 0 },
  header: { flexShrink: 0 },
  search: { flexShrink: 0, width: "100%", boxSizing: "border-box" },
  menus: { flex: 1, minHeight: 0, overflowY: "auto", border: `1px solid ${color.border}`, borderRadius: radius.sm, background: color.inset },
  menu: {
    display: "block",
    width: "100%",
    padding: `${space.xs}px ${space.sm}px`,
    border: "none",
    borderRadius: 0,
    background: "transparent",
    color: color.text,
    textAlign: "left",
    fontSize: font.size.md,
  },
  entries: { margin: 0, padding: 0, listStyle: "none" },
  hidden: { display: "none" },
  entry: {
    display: "block",
    width: "100%",
    padding: `2px ${space.sm}px 2px ${space.lg + space.sm}px`,
    border: "none",
    borderRadius: 0,
    background: "transparent",
    textAlign: "left",
    fontSize: font.size.sm,
  },
  note: { margin: 0, color: color.textMuted, fontSize: font.size.sm },
  help: { display: "flex", flexDirection: "column", gap: space.sm, flex: "0 1 24rem", minWidth: "min(9rem, 22%)", minHeight: 0 },
  text: {
    flex: 1,
    minHeight: 0,
    margin: 0,
    padding: space.sm,
    overflow: "auto",
    border: `1px solid ${color.border}`,
    borderRadius: radius.sm,
    background: color.inset,
    color: color.infoText,
    fontFamily: font.mono,
    fontSize: font.size.sm,
  },
} satisfies Record<string, CSSProperties>;
