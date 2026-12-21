#!/usr/bin/env python3
"""Generate compact Phase 3 P3-02 golden fixtures under fixtures/golden/series_fit/.

Produces:
- `axt.tab` / `nlin.tab` (12 synthetic peaks × 8 relaxation delays)
- `delays.txt` (8 relaxation delays in seconds)
- `fit001.tab` .. `fit012.tab` (modelXY-format per-peak fit summaries)
- `dosy_2comp.ft2` + `dosy_b.txt` (2-component Stejskal-Tanner pseudo-2D DOSY)
"""

from __future__ import annotations

import math
import struct
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "series_fit"
OUT.mkdir(parents=True, exist_ok=True)


def write_ft2(
    path: Path,
    plane: np.ndarray,
    x_obs: float,
    x_sw: float,
    x_orig: float,
    x_label: str,
    y_obs: float,
    y_sw: float,
    y_orig: float,
    y_label: str,
) -> None:
    ny, nx = plane.shape
    fdata = np.zeros(512, dtype="<f4")
    fdata[1] = struct.unpack("<f", bytes.fromhex("eeeeeeee"))[0]
    fdata[2] = 2.345
    fdata[9] = 2.0
    fdata[24], fdata[25], fdata[26], fdata[27] = 2.0, 1.0, 3.0, 4.0
    fdata[55] = 1.0  # FDF1QUADFLAG real
    fdata[56] = 1.0  # FDF2QUADFLAG real
    fdata[99] = float(nx)
    fdata[100] = float(x_sw)
    fdata[101] = float(x_orig)
    fdata[106] = 1.0
    fdata[119] = float(x_obs)
    fdata[218] = float(y_obs)
    fdata[219] = float(ny)
    fdata[220] = 1.0
    fdata[222] = 1.0
    fdata[229] = float(y_sw)
    fdata[247] = float(np.max(plane))
    fdata[248] = float(np.min(plane))
    fdata[249] = float(y_orig)
    fdata[250] = 1.0
    fdata[442] = 1.0
    for idx, lbl in [(16, x_label), (18, y_label)]:
        raw = lbl.encode("ascii")[:8].ljust(8, b"\x00")
        fdata[idx], fdata[idx + 1] = struct.unpack("<2f", raw)
    with path.open("wb") as fh:
        fh.write(fdata.tobytes())
        fh.write(plane.astype("<f4").tobytes())


def main() -> None:
    delays = [0.01, 0.05, 0.12, 0.25, 0.45, 0.70, 1.05, 1.50]
    (OUT / "delays.txt").write_text("\n".join(f"{d:.4f}" for d in delays) + "\n")

    peaks = [
        ("G12", 8.42, 108.4, 0.95),
        ("A15", 8.18, 123.2, 1.25),
        ("L19", 7.95, 121.8, 1.48),
        ("V22", 8.64, 119.5, 1.12),
        ("D26", 8.31, 120.7, 1.65),
        ("K29", 7.82, 122.4, 0.88),
        ("T33", 8.55, 114.6, 1.38),
        ("S37", 8.07, 116.1, 1.72),
        ("E41", 8.48, 121.1, 1.05),
        ("I45", 8.76, 124.5, 1.54),
        ("F49", 7.64, 118.9, 1.31),
        ("R53", 8.12, 120.2, 1.85),
    ]

    vars_line = (
        "VARS   INDEX X_AXIS DX X_PPM X_HZ XW XW_HZ X1 X3 "
        "Y_AXIS DY Y_PPM Y_HZ YW YW_HZ Y1 Y3 HEIGHT DHEIGHT VOL PCHI2 TYPE ASS CLUSTID MEMCNT "
        + " ".join(f"Z_A{k}" for k in range(len(delays)))
    )
    fmt_line = (
        "FORMAT %5d %9.3f %6.3f %8.3f %9.3f %7.3f %8.3f %4d %4d "
        "%9.3f %6.3f %8.3f %9.3f %7.3f %8.3f %4d %4d %+e %+e %+e %5.3f %2d %s %4d %4d "
        + " ".join("%7.4f" for _ in delays)
    )
    header = [
        "REMARK Synthetic 12-peak x 8-delay T1 relaxation series (P3-02 golden fixture)",
        "NULLVALUE -666",
        "NULLSTRING *",
        vars_line,
        fmt_line,
        "",
    ]

    rng = np.random.default_rng(42)
    rows: list[str] = []
    for idx, (ass, x_ppm, y_ppm, rate) in enumerate(peaks, start=1):
        height = 1.0e5 * (0.85 + 0.03 * idx)
        # Deterministic small noise (~0.4%)
        rel = [math.exp(-rate * d) + float(rng.normal(0.0, 0.003)) for d in delays]
        r0 = rel[0]
        rel = [v / r0 for v in rel]
        x_pt = 10.0 + idx * 4.0
        y_pt = 8.0 + idx * 3.0
        row = (
            f"{idx:5d} {x_pt:9.3f} {0.0:6.3f} {x_ppm:8.3f} {x_ppm*600.0:9.3f} "
            f"{2.0:7.3f} {12.0:8.3f} {int(x_pt)-1:4d} {int(x_pt)+1:4d} "
            f"{y_pt:9.3f} {0.0:6.3f} {y_ppm:8.3f} {y_ppm*60.8:9.3f} "
            f"{2.0:7.3f} {10.0:8.3f} {int(y_pt)-1:4d} {int(y_pt)+1:4d} "
            f"{height:+e} {5.0e2:+e} {height:+e} {0.010:5.3f} {1:2d} {ass} {idx:4d} {1:4d} "
            + " ".join(f"{v:7.4f}" for v in rel)
        )
        rows.append(row)

        # Write matching per-peak modelXY-format summary table.
        fit_tab = (
            "VARS   INDEX AMP DAMP RATE DRATE CHI2\n"
            "FORMAT %5d %12.6f %12.6f %12.6f %12.6f %12.6e\n\n"
            f"{idx:5d} {1.0/r0:12.6f} {0.004:12.6f} {rate:12.6f} {0.012:12.6f} {4.5e-5:12.6e}\n"
        )
        (OUT / f"fit{idx:03d}.tab").write_text(fit_tab)

    nlin_text = "\n".join(header + rows) + "\n"
    (OUT / "nlin.tab").write_text(nlin_text)
    (OUT / "axt.tab").write_text(nlin_text)

    # 2-component DOSY pseudo-2D plane (ny=12 gradient steps × nx=128 ppm points)
    nx, ny = 128, 12
    x_obs, x_sw, x_orig = 600.0, 4800.0, 600.0  # 9.0 -> 1.0 ppm
    ppm = np.array([x_orig / x_obs + (x_sw / (nx * x_obs)) * (nx - 1 - i) for i in range(nx)])
    b_vals = np.linspace(0.0, 2.75, ny)
    (OUT / "dosy_b.txt").write_text("\n".join(f"{b:.4f}" for b in b_vals) + "\n")

    d_fast, d_slow = 1.85, 0.42
    gamma = 0.08
    shape_a = 100.0 * (gamma**2) / ((ppm - 6.4) ** 2 + gamma**2)
    shape_b = 85.0 * (gamma**2) / ((ppm - 2.6) ** 2 + gamma**2)
    dosy = np.zeros((ny, nx), dtype="<f4")
    for k, b in enumerate(b_vals):
        dosy[k, :] = shape_a * math.exp(-d_fast * b) + shape_b * math.exp(-d_slow * b)
    write_ft2(
        OUT / "dosy_2comp.ft2",
        dosy,
        x_obs=x_obs,
        x_sw=x_sw,
        x_orig=x_orig,
        x_label="1H",
        y_obs=1.0,
        y_sw=float(ny),
        y_orig=0.0,
        y_label="GRAD",
    )
    print(f"Wrote P3-02 golden fixtures to {OUT}")


if __name__ == "__main__":
    main()
