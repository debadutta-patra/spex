# Auto-phase references (P1-19)

`phaseNMR` results that `crates/spex-core/tests/autophase_parity.rs` and
`packages/spex-dsp-wasm/test/dsp.test.ts` replay through `dsp::autophase`.

| File | What |
| --- | --- |
| `syn_a.ft1`, `syn_b.ft1`, `syn_c.ft1` | Synthetic real 1D lines from `make_synthetic.py` (P0 37, -120 with offset and tilt, 160 with one negative line); `synthetic.tsv` lists their parameters. |
| `hsqc_band.ft2` | Rows 170-201 of the drb2d1 HSQC after `basicAutoPhase.com`'s interim `basicFT2.com` (real, 1024 x 32). |
| `hnco_plane.ft2` | The HNCO's first 1H-15N plane (`bruk2pipe`, then the same interim; real, 1024 x 64). |
| `results.tsv` | One `phaseNMR -verb` run per line: input file, flags, and its output line (`p0 p1 ... ix1 .. ixn .. iy1 .. iyn .. score`). |
| `results_full.tsv` | The six metrics on the whole HSQC plane with `basicAutoPhase.com`'s settings; `-sumNeg` gives -98, as nmrDraw does. |
| `hsqc_full.ft2` | That whole plane (2 MB). Git-ignored: `generate.csh` writes it when given the FID, and the whole-plane test runs only then. |

Regenerate (64-bit NMRPipe only; never nmrDraw or nmrWish):

```bash
csh -f generate.csh . . ~/spex-try/hsqc/test.fid /softwares/nmrpipe ~/spex-try/hnco
```

(either data set may be `None`: the committed plane is then reused), or let the test do it in a temporary folder and compare:

```bash
SPEX_NMRPIPE=1 cargo test -p spex-core --test autophase_parity live -- --nocapture
```

Notes on `phaseNMR` the script relies on: region flags default to `"0"`,
which folds to the last point, so every run names its regions; a flag given
twice counts at its first place; `-xP0Step` and the other extras are
therefore placed before the shared range flags.
