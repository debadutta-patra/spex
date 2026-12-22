# Real-data tests: relaxation, IPAP and COSY

Phase 3's fits, run on real spectra in the browser and the desktop app, and compared with nmrDraw and NMRPipe's own tools. First run: 2026-12-22.

## 1. Data

The public NMRPipe demo data (`~/Downloads/demo`, or `SPEX_NMRPIPE_DEMO`). It is only read, never copied into the repository. `e2e/real-data/prepare.csh` processes it into a scratch folder.

| Test | Data | Real? |
| :--- | :--- | :--- |
| Relaxation | `relax/`: 8 delays (8–800 ms), 73 peaks (`relax.master.tab`) | Yes |
| COSY | `acme/`: 800 MHz ubiquitin COSY, processed without the diagonal (cross peaks) and with only the diagonal | Yes |
| IPAP | First relaxation FID, its ¹⁵N evolution multiplied by cos(πJt) and sin(πJt), J = 93 Hz (105 Hz for the "aligned" pair) | **Semi-real.** The demo has no IPAP experiment. Peaks, overlap and noise are real; the splitting is computed, the same J for every peak, and in-phase and anti-phase noise are not independent |

Not used yet, but suitable: `jmod/` (J modulation), `t1/` (Bruker pseudo-3D T1), `dosy/`, `cest/`, `titr/`.

## 2. References

nmrDraw itself displays and picks peaks; it does no relaxation, IPAP or COSY fitting. Its companion tools do:

| Quantity | Made with |
| :--- | :--- |
| Peak positions | nmrDraw, Peak Detection (`K`), Detect |
| T2 and errors | `autoFit.tcl` (`nlinLS`), then `modelExp.tcl` (`modelXY`, `exp.M`) |
| IPAP couplings | nmrDraw picking, then `ipap.tcl -auto` |
| COSY active J | `acme2D.com` (`modelXY`, `acme2D.M`) on 41 × 30 points, one passive coupling per axis, from 8 starting points each, keeping the lowest rms; once with the amplitude held at the demo's 1340 and once fitted |

Most need a display and `nmrWish`, so they were run by hand on a private display. spex never runs them. The numbers are kept in `e2e/real-data/reference.json`.

## 3. Results

| Comparison | Browser | Desktop |
| :--- | :--- | :--- |
| Peak picking against nmrDraw, same threshold | 73 of 73 peaks in 3 spectra, within 0.02 points | same code, not checked separately |
| T2, lineshape fit | 73 peaks, all within 0.02 % | 73 peaks, all within 0.02 % |
| T2, peak heights (a different measurement) | median 0.6 %, worst 4.4 % | same as browser |
| T2 error bars against the plotted Monte Carlo error | median ratio 1.03 | same as browser |
| IPAP J and RDC with `ipap.tcl`'s assigned tables | equal to the last digit | 93.0 and 12.0 Hz |
| COSY amplitude from the diagonal (9.18 and 8.64 ppm) | within 2 % of the demo's 1340 | 1337 ± 6 at 9.18 ppm |
| COSY active J, 15 isolated peaks, amplitude held | all within 0.02 Hz | 5 checked, all within 0.01 Hz |
| COSY active J, same peaks, amplitude fitted | all within 0.06 Hz | same code |

### COSY: hold the amplitude

The 15 peaks have little signal at the region's border (below 20 % of the maximum).

spex uses ACME's own signal model (`crates/spex-core/src/acme.rs`): the decaying, J-modulated signal, the window from the header, and the transform. It reproduces the simulation `acme2D.com` writes to better than 0.01 %. So the amplitude is on NMRPipe's scale and can be held at the value measured on the diagonal, which is ACME's method:

1. Open the diagonal-only spectrum, tick **Diagonal peak**, and choose one isolated diagonal peak.
2. Divide the amplitude by the number of protons in the peak, if more than one. Average several peaks.
3. **Hold it for cross peaks**, open the spectrum without the diagonal, and choose a cross peak.

Holding it matters. When it is fitted, J and the amplitude trade off against each other with almost the same residual, in NMRPipe as in spex: at 5.144/1.288 ppm NMRPipe finds 14.3 Hz fitted (rms 3.05) and 8.8 Hz held (rms 3.16). Over the 15 peaks, fitting instead of holding moves J by 0.2 to 5.5 Hz. The demo's own `acme.com` leaves the amplitude free, against its README.

A single run of `acme2D.com` can also stop in a wrong minimum (3.991/2.309 ppm: 15.9 Hz at rms 4.47, where 7.9 Hz has rms 3.17). spex starts from 8 points.

`acme2D.M` prints widths multiplied by `NDFTSIZE / NDAPOD`; spex shows true Hz.

### Bugs found and fixed

- Peak picking failed on one plane of a series opened alone, and on any 2D spectrum computed from one. "Combine and pair" hit this on every IPAP pair with a series header.
- The COSY fit could leave its region (J = 118790 Hz on a good peak). It is now kept inside.
- The COSY fit used plain Lorentzian lines without passive couplings or a known amplitude. That model now serves only spectra whose header lacks the transform's parameters; there the amplitude cannot be held.
- With hundreds of pairs, every key typed in the Coupling view redrew the table (2 s per key), and an export could go to a half-typed path.
- The COSY view showed the last IPAP picture until the first fit.

### Known limits

- Automatic IP/AP pairing also finds truncation ripples and side chains, which are split by J too. Since 2026-12-22 all pairs run one way, have like heights, and picks under 5 % of the tenth strongest are left out (before: 441 pairs where nmrDraw's threshold gives 73 peaks, one real peak the wrong way round).
- HSQC/TROSY: crowded aligned peaks can swap partners; most such matches are marked uncertain, not all can be. Assigned tables of the aligned spectra avoid it.
- COSY: one cross peak at a time, one passive coupling per axis (ACME allows several of each); windows `SP`, `EM`, `GM`, `GMB` or none.

## 4. Automation

| Part | How | State |
| :--- | :--- | :--- |
| Browser | `e2e/real-data.spec.ts`, skipped without `SPEX_NMRPIPE=1` and the demo data | Done, about 2 minutes |
| Fixes | Rust unit tests in `peaks.rs` and `coupling.rs` | Done, run everywhere |
| Desktop | The AppImage on a private X display (`:99`), driven by synthetic mouse and keyboard input; its output tables compared with the reference | Done once by script. To repeat it unattended, use `tauri-driver` with `WebKitWebDriver` (not installed), which finds fields by test id instead of by pixel position |
| References | §2, by hand | Only when NMRPipe changes |

```bash
SPEX_NMRPIPE=1 SPEX_NMRBASE=/softwares/nmrpipe npx playwright test e2e/real-data.spec.ts
```

**Measured RDC data** (2026-12-22, a user's, not in the repository): HSQC and TROSY of an isotropic and an aligned sample of a small protein, assigned in another program with another ¹⁵N referencing. From the isotropic HSQC's table alone the view gives 95 % of the RDCs, typically within 0.4 Hz; about one in eight is marked uncertain. An isotropic IPAP agrees with the HSQC/TROSY J within 0.5 Hz.

Next: add `t1/` and `jmod/`, an aligned IPAP when one is available, and the desktop run through `tauri-driver`.
