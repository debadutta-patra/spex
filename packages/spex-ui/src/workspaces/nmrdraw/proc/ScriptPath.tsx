// The script's path: shortened in the middle, whole in the tooltip.

import { baseName, dirname } from "../../../state/paths";
import { styles } from "./styles";

/** `path` in two parts: the second, the last folder and the file, stays when there is no room for all of it. */
export function splitPath(path: string): [string, string] {
  const dir = dirname(path);
  const folder = baseName(dir);
  const tail = folder && dir !== folder ? `/${folder}/${baseName(path)}` : dir && !dir.endsWith("/") ? `/${baseName(path)}` : baseName(path);
  return path.endsWith(tail) ? [path.slice(0, path.length - tail.length), tail] : ["", path];
}

export interface ScriptPathProps {
  path: string;
  isNew: boolean;
  canReload: boolean;
  onReload(): void;
  /** Says in the status bar what happened to a copied path. */
  flash(text: string): void;
}

export function ScriptPath({ path, isNew, canReload, onReload, flash }: ScriptPathProps) {
  const [head, tail] = splitPath(path);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(path);
      flash(`Copied ${path}`);
    } catch {
      flash("The path could not be copied: the browser does not allow it here");
    }
  };
  return (
    <div style={styles.script} title={path} data-testid="spex-proc-script">
      <span style={styles.pathHead}>{head}</span>
      <span style={styles.pathTail}>{tail}</span>
      {isNew && <span>&nbsp;(new)</span>}
      <button type="button" className="spex-icon" aria-label="Copy path" title={`Copy the path: ${path}`} style={styles.firstIcon} onClick={() => void copy()}>
        ⧉
      </button>
      <button type="button" className="spex-icon" aria-label="Reload script" title="Read the script from disk again" disabled={!canReload} onClick={onReload}>
        ↻
      </button>
    </div>
  );
}
