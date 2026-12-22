// A yes/no question over the whole page, for work about to be lost. The safe
// answer has the focus, and Escape gives it.

import { type CSSProperties, type ReactNode, useCallback, useEffect, useRef, useState } from "react";

import { color, font, radius, space } from "./tokens";

export interface Question {
  title: string;
  /** What would be lost, one line each. */
  items: readonly string[];
  /** The button that goes ahead. */
  confirm: string;
  /** The button that changes nothing. */
  cancel: string;
}

function ConfirmDialog({ question, onAnswer }: { question: Question; onAnswer(yes: boolean): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const safeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    ref.current?.showModal();
    safeRef.current?.focus();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={question.title}
      data-testid="spex-confirm"
      style={styles.dialog}
      onCancel={(e) => {
        e.preventDefault();
        onAnswer(false);
      }}
      // The workspace behind has single-key commands.
      onKeyDown={(e) => e.stopPropagation()}
    >
      <h2 style={styles.title}>{question.title}</h2>
      <ul style={styles.list}>
        {question.items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <div style={styles.buttons}>
        <button ref={safeRef} type="button" onClick={() => onAnswer(false)}>
          {question.cancel}
        </button>
        <button type="button" style={styles.danger} onClick={() => onAnswer(true)}>
          {question.confirm}
        </button>
      </div>
    </dialog>
  );
}

/** Asks before `path` is loaded over the unsaved edits `lost` names. */
export function loadOver(path: string, lost: string): Question {
  return {
    title: `Load ${path} and lose unsaved edits?`,
    items: [lost],
    confirm: "Load and lose edits",
    cancel: "Keep editing",
  };
}

/** `ask` shows the question in `dialog` (render it) and resolves to the answer. */
export function useConfirm(): { ask(question: Question): Promise<boolean>; dialog: ReactNode } {
  const [question, setQuestion] = useState<Question | null>(null);
  const waiting = useRef<((yes: boolean) => void) | null>(null);

  const answer = useCallback((yes: boolean) => {
    waiting.current?.(yes);
    waiting.current = null;
    setQuestion(null);
  }, []);
  const ask = useCallback((next: Question) => {
    // A second question answers an open one with no.
    waiting.current?.(false);
    setQuestion(next);
    return new Promise<boolean>((resolve) => {
      waiting.current = resolve;
    });
  }, []);
  useEffect(() => () => waiting.current?.(false), []);

  return { ask, dialog: question && <ConfirmDialog key={question.title} question={question} onAnswer={answer} /> };
}

const styles = {
  dialog: {
    maxWidth: "32rem",
    padding: space.xl,
    background: color.surface,
    color: color.text,
    border: `1px solid ${color.border}`,
    borderRadius: radius.md,
    boxShadow: "0 8px 24px rgba(0, 0, 0, 0.45)",
    fontFamily: font.ui,
  },
  title: { margin: 0, fontSize: font.size.lg, fontWeight: 600 },
  list: { margin: `${space.md}px 0`, fontSize: font.size.md, paddingLeft: space.xl, color: color.textMuted, overflowWrap: "anywhere" },
  buttons: { display: "flex", justifyContent: "flex-end", gap: space.md },
  danger: { color: color.danger },
} satisfies Record<string, CSSProperties>;
