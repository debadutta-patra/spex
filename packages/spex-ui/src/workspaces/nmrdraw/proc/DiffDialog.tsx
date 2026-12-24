// What Update would replace in a script that was edited outside the panel.

import type { DiffLine } from "../../conversion/line-diff";
import { styles } from "./styles";

export function DiffDialog({
  diffs,
  busy,
  run,
  onConfirm,
  onRunAsItIs,
  onCancel,
}: {
  /** One per script Update would replace (the FT script, and in NUS mode nmr_nus.com). */
  diffs: { path: string; handEdited: boolean; diff: DiffLine[] }[];
  busy: boolean;
  /** Asked by Execute: the script runs after either answer but Cancel. */
  run: boolean;
  onConfirm(): void;
  onRunAsItIs(): void;
  onCancel(): void;
}) {
  return (
    <div role="dialog" aria-modal="true" aria-label="Replace processing script" style={styles.dialog} data-testid="spex-proc-diff">
      {diffs.map(({ path, handEdited, diff }) => (
        <div key={path} style={styles.group}>
          <strong>Replace {path}?</strong>
          <p style={styles.info}>
            {handEdited ? "The script was edited by hand." : "The script changed on disk since the panel read it."} Update
            replaces it with the form's script:
          </p>
          <pre style={styles.diff}>
            {diff.map((d, i) => (
              <div key={i} style={d.op === "add" ? styles.add : d.op === "del" ? styles.del : undefined} data-op={d.op}>
                {d.op === "add" ? "+ " : d.op === "del" ? "- " : "  "}
                {d.text}
              </div>
            ))}
          </pre>
        </div>
      ))}
      <div style={styles.buttons}>
        <button type="button" onClick={onConfirm} disabled={busy}>
          {run ? "Replace and run" : "Replace script"}
        </button>
        {run && (
          <button type="button" onClick={onRunAsItIs} disabled={busy} title="Leave the script as it is on disk and run it; the form keeps its changes">
            Run without replacing
          </button>
        )}
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
