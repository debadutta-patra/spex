// What the server does not do for this user: `SPEX_ACCESS`, or a system
// without NMRPipe. The interface greys those controls out and says why. The
// server refuses them in any case.

import type { HealthResponse } from "@spex/protocol";
import { createContext, useContext } from "react";

import type { MenuCommand } from "../shell/menu-table";

/** Reasons to show; null for what is allowed. */
export interface Limits {
  /** Why no file can be written. */
  edit: string | null;
  /** Why no NMRPipe job can run. */
  jobs: string | null;
}

export const NO_LIMITS: Limits = { edit: null, jobs: null };

export const VIEW_ONLY = "This server is for viewing: nothing can be saved here";
export const NO_JOBS = "This server runs no processing jobs";

export function limitsOf(health: HealthResponse): Limits {
  // A server of an older version does not say; it allows everything.
  const access = health.access ?? "full";
  return {
    edit: access === "view" ? VIEW_ONLY : null,
    jobs: health.jobsUnsupported ?? (access === "full" ? null : NO_JOBS),
  };
}

const LimitsContext = createContext<Limits>(NO_LIMITS);
export const LimitsProvider = LimitsContext.Provider;

export function useLimits(): Limits {
  return useContext(LimitsContext);
}

/** `disabled` and `title` of a control that needs what `why` speaks against. */
export function unless(why: string | null, disabled = false, title?: string): { disabled: boolean; title?: string } {
  if (why) {
    return { disabled: true, title: why };
  }
  return title === undefined ? { disabled } : { disabled, title };
}

/** Commands that write a file, or lead to a window whose only purpose is that. */
const EDIT_COMMANDS: ReadonlySet<MenuCommand> = new Set<MenuCommand>([
  "write",
  "calibrateAxis",
  "extract2DH",
  "extract2DV",
  "extract2DHA",
  "extract2DVA",
  "extract2DZA",
]);

/** Commands that start or stop NMRPipe jobs, or only matter to them. */
const JOB_COMMANDS: ReadonlySet<MenuCommand> = new Set<MenuCommand>([
  "autoProcess1D",
  "nmrPipeCommand",
  "trial1D",
  "executeScript",
  "cancelJob",
  "nmrPipeFolder",
]);

/** Why `command` cannot run on this server, or null. */
export function commandLimit(command: MenuCommand, limits: Limits): string | null {
  if (JOB_COMMANDS.has(command)) {
    return limits.jobs;
  }
  return EDIT_COMMANDS.has(command) ? limits.edit : null;
}
