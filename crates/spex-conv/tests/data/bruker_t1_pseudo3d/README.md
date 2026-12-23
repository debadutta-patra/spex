# bruker_t1_pseudo3d

NMRPipe demo `t1` (public demo data): a 15N TROSY T1 series, 600 MHz,
TopSpin 4.0.3, 10 delays recorded as the inner loop (`aqseq 312`).
`acqus`, `acqu2s`, `acqu3s`, `vdlist` and `fid.com` are unchanged; `fid.com`
was written by NMRPipe's `bruker`.

`pulseprogram` keeps only the line the conversion reads. `ser` keeps the
first 4 of 128 15N records, 10 FIDs of 4096 bytes each.
