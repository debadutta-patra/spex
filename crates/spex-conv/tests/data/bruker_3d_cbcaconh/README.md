# bruker_3d_cbcaconh

From the NMRPipe demo data set `cbcaconh` (3D CBCA(CO)NH, XWIN-NMR, 2010).
`acqus`, `acqu2s` and `fid.com` are unchanged; the binary `acqu1s` stub is
left out. `ser` keeps Y records 0-7 of Z increments 0-3 (4096 bytes each,
Y inner, 82 Y records per Z increment in the original).

The parameter files describe a pseudo-2D (`PARMODE=1`, no `acqu3s`,
`acqu2s TD=6232` = 82 x 76 FIDs), so the 3D layout exists only in the
demo's hand-written `fid.com`. There is no `FnMODE` (it predates the
parameter), so this set does not cover `P1-11`.
