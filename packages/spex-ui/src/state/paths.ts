// Paths as the backend hands them out: `/` between folders on every system,
// so `C:/data/a.ft2` on Windows (spex-service's `paths`). They are strings
// the backend resolves (sandbox-relative on the server, data-root-relative
// or absolute on the desktop); nothing here touches a filesystem.
//
// What someone types or pastes on Windows may still have `\`. It separates
// folders only in a path that is plainly a Windows one, since a Unix name
// may hold a backslash.

const DRIVE = /^[A-Za-z]:(?=[\\/]|$)/;

/** `C:\data\a.ft2` or `\\host\share\a.ft2` with `/`; any other path as it is. */
export function forwardSlashes(path: string): string {
  return DRIVE.test(path) || path.startsWith("\\\\") ? path.replace(/\\/g, "/") : path;
}

/** `/data/a.ft2`, `C:/data/a.ft2`, `//host/share/a.ft2`. */
export function isAbsolutePath(path: string): boolean {
  return path.startsWith("/") || path.startsWith("\\") || DRIVE.test(path);
}

/** Directory part of a path ("" for a bare name). */
export function dirname(path: string): string {
  const p = forwardSlashes(path);
  const at = p.lastIndexOf("/");
  // The root keeps its slash: `C:` alone means "where drive C was left".
  return at < 0 ? "" : at === 0 || /^[A-Za-z]:$/.test(p.slice(0, at)) ? p.slice(0, at + 1) : p.slice(0, at);
}

/** The last path segment (`a/b/c.fid` -> `c.fid`). */
export function baseName(path: string): string {
  const p = forwardSlashes(path).replace(/\/+$/, "");
  return p.slice(p.lastIndexOf("/") + 1);
}

/** `path` in two parts: the second, the last folder and the file, stays when there is no room for all of it. */
export function splitPath(path: string): [string, string] {
  const dir = dirname(path);
  const folder = baseName(dir);
  const tail = folder && dir !== folder ? `/${folder}/${baseName(path)}` : dir && !dir.endsWith("/") ? `/${baseName(path)}` : baseName(path);
  return path.endsWith(tail) ? [path.slice(0, path.length - tail.length), tail] : ["", path];
}

/** Joins a directory and a name; an absolute name stays as it is. */
export function joinPath(dir: string, name: string): string {
  if (!dir || isAbsolutePath(name)) {
    return name;
  }
  return dir.endsWith("/") ? dir + name : `${dir}/${name}`;
}

/** `name` in the folder of `path`. */
export function besideFile(path: string, name: string): string {
  return joinPath(dirname(path), name);
}

/**
 * `path` relative to the directory `dir` (a chooser's answer as a field
 * value): `name` beside it, `sub/name` below it, `../name` above it. Both
 * must be absolute and on one drive, or both relative to the same root (the
 * server's form); otherwise `path` comes back unchanged.
 */
export function relativePath(dir: string, path: string): string {
  const [d, p] = [forwardSlashes(dir), forwardSlashes(path)];
  const root = (s: string) => DRIVE.exec(s)?.[0].toUpperCase() ?? (s.startsWith("/") ? "/" : "");
  if (root(d) !== root(p)) {
    return path;
  }
  const parts = (s: string) => s.replace(DRIVE, "").split("/").filter((x) => x && x !== ".");
  const from = parts(d);
  const to = parts(p);
  if (from.includes("..") || to.includes("..")) {
    return path;
  }
  let same = 0;
  while (same < from.length && same < to.length - 1 && from[same] === to[same]) {
    same++;
  }
  return [...from.slice(same).map(() => ".."), ...to.slice(same)].join("/");
}
