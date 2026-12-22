# NMRPipe Binary (`FDATA`) & Table (`GDB`) Format Reference

Agents MUST use the exact 0-based indices and formulas in this document when implementing `crates/spex-core` and `packages/spex-canvas`. Do not guess offsets from memory.

---

## 1. Binary File Structure

Every NMRPipe file consists of:
1. **Header:** Exactly **512 IEEE 754 32-bit floats** (`2,048` bytes).
2. **Data Payload:** Immediately follows byte `2048` as contiguous IEEE 754 32-bit floats.

### Endianness Detection
Read 0-based float index `2` (`FDFLTORDER`, bytes `8..12`):
- If little-endian `f32` $\approx 2.345$ (`|val - 2.345| < 1e-3`): file is **little-endian**.
- If big-endian `f32` $\approx 2.345$: file is **big-endian** (byte-swap every 4-byte float on read).
- Otherwise: return `CoreError::InvalidHeader`.

---

## 2. Authoritative `FDATA` Header Indices (0-Based Float Offsets)

Derived from NMRPipe's `fdatap.h` (checked against `$NMRBASE/nmruser/fdatap.h` of the `linux239_64` release):

### Global File & Dimension Metadata
| Constant | 0-Based Index | Type / Meaning |
| :--- | :---: | :--- |
| `FDMAGIC` | `0` | Must be `0.0` |
| `FDFLTFORMAT` | `1` | IEEE float format magic (`0xeeeeeeee`) |
| `FDFLTORDER` | `2` | Byte-order check (`2.345`) |
| `FDDIMCOUNT` | `9` | Number of dimensions (`1`, `2`, `3`, or `4`) |
| `FDFILECOUNT` | `442` | Number of files in a multi-file 3D/4D dataset |
| `FDPIPEFLAG` | `57` | Dimension code of the data stream; non-zero means a single-file multidimensional stream |
| `FDCUBEFLAG` | `447` | Non-zero if 3D/4D data is stored as a single contiguous cube |
| `FDDIMORDER1` | `24` | **Dimension code** stored in physical X (`2`=F2/direct, `1`=F1, `3`=F3, `4`=F4) |
| `FDDIMORDER2` | `25` | Dimension code stored in physical Y |
| `FDDIMORDER3` | `26` | Dimension code stored in physical Z |
| `FDDIMORDER4` | `27` | Dimension code stored in physical A |
| `FDTRANSPOSED` | `221` | `1` if the data has been transposed (`TP`), else `0` |
| `FDSIZE` | `99` | Number of points (real or complex) along physical X, whatever dimension is stored there |
| `FDSPECNUM` | `219` | NMRPipe's count of 1D vectors along physical Y. **Depends on X's quadrature** (§4 sizing rule): stored rows (real and imaginary counted together) when X is complex or Y is real; **complex Y points** (half the stored rows) when X is real and Y complex |
| `FDF3SIZE` | `15` | Size of **physical Z** (not of dimension code 3) in stored planes: a complex Z counts its imaginary planes too, whatever X's quadrature |
| `FDF4SIZE` | `32` | Size of **physical A** (not of dimension code 4) in stored cubes: a complex A counts its imaginary cubes too, whatever X's quadrature |
| `FDSLICECOUNT0` | `443` | Stream vector count, low part: total = `FDSLICECOUNT0 + MAX_NMR_SIZE * FDSLICECOUNT1` |
| `FDSLICECOUNT1` | `446` | Stream vector count, high part (large data) |
| `FDQUADFLAG` | `106` | Global quadrature flag (`1.0` = Real, `0.0` = Complex) |
| `FD2DPHASE` | `256` | 2D acquisition mode (`0`=Magnitude, `1`=TPPI, `2`=States, `3`=Image, `4`=Array) |
| `FDMAX` | `247` | Cached maximum of the real data |
| `FDMIN` | `248` | Cached minimum of the real data |
| `FDSCALEFLAG` | `250` | Non-zero if `FDMIN`/`FDMAX` are valid. `bruk2pipe` sets it but writes the "unset" sentinel `FDMIN = 1e17`, `FDMAX = -1e17`: treat `FDMIN > FDMAX`, non-finite values or magnitudes ≥ `1e16` as no range |
| `FDNOISE` | `153` | Estimated spectral noise level (if populated) |

### Per-Dimension Calibration & Size Indices
NMRPipe stores per-axis parameters by **dimension code**, not by physical axis. The columns below are NMRPipe's `FDF2*`, `FDF1*`, `FDF3*` and `FDF4*` constants.

**Lookup rule:** to calibrate physical axis *k* (X=1, Y=2, Z=3, A=4), read the dimension code *d* = `FDDIMORDERk`, then read the parameter from column F*d*. For untransposed 2D data the order is `2 1` (X holds F2, Y holds F1); after `TP` it is `1 2`. Reading by physical position gives wrong calibration for transposed data.

| Parameter | Meaning | F2 (code 2) | F1 (code 1) | F3 (code 3) | F4 (code 4) |
| :--- | :--- | :---: | :---: | :---: | :---: |
| `NDAPOD` | Valid time-domain points | `95` | `428` | `50` | `53` |
| `NDSW` | Sweep width (Hz) | `100` | `229` | `11` | `29` |
| `NDORIG` | Frequency of last point (Hz) | `101` | `249` | `12` | `30` |
| `NDOBS` | Spectrometer obs freq (MHz) | `119` | `218` | `10` | `28` |
| `NDCAR` | Carrier frequency (ppm) | `66` | `67` | `68` | `69` |
| `NDCENTER` | Center point index | `79` | `80` | `81` | `82` |
| `NDFTFLAG` | `0`=Time (FID), `1`=Freq (FT) | `220` | `222` | `13` | `31` |
| `NDQUADFLAG` | `0`=Complex, `1`=Real | `56` | `55` | `51` | `54` |
| `NDP0` | Zero-order phase (deg) | `109` | `245` | `60` | `62` |
| `NDP1` | First-order phase (deg) | `110` | `246` | `61` | `63` |
| `NDFTSIZE` | Points when the axis was Fourier transformed (`PS` spreads `-p1` over these) | `96` | `98` | `200` | `201` |
| `NDAPODCODE` | Window: 0 none, 1 `SP`, 2 `EM`, 3 `GM`, 4 `TM`, 6 `TRI`, 7 `GMB`, 8 `JMOD` | `413` | `414` | `400` | `405` |
| `NDAPODQ1`–`Q3` | Window parameters, in the order of the function's options (`SP`: `-off -end -pow`) | `415`–`417` | `420`–`422` | `401`–`403` | `406`–`408` |
| `NDX1` | First point kept by `EXT` (1-based; 0 = never extracted) | `257` | `259` | `261` | `263` |
| `NDLABEL` | 8-byte ASCII label (2 floats) | `16`–`17` | `18`–`19` | `20`–`21` | `22`–`23` |

*(Note: sizes are **not** stored per dimension code. The size of physical X is `FDSIZE` (`99`), of Y `FDSPECNUM` (`219`), of Z `FDF3SIZE` (`15`) and of A `FDF4SIZE` (`32`), whichever dimensions are stored there. `FDSIZE` counts points (complex points when X is complex). `FDF3SIZE` and `FDF4SIZE` count stored planes/cubes, so a complex Z or A has half that many complex points. `FDSPECNUM` counts stored rows, except when X is real and Y complex, where it counts complex Y points: see the sizing rule in §4.)*

*(Note: `NDLABEL` stores 8 raw ASCII characters across two consecutive 32-bit slots—do NOT byte-swap ASCII label bytes when reading big-endian files.)*

---

## 3. Axis Calibration Formulas

For an axis with $N$ points (`NDSIZE`), sweep width $\text{SW}$ (`NDSW`, Hz), origin $\text{ORIG}$ (`NDORIG`, Hz), and observe frequency $\text{OBS}$ (`NDOBS`, MHz):

- **Point $i \in [0, N-1]$ to Hz:**
  $$\text{Hz}(i) = \text{ORIG} + \frac{\text{SW}}{N} \cdot (N - 1 - i)$$
- **Point $i$ to ppm:**
  $$\text{ppm}(i) = \frac{\text{Hz}(i)}{\text{OBS}}$$
- **ppm to Point $i$:**
  $$i(\text{ppm}) = (N - 1) - \frac{(\text{ppm} \cdot \text{OBS} - \text{ORIG}) \cdot N}{\text{SW}}$$
- **Time-Domain Point $i$ (`NDFTFLAG == 0`) to Seconds:**
  $$t(i) = \frac{i}{\text{SW}}$$

---

## 4. Storage Layouts & Multi-File Templates

1. **Real 2D Spectrum (`NDQUADFLAG == 1` on X & Y):**
   - Total data floats: $N_x \times N_y$.
   - Row $y$ starts at byte offset `2048 + y * N_x * 4`.
2. **Complex / Hypercomplex 2D Data:**
   - **X-axis complex (`NDQUADFLAG_X == 0`):** Each 1D X-vector is stored as **separated** blocks: $N_x$ real floats followed immediately by $N_x$ imaginary floats (`2 * N_x` floats per vector).
   - **Y/Z/A-axis complex (`NDQUADFLAG_Y == 0`):** Vectors are **interleaved** (even Y-rows are real, odd Y-rows are imaginary). How many rows `FDSPECNUM` describes follows the sizing rule below.
   - **Sizing rule (verified against NMRPipe 12.6, `crates/spex-core/tests/data/nmrpipe/layout/`):** `FDSPECNUM` counts NMRPipe's Y vectors. When X is complex, or Y is real, one vector is one stored row: stored rows = `FDSPECNUM`. When **X is real and Y complex**, one vector is a real row plus its imaginary row: stored rows = `2 * FDSPECNUM`, and `FDSPECNUM` is the complex Y point count. `FDF3SIZE`/`FDF4SIZE` always count stored planes/cubes. So the data holds `FDSIZE * (X complex ? 2 : 1) * storedRows * FDF3SIZE * FDF4SIZE` floats.

     | X | Y | `FDSPECNUM` | Stored Y rows |
     | :--- | :--- | :--- | :--- |
     | complex | complex | stored rows (2 per complex point) | `FDSPECNUM` |
     | complex | real | points | `FDSPECNUM` |
     | real | real | points | `FDSPECNUM` |
     | **real** | **complex** | **complex points** | `2 * FDSPECNUM` |

     Consequences: `FT -di` along X halves `FDSPECNUM` of complex-Y data; `TP` of real-X/complex-Y data gives complex X and doubles it back. `EXT -y1/-yn` counts the same units, so on real-X/complex-Y data `EXT -y1 k -yn k` cuts complex point `k` (two stored rows, `FDSPECNUM = 1`), while on complex-X data it cuts stored row `k`: one complex row of a FID is `EXT -y1 2k-1 -yn 2k`. `FT -di` of a single stored row of complex-Y data writes `FDSPECNUM = 0.5`, a complex Y with no imaginary row; `spex-core` rejects it. `FDSLICECOUNT0`, when NMRPipe sets it, counts the same vectors times the Z and A sizes.
3. **Multi-File 3D/4D Templates:**
   - 3D plane files use 1-based printf masks such as `ft/test%03d.ft3` (`test001.ft3` .. `testNNN.ft3`), where each file contains a complete 512-float header + one 2D XY plane.
   - 4D cube files use two-index masks such as `ft/test%02d%03d.ft4`. The **first** field (`%02d`) indexes physical **A** and the second (`%03d`) indexes physical **Z**, both 1-based.
4. **Single-File Streams (`FDPIPEFLAG` = 1):**
   - One 512-float header followed by every XY plane back to back.
   - Planes are ordered **Z inner, A outer**: plane `z + a * N_z` (with `N_z` = `FDF3SIZE`). A complex Z or A axis interleaves real and imaginary planes the same way a complex Y interleaves rows.
   - Multi-file sets read identically: file `k` (0-based, Z inner, A outer) holds stream plane `k`.

---

## 4a. Processing Conventions (verified against NMRPipe 12.6)

- **`FT`** (complex time data, no `-neg`/`-alt`): $S[k] = \sum_j z[j]\, e^{+2\pi i jk/N}$, then the two halves are swapped so zero frequency lands at point $N/2$ (`spex-core` `dsp::nmr_ft`).
- **`HT`:** `-ps0-0` matches the analytic-signal convention. `-zf` pads to the next power of two before transforming. `-ps90-180` is **not** implemented.
- **`PS`:** applies $z \cdot \exp\big(+i\,(p_0 + p_1 \cdot k/N)\big)$ for point $k \in [0, N-1]$, with $p_0, p_1$ in degrees. Command text is printed as `PS -p0 37.5 -p1 -112.0`, values rounded to 4 decimals (`PsFlags`, and `spex-runner`'s `fmt_phase`).

---

## 5. NMRPipe GDB Table (`.tab`) Format

GDB tables are plain-text files used for peak lists, chemical shifts, relaxation series, and IP/AP assignments:

```text
REMARK Peak list generated by nmrPipe
DATA X_AXIS 1H 1 1024 10.500ppm 5.500ppm
DATA Y_AXIS 15N 1 256 130.000ppm 102.000ppm

VARS   INDEX X_AXIS Y_AXIS X_PPM Y_PPM HEIGHT ASS
FORMAT %5d %9.3f %9.3f %8.3f %8.3f %+e %s

    1   512.340   128.110    8.120  118.450 +1.234e+06 G12N-HN
```

**Parser Requirements (`crates/spex-core/src/gdb.rs`):**
- Preserve all `REMARK` and `DATA` lines verbatim in order on round-trip writes.
- Parse `VARS` column names and `FORMAT` printf specifiers (`%d`, `%f`, `%e`, `%s`) to infer typed `GdbValue` (`Int`, `Float`, `String`).
- Support quoted strings or `None` placeholders in `ASS` / string columns.

### Peak Tables (`P2-01`, `nmrDraw` / `peakHN.tcl` Conventions)

Peak tables produced by `spex` (`crates/spex-core/src/peaks.rs`) follow `nmrDraw`'s `detect.tab` / `peakHN.tcl` schema:

- **`DATA <AXIS>` lines:** For each physical axis (`X_AXIS`, `Y_AXIS`, and `Z_AXIS`/`A_AXIS` in 3D/4D), records the nucleus label, 1-based point range (`1 N`), and ppm bounds (`ppm(0)` to `ppm(N-1)`).
- **Canonical `VARS` columns:**
  - `INDEX` (`%5d`): 1-based peak number.
  - `X_AXIS`, `Y_AXIS` (`Z_AXIS`, `A_AXIS`) (`%8.3f`): **1-based** sub-point coordinates (`0-based + 1.0`).
  - `DX`, `DY` (`DZ`, `DA`) (`%6.3f`): parabolic sub-point offset from the nearest integer point.
  - `X_PPM`, `Y_PPM` (`Z_PPM`, `A_PPM`) (`%8.3f`): chemical shift in ppm computed from `AxisCalibration::point_to_ppm(axis - 1.0)`.
  - `XW`, `YW` (`ZW`, `AW`) (`%7.3f`): full-width at half-maximum in points.
  - `XW_HZ`, `YW_HZ` (`ZW_HZ`, `AW_HZ`) (`%8.3f`): full-width at half-maximum in Hz.
  - `HEIGHT` (`%+e`): signed peak intensity at the interpolated center.
  - `DHEIGHT` (`%+e`): estimated height error (scaled MAD noise).
  - `VOL` (`%+e`): integrated peak box volume (`0.0` when not computed).
  - `TYPE` (`%2d`): peak type code (`1` = detected/valid peak).
  - `ASS` (`%s`): assignment label, or `None` when unassigned.
- Unknown columns and existing `REMARK`/`DATA` headers in user-provided `.tab` files are preserved verbatim on round-trip saves.

---

## 6. Fit and Series Outputs (`P3-02`–`P3-04`)

This section documents the verified GDB `.tab` and binary NMRPipe formats produced by 64-bit NMRPipe 12.6/13.0 quantitative tools (`seriesTab`, `nlinLS`, `modelXY`, `pcaNMR`, `imClassify`) and `ipap.tcl` / `acme2D.M`.

### 6.1 Series Intensity Tables (`seriesTab` / `nlinLS`)

Both `seriesTab` and `nlinLS` append per-plane relative intensity columns to a standard peak table (`INDEX X_AXIS DX X_PPM X_HZ XW XW_HZ X1 X3 Y_AXIS DY Y_PPM Y_HZ YW YW_HZ Y1 Y3 HEIGHT DHEIGHT VOL PCHI2 TYPE ASS CLUSTID MEMCNT`):

- **Directives:** Both tools emit `NULLVALUE -666` and `NULLSTRING *` header directives alongside `DATA`/`REMARK` lines (preserved by `spex-core::gdb::GdbTable`).
- **Evolution columns:** For a series of $K$ planes (`0 .. K-1`), intensities are normalized relative to plane 0 (`%7.4f`) and named by the series dimension prefix:
  - `Y_A0`, `Y_A1`, …, `Y_A{K-1}` (pseudo-2D series),
  - `Z_A0`, `Z_A1`, …, `Z_A{K-1}` (pseudo-3D / 2D series, default for `seriesTab -adVar VOL` and `nlinLS`),
  - `A_A0`, `A_A1`, …, `A_A{K-1}` (pseudo-4D series).
- **Absolute scale:** Multiplying `Z_A{k}` by `HEIGHT` (or `VOL` when `-adVar VOL`) recovers the unnormalized plane-$k$ intensity. `seriesTab` requires the full standard peak table columns in its input `-in` table.
- **`nlinLS -ppm`** updates the `_PPM`/`_HZ` columns through an `nmrWish` script (`updateTab.tcl`), so spex omits it: in a `nlinLS` table made by spex, `X_AXIS`/`Y_AXIS` hold the fitted positions and the `_PPM`/`_HZ` columns the input ones.

### 6.2 `modelXY` M-Language Macros & Fit Summary Tables

`modelXY` (verified from `/softwares/nmrpipe/nmrtxt/{exp.M,exp2.M,titr.M}` and live 64-bit runs) evaluates a C-like M-language macro (`-macro <macro.M>`) against inline numeric lists (`-x <xList> -y <yList> -p <pList> -noise <nList>`), user string variables (`-str outName <file>`), and Monte Carlo error estimation (`-gc <count>` / `-cf <confid>`):

- **Macro syntax:**
  - The point count variable is `xyCount`; loop counters are floating-point and must be formatted with `%.0f` (never `%d`).
  - Outer `if (reportFlag) { ... };` blocks **must** terminate with a trailing semicolon (`};`), and top-level macro code does not permit `return;`.
  - File output uses `fd = dOpen( outName, "w" ); (void) fprintf( fd, ... ); (void) dClose( fd );` with at most **3 format arguments** per `fprintf` call; literal `%` characters in `FORMAT` lines must be escaped as `%%`. `dOpen( name, "a" )` fails when the file is missing and crashes `modelXY` when it exists, so rows of several runs cannot be appended this way.
  - `printf` writes to **stderr**. spex's macro prints one table row per run and the script collects them with `>&` and `>>&`. `modelXY` exits 0 even when the macro is missing, so check that every peak has a row.
  - Standard outputs expose fitted parameters (`amp`, `rate`, etc.), Monte Carlo standard deviations in `eList[0..p-1]`, and residual chi-squared `lsRes`.
- **Per-peak fit tables (`fit001.tab`, …):** Standard GDB `.tab` with `VARS` containing parameter values, parameter errors (`DAMP`, `DRATE`, `DOFFSET` or `E0`, `E1`, …), `CHI2`/`RMS`, and/or `X`, `Y`, `FIT`, `RES` columns.

### 6.3 2D DOSY (`dosyView.tcl`)

A 2D DOSY spectrum is a pseudo-2D NMRPipe `.ft2` (`FDSIZE` = chemical shift points, `FDSPECNUM` = $K$ gradient strengths) paired with a 1-column gradient/b-value list (`dosy_b.txt` or `bList.txt`, one $b_k$ value per row in $10^{10}\text{ m}^{-2}\text{s}$ or user units):

- Signal decay along the indirect index follows the Stejskal–Tanner equation:
  $$I(b_k) = I_0 \exp(-D \cdot b_k)$$
- `spex` projects each fitted column/peak $(I_0, D, \sigma_D)$ onto a pseudo-2D $(\text{ppm}, D)$ map where each peak is rendered as a Gaussian along the $D$ axis with width $\max(\sigma_D, \Delta D_{\min})$.

### 6.4 IP/AP & RDC (`ipap.tcl`) and COSY `ACME` (`acme2D.M`)

- **IP/AP (`ipap.tcl`):** Combines in-phase (`ip.ft2`) and anti-phase (`ap.ft2`) planes via `addNMR -add` (`sum.ft2`, component at $\delta_0 - J/2$) and `addNMR -sub` (`dif.ft2`, component at $\delta_0 + J/2$). For `SumDif` ordering (the `ipap.tcl` default),
  $$J = (\delta_{\text{dif}} - \delta_{\text{sum}}) \cdot \text{FDOBS}$$
  and for `DifSum` ordering the sign is negated. Residual dipolar couplings are $\text{RDC} = J_{\text{aligned}} - J_{\text{isotropic}}$ (in Hz). Exported `.tab` tables preserve peak columns and add `J`, `DJ`, `RDC`, `DRDC`, and `ASS`.
- **HSQC/TROSY RDCs (spex's own):** `.tab` with `INDEX ASS X_PPM Y_PPM J DJ J_ALN DJ_ALN RDC DRDC UNCERTAIN`; positions are the isotropic HSQC's, `RDC = J_ALN - J`, `UNCERTAIN` is 1 for matches to check.
- **COSY `ACME` (`acme2D.M`):** Writes `acme.tab` with `VARS SIGNAL VARNAME ADJUSTABLE VALUE` (`FORMAT %d %s %d %f`). Each fitted signal (`SIGNAL >= 1`) emits 12 rows (`jActive`, `xPos`, `xWidth`, `xPassive1`, `xPassive2`, `xPassive3`, `jHi`, `yPos`, `yWidth`, `yPassive1`, `yPassive2`, `yPassive3`), followed by 6 summary rows with `SIGNAL = 0` (`rms`, `N`, `sum`, `sumAbs`, `avgAmp`, `fitFlag`).

### 6.5 Image Stack PCA & Classification (`pcaNMR` / `imClassify`)

Verified from `/softwares/nmrpipe/com/{pcaNMR.com,pcaView.tcl,imClassify.com}` and live 64-bit `pcaNMR -help`:

- **Matrix convention:** `pcaNMR` treats the $M = N_x \cdot N_y$ spatial pixels as *objects* and the $K$ stack frames as *variables*, forming $X \in \mathbb{R}^{M \times K}$ (with optional mean-centering / unit-variance scaling) and decomposing $X \approx T P^\top$:
  - **`-load load.dat`:** 2D NMRPipe binary float matrix (`FDSIZE = K`, `FDSPECNUM = n_comp`), where row $c$ is the unit-norm per-frame loading vector $p_c \in \mathbb{R}^K$.
  - **`-score score%03d.dat`:** Series of `n_comp` 2D NMRPipe spatial planes (`nx × ny`), where plane $c$ is the spatial score image $t_c = X p_c$.
  - **`stdout`:** GDB table with `VARS COMP ITER VAR MAX CHI2 PCHI EXPL SIG` summarizing explained variance (`EXPL`) and significance (`SIG`) per principal component.
  - `COMP 0` is the data before any component, so component $c$ is the row with `COMP = c`, not row $c$ counted from the first. `VAR` is what remains after the component; `EXPL` (in %) is the drop in that residual variance about the mean, as a share of `COMP 0`'s. spex's built-in PCA reports each component's share of the eigenvalues instead, so the two percentages differ by a few points even though scores and loadings agree ($|r| > 0.999$).
  - Without `-center`/`-scale` nothing is centred or scaled. `-in` takes the frame files as a list.
- **`imClassify in1 in2 … out`** (no flags): writes, for each pixel, the 1-based number of the input image with the **largest** value. Its inputs are the similarity images of `imDistance.M`, $100 / (1 + d)$, with $d$ the Euclidean distance over the $K$ frames between the pixel and a class reference; given raw distances it would pick the farthest class. `imDistance.com` also median-filters them; spex does not.
