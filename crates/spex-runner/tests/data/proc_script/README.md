# proc_script fixtures

References for `spex_runner::proc_script` (ticket `P1-16`), written once by
NMRPipe 2026.007.17.28 (`linux239_64`) outside spex, from the `drb2d1`
backbone data set (600 MHz, the user's lab; the raw data is not in the
repository).

## How they were made

1. Copies of `N-HSQC/{acqus,acqu2s,ser}` and `HNCO/{acqus,acqu2s,acqu3s,ser}`
   were converted with the `fid.com` that spex emits for them (identical to
   `crates/spex-conv/tests/data/bruker_drb2d1_{hsqc,hnco}/fid.com` without the
   trailing `nmrDraw` comment), giving `test.fid` and `fid/test%03d.fid`.
2. After `source $NMRBASE/com/nmrInit.linux239_64.com`, in the HSQC directory:

   ```csh
   basicFT2.com -in test.fid -out test.ft2 -noexec -script hsqc_default.com
   basicFT2.com -in test.fid -out test.ft2 -xP0 -98.0 -xZFARG zf=2,auto \
       -yZFARG zf=2,auto -yFTARG alt -noexec -script hsqc_phased.com
   basicFT2.com -in test.fid -out test.ft2 -xAPOD GM -xQ1 5 -xQ2 10 -xQ3 0.1 \
       -yGOFF 0.1 -yP1 -180 -yFTARG neg,alt -yLP fb,ord=8 -noexec -script hsqc_gm.com
   cp test.fid h1.fid ; sethdr h1.fid -xLAB H1
   basicFT2.com -in h1.fid -out h1.ft2 -noexec -script hsqc_h1.com
   ```

   and in the HNCO directory (`-noclean`: spex keeps the `ft2/` intermediate
   instead of running `/bin/rm`):

   ```csh
   basicFT3.com -in fid/test%03d.fid -noclean -noexec -script hnco_default.com
   basicFT3.com -in fid/test%03d.fid -out ft/test%03d.ft3 -xP0 92.0 \
       -xZFARG zf=2,auto -yZFARG zf=2,auto -zZFARG zf=2,auto -zFTARG alt \
       -yLP fb -zP1 360 -yz -xEXTX1 5% -noclean -noexec -script hnco_lp.com
   ```

   and for `-xP0 Auto` (ticket `P1-20`; the `-apArgs` options are written in
   the order spex emits them):

   ```csh
   # HSQC
   basicFT2.com -in test.fid -out test.ft2 -xP0 Auto -apOrd 1 \
       -apArgs apMode=balance,apy1=120.0ppm,apyn=114.0ppm,apBDX=0.2ppm,apxELB=2,apWindow=4%,apsx1=4.9ppm,apsxn=4.6ppm,apxP0First=-180,apxP0Last=180 \
       -yFTARG neg,alt -yP0 -90 -yP1 180 -noexec -script hsqc_auto_args.com
   # HNCO
   basicFT3.com -in fid/test%03d.fid -xP0 Auto -noclean -noexec -script hnco_auto.com
   basicFT3.com -in fid/test%03d.fid -xP0 Auto -apOrd None -apzPlane 3 \
       -noclean -noexec -script hnco_auto_z.com
   basicFT3.com -in fid/test%03d.fid -xP0 Auto -apOrd 2 -apxz -apyPlane 7 \
       -apArgs apMode=rms,apx1=10%,apxn=40%,apbx1=9.5ppm,apbxn=9.0ppm,apxP0Step=0.5 \
       -zFTARG alt -zP0 -90 -zP1 180 -xP1 10 -noclean -noexec -script hnco_auto_xz.com
   ```

   and for `P1-23` (1D, 4D and pseudo-3D; the 1D FID is the HSQC's first
   increment, `bruk2pipe … -ndim 1`; the 4D input is a header-only 4D made
   from the HNCO `ser` with `-xN 1024 -yN 40 -zN 6 -aN 22` and labels
   `HN 15N 13C CA`, read as `fid/test%03d%03d.fid`):

   ```csh
   basicFT1.com -in test.fid -out test.ft1 -noexec -script h1d_default.com
   basicFT1.com -in test.fid -out test.ft1 -xP0 Auto -noexec -script h1d_auto.com
   basicFT1.com -in test.fid -out test.ft1 -xSOL POLY,time -xBASEARG NULL -xFTARG neg \
       -xC1 1.0 -xAPOD EM -xQ1 2 -noexec -script h1d_opts.com
   basicFT1.com -in test.fid -out test.ft1 -xP0 Auto -apOrd 2 -apWindow 4% -apxELB 3 \
       -apArgs apMode=rms,apx1=10ppm,apxn=6ppm -noexec -script h1d_auto_args.com
   basicFT4.com -in fid/test%03d%03d.fid -noclean -noexec -script h4d_default.com
   basicFT4.com -in fid/test%03d%03d.fid -noexec -script h4d_clean.com
   basicFT4.com -in fid/test%03d%03d.fid -xP0 Auto -noclean -noexec -script h4d_auto.com
   basicFT4.com -in fid/test%03d%03d.fid -yLP fb -zLP fb,ord=8 -aLP fb \
       -noclean -noexec -script h4d_lp.com
   basicFT4.com -in fid/test%03d%03d.fid -ya -yFTARG neg,alt -aP1 180 \
       -noclean -noexec -script h4d_ya.com
   basicFT4.com -in fid/test%03d%03d.fid -yz -noclean -noexec -script h4d_yz.com
   basicFT4.com -in fid/test%03d%03d.fid -yBASEARG POLY,auto,ord=1 \
       -zBASEARG POLY,auto,ord=0 -aBASEARG POLY,auto,ord=2 -xBASEARG NULL \
       -noclean -noexec -script h4d_base.com
   basicFT4.com -in fid/test%03d%03d.fid -xP0 Auto -apOrd 1 -zPlane 2 -aPlane 3 \
       -apArgs apMode=rms -zLP fb -noclean -noexec -script h4d_auto_planes.com
   # HNCO as a series of 2D planes (written as p2_pseudo*.com, then renamed)
   basicFT2.com -in fid/test%03d.fid -pseudo3D -noexec -script hnco_pseudo3d.com
   basicFT2.com -in fid/test%03d.fid -pseudo3D -xP0 Auto -noexec -script hnco_pseudo3d_auto.com
   ```

   and for `basicFT2.com -xy` (spec §5.7; written 2026-12-18 from a copy of
   the same `fid/` with `PATH` led by a `prettyPrintCmnd.tcl` stand-in that
   prints the comment, and `nmrWish`/`nmrDraw`/`readROI` tripwires that
   were not reached, so nmrWish never ran; `HOME` was an empty directory):

   ```csh
   basicFT2.com -in fid/test%03d.fid -xy -noexec -script hnco_xy.com
   basicFT2.com -in fid/test%03d.fid -out xy.ft2 -xy -zPlane 3 -xP0 92.0 \
       -noexec -script hnco_xy_z3.com
   basicFT2.com -in fid/test%03d.fid -xy -xP0 Auto -noexec -script hnco_xy_auto.com
   basicFT2.com -in fid/test%03d.fid -xy -noclean -noexec -script hnco_xy_noclean.com
   basicFT2.com -in fid/test%03d.fid -xy -zPlane 3 -xP0 Auto -apOrd 1 \
       -noexec -script hnco_xy_z3_auto.com
   basicFT2.com -in fid/test%03d.fid -xy -tmpPrefix xyplane -yFTARG alt \
       -noexec -script hnco_xy_tmp.com
   basicFT2.com -in fid/test%03d.fid -xz -noexec -script hnco_xz.com
   ```

   and for `-xz`/`-xa` (P1-31, 2026-12-19, the same way; `hnco_xz.com`
   above was not modelled before P1-31). The 4D ones ran in a folder of
   `fid/test%03d%03d.fid` files that hold only `h4d_test001001.fid.hdr`
   (`-noexec` reads headers only):

   ```csh
   basicFT2.com -in fid/test%03d.fid -xz -yPlane 2 -xP0 Auto -noexec -script hnco_xz_y2_auto.com
   basicFT2.com -in fid/test%03d.fid -xz -yPlane 3 -noclean -noexec -script hnco_xz_y3.com
   basicFT2.com -in fid/test%03d%03d.fid -xa -yPlane 2 -zPlane 3 -noexec -script h4d_xa.com
   basicFT2.com -in fid/test%03d%03d.fid -xz -yPlane 3 -aPlane 2 -xP0 Auto \
       -noexec -script h4d_xz_auto.com
   ```

   NMRPipe names the scratch plane `tmp<pid>.fid`; the tests take each
   fixture's name. The pseudo-3D scripts end with `copyTau.com`, which spex
   now writes too.

3. The FID headers the defaults are derived from are the first 2048 bytes of
   each input: `head -c 2048 test.fid > hsqc_test.fid.hdr`, the same for
   `h1.fid` (`hsqc_h1.fid.hdr`), `fid/test001.fid` (`hnco_test001.fid.hdr`),
   the 1D `test.fid` (`h1d_test.fid.hdr`) and `fid/test001001.fid`
   (`h4d_test001001.fid.hdr`).

`tests/proc_script_fixtures.rs` checks that `emit` writes each script apart
from comments, and that `parse` followed by `emit` gives it back.

## nmrDraw's own output (for `P1-20` and `P1-23`)

Written on 2026-12-16 by the 64-bit nmrDraw 12.6 (Rev 2026.002.18.29), run
by hand on a hidden X display (`nmrDraw -process -fid test.fid -rephase
-in test.fid`) in a copy of the same HSQC directory. spex never runs nmrDraw.

- `hsqc_nmrdraw_auto.com`: the panel's defaults with X P0 set to `Auto` from
  the P0/P1 preset menu, then **Update Script** (nmrDraw names it
  `nmr_ft.com`). Executing it gave `xP0 = -98.0`, the value in
  `hsqc_phased.com`.
- `hsqc_nmrdraw_procParm.txt`: Settings ▸ **Save Parameters** with the
  panel's defaults (X P0 still `0.0`).

The panel's other menus and fields, one nmrDraw parameter file and script
per menu entry, are in `../proc_parm/` (ticket `P1-23`).
