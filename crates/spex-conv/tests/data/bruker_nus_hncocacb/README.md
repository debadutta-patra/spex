# bruker_nus_hncocacb

A 3D NUS HN(CO)CACB (TopSpin 4.1.1, 924 of 24 x 110 increments, `FnMODE=6`
in 15N), from the user's lab. `acqus`, `acqu2s`, `acqu3s`, `nuslist` and
`fid.com` are unchanged; `fid.com` was written by NMRPipe's `bruker` GUI and
expands the data with `nusExpand.tcl`, which spex replaces with
`spex_conv::nus::expand_bruker`. The 30 MB `ser` is not stored: tests write a
synthetic one, and the byte-for-byte check against `nusExpand.tcl`'s
`ser_full` runs where `test-data/NUS/HNcocaCB` holds the original.
