// The buttons above the processing form: write, edit and run the scripts,
// and open what they read and wrote.

import { useState } from "react";

import { useKeyHint } from "../../../shell/key-hint";
import { unless, useLimits } from "../../../state/limits";
import { baseName, dirname, joinPath } from "../../../state/paths";
import type { ProcPanelProps } from "../ProcPanel";
import { fullDataParams, nusFiles, nusProjectionFiles } from "../nus-form";
import { projectionFiles, samePath, scriptFiles } from "../proc-form";
import { styles } from "./styles";
import type { ProcForm } from "./use-proc-form";

export interface ProcActionsProps extends Pick<ProcPanelProps, "onOpen" | "onEditScript" | "onCompare" | "onOpenStrips"> {
  form: ProcForm;
}

export function ProcActions({ form, onOpen, onEditScript, onCompare, onOpenStrips }: ProcActionsProps) {
  const limits = useLimits();
  const keyHint = useKeyHint();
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
  /** One entry of a switch: `Show FT`, drawn as `FT`. The one whose file is shown is marked. */
  const show = (label: string, path: string | null, what: string, text = label): Segment => ({
    label: `Show ${label}`,
    text,
    title: path ? `Show ${label}: open ${what}, ${path}` : `Show ${label}: open ${what}`,
    on: !!meta && !!path && samePath(meta.path, path),
    open: path ? () => onOpen(path) : null,
  });
  const ftProjections = (projections ?? []).map((f) => show(f.pair, f.path, `the ${f.pair} projection`));
  /** The scripts' 3D and 4D outputs with their projections: strips are cut from the one shown, else from the first. */
  const cubes = [
    { path: nusPaths?.output, projections: nusProjections },
    { path: files?.ft, projections },
  ].flatMap((c) => (c.path && c.projections ? [{ path: c.path, own: [c.path, ...c.projections.map((f) => f.path)] }] : []));
  const stripsOf = (cubes.find((c) => meta && c.own.some((p) => samePath(meta.path, p))) ?? cubes[0])?.path;
  const strips = onOpenStrips && stripsOf && (
    <button
      type="button"
      className="spex-button"
      title={`Strips: the strips of ${stripsOf}, for the peaks of its projection`}
      onClick={() =>
        onOpenStrips({
          spectrumPath: stripsOf,
          stripArgs,
        })
      }
    >
      Strips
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
          <div style={styles.grid2}>
            <button
              type="button"
              className="spex-button spex-primary"
              {...unless(limits.jobs, busy !== null, `Execute NUS: run ${nusDoc.path} (the reconstruction); a changed form is written first`)}
              onClick={() => setConfirmNus(true)}
            >
              Execute NUS
            </button>
            <button
              type="button"
              className="spex-button"
              {...unless(limits.jobs, busy !== null, `Execute FT: run ${doc.path} (plain FT of the zero-filled data); a changed form is written first`)}
              onClick={() => void execute()}
            >
              Execute FT
            </button>
          </div>
          <div style={styles.buttons}>
            <button
              type="button"
              className="spex-button"
              {...unless(limits.edit, !params || busy !== null, `Update: write ${baseName(doc.path)} and ${baseName(nusDoc.path)} from this form`)}
              onClick={() => void update()}
            >
              Update{dirty ? " *" : ""}
            </button>
            <button type="button" className="spex-button" title={`Edit FT: open ${doc.path} in the script editor`} onClick={() => editScript(doc.path)}>
              Edit FT
            </button>
            <button type="button" className="spex-button" title={`Edit NUS: open ${nusDoc.path} in the script editor`} onClick={() => editScript(nusDoc.path, true)}>
              Edit NUS
            </button>
          </div>
          <Segments
            label="Show the data"
            testId="spex-proc-show"
            items={[
              show("FID", files?.fid ?? null, "the FID"),
              show("Mask", nusPaths?.mask ?? null, "the sampling mask"),
              ...(resample ? [show("Resampled", resampledPath, "the resampled FID (the NUS script's input)")] : []),
            ]}
          />
          <Segments
            label="Show the FT"
            testId="spex-proc-projections"
            items={[
              show("FT", files?.ft ?? null, "the FT script's output"),
              ...(resample ? [show("Full FT", fullFt, "spex's full-data FT of the uniform FID (Execute FT writes it)")] : []),
              ...ftProjections,
            ]}
          />
          <Segments
            label="Show the reconstruction"
            testId="spex-proc-nus-show"
            items={[
              show("NUS", nusPaths?.output ?? null, "the reconstruction"),
              ...(nusProjections ?? []).map((f) => show(`NUS ${f.pair}`, f.path, `the reconstruction's ${f.pair} projection`, f.pair)),
            ]}
          />
          {(strips || (resample && onCompare)) && (
            <div style={styles.buttons}>
              {resample && onCompare && (
                <>
                  <button
                    type="button"
                    className="spex-button"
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
                    style={styles.compare}
                    aria-label="Compare with"
                    title="What Compare shows beside the reconstruction: spex's full-data FT of the uniform FID, or the FT script's output (the FT of the resampled FID)"
                    value={compareWith}
                    onChange={(e) => setCompareWith(e.target.value === "ft" ? "ft" : "full")}
                  >
                    <option value="full">with full-data FT</option>
                    <option value="ft">with FT script output</option>
                  </select>
                </>
              )}
              {strips}
            </div>
          )}
        </>
      ) : (
        <>
          <button
            type="button"
            className="spex-button spex-primary"
            {...unless(limits.jobs, !doc || busy !== null, "Execute Script: run the script; a changed form is written first (Proc ▸ Execute script)")}
            onClick={() => void execute()}
          >
            Execute Script
          </button>
          <div style={styles.buttons}>
            <button
              type="button"
              className="spex-button"
              {...unless(limits.edit, !params || !doc || busy !== null, `Update Script: write ${doc ? baseName(doc.path) : "nmrproc.com"} from this form`)}
              onClick={() => void update()}
            >
              Update Script{dirty ? " *" : ""}
            </button>
            <button
              type="button"
              className="spex-button"
              title={keyHint("Edit Script: open the script in the editor", "macroEdit")}
              onClick={() => (doc ? editScript(doc.path) : onEditScript())}
            >
              Edit Script
            </button>
          </div>
          <div style={styles.buttons}>
            <Segments
              label="Show"
              testId="spex-proc-show"
              items={[show("FID", files?.fid ?? null, "the script's input"), show("FT", files?.ft ?? null, "the script's output")]}
            />
            {strips}
          </div>
          {/* As nmrDraw: a 3D/4D script's panel shows its projections. */}
          {ftProjections.length > 0 && <Segments label="Show a projection" testId="spex-proc-projections" items={ftProjections} />}
        </>
      )}
    </>
  );
}

interface Segment {
  /** Accessible name. */
  label: string;
  text: string;
  title: string;
  on: boolean;
  /** Null when there is nothing to open. */
  open: (() => void) | null;
}

/** A switch between files: which of them is shown. */
function Segments({ label, testId, items }: { label: string; testId: string; items: Segment[] }) {
  return (
    <div role="group" aria-label={label} className="spex-segments" data-testid={testId}>
      {items.map((s) => (
        <button key={s.label} type="button" aria-label={s.label} aria-pressed={s.on} title={s.title} disabled={!s.open} onClick={() => s.open?.()}>
          {s.text}
        </button>
      ))}
    </div>
  );
}
