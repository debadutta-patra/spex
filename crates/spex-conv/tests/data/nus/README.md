# NUS references (P1-27)

Cuts of NMRPipe 12.6 outputs made by hand on 2026-12-18 (`docs/specs/P1_NUS.md` §0), kept
full size in `~/spex-try/nus-ref/` (see its README). `make_cuts.py` makes these cuts: every
vector keeps its first 2 complex X points (`FDSIZE` = 2), nothing else changes, so spex's
output on a cut input must equal the cut of NMRPipe's, byte for byte.

- `hnca_cut/`: the NMRPipe NUS demo HNCA (`demo/nus/bmr30722/hnca`): `nuslist`, the first
  plane of the expanded FID (`nusExpand.tcl -mode bruker`, then `bruk2pipe | pipe2xyz`), and
  8 of the 128 planes of its mask (`xyz2pipe -in fid/test%03d.fid -noWr | nusExpand.tcl -mask
  -noexpand -mode pipe -sampleCount 512 -avg -off 0 -in stdin -out mask/test%03d.fid
  -sample nuslist`).
- `hsqc_resample_cut/`: `nmrDraw -process -fid test.fid -resample` on the drb2d1 HSQC:
  `resampleNMR.com` wrote `nuslist_us` (`fakeNUS.com -nus 1.0`), then `nusCompress.tcl -mode
  pipe -nocompress -in test.fid -sample nuslist_us -out nus.fid -mask mask.fid`.

`tests/nus_reference.rs` checks them, and the full-size files when `SPEX_NUS_REF` points at
`~/spex-try/nus-ref`.
