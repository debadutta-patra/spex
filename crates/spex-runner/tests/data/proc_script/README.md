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

3. The FID headers the defaults are derived from are the first 2048 bytes of
   each input: `head -c 2048 test.fid > hsqc_test.fid.hdr`, the same for
   `h1.fid` (`hsqc_h1.fid.hdr`) and `fid/test001.fid` (`hnco_test001.fid.hdr`).

`tests/proc_script_fixtures.rs` checks that `emit` writes each script apart
from comments, and that `parse` followed by `emit` gives it back.
