// The spec spex-service returns for fixtures/golden/bruker_2d (shared by the tests).
import type { ConversionSpec } from "@spex/protocol";

export function bruker2dSpec(): ConversionSpec {
  return {
    vendor: "bruker",
    input: "./ser",
    output: "./test.fid",
    dims: [
      { n: 256, t: 128, mode: "DQD", swHz: 11160.7142857143, obsMhz: 800.1337606, carPpm: 4.699998750261833, label: "HN" },
      { n: 32, t: 16, mode: "Echo-AntiEcho", swHz: 2432.794, obsMhz: 81.0859674, carPpm: 118.00523956071322, label: "15N" },
    ],
    aq2d: "Complex",
    options: {
      vendor: "bruker",
      bigEndian: false,
      digitalFilter: { decim: "2000", dspfvs: "20", grpdly: "67.9841766357422" },
      float64: false,
    },
    nus: null,
    notes: [],
  };
}

// A pseudo-3D: 4 planes recorded as the inner loop.
export function brukerSeriesSpec(): ConversionSpec {
  const base = bruker2dSpec();
  return {
    ...base,
    output: "./fid/test%03d.fid",
    dims: [
      base.dims[0]!,
      { n: 4, t: 4, mode: "Real", swHz: 4, obsMhz: 1, carPpm: 0, label: "Tau" },
      base.dims[1]!,
    ],
    tauList: [20, 600, 100, 20],
  };
}

/** An ordinary 3D: ¹H, ¹⁵N and ¹³C, 256 × 8 × 32 points. */
export function bruker3d(): ConversionSpec {
  const base = bruker2dSpec();
  return {
    ...base,
    output: "./fid/test%03d.fid",
    temperature: 298,
    dims: [
      base.dims[0]!,
      { ...base.dims[1]!, n: 8, t: 4 },
      { n: 32, t: 16, mode: "States-TPPI", swHz: 14000, obsMhz: 201.2, carPpm: 44.7, label: "13C" },
    ],
  };
}
