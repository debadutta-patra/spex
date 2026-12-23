# proc_parm fixtures

nmrDraw's own parameter files and scripts, for `spex_runner::proc_parm`
(ticket `P1-23`). Written on 2026-12-16 by the 64-bit nmrDraw 12.6 (Rev
2026.002.18.29), run **by hand** on a hidden X display (Xvfb `:99`, driven
by `xdotool`), as `nmrDraw -process -fid test.fid -in test.fid`, in scratch
copies of the `drb2d1` HSQC (`test.fid`), the same FID relabelled `H1`
(`sethdr -xLAB H1`: nmrDraw's non-HN defaults), a 1D FID made from its
first increment, and the HNCO (`fid/test%03d.fid`). spex never runs nmrDraw
(invariant 1); these files are the record of what it does.

For each probe `NAME`:

- `NAME.procParm.txt`: Settings ▸ **Save Parameters** after setting the
  panel. The panel was not reset between probes, so each file is the whole
  panel state at that point, not one change from the defaults.
- `NAME.com`: the script **Update Script** wrote (nmrDraw's `nmr_ft.com`).
- `NAME.args`: the `basicFT%d.com … -append -list -noexec` line nmrDraw ran,
  captured with a wrapper `basicFT2.com`/`basicFT3.com`/`basicFT1.com` first on
  `PATH` that logged its arguments and then ran the real script.

| Probe | What was set |
|---|---|
| `sol0_auto` … `sol3_none` | X Solvent Filter menu entries 0–3 |
| `xbase0` … `xbase5` | X Baseline Correction entries 0–5 (HN data) |
| `h1_default`, `h1_sol`, `h1_solnone`, `h1_base0/1/5` | the same on H1-labelled data (non-HN defaults) |
| `yft_neg`, `yft_alt`, `yft_negalt` | Y FT Reverse, Rotate Halves, both |
| `ylp_fb` | Use Y-Axis Linear Prediction, mode `fb` |
| `ylpm90_mode1` … `mode4` | LP mode entries with Y P0/P1 = -90 180 |
| `ylpmir_00`, `_900`, `_m900`, `_45180`, `_180360` | LP `mir` with Y P0/P1 = 0 0, 90 0, -90 0, -45 180, -180 360 |
| `xfields`, `yfields` | every X (then Y) number field typed |
| `extrap1` … `extrap6` | Special ▸ NUS-Style Extrapolation entries 1–6 |
| `aux_options` | Special ▸ Other Options `-scaleTo 100` |
| `d1_default` | the 1D panel's defaults |
| `hnco_default`, `hnco_yz`, `hnco_zlp`, `hnco_xauto` | 3D: defaults, Exchange Y and Z Axis, Z LP, X P0 Auto |
| `readback` | Settings ▸ **Read Parameters** of a hand-written file (`readback.procParm.txt`, FT Script `my_ft.com`), then Update Script |

The menu index numbers these settle are in `src/proc_parm.rs` and in
`docs/specs/P1_PROC_PARITY.md` §5.3. `tests/proc_parm_fixtures.rs` checks
that every file round-trips through `ProcParm` and that the parameters spex
reads from it emit nmrDraw's script, apart from the differences listed
there (NUS extrapolation, Other Options, SOL entry 3, Y baseline on 2D).
