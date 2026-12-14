# bruker_2d_gb3

From the NMRPipe demo data set `gb3` (2D 1H-15N HSQC, TopSpin, `FnMODE=5`).
`acqus`, `acqu2s` and `fid.com` are unchanged. `ser` keeps the first 8 of
340 records (14336 bytes each).

The demo's `fid.com` comes from `conv.tcl` in its default mode (carriers from
the water shift, a `MULT` scaling stage), not the `-topspin -nouseH2O
-noscale` mode spex follows. `conv_reference.rs` accounts for both
differences.
