// What the status pill of a script says: how the form, the script and its
// last run in this session stand to each other.

import type { ScriptRun } from "../script-jobs";

export type PillKind = "notWritten" | "notRun" | "running" | "upToDate" | "failed" | "idle";

export interface Pill {
  kind: PillKind;
  text: string;
  title: string;
}

export interface PillInput {
  /** The form has changes the script does not hold. */
  touched: boolean;
  /** There is no script file yet. */
  isNew: boolean;
  /** The script was edited by hand: the form does not show it. */
  handEdited: boolean;
  run: ScriptRun;
  /** Why no job can run here, or null. */
  noJobs: string | null;
}

/**
 * A run counts only in this session: spex does not guess from file dates, so
 * without one the pill claims nothing about the result.
 */
export function pillOf({ touched, isNew, handEdited, run, noJobs }: PillInput): Pill {
  if (run === "running") {
    return { kind: "running", text: "Running NMRPipe…", title: "The script is running: Proc ▸ Cancel job stops it" };
  }
  if (touched) {
    return {
      kind: "notWritten",
      text: isNew ? "Not written yet" : "Modified, not written",
      title: `${isNew ? "There is no script file yet" : "The form has changes its script does not hold"}: ${noJobs ? "Update writes it" : "Execute writes it first"}`,
    };
  }
  switch (run) {
    case "finished":
      return { kind: "upToDate", text: "Up to date", title: "The script ran, and neither it nor the form changed since" };
    case "failed":
      return { kind: "failed", text: "Failed: see the Job log", title: "The last run did not finish: open the Job log" };
    case "cancelled":
      return { kind: "failed", text: "Cancelled: see the Job log", title: "The last run was cancelled: open the Job log" };
    case "notRun":
      return { kind: "notRun", text: "Written, not run", title: "The script has not run since it was written" };
    default:
      return handEdited
        ? { kind: "idle", text: "Script edited by hand", title: "The script holds more than the form can show" }
        : { kind: "idle", text: "Same as the script", title: "The form and its script hold the same settings; the script has not run in this session" };
  }
}
