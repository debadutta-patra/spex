#!/usr/bin/env python3
"""Generate compact Phase 3 P3-03 golden fixtures under fixtures/golden/ipap/.

Produces:
- `sum_iso.ft2`, `dif_iso.ft2` (5 synthetic 1H-15N amide doublets + 1 decoy near V31)
- `sum_iso.tab`, `dif_iso.tab`, `sum_aln.tab`, `dif_aln.tab`
- `hsqc_iso.ft2`, `trosy_iso.ft2`, `hsqc_aln.ft2`, `trosy_aln.ft2` (the same amides, J/2 apart in both
  dimensions, + 1 decoy beside V31's aligned TROSY peak) and `hsqc_assigned.tab` (referenced 1 ppm off in 15N)
- `cosy_acme.ft2` + `acme_ref.tab` (synthetic COSY anti-phase cross-peak)
"""

from __future__ import annotations

import struct
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "ipap"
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
    fdata[55] = 1.0
    fdata[56] = 1.0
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


def write_peak_tab(path: Path, rows: list[tuple[int, str, float, float, float]]) -> None:
    lines = [
        "VARS   INDEX ASS X_PPM Y_PPM HEIGHT",
        "FORMAT %5d %-10s %8.3f %8.3f %+e",
        "",
    ]
    for idx, ass, xp, yp, h in rows:
        lines.append(f"{idx:5d} {ass:<10s} {xp:8.3f} {yp:8.3f} {h:+e}")
    path.write_text("\n".join(lines) + "\n")


def main() -> None:
    nx, ny = 64, 64
    x_obs, x_sw, x_orig = 600.13, 1800.0, 4200.0  # ~10.0 -> 7.0 ppm
    y_obs, y_sw, y_orig = 60.818, 1216.36, 6690.0  # ~130.0 -> 110.0 ppm
    x_ppm = np.array([x_orig / x_obs + (x_sw / (nx * x_obs)) * (nx - 1 - i) for i in range(nx)])
    y_ppm = np.array([y_orig / y_obs + (y_sw / (ny * y_obs)) * (ny - 1 - j) for j in range(ny)])

    amides = [
        ("G12", 8.40, 114.0, 91.8, 11.2),
        ("A18", 8.15, 118.2, 93.1, -6.4),
        ("L24", 7.85, 121.5, 92.4, 8.9),
        ("V31", 8.62, 124.0, 93.6, 14.5),
        ("K40", 7.55, 116.5, 91.2, -9.1),
    ]

    sum_plane = np.zeros((ny, nx), dtype="<f4")
    dif_plane = np.zeros((ny, nx), dtype="<f4")
    sum_iso_rows, dif_iso_rows = [], []
    sum_aln_rows, dif_aln_rows = [], []

    gx, gy = 0.055, 0.25
    for idx, (ass, xp, ym, j_iso, rdc) in enumerate(amides, start=1):
        y_s = ym - 0.5 * j_iso / y_obs
        y_d = ym + 0.5 * j_iso / y_obs
        sum_iso_rows.append((idx, ass, xp, y_s, 1.0e5))
        dif_iso_rows.append((idx, ass, xp, y_d, 1.0e5))

        j_aln = j_iso + rdc
        sum_aln_rows.append((idx, ass, xp, ym - 0.5 * j_aln / y_obs, 1.0e5))
        dif_aln_rows.append((idx, ass, xp, ym + 0.5 * j_aln / y_obs, 1.0e5))

        lx = (gx**2) / ((x_ppm - xp) ** 2 + gx**2)
        lys = (gy**2) / ((y_ppm - y_s) ** 2 + gy**2)
        lyd = (gy**2) / ((y_ppm - y_d) ** 2 + gy**2)
        sum_plane += 1.0e5 * np.outer(lys, lx)
        dif_plane += 1.0e5 * np.outer(lyd, lx)

    # Decoy DIF peak near V31 (+108 Hz instead of 93.6 Hz) for manual re-pair E2E test.
    decoy_y = 124.0 + (108.0 - 0.5 * 93.6) / y_obs
    dif_iso_rows.append((6, "V31_alt", 8.622, decoy_y, 7.5e4))
    lx = (gx**2) / ((x_ppm - 8.622) ** 2 + gx**2)
    ly_dec = (gy**2) / ((y_ppm - decoy_y) ** 2 + gy**2)
    dif_plane += 7.5e4 * np.outer(ly_dec, lx)

    write_ft2(OUT / "sum_iso.ft2", sum_plane, x_obs, x_sw, x_orig, "1H", y_obs, y_sw, y_orig, "15N")
    write_ft2(OUT / "dif_iso.ft2", dif_plane, x_obs, x_sw, x_orig, "1H", y_obs, y_sw, y_orig, "15N")
    write_peak_tab(OUT / "sum_iso.tab", sum_iso_rows)
    write_peak_tab(OUT / "dif_iso.tab", dif_iso_rows)
    write_peak_tab(OUT / "sum_aln.tab", sum_aln_rows)
    write_peak_tab(OUT / "dif_aln.tab", dif_aln_rows)

    # HSQC and TROSY of both samples: the TROSY peak is J/2 higher in 15N, J/2 lower in 1H.
    hnx, hny, h_sw = 128, 256, 900.0
    hx_orig, hy_orig = 4400.0, 6830.0  # 8.83 -> 7.33 ppm, 127.1 -> 112.3 ppm
    hx = np.array([(hx_orig + h_sw / hnx * (hnx - 1 - i)) / x_obs for i in range(hnx)])
    hy = np.array([(hy_orig + h_sw / hny * (hny - 1 - j)) / y_obs for j in range(hny)])

    def line(xp: float, yp: float, h: float) -> np.ndarray:
        sx, sy = 0.013, 0.09
        return h * np.outer(np.exp(-0.5 * ((hy - yp) / sy) ** 2), np.exp(-0.5 * ((hx - xp) / sx) ** 2))

    rng = np.random.default_rng(7)
    for sample, use_rdc in [("iso", 0.0), ("aln", 1.0)]:
        hsqc = np.zeros((hny, hnx), dtype="<f4")
        trosy = np.zeros((hny, hnx), dtype="<f4")
        for _, xp, ym, j_iso, rdc in amides:
            half = 0.5 * (j_iso + use_rdc * rdc)
            hsqc += line(xp, ym, 1.0e5)
            trosy += line(xp - half / x_obs, ym + half / y_obs, 0.9e5)
            if use_rdc and xp == 8.62:
                trosy += line(xp - half / x_obs + 0.045, ym + half / y_obs - 0.25, 0.8e5)
        for name, plane in [("hsqc", hsqc), ("trosy", trosy)]:
            # The picker measures the noise, so there must be some.
            plane += rng.normal(0.0, 500.0, plane.shape)
            write_ft2(OUT / f"{name}_{sample}.ft2", plane, x_obs, h_sw, hx_orig, "1H", y_obs, h_sw, hy_orig, "15N")
    write_peak_tab(
        OUT / "hsqc_assigned.tab", [(i, a, xp, ym + 1.0, 1.0e5) for i, (a, xp, ym, _, _) in enumerate(amides, start=1)]
    )

    # Synthetic COSY anti-phase cross-peak for ACME (32x32, J_active = 8.4 Hz)
    cnx, cny = 32, 32
    c_obs, c_sw, c_orig = 600.0, 48.0, 1800.0  # 3.08 -> 3.00 ppm (48 Hz window)
    hz = np.array([c_orig + (c_sw / cnx) * (cnx - 1 - i) for i in range(cnx)])
    center = float(np.mean(hz))
    j_act = 8.4
    g = 1.6
    f1 = (g**2) / ((hz - (center - 0.5 * j_act)) ** 2 + g**2) - (g**2) / (
        (hz - (center + 0.5 * j_act)) ** 2 + g**2
    )
    cosy = (100.0 * np.outer(f1, f1)).astype("<f4")
    write_ft2(OUT / "cosy_acme.ft2", cosy, c_obs, c_sw, c_orig, "1H", c_obs, c_sw, c_orig, "1H")
    acme_tab = (
        "VARS   SIGNAL VARNAME ADJUSTABLE VALUE\n"
        "FORMAT %d %s %d %f\n\n"
        f"1 jActive 1 {j_act:.3f}\n"
        f"1 xPos 1 {center:.3f}\n"
        "1 xWidth 1 3.200\n"
        "1 xPassive1 0 0.000\n"
        "1 xPassive2 0 0.000\n"
        "1 xPassive3 0 0.000\n"
        f"1 jHi 0 {j_act:.3f}\n"
        f"1 yPos 1 {center:.3f}\n"
        "1 yWidth 1 3.200\n"
        "1 yPassive1 0 0.000\n"
        "1 yPassive2 0 0.000\n"
        "1 yPassive3 0 0.000\n"
        "0 rms 0 0.001\n"
    )
    (OUT / "acme_ref.tab").write_text(acme_tab)
    print(f"Wrote P3-03 golden fixtures to {OUT}")


if __name__ == "__main__":
    main()
