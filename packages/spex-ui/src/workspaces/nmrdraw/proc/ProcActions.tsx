// The buttons above the processing form: write, edit and run the scripts,
// and open what they read and wrote.

import { useState } from "react";

import { unless, useLimits } from "../../../state/limits";
import { baseName, dirname, joinPath } from "../../../state/paths";
import type { ProcPanelProps } from "../ProcPanel";
import { fullDataParams, nusFiles, nusProjectionFiles } from "../nus-form";
import { projectionFiles, samePath, scriptFiles } from "../proc-form";
import { styles } from "./styles";
import type { ProcForm } from "./use-proc-form";

const STRIPS_TOOLTIP = "Open the 3D/4D Strip-Plot Browser (P2-03)";

export interface ProcActionsProps extends Pick<ProcPanelProps, "onOpen" | "onEditScript" | "onCompare" | "onOpenStrips"> {
  form: ProcForm;
}

export function ProcActions({ form, onOpen, onEditScript, onCompare, onOpenStrips }: ProcActionsProps) {
  const limits = useLimits();
  const {
    meta,
    busy,
    stripArgs,
    setConfirmNus,
    doc,
    params,
    nusDoc,
    nusForm,
    resample,
    update,
    editScript,
    execute,
    files,
    dirty,
  } = form;
  /** Compare's other side in NUS Resampling mode: spex's full-data FT, or the FT script's output. */
  const [compareWith, setCompareWith] = useState<"full" | "ft">("full");
  const projections = doc && params ? projectionFiles(doc.path, params) : null;
  const nusMode = !!doc && !!nusDoc && !!nusForm;
  const nusPaths = doc && nusForm ? nusFiles(doc.path, nusForm) : null;
  const nusProjections = doc && nusForm ? nusProjectionFiles(doc.path, nusForm) : null;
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

  return (
    <>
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
    </>
  );
}
