// The `.com` macro editor (m Macro Edit): CodeMirror 6 with the NMRPipe
// `.com` mode, two-way `PS` sync with the phasing sliders, staged save, and
// Run with the job log streamed below.
//
// PS sync, both ways through the store's settled phase:
//   sliders -> store -> patchComPs({ text: buffer }) -> buffer
//   buffer edit -> psForDim(buffer) -> store -> sliders
// Each direction stops when the other side already shows the same PS values.

import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { defaultHighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { type CSSProperties, type FormEvent, useEffect, useRef, useState } from "react";

import { useSpexStore } from "../../state/react";
import { comLanguage } from "./com-language";
import { psForDim } from "./com-script";
import { drawerStyles } from "./PhasingDrawer";
import { errorText, type NmrDrawTools, phaseDim } from "./tools";

export interface MacroEditorProps {
  tools: NmrDrawTools;
  onClose(): void;
}

/** Edits settle into the sliders after this many ms without typing. */
const EDIT_SETTLE_MS = 150;

const theme = EditorView.theme(
  {
    "&": { height: "100%", fontSize: "12px", backgroundColor: "#0d1117", color: "#e6edf3" },
    ".cm-scroller": { fontFamily: "monospace" },
    ".cm-gutters": { backgroundColor: "#161b22", color: "#7d8590", border: "none" },
    "&.cm-focused .cm-cursor": { borderLeftColor: "#e6edf3" },
  },
  { dark: true },
);

export function MacroEditor({ tools, onClose }: MacroEditorProps) {
  const { store, provider } = tools;
  const comPath = useSpexStore((s) => s.nmrdraw.comPath);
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

  // The editor view, the bridge and both sync directions.
  useEffect(() => {
    const host = hostRef.current!;
    let applying = false;
    let settle: ReturnType<typeof setTimeout> | null = null;
    let patching = 0;

    const markDirty = (text: string) => setDirty(text !== savedText.current);

    /** Buffer -> sliders. */
    const fromText = () => {
      const view = viewRef.current;
      if (!view) {
        return;
      }
      const phase = store.getState().nmrdraw.phase;
      const ps = psForDim(view.state.doc.toString(), phaseDim(store, phase.axis));
      const overlay = tools.controller()?.slices;
      const current = overlay?.ps(phase);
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
          syntaxHighlighting(defaultHighlightStyle),
          theme,
          EditorView.lineWrapping,
          EditorView.updateListener.of((u) => {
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
      if (s.nmrdraw.phase === prev.nmrdraw.phase || !path || !overlay) {
        return;
      }
      const phase = s.nmrdraw.phase;
      const ps = overlay.ps(phase);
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
  }, [store, provider, tools]);

  // Load the store's script.
  useEffect(() => {
    if (!comPath) {
      return;
    }
    let stale = false;
    provider
      .readComScript(comPath)
      .then((doc) => {
        if (!stale) {
          loadedPath.current = comPath;
          tools.editor.get()?.setText(doc.text, true);
          setError(null);
        }
      })
      .catch((e: unknown) => !stale && setError(errorText(e)));
    return () => {
      stale = true;
    };
  }, [comPath, provider, tools]);

  const save = async (): Promise<boolean> => {
    const path = loadedPath.current;
    const view = viewRef.current;
    if (!path || !view) {
      return false;
    }
    try {
      const doc = await provider.writeComScript(path, view.state.doc.toString());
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

  const onOpen = (event: FormEvent) => {
    event.preventDefault();
    store.getState().actions.setComPath(pathField);
    if (pathField === comPath && comPath) {
      // Same path: reload it.
      void provider.readComScript(comPath).then((doc) => tools.editor.get()?.setText(doc.text, true), (e: unknown) => setError(errorText(e)));
    }
  };

  return (
    <section style={styles.drawer} aria-label="Macro editor" data-testid="spex-macro-editor">
      <form style={drawerStyles.header} onSubmit={onOpen}>
        <strong>Macro</strong>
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
        <button type="button" onClick={() => void save()} disabled={!dirty} data-testid="spex-com-save">
          Save{dirty ? " *" : ""}
        </button>
        <button type="button" onClick={() => void run()} disabled={busy || !comPath} data-testid="spex-com-run">
          Run
        </button>
        <button type="button" onClick={onClose} aria-label="Close macro editor" style={drawerStyles.close}>
          ×
        </button>
      </form>
      <div ref={hostRef} style={styles.editor} data-testid="spex-com-editor" />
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
  path: { flex: 1, minWidth: 0, fontFamily: "monospace" },
  editor: { height: "11rem", overflow: "hidden", border: "1px solid #2d333b", borderRadius: 4 },
} satisfies Record<string, CSSProperties>;
