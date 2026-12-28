// The commit a build is made from, for File ▸ About spex: builds between two
// releases have the version of the last one.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

/** `a406a3c`, `a406a3c with changes`, or `""` when these files are not in a repository of their own. */
export function buildCommit() {
  // GitHub builds a pull request from a commit that no branch has: the workflow names the real one.
  if (process.env.SPEX_COMMIT) {
    return process.env.SPEX_COMMIT.slice(0, 7);
  }
  try {
    if (git("rev-parse", "--show-prefix") !== "") {
      return "";
    }
    const changed = git("status", "--porcelain", "--untracked-files=no") !== "";
    return `${git("rev-parse", "HEAD").slice(0, 7)}${changed ? " with changes" : ""}`;
  } catch {
    return "";
  }
}

/** Vite's `define` for `packages/spex-ui/src/version.ts`. */
export const commitDefine = () => ({ __SPEX_COMMIT__: JSON.stringify(buildCommit()) });
