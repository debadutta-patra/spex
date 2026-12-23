// Path joining for backend paths. They are strings the backend resolves
// (sandbox-relative on the server, data-root-relative or absolute on the
// desktop), so this never touches the local filesystem.

import { isAbsolutePath } from "../../state/paths";

export { baseName } from "../../state/paths";

/**
 * `rel` resolved against directory `dir`, as a script's `-in`/`-out` paths
 * are resolved against its working directory. Leading `./` segments are
 * dropped; absolute `rel` is returned as is.
 */
export function joinPath(dir: string, rel: string): string {
  const r = rel.trim();
  if (isAbsolutePath(r)) {
    return r;
  }
  const cleaned = r.replace(/^(\.[\\/])+/, "");
  const base = dir.trim().replace(/[\\/]+$/, "");
  if (!base || base === ".") {
    return cleaned;
  }
  return cleaned ? `${base}/${cleaned}` : base;
}
