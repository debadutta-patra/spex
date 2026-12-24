// The status of one of the form's scripts (run-state.ts). A failed one is a
// button that opens the Job log.

import { useSyncExternalStore } from "react";

import { useLimits } from "../../../state/limits";
import type { NmrDrawTools } from "../tools";
import { pillOf } from "./run-state";
import { pillStyle } from "./styles";

export interface StatusPillProps {
  tools: NmrDrawTools;
  /** The script file. */
  path: string;
  touched: boolean;
  isNew: boolean;
  handEdited: boolean;
  /** NUS mode has a pill for each script: "FT", "NUS". */
  name?: string;
}

export function StatusPill({ tools, path, touched, isNew, handEdited, name }: StatusPillProps) {
  const limits = useLimits();
  const { jobs } = tools;
  const run = useSyncExternalStore(jobs.subscribe, () => jobs.lastRun(path));
  const pill = pillOf({ touched, isNew, handEdited, run, noJobs: limits.jobs });
  const common = {
    className: "spex-pill",
    "data-testid": name ? `spex-proc-pill-${name.toLowerCase()}` : "spex-proc-pill",
    "data-kind": pill.kind,
    title: pill.title,
    style: pillStyle(pill.kind),
  };
  const text = (
    <>
      <span aria-hidden="true" className="spex-pill-dot">
        ●
      </span>
      {name ? `${name}: ${pill.text}` : pill.text}
    </>
  );
  // aria-live, not role=status: the status bar's file line is the page's one status region.
  return (
    <div aria-live="polite">
      {pill.kind === "failed" ? (
        <button type="button" {...common} onClick={() => tools.openDockTab("log")}>
          {text}
        </button>
      ) : (
        <span {...common}>{text}</span>
      )}
    </div>
  );
}
