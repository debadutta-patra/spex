// The processing panel (P1-17, P1-23): nmrDraw's "Processing Script
// Generation" panel as a form over `ProcParams` (`basicFT1–4.com`, and
// `basicFT2.com -pseudo3D`), in nmrDraw's order:
//
//   Execute Script, then Update Script / Edit Script
//   the switch FID | FT (nmrDraw's Show FID and Show FT; Show XY, XZ and YZ
//   and Strips for a 3D script; XA / YA / ZA too for 4D)
//   the script's status and path (docs/specs/INTERFACE_WORK.md §1)
//   Output, then per axis X / Y / Z / A: Solvent Filter menu (X),
//   window, Exp/Gauss, zero fill, FT Reverse/Rotate Halves, P0/P1 with the ▷
//   preset menu (Auto on X only), Region with its ▷ presets (X), Baseline
//   Correction menu; Linear Prediction per indirect axis (order, mode); and
//   Special (exchange axes, pseudo-3D, one XY plane of 3D/4D plane-series
//   data — `basicFT2.com -xy`, spec §5.7; NUS-style extrapolation; Other
//   Options shown disabled).
//
// Settings…, the gear in the panel's header, is nmrDraw's window: FID Name, NUS Mask and NUS Schedule, Strip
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
import { useContext } from "react";
import { createPortal } from "react-dom";

import { PanelHeaderSlot } from "../../shell/LeftPanel";
import { baseName, dirname } from "../../state/paths";
import { axisKeys, axisOf, defaultParmPath, isFid, setAutoPhase, shapeOf } from "./proc-form";
import { AutoPhaseSection } from "./proc/AutoPhaseSection";
import { AxisSection, LpSection } from "./proc/AxisSection";
import { DiffDialog } from "./proc/DiffDialog";
import { ProcActions } from "./proc/ProcActions";
import { ScriptPath } from "./proc/ScriptPath";
import { StatusPill } from "./proc/StatusPill";
import { ResampleSection } from "./proc/ResampleSection";
import { SettingsDialog } from "./proc/SettingsDialog";
import { SpecialSection } from "./proc/SpecialSection";
import { Field } from "./proc/fields";
import { PROC_CSS, styles } from "./proc/styles";
import { useProcForm } from "./proc/use-proc-form";
import type { NmrDrawTools } from "./tools";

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

export function ProcPanel({ tools, onOpen, onEditScript, onCompare, onOpenStrips }: ProcPanelProps) {
  const { provider } = tools;
  const headerSlot = useContext(PanelHeaderSlot);
  const form = useProcForm(tools, onEditScript);
  const {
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
    confirmWrite,
    runAsItIs,
    executeNus,
    renameScript,
    renameNusScript,
    setNusFiles,
    resampleNow,
    editPattern,
    editPatternNow,
    readParms,
    saveParms,
    chosenSeries,
    nusMode,
    dirty,
    touched,
    nusTouched,
    problems,
  } = form;
  const labels = meta?.axes.map((a) => a.label) ?? [];

  return (
    <div className="spex-proc" style={styles.root} data-testid="spex-proc-panel" data-busy={busy ?? ""} data-dirty={dirty} data-mode={resample ? "resample" : nusMode ? "nus" : "ft"}>
      <style>{PROC_CSS}</style>
      {headerSlot &&
        doc &&
        params &&
        createPortal(
          <button
            type="button"
            aria-label="Settings…"
            title={`Settings: FID name, FT script name, read and save parameters${parmPath ? ` (Update Script also writes ${parmPath})` : ""}`}
            style={styles.gear}
            disabled={busy !== null}
            onClick={() => setSettingsOpen(true)}
          >
            ⚙
          </button>,
          headerSlot,
        )}
      <ProcActions
        form={form}
        onOpen={onOpen}
        onEditScript={onEditScript}
        {...(onCompare ? { onCompare } : {})}
        {...(onOpenStrips ? { onOpenStrips } : {})}
      />
      {!doc && !params && meta && !isFid(meta) && busy === null && (
        <div style={styles.buttons}>
          <button
            type="button"
            className="spex-button"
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
        <>
          <div style={styles.pills}>
            <StatusPill tools={tools} path={doc.path} touched={touched} isNew={doc.disk === null} handEdited={doc.handEdited} {...(nusMode ? { name: "FT" } : {})} />
            {nusDoc && nusMode && <StatusPill tools={tools} path={nusDoc.path} touched={nusTouched} isNew={nusDoc.disk === null} handEdited={nusDoc.handEdited} name="NUS" />}
          </div>
          <ScriptPath
            path={doc.path}
            isNew={doc.disk === null}
            canReload={busy === null && !!meta}
            onReload={() => meta && void load(meta)}
            flash={tools.flash}
          />
        </>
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
      {dirty && !visibleMessage && params && problems.length > 0 && <p style={styles.info}>{problems[0]}</p>}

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
          {resample && (
            <ResampleSection
              form={resample}
              busy={busy !== null}
              chooser={provider}
              dir={doc ? dirname(doc.path) : ""}
              onSeries={chosenSeries}
              onFiles={editPatternNow}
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
          {params.y && !nusForm && <LpSection params={params} edit={edit} editAxis={editAxis} />}

          <SpecialSection form={form} params={params} />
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
          run={pending.then !== null}
          onConfirm={() => void confirmWrite()}
          onRunAsItIs={() => void runAsItIs()}
          onCancel={() => setPending(null)}
        />
      )}
      {confirmNus && nusDoc && (
        <div role="dialog" aria-modal="true" aria-label="Execute NUS Script" style={styles.dialog} data-testid="spex-proc-confirm-nus">
          <strong>Execute NUS Script {baseName(nusDoc.path)}</strong>
          <p style={styles.info}>
            {nusTouched ? "The form's changes are written to the script first. " : ""}The reconstruction runs as a job; its progress shows here and in the Job log.
          </p>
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
