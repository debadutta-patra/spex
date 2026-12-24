// The processing form's state, and all that reads, writes or runs its
// scripts. ProcPanel.tsx says what the panel is; this holds no markup.
//
// Cold state only: the form changes by typing and by the phasing row's
// settled phase (the store), never per frame.

import type {
  NusPattern,
  NusScriptParams,
  ProcAxis,
  ProcParams,
  ProcPlaneAxes,
  ProcResample,
  ProcXyPlane,
  SpectrumMetadata,
} from "@spex/protocol";
import { useCallback, useEffect, useRef, useState } from "react";

import { dropDraft, hasScriptEdits, keepDraft, keptDraft, useKeptState } from "../../../state/drafts";
import { baseName, dirname, joinPath } from "../../../state/paths";
import { useSpexStore } from "../../../state/react";
import { activeSpectrum } from "../../../state/store";
import { diffLines } from "../../conversion/line-diff";
import { hasNmrPipeFolder } from "../NmrPipeFolderWindow";
import { autoP0Text } from "../autophase";
import {
  canExtrapolate,
  extrapProblems,
  fullDataParams,
  NUS_METHODS,
  NUS_SCRIPT,
  nusDefaultOutput,
  nusFiles,
  type NusForm,
  nusFormChanged,
  nusFormOf,
  nusOwnsPath,
  nusProblems,
  nusProjectionDir,
  nusProjectionFiles,
  patternOf,
  resampleCall,
  type ResampleForm,
  resampleFormOf,
  resampleProblems,
  STRIP_ARGS,
  usesMask,
  usesSample,
  withExtrapPlan,
  withNusChoice,
  withoutExtrap,
  withResampleCall,
  withResampled,
  withResampleFiles,
} from "../nus-form";
import { fromScriptPs, phaseMoved, toScriptPs } from "../phase-sync";
import {
  type AxisKey,
  dimAxisKey,
  formChanged,
  isFid,
  isNotFound,
  mergeLoaded,
  ownsPath,
  parmScriptName,
  phaseOf,
  projectionDir,
  projectionFiles,
  samePath,
  samePhase,
  scriptFiles,
  scriptNameProblem,
  toXyPlane,
  updateAxis,
  validate,
  withPhase,
  withScriptName,
  withXP0,
} from "../proc-form";
import { seriesOf } from "../series-file";
import { errorText, type NmrDrawTools, phaseDim, type ProcFormBridge } from "../tools";
import {
  FORM_DRAFT,
  type KeptForm,
  type LateMessage,
  type Message,
  type MethodStates,
  type NusDoc,
  type PendingWrite,
  type Run,
  type ScriptDoc,
} from "./types";

/** Phase typed in the form settles into the phasing row after this many ms. */
const PHASE_SETTLE_MS = 150;

/** A pattern number typed in the NUS Resampling section resamples after this many ms. */
const RESAMPLE_SETTLE_MS = 400;

/** NUS mode's script as read; `form` is what the panel shows beside it. */
function nusDocOf(path: string, disk: string | null, saved: NusScriptParams | null, form: NusForm | null): NusDoc {
  const handEdited = disk !== null && saved === null;
  return { path, disk, saved, handEdited, shown: handEdited ? form : null };
}

const sameNusForm = (a: NusForm, b: NusForm | null) => !!b && (Object.keys(a) as (keyof NusForm)[]).every((k) => a[k] === b[k]);

export type ProcForm = ReturnType<typeof useProcForm>;

export function useProcForm(tools: NmrDrawTools, onEditScript: () => void) {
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
  /** The calls of {@link ProcFormBridge} that need the form as it is now. */
  const bridgeRef = useRef<Pick<ProcFormBridge, "touched" | "execute" | "scriptWritten"> | null>(null);
  // The phasing row's Auto reads the form's auto-phase options and script.
  useEffect(() => {
    tools.procForm.set({
      params: () => paramsRef.current,
      script: () => docRef.current?.path ?? null,
      nmrPipeChanged: recheckMethods,
      touched: () => bridgeRef.current?.touched() ?? false,
      execute: () => bridgeRef.current?.execute() ?? false,
      scriptWritten: (path, text) => bridgeRef.current?.scriptWritten(path, text),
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
          const form = nusFormOf(saved ?? nusDefaults);
          nus = { doc: nusDocOf(path, text, saved, form), form };
        }
        if (request !== loadRef.current) {
          return;
        }
        const handEdited = disk !== null && parsed === null;
        const before = docRef.current;
        if (before && before.path === script && before.disk !== null && before.disk !== disk) {
          tools.jobs.written(script);
        }
        setOwner(target.path);
        // A resampling FT script (P1-32): its line belongs to the section.
        const loaded = parsed ? withResampleCall(parsed, null) : defaults;
        const loadedDoc: ScriptDoc = { path: script, disk, saved: parsed, handEdited, shown: handEdited ? loaded : null };
        setDoc(loadedDoc);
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
            loadedDoc,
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
    [provider, store, tools, readScript, checkMethods, setMessage],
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
    if (res.text !== target.disk) {
      tools.jobs.written(target.path);
    }
    // At once, for a run that follows.
    docRef.current = { path: target.path, disk: res.text, saved: written, handEdited: false, shown: null };
    setDoc(docRef.current);
    setPending(null);
    let wrote = `Wrote ${target.path}`;
    const nusTarget = nusDocRef.current;
    if (nus && nusTarget) {
      const n = await provider.writeComScript(nusTarget.path, nus.text);
      if (n.text !== nusTarget.disk) {
        tools.jobs.written(nusTarget.path);
      }
      nusDocRef.current = { path: nusTarget.path, disk: n.text, saved: nus.params, handEdited: false, shown: null };
      setNusDoc(nusDocRef.current);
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

  /** Writes the form into its scripts. False when it asks first (then `then` runs after the answer) or fails. */
  const update = async (then: Run | null = null): Promise<boolean> => {
    const target = docRef.current;
    const nusTarget = nusDocRef.current;
    const nf = nusFormRef.current;
    let p = paramsRef.current;
    if (!target || !p) {
      return false;
    }
    const problems = [...validate(p), ...extrapProblems(p), ...(nusTarget && nf ? nusProblems(nf) : [])];
    if (problems.length) {
      setMessage({ kind: "error", text: problems.join("\n") });
      return false;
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
        setPending({ text, params: written, diff, nus, then });
        return false;
      }
      await write(target, text, written, nus);
      return true;
    } catch (e) {
      setMessage({ kind: "error", text: errorText(e) });
      return false;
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
      return;
    } finally {
      setBusy(null);
    }
    if (write_.then) {
      await run(write_.then);
    }
  };

  /** The other answer to Execute's question: runs the scripts as they are on disk, and does not ask again for this form. */
  const runAsItIs = async () => {
    const then = pending?.then;
    const target = docRef.current;
    setPending(null);
    if (!then || !target) {
      return;
    }
    if (target.handEdited) {
      docRef.current = { ...target, shown: paramsRef.current };
      setDoc(docRef.current);
    }
    const nusTarget = nusDocRef.current;
    if (nusTarget?.handEdited) {
      nusDocRef.current = { ...nusTarget, shown: nusFormRef.current };
      setNusDoc(nusDocRef.current);
    }
    await run(then);
  };

  const run = (what: Run) => (what === "nus" ? runNus() : runFt());

  /** Whether the FT form has changes its script does not hold. A script edited by hand is not one by itself. */
  const ftTouched = (d: ScriptDoc | null, p: ProcParams | null, rs: ResampleForm | null): boolean =>
    !!d && !!p && (d.disk === null || (d.handEdited ? formChanged(p, d.shown, autoFound) : formChanged(withResampleCall(p, rs), d.saved, autoFound)));

  /** The same of NUS mode's form. */
  const nusTouched = (d: NusDoc | null, f: NusForm | null, rs: ResampleForm | null): boolean =>
    !!d &&
    !!f &&
    (d.disk === null || (d.handEdited ? !sameNusForm(f, d.shown) : nusFormChanged(f, d.saved, rs ? resampleCall(rs) : null)));

  const touchedNow = () =>
    ftTouched(docRef.current, paramsRef.current, resampleRef.current) ||
    nusTouched(nusDocRef.current, nusFormRef.current, resampleRef.current);

  /**
   * The script editor or the phasing row wrote one of the form's scripts: a
   * form without changes of its own takes the new values, one that holds the
   * same values counts as written. Otherwise Update shows the difference.
   */
  const followScript = async (path: string, text: string) => {
    const d = docRef.current;
    const n = nusDocRef.current;
    const rs = resampleRef.current;
    try {
      if (d && d.path === path && d.disk !== text) {
        const parsed = await provider.parseProcScript(text);
        const p = paramsRef.current;
        if (docRef.current !== d || !p || (parsed && !!parsed.resample !== !!rs)) {
          return;
        }
        const same = !!parsed && !formChanged(withResampleCall(p, rs), parsed, autoFound);
        if (same || !ftTouched(d, p, rs)) {
          setDoc({ path, disk: text, saved: parsed, handEdited: !parsed, shown: parsed ? null : p });
          if (parsed && !same) {
            setParams(withResampleCall(parsed, null));
          }
        }
      } else if (n && n.path === path && n.disk !== text && !rs) {
        const parsed = await provider.parseNusScript(text);
        const f = nusFormRef.current;
        if (nusDocRef.current !== n || !f) {
          return;
        }
        const same = !!parsed && !nusFormChanged(f, parsed);
        if (same || !nusTouched(n, f, rs)) {
          const next = parsed && !same ? nusFormOf(parsed) : f;
          setNusDoc(nusDocOf(path, text, parsed, next));
          setNusForm(next);
        }
      }
    } catch (e) {
      setMessage({ kind: "error", text: errorText(e) });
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
    if (!touchedNow() || (await update("nus"))) {
      await runNus();
    }
  };

  const runNus = async () => {
    const target = docRef.current;
    const nusTarget = nusDocRef.current;
    const nf = nusFormRef.current;
    if (!target || !nusTarget || !nf) {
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
    const handEdited = disk !== null && parsed === null;
    setDoc({ path, disk, saved: parsed, handEdited, shown: handEdited ? paramsRef.current : null });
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
    setNusDoc(nusDocOf(path, disk, saved, nusFormRef.current));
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
    // The plan names only the files its method reads.
    const form = { ...nusFormOf(plan.nus), ...files };
    setNusDoc(nusDocOf(path, disk, saved, form));
    setNusForm(form);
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
      const nusForm = withResampleFiles(nusFormOf(saved ?? plan.nus, true), r);
      setNusDoc(nusDocOf(path, disk, saved, nusForm));
      setNusForm(nusForm);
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
    if (!touchedNow() || (await update("ft"))) {
      await runFt();
    }
  };

  const runFt = async () => {
    const target = docRef.current;
    if (!target) {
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
        // The status pill says that it finished.
        report(target.path, autoNote ? { kind: "info", text: `Script finished: ${autoNote}.` } : null);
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
  const nusMode = !!doc && !!nusDoc && !!nusForm;
  const call = resample ? resampleCall(resample) : null;
  const nusDirty =
    nusMode && (nusDoc.disk === null || nusDoc.handEdited || nusFormChanged(nusForm, nusDoc.saved, call));
  const dirty =
    (!!doc &&
      !!params &&
      (doc.disk === null || doc.handEdited || formChanged(withResampleCall(params, resample), doc.saved, autoFound))) ||
    nusDirty;
  const touched = ftTouched(doc, params, resample);
  const nusTouchedNow = nusTouched(nusDoc, nusForm, resample);
  useEffect(() => {
    bridgeRef.current = {
      touched: touchedNow,
      execute: () => {
        if (busy !== null || !docRef.current) {
          return false;
        }
        void execute();
        return true;
      },
      scriptWritten: (path, text) => void followScript(path, text),
    };
  });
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

  return {
    meta,
    comPath,
    notes,
    message,
    visibleMessage,
    busy,
    pending,
    setPending,
    parmPath,
    settingsOpen,
    setSettingsOpen,
    methods,
    stripArgs,
    setStripArgs,
    confirmNus,
    setConfirmNus,
    doc,
    params,
    nusDoc,
    nusForm,
    setNusForm,
    resample,
    load,
    edit,
    editAxis,
    editPhase,
    update,
    confirmWrite,
    runAsItIs,
    editScript,
    executeNus,
    renameScript,
    renameNusScript,
    setNusFiles,
    resampleNow,
    editPattern,
    editPatternNow,
    toggleResample,
    readParms,
    saveParms,
    setPseudo3d,
    setPlaneAxes,
    execute,
    chosenSeries,
    files,
    nusMode,
    dirty,
    touched,
    nusTouched: nusTouchedNow,
    problems,
  };
}
