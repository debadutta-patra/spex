// The processing panel (P1-17, P1-23): nmrDraw's "Processing Script
// Generation" panel as a form over `ProcParams` (`basicFT1–4.com`, and
// `basicFT2.com -pseudo3D`), in nmrDraw's order:
//
//   Update Script / Edit Script / Execute Script
//   Show FID / Show FT (/ Show XY / Show XZ / Show YZ and Strips for a 3D
//   script; XA / YA / ZA too for 4D)
//   Output, Settings…, then per axis X / Y / Z / A: Solvent Filter menu (X),
//   window, Exp/Gauss, zero fill, FT Reverse/Rotate Halves, P0/P1 with the ▷
//   preset menu (Auto on X only), Region with its ▷ presets (X), Baseline
//   Correction menu; Linear Prediction per indirect axis (order, mode); and
//   Special (exchange axes, pseudo-3D, one XY plane of 3D/4D plane-series
//   data — `basicFT2.com -xy`, spec §5.7; NUS-style extrapolation; Other
//   Options shown disabled).
//
// Settings… is nmrDraw's window: FID Name, NUS Mask and NUS Schedule, Strip
// Options, FT Script (default `nmrproc.com`, spec §5.6), NUS Script, Read
// Parameters… and Save Parameters… (nmrDraw's `procParm.txt`). Once a
// parameter file has been read or saved, Update Script writes it too.
//
// NUS (P1-29, docs/specs/P1_NUS.md): a FID with a sampling mask or schedule
// beside it (or named in Settings) opens in nmrDraw's NUS mode: Update writes
// the FT script and `nmr_nus.com` (one reconstruction command, from the
// service's `nusScript`); Edit FT / Edit NUS open them in the script editor;
// Execute NUS asks first, shows IST progress from the job's `istProgress`
// events, then writes `nusproj/proj*.dat` natively (nmrDraw's script ends
// with proj3D.tcl). Show Mask, Show NUS and Show NUS XY/XZ/YZ open the mask,
// the reconstruction and its projections. Special has the NUS
// Reconstruction menu (hmsIST, NESTA and MaxEnt disabled unless installed)
// and Extrapolate; there is no LP section. The normal panel's Special ▸
// NUS-Style Extrapolation writes basicFT's `-nusZF` IST, RIST or SMILE form
// with `-yNUSZF/-zNUSZF`, renaming the output as nmrDraw does.
//
// NUS Resampling (P1-30, §0.2): Special ▸ NUS Resampling on uniform 2D/3D
// data (or a `nuslist_us` beside it) opens nmrDraw's "NUS Resampling Mode".
// Like `resampleNMR.com` at start-up, it writes the schedule (every
// increment) when there is none, then `nus.fid` and `mask.fid`, natively
// (`resampleNus`). The NUS Resampling section has nmrDraw's four files
// (NUS Schedule, FID Name, Resampled FID, NUS Mask) and spex's schedule
// editor: every increment, every n-th, random with a seed, or the text
// itself; a change resamples again. The panel is then NUS mode's, and both
// scripts start with nmrDraw's `resampleNMR.com -in test.fid -sample
// nuslist_us -out nus.fid -mask mask.fid` line (P1-32): the FT script
// processes `nus.fid` into `test.ft2`, the NUS script reconstructs it into
// `ist_us.ft2`. Execute FT also runs spex's own full-data FT of the uniform
// FID (the same settings, into `full_test.ft2`); Compare opens the
// reconstruction beside either that or the FT script's output.
//
// The form starts from the script beside the data (`parseProcScript`), or
// from `processingDefaults` when a FID has none. A script that does not
// parse was edited by hand: the panel says so, and Update replaces it only
// after showing the diff. Update also shows the diff when the file changed
// on disk since the panel last read or wrote it.
//
// X P0 takes `Auto` (the ▷ preset `Auto 0.0`, as nmrDraw): the script then
// runs `basicAutoPhase.com`, and an Auto-phase section (a spex addition;
// nmrDraw passes these only through `-apArgs`) shows its options, defaulted
// from the X label. After Execute Script the field shows the P0 found, read
// from the output header (or, failing that, the job's `autoPhase` event),
// while the script on disk keeps `Auto`, as nmrDraw does (P1-21).
//
// A 3D/4D script's Show buttons open its projections, ftproj/proj*.dat, as
// nmrDraw's do (P1-24): nmrDraw's script ends with proj3D.tcl, an nmrWish
// script spex does not run, so after Execute succeeds the panel asks the
// service for the same files. Choosing the plane axes of the cube is
// Draw ▸ Plane XY/XZ/YZ. Strips is shown disabled until P2-03.
//
// Cold state only: the form is React state changed by typing and by the
// phasing row's settled phase (the store), never per frame.

import type {
  NusPattern,
  NusScriptParams,
  ProcAutoPhase,
  ProcAutoPhaseMode,
  ProcAxis,
  ProcLpMode,
  ProcNusMethod,
  ProcParams,
  ProcResample,
  ProcSolvent,
  ProcWindow,
  ProcPlaneAxes,
  ProcXyPlane,
  SpectrumMetadata,
} from "@spex/protocol";
import { type CSSProperties, type ReactNode, useCallback, useEffect, useRef, useState } from "react";

import { FileChooserButton, type FileChooserProvider } from "../../shell/FileChooser";
import { color, font, radius, space } from "../../shell/tokens";
import { dropDraft, hasScriptEdits, keepDraft, keptDraft, useKeptState } from "../../state/drafts";
import { baseName, dirname, joinPath, relativePath } from "../../state/paths";
import { useSpexStore } from "../../state/react";
import { activeSpectrum } from "../../state/store";
import { unless, useLimits } from "../../state/limits";
import { type DiffLine, diffLines } from "../conversion/line-diff";
import { hasNmrPipeFolder } from "./NmrPipeFolderWindow";
import { AUTOPHASE_DEFAULTS, AUTOPHASE_MODES, autoP0Text, autoPhaseRegion } from "./autophase";
import {
  type AxisKey,
  type AutoPhaseTextField,
  axisKeys,
  axisOf,
  BASELINES,
  type BaselineChoice,
  baselineChoice,
  canTakeXyPlane,
  PLANE_CHOICES,
  planeAxes,
  planeCoords,
  defaultParmPath,
  formatCount,
  dimAxisKey,
  formChanged,
  LP_MODES,
  mergeLoaded,
  mirrorMode,
  parmScriptName,
  phasePresets,
  REGION_PRESETS,
  scriptNameProblem,
  setAutoPhase,
  setBaselineChoice,
  setRegion,
  shapeOf,
  SOLVENTS,
  toXyPlane,
  withScriptName,
  intText,
  isFid,
  isNotFound,
  optionalInt,
  ownsPath,
  phaseOf,
  projectionDir,
  projectionFiles,
  samePath,
  samePhase,
  scriptFiles,
  setExtract,
  setFirstPoint,
  setLp,
  setWindow,
  updateApod,
  updateAxis,
  validate,
  WINDOW_PARAMS,
  withXP0,
  WINDOWS,
  withPhase,
} from "./proc-form";
import {
  canExtrapolate,
  EXTRAP_LABELS,
  EXTRAP_WRITTEN,
  extrapProblems,
  NUS_METHODS,
  NUS_SCRIPT,
  type NusForm,
  nusDefaultOutput,
  nusFiles,
  nusFormChanged,
  nusFormOf,
  nusOwnsPath,
  nusProblems,
  nusProjectionDir,
  nusProjectionFiles,
  type PatternChoice,
  patternOf,
  type ResampleForm,
  resampleFormOf,
  resampleProblems,
  setExtrap,
  setNusZf,
  STRIP_ARGS,
  usesMask,
  usesSample,
  withExtrapPlan,
  withNusChoice,
  withoutExtrap,
  fullDataParams,
  resampleCall,
  withResampleCall,
  withResampled,
  withResampleFiles,
} from "./nus-form";
import { fromScriptPs, phaseMoved, toScriptPs } from "./phase-sync";
import { seriesOf } from "./series-file";
import { errorText, type NmrDrawTools, phaseDim } from "./tools";

export interface ProcPanelProps {
  tools: NmrDrawTools;
  /** Opens a file in the view (Show FID, Show FT). */
  onOpen(path: string): void;
  /** Shows the script editor (Edit Script). */
  onEditScript(): void;
  /** Opens `path` in the view with `beside` next to it (NUS Resampling's Compare). */
  onCompare?(path: string, beside: string): void;
  /** Open the Strip-Plot workspace with the current spectrum & Strip Options (P2-03). */
  onOpenStrips?(options?: { spectrumPath?: string; stripArgs?: string }): void;
}

/** The script the form belongs to, as last read from or written to disk. */
interface ScriptDoc {
  path: string;
  /** The file's text as last read or written; null when there is no file yet. */
  disk: string | null;
  /** What that text means as parameters; null when there is no file or it was edited by hand. */
  saved: ProcParams | null;
  handEdited: boolean;
}

/** NUS mode's `nmr_nus.com`, as last read from or written to disk. */
interface NusDoc {
  path: string;
  disk: string | null;
  /** What that text means; null when there is no file or it was edited by hand. */
  saved: NusScriptParams | null;
  handEdited: boolean;
}

interface PendingWrite {
  text: string;
  params: ProcParams;
  /** The FT script's diff, or null when it is written without asking. */
  diff: DiffLine[] | null;
  /** NUS mode: `nmr_nus.com` too. */
  nus: { text: string; params: NusScriptParams; diff: DiffLine[] | null } | null;
}

/** Per NUS method: null when it can run here, else why not (the menu's tooltip). */
type MethodStates = Partial<Record<ProcNusMethod, string | null>>;

/** The panel's form, kept while another workspace is shown. */
interface KeptForm {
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

const FORM_DRAFT = "procForm";

type Message = { kind: "info" | "error"; text: string } | null;

/** What a run of `script` had to say after its panel was gone (another workspace was shown). */
interface LateMessage {
  script: string;
  message: Message;
}

/** Phase typed in the form settles into the phasing row after this many ms. */
const PHASE_SETTLE_MS = 150;

const STRIPS_TOOLTIP = "Open the 3D/4D Strip-Plot Browser (P2-03)";
/** Methods nmrDraw lists that need a program NMRPipe does not ship: disabled unless found. */
const OPTIONAL_METHODS: readonly ProcNusMethod[] = ["hmsIst", "nesta", "maxEnt"];
const AUX_TOOLTIP = "Other Options: extra basicFT arguments, which spex does not pass yet";

/** A pattern number typed in the NUS Resampling section resamples after this many ms. */
const RESAMPLE_SETTLE_MS = 400;

export function ProcPanel({ tools, onOpen, onEditScript, onCompare, onOpenStrips }: ProcPanelProps) {
  const limits = useLimits();
  const { store, provider } = tools;
  const meta = useSpexStore(activeSpectrum);
  const comPath = useSpexStore((s) => s.nmrdraw.comPath);
  /** The form as it was when another workspace was shown, if it was not written to its script. */
  const [kept] = useState(() => keptDraft<KeptForm>(store, FORM_DRAFT));
  const [docState, setDoc] = useState<ScriptDoc | null>(kept?.doc ?? null);
  const [paramsState, setParams] = useState<ProcParams | null>(kept?.params ?? null);
  /** The spectrum the form was loaded for. */
  const [owner, setOwner] = useState<string | null>(kept?.owner ?? null);
  const [notes, setNotes] = useState<string[]>(kept?.notes ?? []);
  const [ownMessage, setOwnMessage] = useState<Message>(null);
  const [late, setLate] = useKeptState<LateMessage | null>(store, "procLateMessage", null);
  const setMessage = useCallback(
    (m: Message) => {
      setOwnMessage(m);
      setLate(null);
    },
    [setLate],
  );
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  /** A message of the running `script`: a script goes on without its panel, and the next panel shows it. */
  const report = (script: string, m: Message) => {
    if (mounted.current) {
      setMessage(m);
    } else {
      setLate({ script, message: m });
    }
  };
  const [busy, setBusy] = useState<"load" | "update" | "execute" | "parm" | "resample" | null>(null);
  const [pending, setPending] = useState<PendingWrite | null>(null);
  /** The parameter file Update Script also writes, once one was read or saved. */
  const [parmPath, setParmPath] = useState<string | null>(kept?.parmPath ?? null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** X P0 as the last run of an `-xP0 Auto` script found it (the field shows it; the script keeps Auto). */
  const [autoFound, setAutoFound] = useState<string | null>(kept?.autoFound ?? null);
  /** NUS mode (nmrDraw's `-nus`): the NUS script and its form; null in the normal panel. */
  const [nusDocState, setNusDoc] = useState<NusDoc | null>(kept?.nusDoc ?? null);
  const [nusFormState, setNusForm] = useState<NusForm | null>(kept?.nusForm ?? null);
  /** NUS Resampling mode (nmrDraw's `-resample`): its section; null otherwise. */
  const [resampleState, setResample] = useState<ResampleForm | null>(kept?.resample ?? null);
  /** Which reconstruction methods can run here (the menus' disabled entries). */
  const [methods, setMethods] = useState<MethodStates>(kept?.methods ?? {});
  /** Settings ▸ Strip Options (for Strips, P2-03). */
  const [stripArgs, setStripArgs] = useState(STRIP_ARGS);
  /** Execute NUS asks first, as nmrDraw does. */
  const [confirmNus, setConfirmNus] = useState(false);
  // The form belongs to the open data when it was loaded for it, or the data is
  // its script's input or output (Show FID / Show FT); otherwise it is hidden.
  const showing =
    !!meta &&
    !!owner &&
    (samePath(meta.path, owner) ||
      (!!docState && !!paramsState && ownsPath(docState.path, paramsState, meta.path, docState.handEdited ? docState.disk : null)) ||
      (!!docState && !!nusFormState && nusOwnsPath(docState.path, nusFormState, meta.path)) ||
      (!!docState && !!resampleState && samePath(meta.path, joinPath(dirname(docState.path), resampleState.resampled))));
  const doc = showing ? docState : null;
  const params = showing ? paramsState : null;
  const nusDoc = showing ? nusDocState : null;
  const nusForm = showing && nusDocState ? nusFormState : null;
  const resample = showing && nusDocState ? resampleState : null;
  // The latest doc and form, for async handlers.
  const docRef = useRef(doc);
  const paramsRef = useRef(params);
  const nusDocRef = useRef(nusDoc);
  const nusFormRef = useRef(nusForm);
  const resampleRef = useRef(resample);
  useEffect(() => {
    docRef.current = doc;
    paramsRef.current = params;
    nusDocRef.current = nusDoc;
    nusFormRef.current = nusForm;
    resampleRef.current = resample;
  }, [doc, params, nusDoc, nusForm, resample]);
  const lateHere = late && ((doc && samePath(late.script, doc.path)) || (nusDoc && samePath(late.script, nusDoc.path))) ? late.message : null;
  const message = ownMessage ?? lateHere;
  const visibleMessage = showing || (!docState && !paramsState) ? message : null;
  const loadRef = useRef(0);
  const settleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resampleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The latest enterResample, for load (declared before it). */
  const enterResampleRef = useRef<
    ((target: ScriptDoc, p: ProcParams, request: number, call: ProcResample | null) => Promise<void>) | null
  >(null);
  /** Compare's other side in NUS Resampling mode: spex's full-data FT, or the FT script's output. */
  const [compareWith, setCompareWith] = useState<"full" | "ft">("full");

  /** The script's text, or null when it does not exist. */
  const readScript = useCallback(
    async (path: string): Promise<string | null> => {
      try {
        return (await provider.readComScript(path)).text;
      } catch (e) {
        if (isNotFound(e)) {
          return null;
        }
        throw e;
      }
    },
    [provider],
  );

  /**
   * Which reconstruction methods can run here: the service says, per
   * method, whether NMRPipe's script and its program are installed.
   */
  const checkMethods = useCallback(
    async (fid: string, script: string, p: ProcParams, request: number) => {
    const out: MethodStates = {};
    for (const m of NUS_METHODS) {
      // maxent3D.com is the only MaxEnt script: nothing to ask for 2D data.
      if (m.value === "maxEnt" && !p.z) {
        out[m.value] = `${m.label} applies to 3D data only`;
        continue;
      }
      try {
        const plan = await provider.nusScript({ fid, script, params: p, method: m.value, extrapolate: true });
        out[m.value] = plan.available ? null : `${m.label} is not installed here (needs ${m.program} and NMRPipe)`;
      } catch (e) {
        out[m.value] = errorText(e);
      }
    }
    if (request === loadRef.current) {
      setMethods(out);
    }
    },
    [provider],
  );

  /** Asks {@link checkMethods} again for the form shown. */
  const recheckMethods = useCallback(() => {
    const p = paramsRef.current;
    if (docRef.current && p && canExtrapolate(p)) {
      void checkMethods(scriptFiles(docRef.current.path, p).fid, docRef.current.path, p, loadRef.current);
    }
  }, [checkMethods]);
  // The phasing row's Auto reads the form's auto-phase options and script.
  useEffect(() => {
    tools.procForm.set({
      params: () => paramsRef.current,
      script: () => docRef.current?.path ?? null,
      nmrPipeChanged: recheckMethods,
    });
    return () => tools.procForm.set(null);
  }, [tools, recheckMethods]);
  // A form kept while the panel was closed may know the methods of another NMRPipe folder.
  const askAgain = !!kept && hasNmrPipeFolder(provider);
  useEffect(() => {
    if (askAgain) {
      recheckMethods();
    }
  }, [askAgain, recheckMethods]);

  /** Loads the form for `target`: its script if there is one, else the FID's defaults. */
  const load = useCallback(
    async (target: Pick<SpectrumMetadata, "path" | "axes">) => {
      const request = ++loadRef.current;
      setBusy("load");
      setPending(null);
      setParmPath(null);
      setAutoFound(null);
      try {
        let script = store.getState().nmrdraw.comPath;
        let defaults: ProcParams | null = null;
        let nusDefaults: NusScriptParams | null = null;
        let resampled = false;
        let found: string[] = [];
        if (isFid(target)) {
          const d = await provider.processingDefaults(target.path);
          script = d.script;
          defaults = d.params;
          nusDefaults = d.nus ?? null;
          resampled = !!d.resample;
          found = d.notes;
        }
        if (!script) {
          if (request === loadRef.current) {
            setDoc(null);
            setParams(null);
            setOwner(target.path);
            setNotes([]);
            setMessage({ kind: "info", text: "Open a FID to start a processing script from its defaults." });
          }
          return;
        }
        const disk = await readScript(script);
        const parsed = disk === null ? null : await provider.parseProcScript(disk);
        // NUS data (a mask or schedule beside the FID): NUS mode, with the
        // nmr_nus.com beside the script when there is one.
        let nus: { doc: NusDoc; form: NusForm } | null = null;
        if (nusDefaults) {
          const path = withScriptName(script, NUS_SCRIPT);
          const text = await readScript(path);
          const saved = text === null ? null : await provider.parseNusScript(text);
          nus = {
            doc: { path, disk: text, saved, handEdited: text !== null && saved === null },
            form: nusFormOf(saved ?? nusDefaults),
          };
        }
        if (request !== loadRef.current) {
          return;
        }
        const handEdited = disk !== null && parsed === null;
        setDoc({ path: script, disk, saved: parsed, handEdited });
        setOwner(target.path);
        // A resampling FT script (P1-32): its line belongs to the section.
        const loaded = parsed ? withResampleCall(parsed, null) : defaults;
        if (parsed?.resample) {
          resampled = true;
        }
        setParams(loaded);
        setNusDoc(nus?.doc ?? null);
        setNusForm(nus?.form ?? null);
        setResample(null);
        setNotes(found);
        setMethods({});
        if (defaults && loaded && canExtrapolate(loaded)) {
          void checkMethods(target.path, script, loaded, request);
        }
        // Not setMessage: how a run ended meanwhile is still news.
        setOwnMessage(
          disk === null && !defaults
            ? { kind: "info", text: `No ${script} yet. Open its FID to start from the processing defaults.` }
            : null,
        );
        if (defaults) {
          // Phasing, the script editor and Proc ▸ Execute script use the same file.
          store.getState().actions.setComPath(script);
        }
        if (resampled && loaded) {
          // A nuslist_us beside the data: NUS Resampling mode, as nmrDraw -resample.
          await enterResampleRef.current?.(
            { path: script, disk, saved: parsed, handEdited },
            loaded,
            request,
            parsed?.resample ?? null,
          );
        }
      } catch (e) {
        if (request === loadRef.current) {
          setMessage({ kind: "error", text: errorText(e) });
        }
      } finally {
        if (request === loadRef.current) {
          setBusy(null);
        }
      }
    },
    [provider, store, readScript, checkMethods, setMessage],
  );

  // A newly opened spectrum loads its script, unless it is the input or the
  // output of the script the form already shows (Show FID / Show FT).
  const metaPath = meta?.path ?? null;
  useEffect(() => {
    const target = metaPath ? activeSpectrum(store.getState()) : null;
    if (!target) {
      return;
    }
    const current = docRef.current;
    const p = paramsRef.current;
    const nf = nusFormRef.current;
    if (current && p) {
      if (ownsPath(current.path, p, target.path, current.handEdited ? current.disk : null) || (nf && nusOwnsPath(current.path, nf, target.path))) {
        return;
      }
    }
    if (!isFid(target)) {
      // Processed data: the script is read on request (Read script), so opening
      // a spectrum never probes for a file that may not exist.
      loadRef.current++;
      return;
    }
    // Started as a task (not inside the effect); a quicker next open cancels it.
    const start = setTimeout(() => void load(target), 0);
    return () => clearTimeout(start);
  }, [metaPath, store, load]);

  // The phasing row's settled phase -> the phased axis' P0/P1 (as the macro editor does).
  useEffect(
    () =>
      store.subscribe((s, prev) => {
        if (!phaseMoved(s, prev)) {
          return;
        }
        const row = tools.controller()?.slices.ps(s.nmrdraw.phase);
        if (!row) {
          return;
        }
        // The row is relative to the data: the panel takes header phase + row correction.
        const ps = toScriptPs(store, s.nmrdraw.phase.axis, row);
        const dim = phaseDim(store, s.nmrdraw.phase.axis);
        setParams((p) => (p ? withPhase(p, dim, ps.p0, ps.p1) : p));
      }),
    [store, tools],
  );

  useEffect(
    () => () => {
      if (settleRef.current !== null) clearTimeout(settleRef.current);
      if (resampleTimer.current !== null) clearTimeout(resampleTimer.current);
    },
    [],
  );

  /** P0/P1 typed for `key` -> the phasing row, when that axis is the one being phased. */
  const settlePhase = (next: ProcParams, key: AxisKey) => {
    if (settleRef.current !== null) clearTimeout(settleRef.current);
    settleRef.current = setTimeout(() => {
      settleRef.current = null;
      const phase = store.getState().nmrdraw.phase;
      const dim = phaseDim(store, phase.axis);
      const overlay = tools.controller()?.slices;
      const typedScript = phaseOf(next, dim);
      const current = overlay?.ps(phase);
      if (dimAxisKey(next, dim) !== key || !typedScript || !overlay || !current) {
        return;
      }
      const typed = fromScriptPs(store, phase.axis, typedScript);
      if (samePhase(typed.p0, current.p0) && samePhase(typed.p1, current.p1)) {
        return;
      }
      store.getState().actions.setPhase(overlay.phaseFromPs(typed.p0, typed.p1, phase));
    }, PHASE_SETTLE_MS);
  };

  const edit = (f: (p: ProcParams) => ProcParams) => setParams((p) => (p ? f(p) : p));
  const editAxis = (key: AxisKey, f: (a: ProcAxis) => ProcAxis) => edit((p) => updateAxis(p, key, f));
  const editPhase = (key: AxisKey, field: "p0" | "p1", value: string) => {
    const p = paramsRef.current;
    if (!p) {
      return;
    }
    const next = updateAxis(p, key, (a) => ({ ...a, [field]: value }));
    paramsRef.current = next;
    setParams(next);
    settlePhase(next, key);
  };

  // ---- Update / Edit / Execute ----

  /** Writes the FT script (and, in NUS mode, `nmr_nus.com`), then the parameter file once one was chosen. */
  const write = async (target: ScriptDoc, text: string, written: ProcParams, nus: PendingWrite["nus"]) => {
    const res = await provider.writeComScript(target.path, text);
    setDoc({ path: target.path, disk: res.text, saved: written, handEdited: false });
    setPending(null);
    let wrote = `Wrote ${target.path}`;
    const nusTarget = nusDocRef.current;
    if (nus && nusTarget) {
      const n = await provider.writeComScript(nusTarget.path, nus.text);
      setNusDoc({ path: nusTarget.path, disk: n.text, saved: nus.params, handEdited: false });
    }
    if (parmPath) {
      // As nmrDraw's status line says ("Parameter Output: procParm.txt").
      const w = await provider.writeProcParm({
        path: parmPath,
        fid: scriptFiles(target.path, written).fid,
        params: written,
        ftScript: baseName(target.path),
        ...nusParm(),
      });
      setNotes(w.notes);
      wrote += ` and ${parmPath}`;
    }
    if (nus && nusTarget) {
      // nmrDraw: "Created FT Script: nmr_ft.com NUS Script: nmr_nus.com Parameter Output: None".
      wrote = `Created FT Script: ${baseName(target.path)} NUS Script: ${baseName(nusTarget.path)} Parameter Output: ${parmPath ? baseName(parmPath) : "None"}`;
    }
    const editor = tools.editor.get();
    const shown = editor?.path();
    const updated = shown === target.path ? res.text : nus && shown === nusTarget?.path ? nus.text : null;
    if (editor && updated !== null) {
      if (editor.dirty()) {
        setMessage({ kind: "info", text: `${wrote}. The script editor still has unsaved edits of ${shown}.` });
        return;
      }
      editor.setText(updated, true);
    }
    setMessage({ kind: "info", text: wrote });
  };

  /** NUS mode's keys of the parameter file (NUS_FLAG, NUS_RECON_VAL, nusScriptName). */
  const nusParm = () => {
    const nf = nusFormRef.current;
    const nd = nusDocRef.current;
    return nf && nd ? { nus: { method: nf.method, script: baseName(nd.path), extrapolate: nf.extrapolate } } : {};
  };

  /** What Update replaces without asking: a file the panel wrote or read and nobody changed since. */
  const needsDiff = (disk: string | null, text: string, known: { disk: string | null; handEdited: boolean }) =>
    disk !== null && disk !== text && (disk !== known.disk || known.handEdited);

  /**
   * NUS-style extrapolation's flags and header sizes come from the service
   * (`extrapArgs`/`extrapTd` of `nusScript`): refreshed before every write.
   */
  const refreshExtrap = async (target: ScriptDoc, p: ProcParams): Promise<ProcParams> => {
    if (!p.extrap) {
      return p;
    }
    const plain = withoutExtrap(p);
    const plan = await provider.nusScript({
      fid: scriptFiles(target.path, p).fid,
      script: target.path,
      params: plain,
      method: "ist",
      extrapolate: true,
    });
    return { ...p, extrap: withExtrapPlan(p.extrap, plan) };
  };

  const update = async () => {
    const target = docRef.current;
    const nusTarget = nusDocRef.current;
    const nf = nusFormRef.current;
    let p = paramsRef.current;
    if (!target || !p) {
      return;
    }
    const problems = [...validate(p), ...extrapProblems(p), ...(nusTarget && nf ? nusProblems(nf) : [])];
    if (problems.length) {
      setMessage({ kind: "error", text: problems.join("\n") });
      return;
    }
    setBusy("update");
    setMessage(null);
    try {
      p = await refreshExtrap(target, p);
      paramsRef.current = p;
      setParams(p);
      const rs = nusTarget && nf ? resampleRef.current : null;
      // NUS Resampling: the FT script resamples first, as nmrDraw's does.
      const written = withResampleCall(p, rs);
      const text = await provider.emitProcScript(written);
      const disk = await readScript(target.path);
      let nus: PendingWrite["nus"] = null;
      if (nusTarget && nf) {
        const plan = await provider.nusScript({
          fid: scriptFiles(target.path, p).fid,
          script: target.path,
          params: p,
          method: nf.method,
          extrapolate: nf.extrapolate,
          mask: usesMask(nf.method) ? nf.mask : null,
          sample: usesSample(nf.method) ? nf.sample : null,
          output: nf.output,
          // NUS Resampling: the NUS script resamples, then reconstructs the resampled FID.
          resample: rs ? resampleCall(rs) : null,
        });
        const nusDisk = await readScript(nusTarget.path);
        nus = {
          text: plan.text,
          params: plan.nus,
          diff: needsDiff(nusDisk, plan.text, nusTarget) ? diffLines(nusDisk ?? "", plan.text) : null,
        };
      }
      const diff = needsDiff(disk, text, target) ? diffLines(disk ?? "", text) : null;
      if (diff || nus?.diff) {
        // Edited outside the panel: show what Update would replace.
        setPending({ text, params: written, diff, nus });
        return;
      }
      await write(target, text, written, nus);
    } catch (e) {
      setMessage({ kind: "error", text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  const confirmWrite = async () => {
    const target = docRef.current;
    const write_ = pending;
    if (!target || !write_) {
      return;
    }
    setBusy("update");
    try {
      await write(target, write_.text, write_.params, write_.nus);
    } catch (e) {
      setMessage({ kind: "error", text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  /**
   * Edit FT / Edit NUS: the script editor on that script. Edit NUS leaves the
   * processing script (what phasing and Trial follow) as it is.
   */
  const editScript = (path: string, nus = false) => {
    if (nus) {
      store.getState().actions.setEditPath(path);
    } else {
      store.getState().actions.setComPath(path);
    }
    onEditScript();
  };

  /** Execute NUS (after its Continue): runs `nmr_nus.com`, then writes `nusproj/` as its proj3D.tcl line would. */
  const executeNus = async () => {
    setConfirmNus(false);
    const target = docRef.current;
    const nusTarget = nusDocRef.current;
    const nf = nusFormRef.current;
    if (!target || !nusTarget || !nf) {
      return;
    }
    if (hasScriptEdits(store, nusTarget.path)) {
      setMessage({ kind: "error", text: `${nusTarget.path} has unsaved edits in the script editor: save or execute it there.` });
      onEditScript();
      return;
    }
    if (nusTarget.disk === null) {
      setMessage({ kind: "error", text: `${nusTarget.path} does not exist yet: press Update first.` });
      return;
    }
    setBusy("execute");
    setMessage({ kind: "info", text: `Running ${baseName(nusTarget.path)}…` });
    const last = await tools.runJob(
      nusTarget.path,
      { scriptPath: nusTarget.path },
      {
        onEvent: (ev) => {
          // One event per IST iteration (cold state: a few per second at most).
          if (ev.kind === "istProgress") {
            const t = ev.threshold === null ? "" : `, threshold ${ev.threshold.toFixed(3)}%`;
            report(nusTarget.path, { kind: "info", text: `IST iteration ${ev.iteration}${t}` });
          }
        },
      },
    );
    const ok = last?.kind === "finished" && last.exitCode === 0;
    // What ran is the script on disk.
    const ran = nusTarget.saved ? nusFormOf(nusTarget.saved) : nf;
    if (ok) {
      const output = nusFiles(target.path, ran).output;
      if (nusProjectionFiles(target.path, ran)) {
        const outDir = nusProjectionDir(target.path);
        try {
          await provider.writeProjections({ input: output, outDir });
          report(nusTarget.path, { kind: "info", text: `NUS script finished, projections written to ${outDir}: Show NUS or Show NUS XY… opens them.` });
        } catch (e) {
          report(nusTarget.path, { kind: "error", text: `NUS script finished, but the projections were not written: ${errorText(e)}` });
        }
      } else if (resampleRef.current) {
        report(nusTarget.path, { kind: "info", text: "NUS script finished: Show NUS opens the result, Compare shows it beside the full-data FT." });
      } else {
        report(nusTarget.path, { kind: "info", text: "NUS script finished: Show NUS opens the result." });
      }
    } else if (last) {
      report(nusTarget.path, { kind: "error", text: "NUS script did not finish: see the Job log." });
    } else {
      report(nusTarget.path, null);
    }
    setBusy(null);
  };

  // ---- Settings ----

  /** Settings ▸ FT Script: the form now belongs to that script (same directory); the values stay. */
  const renameScript = async (name: string): Promise<boolean> => {
    const target = docRef.current;
    const problem = scriptNameProblem(name);
    if (problem) {
      setMessage({ kind: "error", text: problem });
      return false;
    }
    if (!target) {
      return false;
    }
    const path = withScriptName(target.path, name);
    if (path === target.path) {
      return true;
    }
    const disk = await readScript(path);
    const parsed = disk === null ? null : await provider.parseProcScript(disk);
    setDoc({ path, disk, saved: parsed, handEdited: disk !== null && parsed === null });
    store.getState().actions.setComPath(path);
    return true;
  };

  /** Settings ▸ NUS Script: `nmr_nus.com` under another name (same directory). */
  const renameNusScript = async (name: string): Promise<boolean> => {
    const target = docRef.current;
    const current = nusDocRef.current;
    const problem = scriptNameProblem(name);
    if (problem) {
      setMessage({ kind: "error", text: problem.replace("FT Script", "NUS Script").replace("nmrproc.com", NUS_SCRIPT) });
      return false;
    }
    if (!target || !current) {
      return false;
    }
    const path = withScriptName(target.path, name);
    if (path === current.path) {
      return true;
    }
    const disk = await readScript(path);
    const saved = disk === null ? null : await provider.parseNusScript(disk);
    setNusDoc({ path, disk, saved, handEdited: disk !== null && saved === null });
    return true;
  };

  /**
   * The panel in NUS mode with `want` (nmrDraw's file names where it gives
   * none), and the NUS script as it is on disk.
   */
  const enterNus = async (
    target: ScriptDoc,
    p: ProcParams,
    want: Pick<NusForm, "method" | "extrapolate"> & { mask?: string; sample?: string; script?: string },
  ) => {
    const { method, extrapolate, script, ...files } = want;
    const plain = withoutExtrap(p);
    const plan = await provider.nusScript({
      fid: scriptFiles(target.path, p).fid,
      script: target.path,
      params: plain,
      method,
      extrapolate,
      ...files,
    });
    const path = withScriptName(target.path, script ?? NUS_SCRIPT);
    const disk = await readScript(path);
    const saved = disk === null ? null : await provider.parseNusScript(disk);
    paramsRef.current = plain;
    setParams(plain);
    setNusDoc({ path, disk, saved, handEdited: disk !== null && saved === null });
    // The plan names only the files its method reads.
    setNusForm({ ...nusFormOf(plan.nus), ...files });
  };

  /**
   * Settings ▸ NUS Mask / NUS Schedule. Naming one for 2D/3D data switches
   * the panel to NUS mode (nmrDraw's `-nus -mask … -sample …`); clearing
   * both goes back to the normal panel.
   */
  const setNusFiles = async (mask: string, sample: string) => {
    const target = docRef.current;
    const p = paramsRef.current;
    const nf = nusFormRef.current;
    if (!target || !p) {
      return;
    }
    const m = mask.trim();
    const sch = sample.trim();
    if (nf) {
      if (!m && !sch) {
        leaveResample();
        return;
      }
      const rs = resampleRef.current;
      if (rs) {
        // NUS Resampling: the section's files, written by the next resample.
        void resampleNow({ mask: m || rs.mask, schedule: sch || rs.schedule });
        return;
      }
      setNusForm({ ...nf, mask: m, sample: sch });
      return;
    }
    if (!m && !sch) {
      return;
    }
    if (!canExtrapolate(p)) {
      setMessage({ kind: "error", text: "NUS mode applies to 2D and 3D data" });
      return;
    }
    setBusy("load");
    try {
      await enterNus(target, p, {
        method: m ? "ist" : "smile",
        extrapolate: true,
        ...(m ? { mask: m } : {}),
        ...(sch ? { sample: sch } : {}),
      });
      setMessage({ kind: "info", text: "NUS mode: Update writes the FT script and the NUS script." });
    } catch (e) {
      setMessage({ kind: "error", text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  // ---- NUS Resampling (P1-30) ----

  /** `resampleNMR.com`, natively: the schedule (from `pattern`; null keeps the file), then the resampled FID and mask. */
  const runResample = async (script: string, r: ResampleForm, pattern: NusPattern | null): Promise<ResampleForm> => {
    const res = await provider.resampleNus({
      dir: dirname(script) || ".",
      input: r.fid,
      schedule: r.schedule,
      output: r.resampled,
      mask: r.mask,
      pattern,
    });
    return withResampled({ ...r, resampled: res.output, mask: res.mask }, res);
  };

  const resampledText = (r: ResampleForm) =>
    `Resampled: ${r.sampled} of ${r.increments} increments sampled (${r.schedule}, ${r.resampled}, ${r.mask}).`;

  /**
   * Enters NUS Resampling mode for uniform data, as nmrDraw's `-resample`
   * start-up: the schedule is written when missing (every increment), then
   * `nus.fid` and `mask.fid`; `nmr_nus.com` is read when it exists.
   */
  const enterResample = async (
    target: ScriptDoc,
    p: ProcParams,
    request = loadRef.current,
    call: ProcResample | null = null,
  ) => {
    const ndim = p.z ? 3 : 2;
    setBusy("resample");
    try {
      // The files of a resampling FT script read back, else nmrDraw's names.
      const form = resampleFormOf(call?.input ?? p.input, ndim);
      const named = call ? { ...form, schedule: call.sample, resampled: call.output, mask: call.mask } : form;
      const r = await runResample(target.path, named, null);
      const plain = withoutExtrap(withResampleCall(p, null));
      const plan = await provider.nusScript({
        fid: scriptFiles(target.path, plain).fid,
        script: target.path,
        params: plain,
        method: "ist",
        extrapolate: true,
        mask: r.mask,
        output: nusDefaultOutput("ist", ndim, true, true),
        resample: resampleCall(r),
      });
      const path = withScriptName(target.path, NUS_SCRIPT);
      const disk = await readScript(path);
      const saved = disk === null ? null : await provider.parseNusScript(disk);
      if (request !== loadRef.current) {
        return;
      }
      paramsRef.current = plain;
      setParams(plain);
      setNusDoc({ path, disk, saved, handEdited: disk !== null && saved === null });
      setNusForm(withResampleFiles(nusFormOf(saved ?? plan.nus, true), r));
      setResample(r);
      setMessage({ kind: "info", text: `NUS Resampling Mode. ${resampledText(r)}` });
      void checkMethods(scriptFiles(target.path, plain).fid, target.path, plain, request);
    } catch (e) {
      setMessage({ kind: "error", text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    enterResampleRef.current = enterResample;
  });

  /** Back to the normal panel; the files written stay. */
  const leaveResample = () => {
    if (resampleTimer.current !== null) clearTimeout(resampleTimer.current);
    setResample(null);
    setNusDoc(null);
    setNusForm(null);
  };

  /** Resamples with the section's files and pattern (after `patch`), then follows the new mask and schedule. */
  const resampleNow = async (patch: Partial<ResampleForm> = {}) => {
    if (resampleTimer.current !== null) {
      clearTimeout(resampleTimer.current);
      resampleTimer.current = null;
    }
    const target = docRef.current;
    const current = resampleRef.current;
    if (!target || !current) {
      return;
    }
    const next = { ...current, ...patch };
    resampleRef.current = next;
    setResample(next);
    const problems = resampleProblems(next);
    if (problems.length) {
      setMessage({ kind: "error", text: problems.join("\n") });
      return;
    }
    setBusy("resample");
    try {
      const r = await runResample(target.path, next, patternOf(next));
      if (resampleRef.current !== next) {
        return;
      }
      resampleRef.current = r;
      setResample(r);
      setNusForm((f) => (f ? withResampleFiles(f, r) : f));
      setMessage({ kind: "info", text: resampledText(r) });
    } catch (e) {
      setMessage({ kind: "error", text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  /** A pattern field typed: the form now, the resample once typing settles. */
  const editPattern = (patch: Partial<ResampleForm>) => {
    const current = resampleRef.current;
    if (!current) {
      return;
    }
    const next = { ...current, ...patch };
    resampleRef.current = next;
    setResample(next);
    if (resampleTimer.current !== null) clearTimeout(resampleTimer.current);
    resampleTimer.current = setTimeout(() => void resampleNow(), RESAMPLE_SETTLE_MS);
  };

  /** Switching to the text editor keeps the file: no resample until Resample. */
  const editPatternNow = (patch: Partial<ResampleForm>) => {
    const current = resampleRef.current;
    if (current) {
      const next = { ...current, ...patch };
      resampleRef.current = next;
      setResample(next);
    }
  };

  /** Special ▸ NUS Resampling. */
  const toggleResample = (on: boolean) => {
    const target = docRef.current;
    const p = paramsRef.current;
    if (!on) {
      leaveResample();
      setMessage(null);
      return;
    }
    if (target && p) {
      void enterResample(target, p);
    }
  };

  const readParms = async (path: string) => {
    const target = docRef.current;
    const p = paramsRef.current;
    if (!target || !p) {
      return;
    }
    setBusy("parm");
    setMessage(null);
    try {
      const loaded = await provider.readProcParm({
        path,
        fid: scriptFiles(target.path, p).fid,
        script: target.path,
        ...(p.pseudo3d ? { pseudo3d: true } : {}),
      });
      const name = parmScriptName(loaded.ftScript, target.path);
      if (name) {
        await renameScript(name);
      }
      const next = mergeLoaded(loaded.params, p);
      paramsRef.current = next;
      setParams(next);
      setNotes(loaded.notes);
      setParmPath(path);
      const read = `Read parameters from ${path}`;
      // A file saved in NUS mode: its NUS Reconstruction, Extrapolate and NUS
      // Script. The normal panel goes to NUS mode, with or without a mask
      // beside the FID (the file names none).
      const nus = loaded.nus;
      if (!nus) {
        setMessage({ kind: "info", text: read });
        return;
      }
      const choice = { method: nus.method, extrapolate: nus.extrapolate ?? true };
      const script = scriptNameProblem(nus.script) ? null : nus.script.trim();
      if (nusFormRef.current) {
        setNusForm((f) => (f ? withNusChoice(f, choice) : f));
        if (script) {
          await renameNusScript(script);
        }
        setMessage({ kind: "info", text: read });
      } else if (!canExtrapolate(next)) {
        setMessage({ kind: "info", text: `${read}. It was saved in NUS mode, which applies to 2D and 3D data.` });
      } else {
        try {
          await enterNus(target, next, { ...choice, ...(script ? { script } : {}) });
          setMessage({ kind: "info", text: `${read}. It was saved in NUS mode: check NUS Mask and NUS Schedule in Settings.` });
        } catch (e) {
          setMessage({ kind: "error", text: `${read}, but not into NUS mode: ${errorText(e)}` });
        }
      }
    } catch (e) {
      setMessage({ kind: "error", text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  const saveParms = async (path: string) => {
    const target = docRef.current;
    const p = paramsRef.current;
    if (!target || !p) {
      return;
    }
    const problems = validate(p);
    if (problems.length) {
      setMessage({ kind: "error", text: problems.join("\n") });
      return;
    }
    setBusy("parm");
    setMessage(null);
    try {
      const w = await provider.writeProcParm({
        path,
        fid: scriptFiles(target.path, p).fid,
        params: p,
        ftScript: baseName(target.path),
        ...nusParm(),
      });
      setNotes(w.notes);
      setParmPath(path);
      setMessage({ kind: "info", text: `Saved parameters to ${path}` });
    } catch (e) {
      setMessage({ kind: "error", text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  /** Special ▸ Pseudo-3D: the 3D FID's defaults as a series of 2D planes, or back. */
  const setPseudo3d = async (on: boolean) => {
    const target = docRef.current;
    const p = paramsRef.current;
    if (!target || !p) {
      return;
    }
    setBusy("load");
    try {
      const d = await provider.processingDefaults(scriptFiles(target.path, p).fid, target.path, on);
      paramsRef.current = d.params;
      setParams(d.params);
      setNotes(d.notes);
      setMessage(null);
    } catch (e) {
      setMessage({ kind: "error", text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  /** One Plane Only's plane: XY, XZ or XA, from the 3D/4D defaults (X keeps its settings). */
  const setPlaneAxes = async (axes: ProcPlaneAxes) => {
    const target = docRef.current;
    const p = paramsRef.current;
    if (!target || !p?.xyPlane) {
      return;
    }
    setBusy("load");
    try {
      const d = await provider.processingDefaults(scriptFiles(target.path, p).fid, target.path, false);
      const plane: ProcXyPlane = { ...p.xyPlane, axes, y: 1, z: 1, a: 1 };
      const next = toXyPlane({ ...d.params, x: p.x }, plane, p.output);
      paramsRef.current = next;
      setParams(next);
      setNotes(d.notes);
      setMessage(null);
    } catch (e) {
      setMessage({ kind: "error", text: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  const execute = async () => {
    const target = docRef.current;
    if (!target) {
      return;
    }
    if (hasScriptEdits(store, target.path)) {
      setMessage({ kind: "error", text: `${target.path} has unsaved edits in the script editor: save or execute it there.` });
      onEditScript();
      return;
    }
    if (target.disk === null) {
      setMessage({ kind: "error", text: `${target.path} does not exist yet: press Update Script first.` });
      return;
    }
    setBusy("execute");
    setMessage(null);
    const seen: { p0: number | null } = { p0: null };
    const last = await tools.runJob(
      target.path,
      { scriptPath: target.path },
      {
        onEvent: (ev) => {
          if (ev.kind === "autoPhase") seen.p0 = ev.p0;
        },
      },
    );
    const eventP0 = seen.p0;
    const ok = last?.kind === "finished" && last.exitCode === 0;
    const p = paramsRef.current;
    // Set when auto-phase ran: the first part of the finished message.
    let autoNote: string | null = null;
    if (ok && p && p.x.p0 === "Auto" && (target.saved?.x.p0 === "Auto" || eventP0 !== null)) {
      // As nmrDraw: the field shows the P0 found; the script keeps Auto.
      const ft = scriptFiles(target.path, p, target.handEdited ? target.disk : null).ft;
      const header = await headerXP0(ft);
      const found = header ?? eventP0;
      if (found !== null) {
        const text = autoP0Text(found);
        const next = withXP0(p, text);
        paramsRef.current = next;
        setParams(next);
        setAutoFound(text);
        autoNote = `auto-phase found X P0 ${text} (${header !== null ? `${ft} header` : "job log"}); ${baseName(target.path)} keeps Auto`;
      }
    }
    // What ran is the script on disk (a hand-edited one names no output we can read).
    const ran = target.saved;
    if (ok && ran?.resample) {
      // NUS Resampling: spex's own full-data FT beside the FT script's (for Compare).
      const full = await runFullData(target.path, ran);
      report(
        target.path,
        full
          ? {
              kind: "info",
              text: `Script finished: ${autoNote ? `${autoNote}. ` : ""}Show FT opens the FT of ${ran.resample.output}, Show Full FT the full-data FT ${full}.`,
            }
          : { kind: "error", text: "Script finished, but the full-data FT did not: see the Job log." },
      );
    } else if (ok) {
      if (ran && projectionFiles(target.path, ran)) {
        // nmrDraw's script ends with proj3D.tcl / proj4D.tcl -axis -outDir ftproj.
        const outDir = projectionDir(target.path);
        try {
          await provider.writeProjections({ input: scriptFiles(target.path, ran, target.handEdited ? target.disk : null).ft, outDir });
          report(target.path, {
            kind: "info",
            text: `Script finished${autoNote ? `: ${autoNote};` : ","} projections written to ${outDir}: Show FT or Show XY… opens them.`,
          });
        } catch (e) {
          report(target.path, {
            kind: "error",
            text: `Script finished${autoNote ? ` (${autoNote})` : ""}, but the projections were not written: ${errorText(e)}`,
          });
        }
      } else {
        report(target.path, { kind: "info", text: `Script finished: ${autoNote ? `${autoNote}. ` : ""}Show FT opens the result.` });
      }
    } else if (last) {
      report(target.path, { kind: "error", text: "Script did not finish: see the Job log." });
    }
    setBusy(null);
  };

  /**
   * NUS Resampling's full-data FT: the FT script's settings on the uniform
   * FID, run as a job beside it; the output's path, or null when it failed.
   */
  const runFullData = async (scriptPath: string, ran: ProcParams): Promise<string | null> => {
    const full = fullDataParams(ran);
    try {
      const text = await provider.emitProcScript(full);
      const last = await tools.runJob("Full-data FT", { text, cwd: dirname(scriptPath) });
      return last?.kind === "finished" && last.exitCode === 0 ? scriptFiles(scriptPath, full).ft : null;
    } catch (e) {
      report(scriptPath, { kind: "error", text: errorText(e) });
      return null;
    }
  };

  /** What a "…" chose for a field that names a spectrum: of 3D data, one plane stands for its series. */
  const chosenSeries = async (path: string) =>
    paramsRef.current?.z ? seriesOf(provider, path, (id) => !!store.getState().spectra[id]) : path;

  /** X P0 in the header of `ft` (`PS` records it there), or null when it cannot be read. */
  const headerXP0 = async (ft: string): Promise<number | null> => {
    try {
      const meta = await provider.openSpectrum(ft);
      // Opened only to read the header: close it unless the view has it open.
      if (!store.getState().spectra[meta.id]) {
        await provider.closeSpectrum(meta.id).catch(() => undefined);
      }
      return meta.axes[0]?.phase?.p0 ?? null;
    } catch {
      return null;
    }
  };

  // ---- view ----

  // A script edited by hand: Show FID / Show FT follow its own -in / -out.
  const files = doc && params ? scriptFiles(doc.path, params, doc.handEdited ? doc.disk : null) : null;
  const projections = doc && params ? projectionFiles(doc.path, params) : null;
  const nusMode = !!doc && !!nusDoc && !!nusForm;
  const nusPaths = doc && nusForm ? nusFiles(doc.path, nusForm) : null;
  const nusProjections = doc && nusForm ? nusProjectionFiles(doc.path, nusForm) : null;
  const call = resample ? resampleCall(resample) : null;
  const nusDirty =
    nusMode && (nusDoc.disk === null || nusDoc.handEdited || nusFormChanged(nusForm, nusDoc.saved, call));
  const dirty =
    (!!doc &&
      !!params &&
      (doc.disk === null || doc.handEdited || formChanged(withResampleCall(params, resample), doc.saved, autoFound))) ||
    nusDirty;
  // A form its script already holds is read from the script again instead.
  useEffect(() => {
    if (dirty && docState && paramsState && owner) {
      const form: KeptForm = {
        doc: docState,
        params: paramsState,
        owner,
        notes,
        parmPath,
        autoFound,
        nusDoc: nusDocState,
        nusForm: nusFormState,
        resample: resampleState,
        methods,
      };
      // Defaults nobody wrote to a script yet are no loss by themselves.
      keepDraft(store, FORM_DRAFT, form, docState.saved !== null ? `processing settings not written to ${docState.path}` : null);
    } else {
      dropDraft(store, FORM_DRAFT);
    }
  }, [store, dirty, docState, paramsState, owner, notes, parmPath, autoFound, nusDocState, nusFormState, resampleState, methods]);
  const problems = params
    ? [...validate(params), ...extrapProblems(params), ...(nusForm ? nusProblems(nusForm) : []), ...(resample ? resampleProblems(resample) : [])]
    : [];
  const resampledPath = doc && resample ? joinPath(dirname(doc.path), resample.resampled) : null;
  /** NUS Resampling: spex's full-data FT and what Compare puts beside the reconstruction. */
  const fullFt = doc && params && resample ? scriptFiles(doc.path, fullDataParams(params)).ft : null;
  const compareBeside = compareWith === "full" ? fullFt : (files?.ft ?? null);
  const showButton = (label: string, path: string | null, what: string) => (
    <button
      type="button"
      style={{ ...styles.small, ...(meta && path && samePath(meta.path, path) ? styles.pressed : null) }}
      title={path ? `${label}: open ${what}, ${path}` : `${label}: open ${what}`}
      aria-pressed={!!meta && !!path && samePath(meta.path, path)}
      disabled={!path}
      onClick={() => path && onOpen(path)}
    >
      {label}
    </button>
  );
  const labels = meta?.axes.map((a) => a.label) ?? [];

  return (
    <div style={styles.root} data-testid="spex-proc-panel" data-busy={busy ?? ""} data-dirty={dirty} data-mode={resample ? "resample" : nusMode ? "nus" : "ft"}>
      {/* nmrDraw's title bar in this mode. */}
      {resample && (
        <strong style={styles.mode} data-testid="spex-proc-mode">
          NUS Resampling Mode
        </strong>
      )}
      {nusMode ? (
        // nmrDraw's NUS mode: Update writes both scripts; Edit/Execute FT and NUS.
        <>
          <div style={styles.buttons}>
            <button
              type="button"
              style={styles.button}
              {...unless(limits.edit, !params || busy !== null, `Update: write ${baseName(doc.path)} and ${baseName(nusDoc.path)} from this form`)}
              onClick={() => void update()}
            >
              Update{dirty ? " *" : ""}
            </button>
          </div>
          <div style={styles.grid2}>
            <button type="button" style={styles.small} title={`Edit FT: open ${doc.path} in the script editor`} onClick={() => editScript(doc.path)}>
              Edit FT
            </button>
            <button type="button" style={styles.small} title={`Edit NUS: open ${nusDoc.path} in the script editor`} onClick={() => editScript(nusDoc.path, true)}>
              Edit NUS
            </button>
            <button
              type="button"
              style={styles.small}
              {...unless(limits.jobs, busy !== null, `Execute FT: run ${doc.path} (plain FT of the zero-filled data)`)}
              onClick={() => void execute()}
            >
              Execute FT
            </button>
            <button
              type="button"
              style={styles.small}
              {...unless(limits.jobs, busy !== null, `Execute NUS: run ${nusDoc.path} (the reconstruction)`)}
              onClick={() => setConfirmNus(true)}
            >
              Execute NUS
            </button>
          </div>
          <div style={styles.wrap} data-testid="spex-proc-show">
            {showButton("Show FID", files?.fid ?? null, "the FID")}
            {showButton("Show Mask", nusPaths?.mask ?? null, "the sampling mask")}
            {showButton("Show FT", files?.ft ?? null, "the FT script's output")}
            {resample && showButton("Show Resampled", resampledPath, "the resampled FID (the NUS script's input)")}
          </div>
        </>
      ) : (
        <>
          <div style={styles.buttons}>
            <button
              type="button"
              style={styles.button}
              {...unless(limits.edit, !params || !doc || busy !== null, "Update Script: write nmrproc.com from this form")}
              onClick={() => void update()}
            >
              Update Script{dirty ? " *" : ""}
            </button>
            <button
              type="button"
              style={styles.button}
              title="Edit Script: open the script in the editor (m)"
              onClick={() => (doc ? editScript(doc.path) : onEditScript())}
            >
              Edit Script
            </button>
            <button
              type="button"
              style={styles.button}
              {...unless(limits.jobs, !doc || busy !== null, "Execute Script: run the script on disk (Proc ▸ Execute script)")}
              onClick={() => void execute()}
            >
              Execute Script
            </button>
          </div>
          <div style={styles.buttons}>
            <button
              type="button"
              style={styles.small}
              title={files ? `Show FID: open ${files.fid}` : "Show FID: open the script's input"}
              disabled={!files}
              onClick={() => files && onOpen(files.fid)}
            >
              Show FID
            </button>
            <button
              type="button"
              style={styles.small}
              title={files ? `Show FT: open ${files.ft}` : "Show FT: open the script's output"}
              disabled={!files}
              onClick={() => files && onOpen(files.ft)}
            >
              Show FT
            </button>
          </div>
        </>
      )}
      {/* As nmrDraw: a 3D/4D script's panel shows its projections and Strips. */}
      {projections && (
        <div style={styles.wrap} data-testid="spex-proc-projections">
          {projections.map((f) => (
            <button
              key={f.pair}
              type="button"
              style={{ ...styles.small, ...(meta && samePath(meta.path, f.path) ? styles.pressed : null) }}
              title={`Show ${f.pair}: open the ${f.pair} projection, ${f.path}`}
              aria-pressed={!!meta && samePath(meta.path, f.path)}
              onClick={() => onOpen(f.path)}
            >
              Show {f.pair}
            </button>
          ))}
          {!nusMode && onOpenStrips && (
            <button
              type="button"
              style={styles.small}
              title={STRIPS_TOOLTIP}
              onClick={() =>
                onOpenStrips({
                  ...(meta?.path ? { spectrumPath: meta.path } : {}),
                  stripArgs,
                })
              }
            >
              Strips
            </button>
          )}
        </div>
      )}
      {nusMode && (
        <div style={styles.wrap} data-testid="spex-proc-nus-show">
          {showButton("Show NUS", nusPaths?.output ?? null, "the reconstruction")}
          {resample && showButton("Show Full FT", fullFt, "spex's full-data FT of the uniform FID (Execute FT writes it)")}
          {resample && onCompare && (
            <span style={styles.cell}>
              <button
                type="button"
                style={styles.small}
                title={
                  compareBeside && nusPaths
                    ? `Compare: open the reconstruction ${nusPaths.output} with ${compareBeside} beside it (run Execute FT and Execute NUS first)`
                    : "Compare: the reconstruction beside the full-data FT or the FT script's output"
                }
                disabled={!compareBeside || !nusPaths}
                onClick={() => compareBeside && nusPaths && onCompare(nusPaths.output, compareBeside)}
              >
                Compare
              </button>
              <select
                style={styles.small}
                aria-label="Compare with"
                title="What Compare shows beside the reconstruction: spex's full-data FT of the uniform FID, or the FT script's output (the FT of the resampled FID)"
                value={compareWith}
                onChange={(e) => setCompareWith(e.target.value === "ft" ? "ft" : "full")}
              >
                <option value="full">with full-data FT</option>
                <option value="ft">with FT script output</option>
              </select>
            </span>
          )}
          {(nusProjections ?? []).map((f) => (
            <span key={f.pair} style={styles.cell}>
              {showButton(`Show NUS ${f.pair}`, f.path, `the reconstruction's ${f.pair} projection`)}
            </span>
          ))}
          {onOpenStrips && (
            <button
              type="button"
              style={styles.small}
              title={STRIPS_TOOLTIP}
              onClick={() =>
                onOpenStrips({
                  ...(meta?.path ? { spectrumPath: meta.path } : {}),
                  stripArgs,
                })
              }
            >
              Strips
            </button>
          )}
        </div>
      )}

      {!doc && !params && meta && !isFid(meta) && busy === null && (
        <div style={styles.buttons}>
          <button
            type="button"
            style={styles.button}
            title={`Read Script: load ${comPath ?? "nmrproc.com"} into the form`}
            disabled={!comPath}
            onClick={() => void load(meta)}
          >
            Read script
          </button>
        </div>
      )}
      {!doc && !params && meta && !isFid(meta) && !visibleMessage && (
        <p style={styles.info}>Open a FID to start from its processing defaults, or read the script beside this spectrum.</p>
      )}
      {doc && (
        <div style={styles.script} title={doc.path} data-testid="spex-proc-script">
          {doc.path}
          {doc.disk === null && " (new)"}
          <button
            type="button"
            aria-label="Reload script"
            title="Read the script from disk again"
            style={styles.reload}
            disabled={busy !== null || !meta}
            onClick={() => meta && void load(meta)}
          >
            ↻
          </button>
        </div>
      )}
      {doc?.handEdited && (
        <p role="note" style={styles.warning} data-testid="spex-proc-hand-edited">
          This script was edited by hand: the form shows {params ? "the processing defaults" : "nothing it can read"}, and Update
          Script replaces the file after showing the diff.
        </p>
      )}
      {visibleMessage && message && (
        // aria-live, not role=status: the status bar's file line is the page's one status region.
        <p
          role={message.kind === "error" ? "alert" : undefined}
          aria-live={message.kind === "error" ? undefined : "polite"}
          data-testid="spex-proc-message"
          style={message.kind === "error" ? styles.error : styles.info}
        >
          {message.text}
        </p>
      )}
      {notes.map((n) => (
        <p key={n} style={styles.info}>
          {n}
        </p>
      ))}
      {dirty && !visibleMessage && params && (
        <p style={styles.info}>{problems.length ? problems[0] : "Not written yet: press Update."}</p>
      )}

      {params && (
        <>
          {nusForm ? (
            <>
              <Field label="Output" title="Output: the reconstruction (nmr_nus.com's -out); nmrDraw names it after the method">
                <input
                  aria-label="Output"
                  style={styles.input}
                  value={nusForm.output}
                  onChange={(e) => setNusForm((f) => (f ? { ...f, output: e.target.value } : f))}
                />
              </Field>
              <Field label="FT Out" title="The FT script's output: plain FT of the zero-filled data (Show FT)">
                <input
                  aria-label="FT Output"
                  style={styles.input}
                  value={params.output}
                  onChange={(e) => edit((p) => ({ ...p, output: e.target.value }))}
                />
              </Field>
            </>
          ) : (
            <Field label="Output" title="Output: the processed file (1D, 2D) or file template (pseudo-3D, 3D, 4D)">
              <input aria-label="Output" style={styles.input} value={params.output} onChange={(e) => edit((p) => ({ ...p, output: e.target.value }))} />
            </Field>
          )}
          <div style={styles.buttons}>
            <button
              type="button"
              style={styles.button}
              title={`Settings: FID name, FT script name, read and save parameters${parmPath ? ` (Update Script also writes ${parmPath})` : ""}`}
              disabled={busy !== null}
              onClick={() => setSettingsOpen(true)}
            >
              Settings…
            </button>
          </div>
          {resample && (
            <ResampleSection
              form={resample}
              busy={busy !== null}
              chooser={provider}
              dir={doc ? dirname(doc.path) : ""}
              onSeries={chosenSeries}
              onFiles={(patch) => {
                const next = { ...resample, ...patch };
                resampleRef.current = next;
                setResample(next);
              }}
              onChosen={(patch) => void resampleNow(patch)}
              onPattern={editPattern}
              onChoice={(choice) => (choice === "text" ? editPatternNow({ choice }) : void resampleNow({ choice }))}
              onResample={() => void resampleNow()}
            />
          )}
          {params.z && (
            <Field label="Interm." title="3D/4D: the template the first pass writes and the second reads (basicFT3.com -ft2, basicFT4.com -ft3)">
              <input
                aria-label="Intermediate"
                style={styles.input}
                value={params.intermediate ?? ""}
                onChange={(e) => edit((p) => ({ ...p, intermediate: e.target.value }))}
              />
            </Field>
          )}

          {axisKeys(params).map((key, i) => (
            <AxisSection
              key={key}
              axisKey={key}
              label={labels[i]}
              axis={axisOf(params, key)!}
              edit={edit}
              editAxis={editAxis}
              editPhase={editPhase}
            />
          ))}

          {params.x.p0 === "Auto" && (
            <AutoPhaseSection
              ap={params.autophase ?? null}
              xLabel={labels[0]}
              shape={shapeOf(params)}
              onChange={(patch) => edit((p) => setAutoPhase(p, patch))}
            />
          )}

          {/* nmrDraw's NUS mode has no linear prediction section. */}
          {params.y && !nusForm && (
            <Section title="Linear Prediction" testId="spex-proc-lp">
              {axisKeys(params)
                .filter((key) => key !== "x")
                .map((key) => {
                  const a = axisOf(params, key)!;
                  const K = key.toUpperCase();
                  return (
                    <div key={key} style={styles.group}>
                      <Check
                        label={`Use ${K}-Axis Linear Prediction`}
                        title={
                          params.extrap
                            ? "LP is not used with NUS-Style Extrapolation (basicFT -nusZF)"
                            : `LP on ${K}: linear prediction before the window (basicFT -${key}LP)`
                        }
                        checked={!!a.lp}
                        disabled={!!params.extrap}
                        onChange={(on) => edit((p) => setLp(p, key, on))}
                      />
                      {a.lp && <LpFields axisKey={key} lp={a.lp} p1={a.p1} editAxis={editAxis} />}
                    </div>
                  );
                })}
            </Section>
          )}

          <Section title="Special" testId="spex-proc-special">
            {(() => {
              const shape = shapeOf(params);
              const nd = shape === "3D" || shape === "4D";
              return (
                <>
                  {nusForm && (
                    <>
                      <Field label="NUS" title="NUS Reconstruction: the method nmr_nus.com runs">
                        <select
                          aria-label="NUS Reconstruction"
                          style={styles.input}
                          value={nusForm.method}
                          onChange={(e) => setNusForm((f) => (f ? withNusChoice(f, { method: e.target.value as ProcNusMethod }) : f))}
                        >
                          {NUS_METHODS.map((m) => {
                            const why = methods[m.value];
                            const off = OPTIONAL_METHODS.includes(m.value) && why !== null;
                            return (
                              <option
                                key={m.value}
                                value={m.value}
                                disabled={off}
                                title={off ? (why ?? `${m.label}: not installed`) : (why ?? `${m.label} (${m.program})`)}
                              >
                                {m.label}
                                {off ? " (not installed)" : ""}
                              </option>
                            );
                          })}
                        </select>
                      </Field>
                      <Check
                        label="Extrapolate"
                        title="Extrapolate: NUS zero-fill extrapolation of the indirect axes (-nusZF); off writes -nonusZF and the output _nonuszf"
                        checked={nusForm.extrapolate}
                        onChange={(on) => setNusForm((f) => (f ? withNusChoice(f, { extrapolate: on }) : f))}
                      />
                    </>
                  )}
                  <Check
                    label="Exchange Y and Z Axis"
                    title={nd ? "Write the result with Y and Z exchanged (basicFT -yz)" : "Exchange Y and Z applies to 3D and 4D data"}
                    checked={params.exchangeYz}
                    disabled={!nd || !!params.extrap}
                    onChange={(on) => edit((p) => ({ ...p, exchangeYz: on, exchangeYa: on ? false : p.exchangeYa }))}
                  />
                  {shape === "4D" && (
                    <Check
                      label="Exchange Y and A Axis"
                      title="Write the result with Y and A exchanged (basicFT4.com -ya)"
                      checked={params.exchangeYa}
                      onChange={(on) => edit((p) => ({ ...p, exchangeYa: on, exchangeYz: on ? false : p.exchangeYz }))}
                    />
                  )}
                  {canTakeXyPlane(params) && (
                    <Check
                      label="One Plane Only"
                      title="Process one plane of the plane-series FID as 2D (basicFT2.com -xy, -xz or -xa); X and the plane's other axis keep their settings, switching back starts from the defaults"
                      checked={!!params.xyPlane}
                      disabled={busy !== null}
                      onChange={(on) => (on ? edit((p) => toXyPlane(p)) : void setPseudo3d(false))}
                    />
                  )}
                  {params.xyPlane && (
                    <XyPlaneFields
                      plane={params.xyPlane}
                      fourD={formatCount(params.input) === 2}
                      disabled={busy !== null}
                      onAxes={(axes) => void setPlaneAxes(axes)}
                      onChange={(patch) => edit((p) => (p.xyPlane ? { ...p, xyPlane: { ...p.xyPlane, ...patch } } : p))}
                    />
                  )}
                  {(shape === "3D" || shape === "pseudo-3D") && (
                    <Check
                      label="Pseudo-3D"
                      title="Process the 3D FID as a series of 2D planes (basicFT2.com -pseudo3D); switching starts from the defaults"
                      checked={params.pseudo3d}
                      disabled={busy !== null}
                      onChange={(on) => void setPseudo3d(on)}
                    />
                  )}
                  {(!nusForm || resample) && canExtrapolate(params) && (
                    <Check
                      label="NUS Resampling"
                      title="NUS Resampling Mode (nmrDraw -resample): subsample this uniform data with a schedule, reconstruct it as NUS data, and compare with the full data"
                      checked={!!resample}
                      disabled={busy !== null}
                      onChange={toggleResample}
                    />
                  )}
                  {!nusForm && (
                    <ExtrapFields
                      params={params}
                      methods={methods}
                      onMethod={(m) => edit((p) => setExtrap(p, m))}
                      onZf={(key, text) => edit((p) => setNusZf(p, key, text))}
                    />
                  )}
                  <Field label="Other" title={AUX_TOOLTIP}>
                    <input aria-label="Other Options" style={styles.input} disabled placeholder="Other Options" />
                  </Field>
                </>
              );
            })()}
          </Section>
        </>
      )}

      {settingsOpen && doc && params && (
        <SettingsDialog
          chooser={provider}
          doc={doc}
          params={params}
          nus={nusForm && nusDoc ? { form: nusForm, script: baseName(nusDoc.path) } : null}
          stripArgs={stripArgs}
          parmPath={parmPath ?? defaultParmPath(doc.path)}
          busy={busy !== null}
          onFid={(input) => edit((p) => ({ ...p, input }))}
          onSeries={chosenSeries}
          onNusFiles={(mask, sample) => void setNusFiles(mask, sample)}
          onNusScript={renameNusScript}
          onStripArgs={setStripArgs}
          onRename={renameScript}
          onRead={(path) => void readParms(path)}
          onSave={(path) => void saveParms(path)}
          onDone={() => setSettingsOpen(false)}
        />
      )}
      {pending && doc && (
        <DiffDialog
          diffs={[
            ...(pending.diff ? [{ path: doc.path, handEdited: doc.handEdited, diff: pending.diff }] : []),
            ...(pending.nus?.diff && nusDoc ? [{ path: nusDoc.path, handEdited: nusDoc.handEdited, diff: pending.nus.diff }] : []),
          ]}
          busy={busy !== null}
          onConfirm={() => void confirmWrite()}
          onCancel={() => setPending(null)}
        />
      )}
      {confirmNus && nusDoc && (
        <div role="dialog" aria-modal="true" aria-label="Execute NUS Script" style={styles.dialog} data-testid="spex-proc-confirm-nus">
          <strong>Execute NUS Script {baseName(nusDoc.path)}</strong>
          <p style={styles.info}>The reconstruction runs as a job; its progress shows here and in the Job log.</p>
          <div style={styles.buttons}>
            <button type="button" onClick={() => void executeNus()}>
              Continue
            </button>
            <button type="button" onClick={() => setConfirmNus(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---- NUS Resampling (P1-30) ----

const PATTERN_CHOICES: { value: PatternChoice; label: string; title: string }[] = [
  { value: "all", label: "Every increment", title: "Every increment: nmrDraw's default nuslist_us (the full data, resampled)" },
  { value: "every", label: "Every n-th", title: "Every n-th increment, from the first one given (0 is the first)" },
  { value: "random", label: "Random", title: "Increments chosen at random (the first always kept), the same for the same seed" },
  { value: "text", label: "Edit schedule", title: "The schedule's text, one sampled increment per line; Resample writes it" },
];

interface ResampleSectionProps {
  form: ResampleForm;
  busy: boolean;
  /** The "…" choosers' provider calls, and the directory names are relative to (the script's). */
  chooser: FileChooserProvider;
  dir: string;
  onFiles(patch: Partial<Pick<ResampleForm, "schedule" | "fid" | "resampled" | "mask">>): void;
  /** The `%03d` series a chosen file is one plane of, else the file. */
  onSeries(path: string): Promise<string>;
  /** A file chosen with "…": applied now (resampled), as typing it and pressing Enter. */
  onChosen(patch: Partial<Pick<ResampleForm, "schedule" | "fid" | "resampled" | "mask">>): void;
  onPattern(patch: Partial<ResampleForm>): void;
  onChoice(choice: PatternChoice): void;
  onResample(): void;
}

/** nmrDraw's NUS Resampling section (its four files) and spex's schedule editor. */
function ResampleSection({ form: f, busy, chooser, dir, onSeries, onFiles, onChosen, onPattern, onChoice, onResample }: ResampleSectionProps) {
  const limits = useLimits();
  const num = (text: string) => (/^\d+$/.test(text.trim()) ? Number(text.trim()) : Number.NaN);
  const file = (key: "schedule" | "fid" | "resampled" | "mask", label: string, short: string, title: string) => (
    <Field label={short} title={title}>
      <input
        aria-label={label}
        style={styles.input}
        value={f[key]}
        onChange={(e) => onFiles({ [key]: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === "Enter") onResample();
        }}
      />
      <FileChooserButton
        provider={chooser}
        label={`Choose ${label}`}
        dir={dir}
        current={f[key]}
        disabled={busy}
        onChoose={(path) => {
          if (key === "schedule") {
            onChosen({ schedule: relativePath(dir, path) });
          } else {
            void onSeries(path).then((series) => onChosen({ [key]: relativePath(dir, series) }));
          }
        }}
      />
    </Field>
  );
  const number = (key: "step" | "offset" | "count" | "seed", label: string, title: string) => (
    <label style={styles.mini} title={title}>
      <span style={styles.miniLabel}>{label}</span>
      <input
        aria-label={label}
        style={styles.input}
        inputMode="numeric"
        value={Number.isNaN(f[key]) ? "" : String(f[key])}
        onChange={(e) => onPattern({ [key]: num(e.target.value) })}
      />
    </label>
  );
  return (
    <Section title="NUS Resampling" testId="spex-proc-resample" open>
      {file("schedule", "NUS Schedule", "Schedule", "NUS Schedule: the sampled increments (nuslist_us); an existing file is read, a missing one gets the pattern")}
      {file("fid", "FID Name", "FID", "FID Name: the uniform data to resample (also the FT script's input)")}
      {file("resampled", "Resampled FID", "Resampled", "Resampled FID: the data with unsampled increments zeroed (nus.fid), the NUS script's input")}
      {file("mask", "Resample Mask", "Mask", "NUS Mask: 1 where an increment was sampled (mask.fid)")}
      <Field label="Pattern" title="How the schedule is made; a change resamples">
        <select aria-label="Schedule pattern" style={styles.input} value={f.choice} disabled={busy} onChange={(e) => onChoice(e.target.value as PatternChoice)}>
          {PATTERN_CHOICES.map((c) => (
            <option key={c.value} value={c.value} title={c.title}>
              {c.label}
            </option>
          ))}
        </select>
      </Field>
      {f.choice === "every" && (
        <div style={styles.triple}>
          {number("step", "Every n", "Keep every n-th increment")}
          {number("offset", "First", "The first increment kept (0 is the first)")}
        </div>
      )}
      {f.choice === "random" && (
        <div style={styles.triple}>
          {number("count", "Count", `How many increments to keep, of ${f.increments}`)}
          {number("seed", "Seed", "The same seed gives the same schedule")}
        </div>
      )}
      {f.choice === "text" && (
        <textarea
          aria-label="Schedule text"
          style={styles.schedule}
          rows={6}
          spellCheck={false}
          value={f.text}
          onChange={(e) => onPattern({ text: e.target.value })}
        />
      )}
      <div style={styles.buttons}>
        <span style={styles.info} data-testid="spex-proc-resample-count">
          {f.increments > 0 ? `${f.sampled} of ${f.increments} sampled` : "Not resampled yet"}
        </span>
        <button type="button" style={styles.small} {...unless(limits.edit, busy, "Resample: write the schedule, the resampled FID and the mask now")} onClick={onResample}>
          Resample
        </button>
      </div>
    </Section>
  );
}

// ---- NUS-style extrapolation (normal panel) ----

/** Special ▸ NUS-Style Extrapolation (nmrDraw's menu) and spex's `-yNUSZF/-zNUSZF` fields. */
function ExtrapFields({
  params,
  methods,
  onMethod,
  onZf,
}: {
  params: ProcParams;
  methods: MethodStates;
  onMethod(m: ProcNusMethod | null): void;
  onZf(key: "yZf" | "zZf", text: string): void;
}) {
  const applies = canExtrapolate(params);
  const e = params.extrap;
  const threeD = shapeOf(params) === "3D";
  return (
    <>
      <Field
        label="NUS Ext."
        title={
          applies
            ? "NUS-Style Extrapolation: reconstruct the indirect axes as NUS data zero-filled once more (basicFT -nusZF); the output is renamed after the method"
            : "NUS-Style Extrapolation applies to 2D and 3D processing"
        }
      >
        <select
          aria-label="NUS-Style Extrapolation"
          style={styles.input}
          value={e?.method ?? ""}
          disabled={!applies}
          onChange={(ev) => onMethod(ev.target.value === "" ? null : (ev.target.value as ProcNusMethod))}
        >
          <option value="">None</option>
          {NUS_METHODS.map((m) => {
            const why = methods[m.value];
            const installed = !OPTIONAL_METHODS.includes(m.value) || why === null;
            const written = EXTRAP_WRITTEN.includes(m.value);
            const title = !installed
              ? (why ?? `${m.label}: not installed`)
              : !written
                ? `${m.label}: spex writes IST, RIST and SMILE extrapolation only`
                : (why ?? `basicFT -nusZF ${m.value === "rist" ? "-ist -retain" : `-${m.value}`}`);
            return (
              <option key={m.value} value={m.value} disabled={!installed || !written} title={title}>
                {EXTRAP_LABELS[m.value]}
                {!installed ? " (not installed)" : ""}
              </option>
            );
          })}
        </select>
      </Field>
      {e && (
        <div style={styles.triple}>
          <label style={styles.mini} title="-yNUSZF zf=N: how many times SMILE/IST extends Y (empty is basicFT's zf=1)">
            <span style={styles.miniLabel}>Y NUS ZF</span>
            <input
              aria-label="Y NUS zero fill"
              style={styles.input}
              placeholder="1"
              value={intText(e.yZf)}
              onChange={(ev) => onZf("yZf", ev.target.value)}
            />
          </label>
          {threeD && (
            <label style={styles.mini} title="-zNUSZF zf=N: how many times SMILE/IST extends Z (empty is basicFT's zf=1)">
              <span style={styles.miniLabel}>Z NUS ZF</span>
              <input
                aria-label="Z NUS zero fill"
                style={styles.input}
                placeholder="1"
                value={intText(e.zZf)}
                onChange={(ev) => onZf("zZf", ev.target.value)}
              />
            </label>
          )}
        </div>
      )}
    </>
  );
}

// ---- auto-phase section ----

interface AutoPhaseSectionProps {
  ap: ProcAutoPhase | null;
  xLabel: string | undefined;
  shape: ReturnType<typeof shapeOf>;
  onChange(patch: Partial<ProcAutoPhase>): void;
}

/** `basicAutoPhase.com`'s options for an X P0 of Auto; empty fields keep its defaults (shown as placeholders). */
function AutoPhaseSection({ ap, xLabel, shape, onChange }: AutoPhaseSectionProps) {
  const region = autoPhaseRegion(xLabel);
  const oneD = shape === "1D";
  const nd = shape === "3D" || shape === "4D";
  const text = (field: AutoPhaseTextField, label: string, title: string, placeholder = "") => (
    <label style={styles.mini} title={title}>
      <span style={styles.miniLabel}>{label}</span>
      <input
        aria-label={`Auto-phase ${label}`}
        style={styles.input}
        placeholder={placeholder}
        value={ap?.[field] ?? ""}
        onChange={(e) => onChange({ [field]: e.target.value })}
      />
    </label>
  );
  return (
    <Section title="Auto-phase (X P0)" testId="spex-proc-autophase" open>
      <p style={styles.info}>
        basicAutoPhase.com searches X P0 when the script runs; the phasing row&apos;s Auto uses these settings too. Empty fields
        keep its defaults.
      </p>
      <div style={styles.triple}>
        <label style={styles.mini} title="-apMode: the metric phaseNMR optimises">
          <span style={styles.miniLabel}>Mode</span>
          <select
            aria-label="Auto-phase mode"
            style={styles.input}
            value={ap?.mode ?? "sumNeg"}
            onChange={(e) => onChange({ mode: e.target.value as ProcAutoPhaseMode })}
          >
            {AUTOPHASE_MODES.map((m) => (
              <option key={m.value} value={m.value} title={m.title}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        <label style={styles.mini} title="-apOrd: temporary baseline order at every trial phase; -1 for none">
          <span style={styles.miniLabel}>Base ord</span>
          <input
            aria-label="Auto-phase baseline order"
            type="number"
            min={-1}
            step={1}
            style={styles.input}
            value={ap?.ord ?? AUTOPHASE_DEFAULTS.ord}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (e.target.value.trim() !== "" && Number.isInteger(n)) onChange({ ord: n });
            }}
          />
        </label>
        {text("window", "Window", "-apWindow: automatic baseline window (points, or %, ppm, Hz)", AUTOPHASE_DEFAULTS.window)}
      </div>
      <div style={styles.triple}>
        {text("x1", "X start", `-apx1: analysis region start (default ${region.x1} for this X label)`, region.x1)}
        {text("xn", "X end", `-apxn: analysis region end (default ${region.xn})`, region.xn)}
      </div>
      {!oneD && (
        <div style={styles.triple}>
          {text("y1", "Y start", `-apy1: rows analysed, start (default ${region.y1})`, region.y1)}
          {text("yn", "Y end", `-apyn: rows analysed, end (default ${region.yn})`, region.yn)}
        </div>
      )}
      <div style={styles.triple}>
        {text("p0First", "P0 first", "-apxP0First: first trial P0 (degrees)", AUTOPHASE_DEFAULTS.p0First)}
        {text("p0Last", "P0 last", "-apxP0Last: last trial P0 (degrees)", AUTOPHASE_DEFAULTS.p0Last)}
        {text("p0Step", "Step", "-apxP0Step: P0 step (degrees)", AUTOPHASE_DEFAULTS.p0Step)}
      </div>
      <div style={styles.triple}>
        {text("bx1", "Base x1", "-apbx1: signal-free region whose mean is subtracted instead of the polynomial (both or none)")}
        {text("bxn", "Base xn", "-apbxn: end of the signal-free region")}
        {text("bdx", "BDX", "-apBDX: edge width for the balance mode", AUTOPHASE_DEFAULTS.bdx)}
      </div>
      <div style={styles.triple}>
        {text("sx1", "Solv x1", "-apsx1: solvent band zeroed before the search (both or none)")}
        {text("sxn", "Solv xn", "-apsxn: end of the solvent band")}
      </div>
      <div style={styles.triple}>
        {text("xElb", "X ELB", "-apxELB: extra interim exponential broadening on X (Hz); the script only, not the row's Auto", "0")}
        {text("xGlb", "X GLB", "-apxGLB: extra interim Gaussian broadening on X (Hz); the script only", "0")}
        {!oneD && text("yElb", "Y ELB", "-apyELB: extra interim exponential broadening on Y (Hz); the script only", "0")}
        {!oneD && text("yGlb", "Y GLB", "-apyGLB: extra interim Gaussian broadening on Y (Hz); the script only", "0")}
      </div>
      {nd && (
        <div style={styles.triple}>
          <label style={styles.mini} title={ap?.xz ? "-apyPlane: the Y plane of the XZ plane analysed" : "-apzPlane: the Z plane analysed (default 1)"}>
            <span style={styles.miniLabel}>Plane</span>
            <input
              aria-label="Auto-phase plane"
              style={styles.input}
              placeholder="1"
              value={intText(ap?.plane)}
              onChange={(e) => onChange({ plane: optionalInt(e.target.value) })}
            />
          </label>
          {shape === "4D" && (
            <label style={styles.mini} title="-apaPlane: the A coordinate of the plane (default 1)">
              <span style={styles.miniLabel}>A plane</span>
              <input
                aria-label="Auto-phase A plane"
                style={styles.input}
                placeholder="1"
                value={intText(ap?.aPlane)}
                onChange={(e) => onChange({ aPlane: optionalInt(e.target.value) })}
              />
            </label>
          )}
          {shape === "3D" && (
            <Check
              label="Auto-phase XZ"
              text="XZ plane"
              title="-apxz: phase on the XZ plane, with Z's phase and FT flags"
              checked={!!ap?.xz}
              onChange={(on) => onChange({ xz: on })}
            />
          )}
        </div>
      )}
    </Section>
  );
}

// ---- One plane (basicFT2.com -xy/-xz/-xa) ----

const PLANE_COORD_TITLES: Record<"y" | "z" | "a", [string, string]> = {
  y: ["Y Plane", "FID record of the plane on Y, from 1 (1 and 2: the real and imaginary parts of the first Y increment); basicFT2.com -yPlane"],
  z: ["Z Plane", "FID plane to process, from 1 (1 and 2: the real and imaginary parts of the first Z increment); basicFT2.com -zPlane"],
  a: ["A Plane", "A coordinate of the plane, from 1; basicFT2.com -aPlane"],
};

function XyPlaneFields({
  plane,
  fourD,
  disabled,
  onAxes,
  onChange,
}: {
  plane: ProcXyPlane;
  fourD: boolean;
  disabled: boolean;
  onAxes: (axes: ProcPlaneAxes) => void;
  onChange: (patch: Partial<ProcXyPlane>) => void;
}) {
  const axes = planeAxes(plane);
  return (
    <>
      <Field label="Plane" title="Which plane to process: basicFT2.com -xy, -xz or -xa (XA for 4D only); changing it starts that plane from the defaults, X keeping its settings">
        <select aria-label="Plane axes" style={styles.input} value={axes} disabled={disabled} onChange={(e) => onAxes(e.target.value as ProcPlaneAxes)}>
          {PLANE_CHOICES.filter((c) => fourD || !c.fourD).map((c) => (
            <option key={c.value} value={c.value} title={c.title}>
              {c.label}
            </option>
          ))}
        </select>
      </Field>
      {planeCoords(axes, fourD).map((key) => {
        const [label, title] = PLANE_COORD_TITLES[key];
        return (
          <Field key={key} label={label} title={title}>
            <input
              aria-label={`Plane ${label}`}
              style={styles.input}
              value={intText(plane[key] ?? 1)}
              onChange={(e) => onChange({ [key]: optionalInt(e.target.value) ?? 0 })}
            />
          </Field>
        );
      })}
    </>
  );
}

// ---- per-axis section ----

interface AxisSectionProps {
  axisKey: AxisKey;
  label: string | undefined;
  axis: ProcAxis;
  edit(f: (p: ProcParams) => ProcParams): void;
  editAxis(key: AxisKey, f: (a: ProcAxis) => ProcAxis): void;
  editPhase(key: AxisKey, field: "p0" | "p1", value: string): void;
}

function AxisSection({ axisKey: key, label, axis: a, edit, editAxis, editPhase }: AxisSectionProps) {
  const K = key.toUpperCase();
  const direct = key === "x";
  const q = WINDOW_PARAMS[a.apod.window];
  const qFields = (["q1", "q2", "q3"] as const).flatMap((field, i) => {
    const name = q[i];
    return name ? [{ field, name }] : [];
  });
  return (
    <Section title={`${K} axis${label ? `: ${label}` : ""}`} testId={`spex-proc-axis-${key}`} open>
      {direct && (
        <Field label="Solvent" title="Solvent Filter: time-domain solvent filter before the window (basicFT -xSOL)">
          <select
            aria-label={`${K} solvent filter`}
            style={styles.input}
            value={a.sol}
            onChange={(e) => editAxis(key, (x) => ({ ...x, sol: e.target.value as ProcSolvent }))}
          >
            {SOLVENTS.map((o) => (
              <option key={o.value} value={o.value} title={o.title}>
                {o.label}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field label="Window" title={`${K} window function (basicFT -${key}APOD)`}>
        <select
          aria-label={`${K} window`}
          style={styles.input}
          value={a.apod.window}
          onChange={(e) => edit((p) => setWindow(p, key, e.target.value as ProcWindow))}
        >
          {WINDOWS.map((w) => (
            <option key={w} value={w}>
              {w}
            </option>
          ))}
        </select>
      </Field>
      <div style={styles.triple}>
        {qFields.map(({ field, name }) => (
          <label key={field} style={styles.mini} title={`${a.apod.window} -${a.apod.window === "SP" ? name : field} (${name})`}>
            <span style={styles.miniLabel}>{name}</span>
            <input
              aria-label={`${K} ${name}`}
              style={styles.input}
              value={a.apod[field]}
              onChange={(e) => edit((p) => updateApod(p, key, { [field]: e.target.value }))}
            />
          </label>
        ))}
        <label style={styles.mini} title="-c: first-point scale; empty is basicFT's Auto (0.5, or 1.0 when |P1| ≥ 10)">
          <span style={styles.miniLabel}>c</span>
          <input
            aria-label={`${K} first point`}
            style={styles.input}
            placeholder="Auto"
            value={a.apod.c ?? ""}
            onChange={(e) => edit((p) => setFirstPoint(p, key, e.target.value))}
          />
        </label>
      </div>
      <div style={styles.triple}>
        {(
          [
            ["elb", "Exp Hz", "-elb: exponential line broadening in Hz"],
            ["glb", "Gauss Hz", "-glb: inverse Gaussian broadening in Hz"],
            ["goff", "Gauss Off", "-goff: Gaussian offset, 0 to 1"],
          ] as const
        ).map(([field, name, title]) => (
          <label key={field} style={styles.mini} title={title}>
            <span style={styles.miniLabel}>{name}</span>
            <input
              aria-label={`${K} ${name}`}
              style={styles.input}
              value={a.apod[field]}
              onChange={(e) => edit((p) => updateApod(p, key, { [field]: e.target.value }))}
            />
          </label>
        ))}
      </div>
      <Field label="Zero fill" title={`${K} ZF: -zf doubles N times, -size sets the size, -pad adds points`}>
        <div style={styles.inline}>
          <select
            aria-label={`${K} zero fill mode`}
            style={{ ...styles.input, flex: "0 0 4.2em" }}
            value={a.zf.mode}
            onChange={(e) => editAxis(key, (x) => ({ ...x, zf: { ...x.zf, mode: e.target.value as ProcAxis["zf"]["mode"] } }))}
          >
            <option value="zf">-zf</option>
            <option value="size">-size</option>
            <option value="pad">-pad</option>
          </select>
          <input
            aria-label={`${K} zero fill`}
            style={styles.input}
            type="number"
            min={0}
            step={1}
            value={a.zf.count}
            onChange={(e) => {
              const n = optionalInt(e.target.value);
              if (n !== null) editAxis(key, (x) => ({ ...x, zf: { ...x.zf, count: n } }));
            }}
          />
          <Check
            label={`${K} zero fill auto`}
            text="Pow 2"
            title="Round to Power of 2 (-auto)"
            checked={a.zf.auto}
            onChange={(on) => editAxis(key, (x) => ({ ...x, zf: { ...x.zf, auto: on } }))}
          />
        </div>
      </Field>
      <Field label="FT" title={`${K} FT flags`}>
        <div style={styles.inline}>
          {(["neg", "alt", "auto"] as const).map((flag) => (
            <Check
              key={flag}
              label={`${K} FT -${flag}`}
              text={flag === "neg" ? "Reverse" : flag === "alt" ? "Rotate" : "-auto"}
              title={
                flag === "neg"
                  ? "Reverse (-neg): negate imaginaries (reverse the spectrum)"
                  : flag === "alt"
                    ? "Rotate Halves (-alt): sign-alternate the data (centre the spectrum)"
                    : "-auto: choose the FT mode from the header"
              }
              checked={a.ft[flag]}
              onChange={(on) => editAxis(key, (x) => ({ ...x, ft: { ...x.ft, [flag]: on } }))}
            />
          ))}
        </div>
      </Field>
      <Field label="Phase" title={`${K} PS: P0 and P1 in degrees; follows the phasing row for the phased axis`}>
        <div style={styles.inline}>
          <input aria-label={`${K} P0`} title="P0 (degrees)" style={styles.input} value={a.p0} onChange={(e) => editPhase(key, "p0", e.target.value)} />
          <input aria-label={`${K} P1`} title="P1 (degrees)" style={styles.input} value={a.p1} onChange={(e) => editPhase(key, "p1", e.target.value)} />
          <Preset
            label={`${K} phase presets`}
            title={direct ? "P0/P1 presets (Auto: auto-phase P0 when the script runs)" : "P0/P1 presets"}
            options={phasePresets(key).map(([p0, p1]) => ({ value: `${p0} ${p1}`, label: `${p0} ${p1}` }))}
            onPick={(v) => {
              const [p0, p1] = v.split(" ") as [string, string];
              editPhase(key, "p1", p1);
              editPhase(key, "p0", p0);
            }}
          />
        </div>
      </Field>
      {direct && (
        <>
          <div style={styles.inline}>
            <Check
              label={`${K} extract`}
              text="Region (EXT)"
              title="EXT: keep part of the spectrum (basicFT -xEXTX1/-xEXTXN)"
              checked={!!a.ext}
              onChange={(on) => edit((p) => setExtract(p, on))}
            />
            <Preset
              label={`${K} region presets`}
              title="Region presets"
              options={REGION_PRESETS.map(([x1, xn]) => ({ value: `${x1} ${xn}`, label: `${x1} – ${xn}` }))}
              onPick={(v) => {
                const [x1, xn] = v.split(" ") as [string, string];
                edit((p) => setRegion(p, x1, xn));
              }}
            />
          </div>
          {a.ext && (
            <div style={styles.inline}>
              <input
                aria-label={`${K} extract x1`}
                title="-x1: first point, with an optional %, ppm, Hz or pts unit"
                style={styles.input}
                value={a.ext.x1}
                onChange={(e) => editAxis(key, (x) => ({ ...x, ext: x.ext ? { ...x.ext, x1: e.target.value } : null }))}
              />
              <input
                aria-label={`${K} extract xn`}
                title="-xn: last point, with an optional %, ppm, Hz or pts unit"
                style={styles.input}
                value={a.ext.xn}
                onChange={(e) => editAxis(key, (x) => ({ ...x, ext: x.ext ? { ...x.ext, xn: e.target.value } : null }))}
              />
              <Check
                label={`${K} extract -sw`}
                text="-sw"
                title="-sw: adjust the spectral width and origin"
                checked={a.ext.sw}
                onChange={(on) => editAxis(key, (x) => ({ ...x, ext: x.ext ? { ...x.ext, sw: on } : null }))}
              />
            </div>
          )}
        </>
      )}
      <Field
        label="Baseline"
        title={`Baseline Correction: POLY -auto after the transform${direct ? " (runs last, after the indirect axes)" : ""} (basicFT -${key}BASEARG)`}
      >
        <select
          aria-label={`${K} baseline`}
          style={styles.input}
          value={baselineChoice(a)}
          onChange={(e) => edit((p) => setBaselineChoice(p, key, e.target.value as BaselineChoice))}
        >
          {BASELINES.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </Field>
    </Section>
  );
}

function LpFields({
  axisKey: key,
  lp,
  p1,
  editAxis,
}: {
  axisKey: AxisKey;
  lp: NonNullable<ProcAxis["lp"]>;
  /** The axis' P1: nmrDraw picks the mirror mode from it. */
  p1: string;
  editAxis(key: AxisKey, f: (a: ProcAxis) => ProcAxis): void;
}) {
  const K = key.toUpperCase();
  const set = (patch: Partial<typeof lp>) => editAxis(key, (a) => ({ ...a, lp: a.lp ? { ...a.lp, ...patch } : null }));
  const mode = lp.mode ?? "";
  const mirror = mode === "ps90-180" || mode === "ps0-0";
  return (
    <div style={styles.inline}>
      <input
        aria-label={`${K} LP order`}
        title="LP order (-ord); empty is NMRPipe's default"
        placeholder="ord"
        style={styles.input}
        value={intText(lp.ord)}
        onChange={(e) => set({ ord: optionalInt(e.target.value) })}
      />
      <select
        aria-label={`${K} LP mode`}
        title={mirror && mode !== mirrorMode(p1) ? `nmrDraw would pick ${mirrorMode(p1)} for P1 ${p1}` : "LP mode"}
        style={styles.input}
        value={mode}
        onChange={(e) => set({ mode: e.target.value === "" ? null : (e.target.value as ProcLpMode) })}
      >
        {LP_MODES.map((o) => (
          <option key={o.value} value={o.value} title={o.title}>
            {o.label}
          </option>
        ))}
      </select>
      <input
        aria-label={`${K} LP points`}
        title="-pred: points to predict; empty is NMRPipe's default"
        placeholder="pred"
        style={styles.input}
        value={intText(lp.pred)}
        onChange={(e) => set({ pred: optionalInt(e.target.value) })}
      />
    </div>
  );
}

/** A ▷ preset menu: picking an entry applies it; the menu itself keeps no value. */
function Preset({
  label,
  title,
  options,
  onPick,
}: {
  label: string;
  title: string;
  options: { value: string; label: string }[];
  onPick(value: string): void;
}) {
  return (
    <select
      aria-label={label}
      title={title}
      style={styles.preset}
      value=""
      onChange={(e) => {
        if (e.target.value) onPick(e.target.value);
      }}
    >
      <option value="">▷</option>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

/** nmrDraw's Settings window (Settings… on the panel). */
function SettingsDialog({
  chooser,
  doc,
  params,
  nus,
  stripArgs,
  parmPath,
  busy,
  onFid,
  onSeries,
  onNusFiles,
  onNusScript,
  onStripArgs,
  onRename,
  onRead,
  onSave,
  onDone,
}: {
  /** The "…" choosers' provider calls (native dialog or the server's file list). */
  chooser: FileChooserProvider;
  doc: ScriptDoc;
  params: ProcParams;
  /** NUS mode's form and NUS Script name; null in the normal panel. */
  nus: { form: NusForm; script: string } | null;
  stripArgs: string;
  parmPath: string;
  busy: boolean;
  onFid(input: string): void;
  /** The `%03d` series a chosen file is one plane of, else the file. */
  onSeries(path: string): Promise<string>;
  /** NUS Mask / NUS Schedule, applied on Done (naming one enters NUS mode). */
  onNusFiles(mask: string, sample: string): void;
  onNusScript(name: string): Promise<boolean>;
  onStripArgs(args: string): void;
  onRename(name: string): Promise<boolean>;
  onRead(path: string): void;
  onSave(path: string): void;
  onDone(): void;
}) {
  const limits = useLimits();
  const [name, setName] = useState(baseName(doc.path));
  const [parm, setParm] = useState(parmPath);
  const [mask, setMask] = useState(nus?.form.mask ?? "");
  const [sample, setSample] = useState(nus?.form.sample ?? "");
  const [nusName, setNusName] = useState(nus?.script ?? NUS_SCRIPT);
  const applyNus = async () => {
    if (mask.trim() !== (nus?.form.mask ?? "") || sample.trim() !== (nus?.form.sample ?? "")) {
      onNusFiles(mask, sample);
    }
    return nus && nusName.trim() !== nus.script ? onNusScript(nusName) : true;
  };
  // Read Parameters may enter NUS mode or rename its script: show the new
  // names, or Done would put the old ones back.
  const nusShown = nus ? [nus.form.mask, nus.form.sample, nus.script].join("\n") : "";
  const [lastNus, setLastNus] = useState(nusShown);
  if (lastNus !== nusShown) {
    setLastNus(nusShown);
    setMask(nus?.form.mask ?? "");
    setSample(nus?.form.sample ?? "");
    setNusName(nus?.script ?? NUS_SCRIPT);
  }
  // The script may be renamed by Read Parameters: follow it (adjusted while rendering).
  const [shownPath, setShownPath] = useState(doc.path);
  if (shownPath !== doc.path) {
    setShownPath(doc.path);
    setName(baseName(doc.path));
  }
  const problem = scriptNameProblem(name);
  const applyName = async () => (name.trim() === baseName(doc.path) ? true : onRename(name));
  const dir = dirname(doc.path);
  /** "…" beside a field: the chosen file, relative to the script's directory, applied as typing it. */
  const choose = (field: string, current: string, apply: (value: string) => void, disabled = false, spectrum = false) => (
    <FileChooserButton
      provider={chooser}
      label={`Choose ${field}`}
      dir={dir}
      current={current}
      disabled={disabled}
      onChoose={(path) => {
        if (spectrum) {
          void onSeries(path).then((series) => apply(relativePath(dir, series)));
        } else {
          apply(relativePath(dir, path));
        }
      }}
    />
  );
  return (
    <div role="dialog" aria-modal="true" aria-label="Processing settings" style={styles.dialog} data-testid="spex-proc-settings">
      <strong>Settings</strong>
      <Field label="FID Name" title="The FID the script reads, relative to the script's directory">
        <input aria-label="FID Name" style={styles.input} value={params.input} onChange={(e) => onFid(e.target.value)} />
        {choose("FID Name", params.input, onFid, false, true)}
      </Field>
      <Field label="NUS Mask" title="NUS Mask: the sampling mask beside the expanded FID (mask/test%03d.fid, mask.fid); naming one switches to NUS mode">
        <input aria-label="NUS Mask" style={styles.input} placeholder="None" value={mask} onChange={(e) => setMask(e.target.value)} />
        {choose("NUS Mask", mask, setMask, false, true)}
      </Field>
      <Field label="NUS Sched." title="NUS Schedule: the sampled increments (nuslist); naming one switches to NUS mode">
        <input aria-label="NUS Schedule" style={styles.input} placeholder="None" value={sample} onChange={(e) => setSample(e.target.value)} />
        {choose("NUS Schedule", sample, setSample)}
      </Field>
      <Field label="Strips" title="Strip Options: arguments passed to the 3D/4D Strip-Plot Browser (P2-03)">
        <input aria-label="Strip Options" style={styles.input} value={stripArgs} onChange={(e) => onStripArgs(e.target.value)} />
      </Field>
      <Field label="FT Script" title="The script Update Script writes, in the same directory (nmrDraw's default is nmr_ft.com; spex's is nmrproc.com)">
        <input
          aria-label="FT Script"
          aria-invalid={!!problem}
          style={styles.input}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => void applyName()}
          onKeyDown={(e) => {
            if (e.key === "Enter") void applyName();
          }}
        />
        {choose("FT Script", name, (chosen) => {
          // As typing the name and pressing Enter.
          setName(chosen);
          if (!scriptNameProblem(chosen) && chosen.trim() !== baseName(doc.path)) {
            void onRename(chosen);
          }
        })}
      </Field>
      {problem && <p style={styles.error}>{problem}</p>}
      <Field label="NUS Script" title={nus ? "NUS Script: the reconstruction script Update writes, in the same directory" : "NUS Script: written in NUS mode (name a mask or schedule first)"}>
        <input aria-label="NUS Script" style={styles.input} disabled={!nus} value={nusName} onChange={(e) => setNusName(e.target.value)} />
        {choose("NUS Script", nusName, setNusName, !nus)}
      </Field>
      <Field label="Parameters" title="nmrDraw's parameter file (procParm.txt), relative to the workspace">
        <input aria-label="Parameter file" style={styles.input} value={parm} onChange={(e) => setParm(e.target.value)} />
        <FileChooserButton
          provider={chooser}
          label="Choose Parameter file"
          dir={dirname(doc.path)}
          current={relativePath(dirname(doc.path), parm)}
          onChoose={setParm}
        />
      </Field>
      <div style={styles.buttons}>
        <button type="button" disabled={busy || !parm.trim()} onClick={() => onRead(parm.trim())}>
          Read Parameters…
        </button>
        <button
          type="button"
          {...unless(limits.edit, busy || !parm.trim() || !!problem)}
          onClick={() => void applyName().then((ok) => ok && onSave(parm.trim()))}
        >
          Save Parameters…
        </button>
        <button
          type="button"
          onClick={() =>
            void applyName()
              .then((ok) => ok && applyNus())
              .then((ok) => ok && onDone())
          }
        >
          Done
        </button>
      </div>
    </div>
  );
}

// ---- small pieces ----

function Section({ title, testId, open, children }: { title: string; testId: string; open?: boolean; children: ReactNode }) {
  return (
    <details open={open} style={styles.section} data-testid={testId}>
      <summary style={styles.summary}>{title}</summary>
      <div style={styles.sectionBody}>{children}</div>
    </details>
  );
}

function Field({ label, title, children }: { label: string; title: string; children: ReactNode }) {
  return (
    <div style={styles.field} title={title}>
      <span style={styles.fieldLabel}>{label}</span>
      <div style={styles.fieldBody}>{children}</div>
    </div>
  );
}

function Check({
  label,
  text,
  title,
  checked,
  disabled,
  onChange,
}: {
  /** Accessible name. */
  label: string;
  /** Visible text; the accessible name when omitted. */
  text?: string;
  title: string;
  checked: boolean;
  disabled?: boolean;
  onChange(on: boolean): void;
}) {
  return (
    <label style={{ ...styles.check, ...(disabled ? styles.disabled : null) }} title={title}>
      <input type="checkbox" aria-label={label} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      {text ?? label}
    </label>
  );
}

function DiffDialog({
  diffs,
  busy,
  onConfirm,
  onCancel,
}: {
  /** One per script Update would replace (the FT script, and in NUS mode nmr_nus.com). */
  diffs: { path: string; handEdited: boolean; diff: DiffLine[] }[];
  busy: boolean;
  onConfirm(): void;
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
          Replace script
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

const input: CSSProperties = {
  flex: 1,
  minWidth: 0,
  width: "100%",
  boxSizing: "border-box",
  fontSize: font.size.md,
  fontFamily: font.mono,
};

const styles = {
  root: { display: "flex", flexDirection: "column", gap: space.sm, fontSize: font.size.md, minWidth: 0 },
  mode: { color: color.text, fontSize: font.size.md },
  schedule: { width: "100%", boxSizing: "border-box", fontFamily: font.mono, fontSize: font.size.sm, resize: "vertical" },
  buttons: { display: "flex", gap: space.sm, flexWrap: "wrap" },
  button: { flex: 1, minWidth: 0 },
  small: { flex: 1, minWidth: 0, padding: "1px 2px" },
  // Show XY / XZ / YZ / Strips: a row of four (4D wraps onto a second row).
  wrap: { display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: space.sm },
  // Edit FT / Edit NUS / Execute FT / Execute NUS.
  grid2: { display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: space.sm },
  cell: { display: "flex", minWidth: 0 },
  pressed: { background: color.hover },
  preset: { flex: "0 0 2.4em", minWidth: 0, fontSize: font.size.md },
  script: {
    display: "flex",
    alignItems: "center",
    gap: space.sm,
    color: color.textMuted,
    fontFamily: font.mono,
    fontSize: font.size.sm,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  reload: { marginLeft: "auto", padding: "0 4px" },
  warning: { margin: 0, color: color.warning, fontSize: font.size.sm },
  error: { margin: 0, color: color.danger, fontSize: font.size.sm, whiteSpace: "pre-wrap" },
  info: { margin: 0, color: color.textMuted, fontSize: font.size.sm },
  section: { border: `1px solid ${color.border}`, borderRadius: radius.md, padding: `${space.xs}px ${space.sm}px` },
  summary: { cursor: "pointer", color: color.text, fontWeight: 600 },
  sectionBody: { display: "flex", flexDirection: "column", gap: space.sm, paddingTop: space.sm },
  group: { display: "flex", flexDirection: "column", gap: space.xs },
  field: { display: "flex", alignItems: "center", gap: space.sm, minWidth: 0 },
  fieldLabel: { flex: "0 0 4.2em", color: color.textMuted },
  fieldBody: { flex: 1, minWidth: 0, display: "flex" },
  triple: { display: "flex", gap: space.sm, minWidth: 0 },
  mini: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column" },
  miniLabel: { color: color.textMuted, fontSize: font.size.sm },
  inline: { display: "flex", alignItems: "center", gap: space.sm, minWidth: 0, flex: 1 },
  check: { display: "inline-flex", alignItems: "center", gap: 2, whiteSpace: "nowrap" },
  disabled: { opacity: 0.5 },
  disabledWrap: { display: "inline-block" },
  input,
  dialog: {
    position: "fixed",
    left: "50%",
    top: "15%",
    transform: "translateX(-50%)",
    width: "min(40rem, 90vw)",
    maxHeight: "70vh",
    display: "flex",
    flexDirection: "column",
    gap: space.md,
    padding: space.lg,
    background: color.surface,
    border: `1px solid ${color.border}`,
    borderRadius: radius.md,
    boxShadow: `0 8px 24px ${color.shadow}`,
    zIndex: 20,
  },
  diff: {
    margin: 0,
    overflow: "auto",
    flex: 1,
    minHeight: 0,
    background: color.inset,
    border: `1px solid ${color.border}`,
    padding: space.sm,
    fontFamily: font.mono,
    fontSize: font.size.sm,
  },
  add: { color: color.success },
  del: { color: color.danger },
} satisfies Record<string, CSSProperties>;
