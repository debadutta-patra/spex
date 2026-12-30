// "Interleaved" on the conversion page: several experiments in the rows of
// one 2D, and how to split them (interleave.ts).

import type { ReactNode } from "react";

import { ListEntry, NumberEntry, Radios, SelectEntry, TextEntry, useForm } from "./entries";
import {
  canInterleave,
  formatCoefficients,
  type Interleave,
  type InterleaveOrder,
  type InterleaveOutput,
  MAX_EXPERIMENTS,
  parseCoefficients,
  rowSequence,
  withExperiments,
  withInterleaveOutput,
} from "./interleave";
import { parseTauList } from "./spec-edit";
import { styles } from "./styles";

export interface InterleaveSectionProps {
  /** The pulse program leaves it open, and nobody has answered yet. */
  open: boolean;
  /** The setting is kept for data with the same loops. */
  remembered: boolean;
  onSplit(on: boolean): void;
  onRemember(on: boolean): void;
}

export function InterleaveSection({ open, remembered, onSplit, onRemember }: InterleaveSectionProps) {
  const { spec } = useForm();
  if (!canInterleave(spec)) {
    return null;
  }
  const found = spec.interleaveFound;
  return (
    <section
      aria-label="Interleaved"
      data-entry="interleave"
      data-testid="spex-conv-interleave"
      tabIndex={-1}
      style={{ ...styles.interleave, outline: "none" }}
    >
      <div style={open ? styles.question : undefined}>
        {open && <strong>Does this 2D hold more than one experiment? Please choose before the script is written.</strong>}
        <div role="radiogroup" aria-label="Interleaved experiments" style={styles.radios}>
          <strong>Interleaved</strong>
          <Radios
            name="interleaved"
            value={open ? "" : spec.interleave ? "split" : "one"}
            choices={[
              { value: "one", label: "Off (one 2D)", title: "Convert all rows as one 2D experiment" },
              {
                value: "split",
                label: "Split into Experiments",
                title: "The rows belong to several experiments (NOE and NONOE, in-phase and anti-phase): each becomes a plane of a series",
              },
            ]}
            onValue={(v) => onSplit(v === "split")}
          />
          {found && (
            <label
              style={{ ...styles.inline, ...(open ? styles.muted : {}) }}
              title="Set data whose pulse program has the same loops the same way, whatever its name"
            >
              <input type="checkbox" checked={remembered} disabled={open} onChange={(e) => onRemember(e.target.checked)} />
              Remember this choice
            </label>
          )}
        </div>
      </div>
      {found && (
        <span style={styles.muted} data-testid="spex-conv-interleave-evidence" title="What the loops of the recorded pulse program show">
          {found.certain ? "Found in the pulse program" : "Unclear"}: {found.evidence}
        </span>
      )}
      {spec.interleave && <Settings interleave={spec.interleave} />}
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <span>{label}</span>
      <div style={{ minWidth: 0 }}>{children}</div>
    </>
  );
}

const ORDERS: { value: InterleaveOrder; label: string }[] = [
  { value: "inner", label: "Every row the next experiment" },
  { value: "middle", label: "Every t1 point (two rows) the next experiment" },
  { value: "outer", label: "One experiment after the other" },
];

function Settings({ interleave: i }: { interleave: Interleave }) {
  const { spec, edit } = useForm();
  const set = (change: (now: Interleave) => Interleave) =>
    edit((s) => (s.interleave ? { ...s, interleave: change(s.interleave) } : s));
  const recorded = spec.interleaveFound?.proposal.rows ?? spec.dims[1]!.n;
  return (
    <div style={styles.pairs}>
      <Row label="Experiments">
        <div style={styles.entries}>
          <span style={{ width: "5rem" }}>
            <NumberEntry
              path="interleave.count"
              name="Number of Experiments"
              title="How many experiments were recorded together"
              value={i.names.length}
              // A list of names is made for it: not for any number.
              onValue={(n) => set((now) => withExperiments(now, Math.max(1, Math.min(n, MAX_EXPERIMENTS)), recorded))}
            />
          </span>
          {i.names.map((name, k) => (
            <span key={k} style={{ width: "8rem" }}>
              <TextEntry
                path={`interleave.names.${k}`}
                name={`Name of Experiment ${k + 1}`}
                title="One word; it goes into the title of the plane"
                value={name}
                onValue={(text) => set((now) => ({ ...now, names: now.names.map((n, j) => (j === k ? text : n)) }))}
              />
            </span>
          ))}
        </div>
      </Row>
      <Row label="FID Order">
        <div style={{ ...styles.entries, alignItems: "center" }}>
          <span style={{ width: "22rem", maxWidth: "100%" }}>
            <SelectEntry
              path="interleave.order"
              name="FID Order"
              title="How the rows follow each other in the data; 1 and 2 are the two rows of a t1 point (echo and antiecho, or real and imaginary)"
              value={i.order}
              choices={ORDERS}
              onValue={(order) => set((now) => ({ ...now, order: order as InterleaveOrder }))}
            />
          </span>
          <Sequence interleave={i} />
        </div>
      </Row>
      <Row label="Rows to Split">
        <span style={{ display: "block", width: "8rem" }}>
          <NumberEntry
            path="interleave.rows"
            name="Rows to Split"
            title="Rows of the data file, of all experiments together"
            value={i.rows}
            onValue={(rows) => set((now) => ({ ...now, rows }))}
          />
        </span>
      </Row>
      <Row label="Planes">
        <div role="radiogroup" aria-label="Interleaved output" style={styles.radios} data-entry="interleave.output" tabIndex={-1}>
          <Radios
            name="interleave-output"
            value={i.output}
            choices={[
              { value: "separate", label: "Separate", title: "One plane for each experiment" },
              {
                value: "sumDifference",
                label: "Sum and Difference",
                title: i.names.length === 2 ? "The sum of both experiments, and the first minus the second" : "Only for two experiments",
                disabled: i.names.length !== 2,
              },
              { value: "custom", label: "Custom", title: "Each plane is a sum of the experiments with your own coefficients" },
            ]}
            onValue={(v) => set((now) => withInterleaveOutput(now, v as InterleaveOutput))}
          />
        </div>
      </Row>
      {i.output === "custom" && (
        <Row label="Coefficients">
          <ListEntry
            path="interleave.coefficients"
            name="Coefficients"
            title={`One line for each plane, with one number for each of ${i.names.join(", ")}`}
            text={formatCoefficients(i.coefficients)}
            parse={parseCoefficients}
            onValue={(coefficients) => set((now) => ({ ...now, coefficients }))}
          />
        </Row>
      )}
      {i.output === "separate" && (
        <Row label="Tau Values">
          <ListEntry
            path="interleave.tau"
            name="Tau of Each Experiment"
            title="One value for each experiment, as recorded (a delay); the planes are written in order of tau. Empty: number them"
            text={(i.tau ?? []).join(" ")}
            parse={parseTauList}
            onValue={(tau) => set((now) => ({ ...now, tau: tau.length > 0 ? tau : null }))}
          />
        </Row>
      )}
    </div>
  );
}

/** The first rows as recorded: `A 1 B 1 A 2 B 2 | …`. */
function Sequence({ interleave }: { interleave: Interleave }) {
  const first = interleave.names[0];
  return (
    <span style={styles.rows} data-testid="spex-conv-interleave-rows" title="The first rows of the data">
      {rowSequence(interleave).map((group, g) => (
        <span key={g} style={{ display: "contents" }}>
          {g > 0 && <span>|</span>}
          {group.map((row, k) =>
            row === "…" ? (
              <span key={k}>…</span>
            ) : (
              <span key={k} className="spex-row" data-first={row.slice(0, -2) === first}>
                {row}
              </span>
            ),
          )}
        </span>
      ))}
      {interleave.order !== "outer" && <span>| next t1 …</span>}
    </span>
  );
}
