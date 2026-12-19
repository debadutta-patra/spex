# Phase of an extracted slice

Checks that a slice's phase maps to the script's `PS` when `EXT` kept only
part of the transformed vector (`slice-overlay.test.ts`, "phase of an
extracted slice").

`PS` runs right after `FT`, over all `NDFTSIZE` points; `EXT -x1 3% -xn 47%`
then keeps points 32–482 (`NDX1` 32) of 1024. A script's `PS -p1` therefore
spreads over 1024 points, while the 451-point slice shows only part of it.

Made from the drb2d1 HSQC FID (the data of
`crates/spex-runner/tests/data/proc_script/`, converted copy at
`~/spex-try/hsqc/test.fid`) with NMRPipe 2026.002.18.29:

```
process.csh ref.ft2  -98  0 0 0   # correctly phased
process.csh x1.ft2   -98 30 0 0   # X P1 off by +30
```

| File | Contents |
| --- | --- |
| `row81_ref.f32` | Row 81 (0-based) of `ref.ft2`, 451 little-endian `f32` |
| `row81_xp1_30.f32` | The same row of `x1.ft2` |

Header of both: X `NDX1` 32, `NDXN` 482, `NDFTSIZE` 1024, SW 3303.2227 Hz,
ORIG 3072.1741 Hz, OBS 600.237 MHz.
