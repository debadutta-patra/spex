// The `.com` macro editor (Edit Script, m Macro Edit): CodeMirror 6 with the
// NMRPipe `.com` mode, two-way `PS` sync with the phasing sliders, staged
// save, Execute with the job log streamed into the Job log tab, and nmrDraw's
// template menus, Macro Header and help beside the text
// (docs/specs/SCRIPT_EDITOR.md). It is shown in a window over the plot or in
// the dock's Script tab.
//
// A script path with no file yet shows a prompt, not an error: create the
// script from the processing defaults of the open FID (`processingDefaults`
// then `emitProcScript`) or as an empty csh stub. Either loads the text
// unsaved; Save writes it through the staged write.
//
// PS sync, both ways through the store's settled phase:
//   sliders -> store -> patchComPs({ text: buffer }) -> buffer
//   buffer edit -> psForDim(buffer) -> store -> sliders
// Each direction stops when the other side already shows the same PS values.
//
// Unsaved text is kept per script (state/drafts): it comes back when the
// editor is shown again after its tab, the workspace or the script changed.

import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { defaultHighlightStyle, HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import type { ThemeName } from "@spex/canvas";
import type { MacroHeaderRequest, ScriptTemplate, ScriptTemplates } from "@spex/protocol";
import { type CSSProperties, type FormEvent, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { color, font, space } from "../../shell/tokens";
import { dropDraft, keepDraft, keptDraft, type ScriptDraft, scriptDraftKey } from "../../state/drafts";
import { dirname, relativePath } from "../../state/paths";
import { useSpexStore, useTheme } from "../../state/react";
import { activeSpectrum } from "../../state/store";
import { unless, useLimits } from "../../state/limits";
import { comLanguage } from "./com-language";
import { psForDim } from "./com-script";
import { drawerStyles } from "./drawer-styles";
import { fromScriptPs, phaseMoved, toScriptPs } from "./phase-sync";
import { phaseOf } from "./proc-form";
import { helpAt, insertMacroHeader, insertTemplate, type ScriptChange } from "./script-insert";
import { HelpPane, TemplatePane } from "./ScriptTemplates";
import { errorText, type NmrDrawTools, phaseDim } from "./tools";

export interface MacroEditorProps {
  tools: NmrDrawTools;
  /** Done: the unsaved text is kept. */
  onClose(): void;
  /** In the dock (default), else in its window. */
  docked?: boolean;
  /** Moves the editor to the other place. */
  onMove?(): void;
  /** Changes when another NMRPipe is used: the templates are read again. */
  nmrPipe?: number;
}

/** Edits settle into the sliders after this many ms without typing. */
const EDIT_SETTLE_MS = 150;

/** The "Create empty" script. */
export const EMPTY_SCRIPT = "#!/bin/csh\n\n";

/** Whether a provider error means the file does not exist (HTTP 404, or the desktop's `not found:`). */
export function isNotFound(e: unknown): boolean {
  if (typeof e === "object" && e !== null && (e as { status?: unknown }).status === 404) {
    return true;
  }
  return /^not found:/i.test(errorText(e));
}

const EDITOR_RULES = {
  "&": { height: "100%", fontSize: "12px", backgroundColor: color.inset, color: color.text },
  ".cm-scroller": { fontFamily: "monospace" },
  ".cm-gutters": { backgroundColor: color.chrome, color: color.textMuted, border: "none" },
  "&.cm-focused .cm-cursor": { borderLeftColor: color.text },
};
/** CodeMirror's highlighting is made for a white page: its colours for what `com-language.ts` marks, from the theme. */
const HIGHLIGHT_COLORS: Readonly<Record<string, string>> = {
  "#940": color.stderr, // comments
  "#708": color.series3, // -fn and its function
  "#a11": color.danger, // strings
  "#164": color.success, // numbers
  "#256": color.accent, // programs
};
const HIGHLIGHT = HighlightStyle.define(
  defaultHighlightStyle.specs.map((spec) => ({ ...spec, ...(spec.color ? { color: HIGHLIGHT_COLORS[String(spec.color)] ?? spec.color } : {}) })),
);
/** `dark` picks the editor's own colours (selection, active line). */
const EDITOR_THEME: Record<ThemeName, Extension> = {
  dark: EditorView.theme(EDITOR_RULES, { dark: true }),
  light: EditorView.theme(EDITOR_RULES, { dark: false }),
};

/** What the Macro Header of the script at `path` says: the processing form's phases and files, else the shown data's. */
function headerValues(tools: NmrDrawTools, path: string): MacroHeaderRequest {
  const { store } = tools;
  const dir = dirname(path);
  const form = tools.procForm.get();
  const params = form?.params();
  const formScript = form?.script();
  const p0 = [0, 0, 0, 0];
  const p1 = [0, 0, 0, 0];
  if (params) {
    for (const dim of [0, 1, 2, 3]) {
      const ps = phaseOf(params, dim);
      p0[dim] = ps?.p0 ?? 0;
      p1[dim] = ps?.p1 ?? 0;
    }
    if (formScript && dirname(formScript) === dir) {
      return { p0, p1, input: params.input, output: params.output };
    }
  } else {
    const phase = store.getState().nmrdraw.phase;
    const row = tools.controller()?.slices.ps(phase);
    if (row) {
      const ps = toScriptPs(store, phase.axis, row);
      p0[phaseDim(store, phase.axis)] = ps.p0;
      p1[phaseDim(store, phase.axis)] = ps.p1;
    }
  }
  const shown = activeSpectrum(store.getState())?.path;
  const input = shown ? relativePath(dir, shown) : "test.fid";
  // Never the input itself, as in nmrDraw: `-out $OUTNAME` would replace the data.
  const stem = input.replace(/\.[^./]*$/, "");
  return { p0, p1, input, output: input === `${stem}.dat` ? `${stem}_out.dat` : `${stem}.dat` };
}

export function MacroEditor({ tools, onClose, docked = true, onMove, nmrPipe = 0 }: MacroEditorProps) {
  const limits = useLimits();
  const { store, provider } = tools;
  // The editor's file: Edit NUS's nmr_nus.com, else the processing script.
  const comPath = useSpexStore((s) => s.nmrdraw.editPath ?? s.nmrdraw.comPath);
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const loadedPath = useRef<string | null>(null);
  const savedText = useRef("");
  const [pathField, setPathField] = useState(comPath ?? "");
  // Follow the store's path (set elsewhere, e.g. on first open).
  const [seenPath, setSeenPath] = useState(comPath);
  if (seenPath !== comPath) {
    setSeenPath(comPath);
    setPathField(comPath ?? "");
  }
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** The loaded path has no file yet: the prompt replaces the editor until a script is created. */
  const [missing, setMissing] = useState<string | null>(null);
  /** Notes from the processing defaults (what they could not cover). */
  const [notes, setNotes] = useState<string[]>([]);
  const fid = useSpexStore((s) => {
    const meta = activeSpectrum(s);
    return meta && meta.axes[0]?.domain === "time" ? meta.path : null;
  });

  const [templates, setTemplates] = useState<ScriptTemplates | null>(null);
  const [templatesError, setTemplatesError] = useState<string | null>(null);
  // The dock is low: its panes open on request.
  const [showTemplates, setShowTemplates] = useState(!docked);
  const [showHelp, setShowHelp] = useState(false);
  /** The help text shown: the template inserted last, then the function on the cursor's line. */
  const [helpName, setHelpName] = useState<string | null>(null);
  const helpNames = useRef<ReadonlySet<string>>(new Set());
  const running = useSyncExternalStore(tools.jobs.subscribe, () => comPath !== null && tools.jobs.running(comPath));

  useEffect(() => {
    let stale = false;
    provider.scriptTemplates().then(
      (t) => {
        if (!stale) {
          helpNames.current = new Set(t.help.map((h) => h.name));
          setTemplates(t.unavailable === null ? t : null);
          setTemplatesError(t.unavailable);
        }
      },
      (e: unknown) => {
        if (!stale) {
          setTemplates(null);
          setTemplatesError(errorText(e));
        }
      },
    );
    return () => {
      stale = true;
    };
  }, [provider, nmrPipe]);

  const theme = useTheme();
  const [themeSlot] = useState(() => new Compartment());
  useEffect(() => viewRef.current?.dispatch({ effects: themeSlot.reconfigure(EDITOR_THEME[theme]) }), [theme, themeSlot]);

  // The editor view, the bridge and both sync directions.
  useEffect(() => {
    const host = hostRef.current!;
    let applying = false;
    let settle: ReturnType<typeof setTimeout> | null = null;
    let patching = 0;

    const markDirty = (text: string) => {
      const edited = text !== savedText.current;
      setDirty(edited);
      if (loadedPath.current) {
        const key = scriptDraftKey(loadedPath.current);
        if (edited) {
          keepDraft(store, key, { text, savedText: savedText.current } satisfies ScriptDraft, `unsaved script ${loadedPath.current}`);
        } else {
          dropDraft(store, key);
        }
      }
    };

    /** Buffer -> sliders. */
    const fromText = () => {
      const view = viewRef.current;
      if (!view) {
        return;
      }
      const phase = store.getState().nmrdraw.phase;
      const inText = psForDim(view.state.doc.toString(), phaseDim(store, phase.axis));
      const overlay = tools.controller()?.slices;
      const current = overlay?.ps(phase);
      // The script's PS is absolute; the row holds what it adds to the data's header phase.
      const ps = inText && fromScriptPs(store, phase.axis, inText);
      if (!ps || !overlay || !current || (sameValue(ps.p0, current.p0) && sameValue(ps.p1, current.p1))) {
        return;
      }
      store.getState().actions.setPhase(overlay.phaseFromPs(ps.p0, ps.p1, phase));
    };

    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: "",
        extensions: [
          lineNumbers(),
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          comLanguage,
          syntaxHighlighting(HIGHLIGHT),
          themeSlot.of(EDITOR_THEME[store.getState().theme]),
          EditorView.lineWrapping,
          EditorView.updateListener.of((u) => {
            if (u.selectionSet || u.docChanged) {
              const name = helpAt(u.state.doc.toString(), u.state.selection.main.head, helpNames.current);
              if (name) {
                setHelpName(name);
              }
            }
            if (!u.docChanged) {
              return;
            }
            markDirty(u.state.doc.toString());
            if (!applying) {
              if (settle !== null) clearTimeout(settle);
              settle = setTimeout(() => {
                settle = null;
                fromText();
              }, EDIT_SETTLE_MS);
            }
          }),
        ],
      }),
    });
    viewRef.current = view;

    const setText = (text: string, saved: boolean) => {
      if (saved) {
        savedText.current = text;
      }
      applying = true;
      try {
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
      } finally {
        applying = false;
      }
      markDirty(text);
    };

    tools.editor.set({
      path: () => loadedPath.current,
      text: () => view.state.doc.toString(),
      savedText: () => savedText.current,
      setText,
      dirty: () => view.state.doc.toString() !== savedText.current,
    });

    /** Sliders -> buffer. */
    const unsubscribe = store.subscribe((s, prev) => {
      const path = loadedPath.current;
      const overlay = tools.controller()?.slices;
      if (!phaseMoved(s, prev) || !path || !overlay) {
        return;
      }
      const phase = s.nmrdraw.phase;
      const row = overlay.ps(phase);
      const ps = row && toScriptPs(store, phase.axis, row);
      const dim = phaseDim(store, phase.axis);
      const text = view.state.doc.toString();
      const inText = psForDim(text, dim);
      if (!ps || (inText && sameValue(inText.p0, ps.p0) && sameValue(inText.p1, ps.p1))) {
        return;
      }
      const request = ++patching;
      provider
        .patchComPs({ path, p0: ps.p0, p1: ps.p1, dim, text })
        .then((res) => {
          // Skip stale answers and buffers edited meanwhile.
          if (request === patching && view.state.doc.toString() === text && res.text !== text) {
            setText(res.text, false);
          }
        })
        .catch((e: unknown) => setError(errorText(e)));
    });

    return () => {
      unsubscribe();
      if (settle !== null) clearTimeout(settle);
      tools.editor.set(null);
      view.destroy();
      viewRef.current = null;
    };
  }, [store, provider, tools, themeSlot]);

  /** Reads `path` into the editor; a missing file shows the create prompt. */
  const load = useCallback(
    (path: string, stale: () => boolean = () => false) => {
      /** Shows the file's text, then the unsaved edits of it, if any. */
      const show = (disk: string): ScriptDraft | undefined => {
        const draft = keptDraft<ScriptDraft>(store, scriptDraftKey(path));
        loadedPath.current = path;
        tools.editor.get()?.setText(disk, true);
        if (draft && draft.text !== disk) {
          tools.editor.get()?.setText(draft.text, false);
          setNotes(
            draft.savedText === disk
              ? []
              : [`${path} changed on disk after these edits began: Save replaces it, Load shows the file.`],
          );
          return draft;
        }
        setNotes([]);
        return undefined;
      };
      provider.readComScript(path).then(
        (doc) => {
          if (!stale()) {
            show(doc.text);
            setMissing(null);
            setError(null);
          }
        },
        (e: unknown) => {
          if (stale()) {
            return;
          }
          if (isNotFound(e)) {
            setMissing(show("") ? null : path);
            setError(null);
          } else {
            setError(errorText(e));
          }
        },
      );
    },
    [provider, store, tools],
  );

  /** Loads a new script's text, unsaved. */
  const create = (text: string, created: string[] = []) => {
    tools.editor.get()?.setText(text, false);
    setMissing(null);
    setNotes(created);
    setError(null);
  };

  const createFromDefaults = async () => {
    const path = loadedPath.current;
    if (!fid || !path) {
      return;
    }
    setBusy(true);
    try {
      const defaults = await provider.processingDefaults(fid, path);
      create(await provider.emitProcScript(defaults.params), defaults.notes);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  // Load the store's script.
  useEffect(() => {
    if (!comPath) {
      return;
    }
    let stale = false;
    load(comPath, () => stale);
    return () => {
      stale = true;
    };
  }, [comPath, load]);

  const save = async (): Promise<boolean> => {
    const path = loadedPath.current;
    const view = viewRef.current;
    if (!path || !view) {
      return false;
    }
    try {
      const before = tools.editor.get()?.savedText();
      const doc = await provider.writeComScript(path, view.state.doc.toString());
      if (doc.text !== before) {
        tools.scriptWritten(path, doc.text);
      }
      tools.editor.get()?.setText(doc.text, true);
      setError(null);
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    }
  };

  const run = async () => {
    const path = loadedPath.current;
    if (!path) {
      return;
    }
    setBusy(true);
    if (!tools.editor.get()?.dirty() || (await save())) {
      await tools.runJob(path, { scriptPath: path });
    }
    setBusy(false);
  };

  /** Puts templates and the header in as typed text: one undo step, and `PS` values reach the sliders. */
  const change = (c: ScriptChange) => {
    const view = viewRef.current;
    if (!view) {
      return;
    }
    if (missing !== null) {
      setMissing(null);
    }
    view.dispatch({
      changes: { from: c.from, to: c.to, insert: c.insert },
      selection: { anchor: c.cursor },
      scrollIntoView: true,
      userEvent: "input.template",
    });
    view.focus();
  };

  const insert = (template: ScriptTemplate) => {
    const view = viewRef.current;
    if (!view) {
      return;
    }
    const c = insertTemplate(view.state.doc.toString(), view.state.selection.main.head, template.text);
    if (c) {
      change(c);
    } else {
      tools.flash("The script already begins with that line");
    }
    if (template.help[0]) {
      setHelpName(template.help[0]);
    }
  };

  const addHeader = async () => {
    const path = loadedPath.current;
    const view = viewRef.current;
    if (!path || !view) {
      return;
    }
    try {
      const header = await provider.macroHeader(headerValues(tools, path));
      change(insertMacroHeader(view.state.doc.toString(), header));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  };

  const clear = () => {
    tools.editor.get()?.setText("", false);
    viewRef.current?.focus();
  };

  const onOpen = (event: FormEvent) => {
    event.preventDefault();
    store.getState().actions.setComPath(pathField);
    if (pathField === comPath && comPath) {
      // Same path: reload it, without the unsaved edits.
      dropDraft(store, scriptDraftKey(comPath));
      load(comPath);
    }
  };

  return (
    <section style={docked ? styles.drawer : styles.window} aria-label="Macro editor" data-testid="spex-macro-editor">
      <form style={styles.header} onSubmit={onOpen}>
        {docked && <strong>Macro</strong>}
        <input
          aria-label="Script path"
          value={pathField}
          onChange={(e) => setPathField(e.target.value)}
          placeholder="nmrproc.com"
          style={styles.path}
        />
        <button type="submit" disabled={!pathField}>
          Load
        </button>
        <button type="button" onClick={() => void save()} {...unless(limits.edit, !dirty)} data-testid="spex-com-save">
          Save{dirty ? " *" : ""}
        </button>
        <button
          type="button"
          onClick={() => void run()}
          {...unless(limits.jobs, busy || running || !comPath || missing !== null, "Saves the script, then runs it")}
          data-testid="spex-com-run"
        >
          Execute
        </button>
        <button
          type="button"
          onClick={() => comPath && tools.jobs.cancel(comPath)}
          {...unless(limits.jobs, !running, "Stops this script")}
          data-testid="spex-com-kill"
        >
          Kill
        </button>
        <button type="button" onClick={clear} disabled={missing !== null || !comPath} title="Empties the editor, not the file (Ctrl+Z brings the text back)">
          Clear
        </button>
        <span style={styles.right}>
          <button type="button" aria-pressed={showTemplates} style={showTemplates ? styles.pressed : undefined} onClick={() => setShowTemplates((v) => !v)}>
            Templates
          </button>
          <button
            type="button"
            aria-pressed={showHelp}
            style={showHelp ? styles.pressed : undefined}
            onClick={() => setShowHelp((v) => !v)}
            title="NMRPipe's help for the function on the cursor's line"
          >
            Help
          </button>
          {onMove && (
            <button type="button" onClick={onMove} title={docked ? "Show the editor in a window over the plot" : "Move the editor below the plot"}>
              {docked ? "Window" : "Dock"}
            </button>
          )}
          <button type="button" onClick={onClose} aria-label="Close macro editor" title="Closes the editor; unsaved text is kept">
            Done
          </button>
        </span>
      </form>
      {missing !== null && (
        <div style={styles.prompt} data-testid="spex-com-missing">
          <p style={styles.promptText}>
            There is no script at <code>{missing}</code> yet. Create one, then Save writes it.
          </p>
          <div style={styles.promptActions}>
            <button
              type="button"
              onClick={() => void createFromDefaults()}
              disabled={busy || !fid}
              title={fid ? `basicFT defaults for ${fid}` : "Open a time-domain FID to use its processing defaults"}
            >
              Create from processing defaults
            </button>
            <button type="button" onClick={() => create(EMPTY_SCRIPT)} disabled={busy} title="A #!/bin/csh stub">
              Create empty
            </button>
          </div>
        </div>
      )}
      <div style={docked ? styles.bodyDocked : styles.body}>
        {showTemplates && (
          <TemplatePane
            templates={templates}
            error={templatesError}
            headerWhy={comPath ? null : "Name a script first"}
            onHeader={() => void addHeader()}
            onInsert={insert}
          />
        )}
        <div style={{ ...styles.editor, ...(missing !== null ? styles.hidden : {}) }}>
          <div
            ref={hostRef}
            style={styles.host}
            data-testid="spex-com-editor"
            onKeyDown={(e) => {
              // Escape belongs to the text here; it does not close the window.
              if (e.key === "Escape") {
                e.stopPropagation();
              }
            }}
          />
        </div>
        {showHelp && <HelpPane templates={templates} name={helpName} onName={setHelpName} />}
      </div>
      {notes.length > 0 && (
        <ul style={styles.notes} data-testid="spex-com-notes">
          {notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
      {error && (
        <p role="alert" style={drawerStyles.error}>
          {error}
        </p>
      )}
    </section>
  );
}

function sameValue(a: number, b: number): boolean {
  return Math.abs(a - b) < 5e-5;
}

const styles = {
  drawer: { ...drawerStyles.drawer, flex: "2 1 28rem" },
  window: { display: "flex", flexDirection: "column", gap: space.sm, flex: 1, minWidth: 0, minHeight: 0, fontSize: font.size.lg },
  header: { ...drawerStyles.header, flexWrap: "wrap" },
  right: { display: "flex", gap: space.md, marginLeft: "auto" },
  path: { flex: "1 1 10rem", minWidth: 0, fontFamily: "monospace" },
  body: { display: "flex", gap: space.md, flex: 1, minHeight: "6rem" },
  bodyDocked: { display: "flex", gap: space.md, flex: "1 0 9rem", minHeight: "9rem" },
  // In a narrow window the templates and the help give way first: a script whose lines all wrap is hard to read.
  editor: { position: "relative", flex: "1 1 20rem", minWidth: "min(20rem, 50%)", border: `1px solid ${color.border}`, borderRadius: 4 },
  pressed: { outline: `1px solid ${color.accent}` },
  host: { position: "absolute", inset: 0, overflow: "hidden" },
  hidden: { display: "none" },
  prompt: {
    display: "flex",
    flexDirection: "column",
    gap: space.md,
    padding: space.lg,
    border: `1px dashed ${color.border}`,
    borderRadius: 4,
    background: color.inset,
    color: color.textMuted,
  },
  promptText: { margin: 0 },
  promptActions: { display: "flex", gap: space.md, flexWrap: "wrap" },
  notes: { margin: 0, paddingLeft: "1.2rem", color: color.textMuted, fontSize: font.size.sm },
} satisfies Record<string, CSSProperties>;
