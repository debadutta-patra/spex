// The processing form's documents, drafts and messages.

import type { NusScriptParams, ProcNusMethod, ProcParams } from "@spex/protocol";

import type { DiffLine } from "../../conversion/line-diff";
import type { NusForm, ResampleForm } from "../nus-form";

/** The script the form belongs to, as last read from or written to disk. */
export interface ScriptDoc {
  path: string;
  /** The file's text as last read or written; null when there is no file yet. */
  disk: string | null;
  /** What that text means as parameters; null when there is no file or it was edited by hand. */
  saved: ProcParams | null;
  handEdited: boolean;
  /** The form as it was first shown beside a script edited by hand: until it changes, Execute runs that script. */
  shown: ProcParams | null;
}

/** NUS mode's `nmr_nus.com`, as last read from or written to disk. */
export interface NusDoc {
  path: string;
  disk: string | null;
  /** What that text means; null when there is no file or it was edited by hand. */
  saved: NusScriptParams | null;
  handEdited: boolean;
  shown: NusForm | null;
}

/** Which script of the form runs: the FT script, or NUS mode's `nmr_nus.com`. */
export type Run = "ft" | "nus";

export interface PendingWrite {
  /** What runs once it is written: Execute with a changed form. */
  then: Run | null;
  text: string;
  params: ProcParams;
  /** The FT script's diff, or null when it is written without asking. */
  diff: DiffLine[] | null;
  /** NUS mode: `nmr_nus.com` too. */
  nus: { text: string; params: NusScriptParams; diff: DiffLine[] | null } | null;
}

/** Per NUS method: null when it can run here, else why not (the menu's tooltip). */
export type MethodStates = Partial<Record<ProcNusMethod, string | null>>;

/** The panel's form, kept while another workspace is shown. */
export interface KeptForm {
  doc: ScriptDoc;
  params: ProcParams;
  owner: string;
  notes: string[];
  parmPath: string | null;
  autoFound: string | null;
  nusDoc: NusDoc | null;
  nusForm: NusForm | null;
  resample: ResampleForm | null;
  methods: MethodStates;
}

export const FORM_DRAFT = "procForm";

export type Message = { kind: "info" | "error"; text: string } | null;

/** What a run of `script` had to say after its panel was gone (another workspace was shown). */
export interface LateMessage {
  script: string;
  message: Message;
}

/** Methods nmrDraw lists that need a program NMRPipe does not ship: disabled unless found. */
export const OPTIONAL_METHODS: readonly ProcNusMethod[] = ["hmsIst", "nesta", "maxEnt"];
