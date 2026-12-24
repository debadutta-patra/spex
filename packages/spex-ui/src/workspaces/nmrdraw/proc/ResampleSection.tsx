// NUS Resampling (P1-30): nmrDraw's four files and spex's schedule editor.

import { FileChooserButton, type FileChooserProvider } from "../../../shell/FileChooser";
import { unless, useLimits } from "../../../state/limits";
import { relativePath } from "../../../state/paths";
import type { PatternChoice, ResampleForm } from "../nus-form";
import { Field, Section } from "./fields";
import { styles } from "./styles";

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
export function ResampleSection({ form: f, busy, chooser, dir, onSeries, onFiles, onChosen, onPattern, onChoice, onResample }: ResampleSectionProps) {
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
