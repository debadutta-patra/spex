// nmrDraw's Settings window: file and script names, strip options, parameter files.

import type { ProcParams } from "@spex/protocol";
import { useState } from "react";

import { FileChooserButton, type FileChooserProvider } from "../../../shell/FileChooser";
import { unless, useLimits } from "../../../state/limits";
import { baseName, dirname, relativePath } from "../../../state/paths";
import { NUS_SCRIPT, type NusForm } from "../nus-form";
import { scriptNameProblem } from "../proc-form";
import { Field } from "./fields";
import { styles } from "./styles";
import type { ScriptDoc } from "./types";

/** nmrDraw's Settings window (Settings… on the panel). */
export function SettingsDialog({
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
      <Field label="Strips" title="Strip Options for the Strips button, as scroll.tcl's: -pair (both views), -view1 or -view2, -xw and -yw (ppm to each side)">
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
