# nmrDraw 12.6 probes, 2026-12-19

Run by hand on Xvfb `:99` for `P1-32` (`docs/specs/P1_CLOSEOUT.md` §5). The full outputs,
`nus.fid` and `mask.fid` among them, are kept in `~/spex-try/nus-ref/probes-2026-12-19/`.
These are its text files, plus the small `profY.dat` and two FID headers.

- `nus-ist/`: the demo HNCA in NUS mode (`-nus -mask -sample`), X baseline Order 2, NMRPipe
  IST, Extrapolate on; Update, then Settings ▸ Save Parameters (`procParm.txt`).
  `test001.fid.hdr` is the first 2,048 bytes of its `fid/test001.fid`.
- `nus-rist-noext/`: the same with NMRPipe RIST and Extrapolate off.
- `rs-start/`: the drb2d1 HSQC with `-process -fid test.fid -resample`: what start-up wrote
  (`resample.log`, `profY.dat`, `nuslist_us`) and nmrDraw's console (`nmrdraw.log`).
  `test.fid.hdr` is the first 2,048 bytes of its `test.fid`.
- `rs-ist/`: Update in resampling mode, IST, Extrapolate on (`nmr_ft.com`, `nmr_nus.com`).
- `rs-ist-noext/`: the same with Extrapolate off.
- `proc1d-args.log`: the arguments nmrDraw passed to a local `proc1d.com` on `p` (Auto
  Process 1D): FID row, FID column, then `test.ft2` row and column.
