# Projection references (P1-24)

2D projections that `crates/spex-core/tests/projection_parity.rs` compares
`spex_core::project` against.

| Path | What |
| --- | --- |
| `hnco_cut/test%03d.ft3` | A cut of the processed HNCO (`~/spex-try/hnco/ft`, 1024 x 64 x 256): X points 201-296 (the amide peaks), Y 1-32, Z 1-24, each `EXT -sw`. Real, 96 x 32 x 24. |
| `ref/<set>/skyline/proj{XY,XZ,YZ}.dat` | Skyline projections of `cube3d` (`../cube3d`) and `hnco_cut`. |
| `ref/<set>/sum/proj{XY,XZ,YZ}.dat` | Unscaled sums of the same. |
| `ref/hnco_cut/proj3d-sum{,-abs}/proj{XY,XZ,YZ}.dat` | `proj3D.tcl`'s own `-sum` and `-sum -abs` output for the cut (see below). |
| `generate.csh` | The script that made the others. |

## How the references were made

nmrDraw's 3D script ends with `proj3D.tcl -in ft/test%03d.ft3 -axis -outDir
ftproj`. `proj3D.tcl` (and `proj4D.tcl`) run under `nmrWish`, which spex
never runs, so the references come from 64-bit tools only: `xyz2pipe` and
`pipe2xyz` turn the cube so the projected axis is the plane axis, then
`addNMR` folds the planes in order (`-max` for skyline, `-add` for sum), and
`nmrPipe -fn TP` turns the YZ result. Never nmrDraw or nmrWish.

```bash
csh -f generate.csh . . ~/spex-try/hnco/ft/test%03d.ft3 /softwares/nmrpipe
```

(pass `None` instead of the HNCO template to reuse the committed cut).

## What `proj3D.tcl` writes, read from its own output

`proj3D.tcl`'s output from earlier nmrDraw sessions was compared with spex's
by `SPEX_PROJ3D_REF=<folder> [SPEX_PROJ3D_IN=<template>] [SPEX_PROJ3D_OUT=<dir>]
cargo test -p spex-core --test projection_parity proj3d`. Every file was
identical, header and data, on six real data sets (2026-12-18):
DRB2D1D2/52 `ft` and `smile` (NUS) to `ftproj`/`nusproj`; DRB71/38 `smile`
(a `%04d` series); and three DnaK methyl spectra (`smile` to `ftproj`). From
these:

- **Skyline** keeps, at each point, the value of largest magnitude along the
  projected axis, with its sign. This is `addNMR -max` ("MaxAbs, Retaining
  Sign"), not the plain maximum: on DRB2D1D2/52 the plain maximum differs from
  `projXY.dat` by half the data range.
- **Header:** the first plane's, with `FDDIMCOUNT 2`, `FDF3SIZE 0`,
  `FDF4SIZE 0`, `FDFILECOUNT 1`, `FDSIZE`/`FDSPECNUM` set to the plane, and
  `FDDIMORDER` naming the kept axes first, then the projected one, as the
  script passes them to `readROI` (XY `2 1 3 4`, XZ `2 3 1 4`, YZ `1 3 2 4`).
  `FDMIN`/`FDMAX` and the rest are the first plane's, unchanged.

`proj3D.tcl` and `proj4D.tcl` were also run once by hand, outside spex, with
the user's go-ahead (2026-12-23), on `cube3d`, `hnco_cut` and a synthetic 4D:

- **`-sum`** with `-scale` (the default) divides by the number of points
  added; with a region (`-z1 1 -zn 4`), by the points of that region. The
  header is the skyline's.
- **`-abs`** is the absolute value of the finished projection: of the sum, not
  a sum of absolute values. For a skyline the two are the same.
- **4D** data gives six files, a sum divided by the product of the two
  projected sizes.

`ref/hnco_cut/proj3d-sum` and `proj3d-sum-abs` are that run's `-axis -sum` and
`-axis -sum -abs` files, unchanged. (`cube3d` does not serve for this: its
generated headers leave fields at 0 that NMRPipe fills in when it reads them.)

Not observed, so taken from the scripts' text: transposed data
(`FDTRANSPOSED`) is projected in the FID's orientation and written with
`FDTRANSPOSED 0`.
