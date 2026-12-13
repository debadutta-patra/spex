// Path joining for backend paths. They are strings the backend resolves
// (sandbox-relative on the server, data-root-relative or absolute on the
// desktop), so this never touches the local filesystem.

function isAbsolute(p: string): boolean {
  return p.startsWith("/") || p.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(p);
}

/**
 * `rel` resolved against directory `dir`, as a script's `-in`/`-out` paths
 * are resolved against its working directory. Leading `./` segments are
 * dropped; absolute `rel` is returned as is.
 */
export function joinPath(dir: string, rel: string): string {
  const r = rel.trim();
  if (isAbsolute(r)) {
    return r;
  }
  const cleaned = r.replace(/^(\.[\\/])+/, "");
  const base = dir.trim().replace(/[\\/]+$/, "");
  if (!base || base === ".") {
    return cleaned;
  }
  return cleaned ? `${base}/${cleaned}` : base;
}

/** The last path segment (`a/b/c.fid` -> `c.fid`). */
export function baseName(p: string): string {
  const trimmed = p.replace(/[\\/]+$/, "");
  const at = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return at >= 0 ? trimmed.slice(at + 1) : trimmed;
}
