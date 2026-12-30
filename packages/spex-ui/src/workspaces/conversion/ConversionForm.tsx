// The form of the conversion page, laid out as NMRPipe's `bruker` window
// (conv.tcl): names on the left, the protocol on the right, the choices, and
// the table of axis parameters.

import type { ReactNode } from "react";

import { AXIS_ENTRIES } from "./check";
import { type Choice, ListEntry, NumberEntry, Radios, SelectEntry, TextEntry, useForm } from "./entries";
import { InterleaveSection, type InterleaveSectionProps } from "./InterleaveSection";
import type { Calibration } from "./slice";
import {
  AQ2D_MODES,
  asCount,
  AXIS_NAMES,
  axisModes,
  type BrukerOptions,
  type ConversionAq2D,
  type ConversionAxisMode,
  type ConversionDim,
  convertedSize,
  DEFAULT_DIGITAL_FILTER,
  numberedPlanes,
  parseTauList,
  type SeriesAxis,
  seriesAxis,
  shortScale,
  withDim,
  withOptions,
  withSeries,
} from "./spec-edit";
import { styles } from "./styles";
import { valueChoices } from "./value-choices";

export interface ConversionFormProps extends InterleaveSectionProps {
  scriptName: string;
  onScriptName(name: string): void;
  onDimCount(count: number): void;
  calibration: Calibration;
  /** Carriers from another source or temperature; without a temperature, the recorded one. */
  onCalibrate(calibration: Calibration, temperature?: number): void;
  openAfter: boolean;
  onOpenAfter(on: boolean): void;
}

export function ConversionForm(props: ConversionFormProps) {
  return (
    <div style={styles.panel}>
      <div style={styles.names}>
        <Names {...props} />
        <Protocol {...props} />
      </div>
      <Choices {...props} />
      <InterleaveSection open={props.open} remembered={props.remembered} onSplit={props.onSplit} onRemember={props.onRemember} />
      <AxisTable />
    </div>
  );
}

const plain = (values: readonly (string | number)[]): Choice[] => values.map((v) => ({ value: String(v), label: String(v) }));

/** A label and its entry, in the two columns of `styles.pairs`. */
function Pair({ label, title, children }: { label: string; title?: string; children: ReactNode }) {
  return (
    <>
      <span title={title}>{label}</span>
      <div style={{ minWidth: 0 }}>{children}</div>
    </>
  );
}

function Names({ scriptName, onScriptName }: ConversionFormProps) {
  const { spec, edit } = useForm();
  const axis = seriesAxis(spec);
  return (
    <div style={{ ...styles.pairs, ...styles.nameColumn }}>
      <Pair label="Spectrometer Input">
        <TextEntry
          path="input"
          name="Spectrometer Input"
          title="The spectrometer's data file, relative to the directory"
          value={spec.input}
          onValue={(input) => edit((s) => ({ ...s, input }))}
        />
      </Pair>
      {axis !== 0 && (
        <Pair label="Tau Values">
          <ListEntry
            path="tauList"
            name="Tau Values"
            title="One value per plane, as recorded; the planes are written in order of tau. Empty: number the planes"
            text={(spec.tauList ?? []).join(" ")}
            parse={parseTauList}
            onValue={(tau) => edit((s) => ({ ...s, tauList: tau.length > 0 ? tau : numberedPlanes(s.dims[axis]!.n) }))}
          />
        </Pair>
      )}
      <Pair label="Output Template">
        <TextEntry
          path="output"
          name="Output Template"
          title="The converted file, or for 3D and 4D data the planes: ./fid/test%03d.fid"
          value={spec.output}
          onValue={(output) => edit((s) => ({ ...s, output }))}
        />
      </Pair>
      <Pair label="Output Script">
        <TextEntry
          path="scriptName"
          name="Output Script"
          title="The conversion script, written beside the data"
          value={scriptName}
          onValue={onScriptName}
        />
      </Pair>
    </div>
  );
}

const TEMPERATURES = [283, 288, 293, 298, 303, 308, 310, 313, 318, 323];

function Protocol({ onDimCount, calibration, onCalibrate }: ConversionFormProps) {
  const { spec, inspected, edit } = useForm();
  const opts = spec.options;
  const byTemperature = spec.temperature != null;
  return (
    <div style={{ ...styles.pairs, ...styles.protocolColumn }}>
      <Pair label="Dimension Count">
        <SelectEntry
          path="dimCount"
          name="Dimension Count"
          title={spec.nus ? "The sampling schedule belongs to these dimensions" : "Number of dimensions of the data"}
          value={String(spec.dims.length)}
          choices={[1, 2, 3, 4].map((n) => ({ value: String(n), label: `${n}D` }))}
          disabled={spec.nus != null}
          onValue={(n) => onDimCount(Number(n))}
        />
      </Pair>
      {spec.dims.length > 1 && (
        <Pair label="2D Mode">
          <SelectEntry
            path="aq2d"
            name="2D Mode"
            title="How the indirect dimensions were recorded, for the header (-aq2D)"
            value={spec.aq2d}
            choices={plain(AQ2D_MODES)}
            onValue={(mode) => edit((s) => ({ ...s, aq2d: mode as ConversionAq2D }))}
          />
        </Pair>
      )}
      <Pair label="Intensity Scale">
        <NumberEntry
          path="scale"
          name="Intensity Scale"
          title="All intensities are multiplied by this; for Bruker data 1000·2^NC/NS"
          value={spec.scale ?? 1}
          format={shortScale}
          choices={[
            ...(inspected?.scale != null ? [{ value: String(inspected.scale), label: `${shortScale(inspected.scale)} (as read)` }] : []),
            { value: "1", label: "1 (not scaled)" },
          ]}
          onValue={(v) => edit((s) => ({ ...s, scale: v === 1 ? null : v }))}
        />
      </Pair>
      {opts.vendor === "bruker" && (
        <>
          <Pair label="Temperature (K)">
            {byTemperature ? (
              <NumberEntry
                path="temperature"
                name="Temperature (K)"
                title="Sample temperature in kelvin, from which the shift of water and so the centers are calculated"
                value={spec.temperature!}
                choices={[{ value: "recorded", label: "As recorded" }, ...plain(TEMPERATURES)]}
                onPick={(v) => onCalibrate(calibration, v === "recorded" ? undefined : Number(v))}
                onValue={(v) => {
                  edit((s) => ({ ...s, temperature: v }));
                  if (v > 0) {
                    onCalibrate(calibration, v);
                  }
                }}
              />
            ) : (
              <span style={styles.muted} title="The centers do not come from the shift of water">
                not used
              </span>
            )}
          </Pair>
          <Pair label="Byte Order">
            <SelectEntry
              path="options.bigEndian"
              name="Byte Order"
              title="BYTORDA of acqus: -aswap for little-endian, -noaswap for big-endian data"
              value={opts.bigEndian ? "big" : "little"}
              choices={[
                { value: "little", label: "Little-endian" },
                { value: "big", label: "Big-endian" },
              ]}
              onValue={(v) => edit((s) => withOptions<BrukerOptions>(s, { bigEndian: v === "big" }))}
            />
          </Pair>
          <Pair label="Data Type">
            <SelectEntry
              path="options.float64"
              name="Data Type"
              title="DTYPA of acqus: 32-bit integers, or 64-bit floating point (-ws 8 -noi2f)"
              value={opts.float64 ? "float64" : "int32"}
              choices={[
                { value: "int32", label: "32-bit integer" },
                { value: "float64", label: "64-bit float" },
              ]}
              onValue={(v) => edit((s) => withOptions<BrukerOptions>(s, { float64: v === "float64" }))}
            />
          </Pair>
        </>
      )}
      {opts.vendor === "varian" && (
        <Pair label="Phase Order">
          <SelectEntry
            path="options.aqOrder"
            name="Phase Order"
            title="-aqORD: 1 when the array lists phase before phase2"
            value={String(opts.aqOrder)}
            choices={plain([0, 1])}
            onValue={(v) => edit((s) => withOptions(s, { aqOrder: Number(v) }))}
          />
        </Pair>
      )}
    </div>
  );
}

function Choices({ calibration, onCalibrate, openAfter, onOpenAfter }: ConversionFormProps) {
  const { spec, inspected, edit } = useForm();
  const opts = spec.options;
  const rows: { label: string; body: ReactNode }[] = [];
  if (opts.vendor === "bruker") {
    const filter = opts.digitalFilter ?? null;
    const read = inspected?.options.vendor === "bruker" ? inspected.options.digitalFilter : null;
    rows.push({
      label: "Digital Oversampling Correction",
      body: (
        <>
          <Radios
            name="correction"
            value={!filter ? "none" : opts.dmx ? "dmx" : "amx"}
            choices={[
              { value: "dmx", label: "During Conversion", title: "A normal FID (-DMX)" },
              { value: "amx", label: "During Processing", title: "A better baseline; the FID starts with the filter's rise (-AMX)" },
              { value: "none", label: "None", title: "The data was recorded without a digital filter" },
            ]}
            onValue={(v) =>
              edit((s) => {
                const now = s.options.vendor === "bruker" ? s.options.digitalFilter : null;
                return withOptions<BrukerOptions>(s, {
                  digitalFilter: v === "none" ? null : (now ?? read ?? DEFAULT_DIGITAL_FILTER),
                  dmx: v === "dmx",
                });
              })
            }
          />
          {filter && (
            <span style={styles.radios}>
              {(["decim", "dspfvs", "grpdly"] as const).map((k) => (
              <label key={k} style={styles.inline}>
                <span className="spex-flag">{k.toUpperCase()}</span>
                <span style={{ width: k === "dspfvs" ? "4rem" : "8rem" }}>
                  <TextEntry
                    path={`options.digitalFilter.${k}`}
                    name={k.toUpperCase()}
                    title={`${k.toUpperCase()} of acqus, a parameter of the digital filter`}
                    value={filter[k]}
                    onValue={(text) =>
                      edit((s) => withOptions<BrukerOptions>(s, { digitalFilter: { ...filter, [k]: text.trim() } }))
                    }
                  />
                </span>
              </label>
              ))}
            </span>
          )}
        </>
      ),
    });
    rows.push({
      label: "Chemical Shift Calibration",
      body: (
        <Radios
          name="calibration"
          value={calibration}
          choices={[
            {
              value: "h2o",
              label: "From H2O and Temperature",
              title: "The 1H carrier is on water, whose shift follows from the temperature; the other nuclei by frequency ratio",
            },
            { value: "o1", label: "From O1/BF1", title: "Each carrier as the spectrometer had it" },
          ]}
          onValue={(v) => onCalibrate(v as Calibration)}
        />
      ),
    });
  }
  if (opts.vendor === "delta") {
    rows.push({
      label: "Digital Oversampling Correction",
      body: (
        <Radios
          name="correction"
          value={opts.digitalFilter ? "df" : "none"}
          choices={[
            { value: "df", label: "During Conversion", title: "delta2pipe -df" },
            { value: "none", label: "None", title: "delta2pipe -nodf" },
          ]}
          onValue={(v) => edit((s) => withOptions(s, { digitalFilter: v === "df" }))}
        />
      ),
    });
  }
  if (spec.dims.length === 3) {
    rows.push({
      label: "Pseudo-3D Loop",
      body: (
        <>
        <Radios
          name="loop"
          value={String(seriesAxis(spec))}
          choices={[
            { value: "1", label: "Inner (Y)", title: "A series of 2D planes (relaxation, CEST, titration ...): every plane was recorded before the next increment" },
            { value: "2", label: "Outer (Z)", title: "A series of 2D planes, one recorded after the other" },
            { value: "0", label: "None", title: "An ordinary 3D" },
          ]}
          onValue={(v) => edit((s) => withSeries(s, Number(v) as SeriesAxis))}
        />
        {seriesAxis(spec) !== 0 && <span style={styles.muted}>{spec.dims[seriesAxis(spec)]!.n} planes</span>}
        </>
      ),
    });
  }
  return (
    <div style={styles.choices}>
      {rows.map(({ label, body }) => (
        <div key={label} role="radiogroup" aria-label={label} style={{ display: "contents" }}>
          <span>{label}</span>
          <div style={styles.radios}>{body}</div>
        </div>
      ))}
      <span>After Conversion</span>
      <label style={styles.inline} title="Opens the converted data in the Spectrum view with the processing panel">
        <input type="checkbox" checked={openAfter} onChange={(e) => onOpenAfter(e.target.checked)} />
        Open in Process Mode
      </label>
    </div>
  );
}

const SIZES = [2048, 1024, 512, 256, 128, 64, 32, 2, 1];
const LABELS = ["HN", "H", "H-acq", "H-ind", "HA", "HAHB", "N", "CO", "CA", "CACB", "C", "1H", "13C", "15N", "31P", "TAU", "ID"];

/** The parameter table: one row for each parameter, one column for each axis. */
function AxisTable() {
  const { spec, changed } = useForm();
  const bruker = spec.vendor === "bruker";
  const marked = spec.dims.some((_, i) => AXIS_ENTRIES.some((e) => isDerived(bruker, i, e.key) && !changed.has(`dims.${i}.${e.key}`)));
  return (
    <div style={styles.tableWrap}>
      <table aria-label="Dimensions">
        <thead>
          <tr>
            <td />
            {spec.dims.map((_, i) => (
              <th key={i} scope="col">
                {AXIS_NAMES[i]!.toLowerCase()}-axis
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {AXIS_ENTRIES.map(({ key, name, unit, flag, title }) => (
            <tr key={key}>
              <th scope="row" title={title}>
                {name}
                {unit && ` ${unit}`}
                <span className="spex-flag">{flag}</span>
              </th>
              {spec.dims.map((d, i) => (
                <td key={i}>
                  <AxisEntry dim={d} index={i} entry={{ key, flag, title }} derived={isDerived(bruker, i, key)} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {marked && (
        <p style={styles.legend}>
          <span style={styles.derived}>Highlighted</span> entries are worked out from other parameters: please check them.
        </p>
      )}
    </div>
  );
}

/** The entries `bruker` marks as uncertain (nih.tcl): the centers, and the other axes' widths and frequencies. */
function isDerived(bruker: boolean, index: number, key: keyof ConversionDim): boolean {
  return bruker && (key === "carPpm" || (index > 0 && (key === "swHz" || key === "obsMhz")));
}

function AxisEntry({
  dim,
  index,
  entry: { key, flag, title },
  derived,
}: {
  dim: ConversionDim;
  index: number;
  entry: { key: keyof ConversionDim; flag: string; title: string };
  derived: boolean;
}) {
  const { spec, inspected, edit, setDraft } = useForm();
  const readDim = inspected?.dims[index] ?? null;
  const set = (patch: Partial<ConversionDim>) => edit((s) => withDim(s, index, patch));
  const shared = { path: `dims.${index}.${key}`, name: `${AXIS_NAMES[index]} ${flag}`, title, derived };
  if (key === "mode") {
    return (
      <SelectEntry
        {...shared}
        value={dim.mode}
        choices={plain(axisModes(index, dim.mode))}
        onValue={(mode) => set({ mode: mode as ConversionAxisMode })}
      />
    );
  }
  if (key === "label") {
    return (
      <TextEntry
        {...shared}
        value={dim.label}
        choices={plain(LABELS)}
        onValue={(label) => set({ label })}
        onPick={(label) => (label === "TAU" || label === "ID" ? edit((s) => asCount(s, index, label)) : set({ label }))}
      />
    );
  }
  if (key === "swHz" || key === "obsMhz" || key === "carPpm") {
    const choices = valueChoices(spec, key, readDim);
    return (
      <NumberEntry
        {...shared}
        value={dim[key]}
        // By place: two parameters often hold the same value.
        choices={choices.map(({ label }, i) => ({ value: String(i), label }))}
        onPick={(i) => {
          const { patch } = choices[Number(i)]!;
          for (const entry of Object.keys(patch)) {
            setDraft(`dims.${index}.${entry}`, null);
          }
          set(patch);
        }}
        onValue={(v) => set({ [key]: v })}
      />
    );
  }
  if (spec.interleave && index === 1) {
    // Each experiment has its share of the rows, which the section above sets.
    const rows = Math.floor(spec.interleave.rows / spec.interleave.names.length);
    return (
      <NumberEntry
        {...shared}
        title="Of each experiment: from the rows to split under Interleaved"
        value={key === "t" ? Math.floor(rows / 2) : rows}
        disabled
        onValue={() => undefined}
      />
    );
  }
  const read = readDim?.[key];
  const common = key === "t" ? [convertedSize(dim), Math.floor(convertedSize(dim) / 2)].filter((n) => n > 0) : SIZES;
  const asRead = read === undefined ? [] : [{ value: String(read), label: `${read} (as read)` }];
  return (
    <NumberEntry
      {...shared}
      value={dim[key]}
      choices={[...asRead, ...plain(common.filter((v) => v !== read))]}
      onValue={(v) => set({ [key]: v })}
    />
  );
}
