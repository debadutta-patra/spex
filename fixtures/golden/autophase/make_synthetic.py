#!/usr/bin/env python3
"""Writes the synthetic 1D lines of the auto-phase parity set (P1-19).

Each `syn_*.ft1` is a real 1024-point 1H spectrum: Lorentzian lines turned by
a known zero-order phase error, so `PS -p0 <phase>` puts them back in
absorption. Some lines carry a baseline offset/tilt or a negative peak.
`generate.csh` then runs `nmrPipe -fn HT` and `phaseNMR` on them.

    python3 fixtures/golden/autophase/make_synthetic.py

Deterministic (fixed seed); needs only NumPy. The phases are listed in
`synthetic.tsv` (`file`, the `PS -p0` that undoes the error, notes).
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

OUT = Path(__file__).resolve().parent
sys.path.insert(0, str(OUT.parent))

from generate_fixtures import (  # noqa: E402
    FDF2CAR,
    FDF2FTFLAG,
    FDF2LABEL,
    FDF2OBS,
    FDF2ORIG,
    FDF2QUADFLAG,
    FDF2SW,
    FDMAX,
    FDMIN,
    FDQUADFLAG,
    FDSCALEFLAG,
    FDSIZE,
    FDSPECNUM,
    make_base_fdata,
    pack_label,
    write_pipe_file,
)

N = 1024
SW, OBS, ORIG = 8000.0, 600.13, 1200.26


def analytic(real: np.ndarray) -> np.ndarray:
    """real + i * HT(real), the same construction as `nmrPipe -fn HT -ps0-0`."""
    n = real.size
    z = np.fft.fft(real.astype(np.float64))
    h = np.zeros(n)
    h[0] = 1.0
    h[n // 2] = 1.0
    h[1 : n // 2] = 2.0
    return np.fft.ifft(z * h)


def line(name: str, phase: float, peaks, *, offset=0.0, tilt=0.0, noise=0.5, seed=0):
    rng = np.random.default_rng(seed)
    x = np.arange(N, dtype=np.float64)
    absorb = np.zeros(N)
    for center, gamma, amp in peaks:
        absorb += amp * gamma**2 / ((x - center) ** 2 + gamma**2)
    # Rotate by -phase: PS -p0 <phase> multiplies by exp(+i phase) and undoes it.
    rotated = (analytic(absorb) * np.exp(-1j * np.deg2rad(phase))).real
    sig = rotated + offset + tilt * (x / N - 0.5) + rng.normal(0.0, noise, N)
    sig = sig.astype(np.float32)

    fdata = make_base_fdata(1, "<")
    fdata[FDSIZE] = float(N)
    fdata[FDSPECNUM] = 1.0
    fdata[FDQUADFLAG] = 1.0
    fdata[FDF2QUADFLAG] = 1.0
    fdata[FDF2FTFLAG] = 1.0
    fdata[FDF2SW] = SW
    fdata[FDF2OBS] = OBS
    fdata[FDF2ORIG] = ORIG
    fdata[FDF2CAR] = (ORIG + 0.5 * SW) / OBS
    fdata[FDMAX] = float(sig.max())
    fdata[FDMIN] = float(sig.min())
    fdata[FDSCALEFLAG] = 1.0
    pack_label(fdata, FDF2LABEL, "1H", "<")
    write_pipe_file(OUT / name, fdata, sig, "<")
    return name


def main() -> None:
    rows = [
        (
            line("syn_a.ft1", 37.0, [(150, 3, 80), (330, 5, 120), (512, 2.5, 60), (700, 4, 150), (880, 3, 90)], seed=1),
            37.0,
            "five positive lines, flat baseline",
        ),
        (
            line(
                "syn_b.ft1",
                -120.0,
                [(200, 4, 100), (420, 3, 140), (610, 6, 70), (820, 3, 110)],
                offset=3.0,
                tilt=8.0,
                seed=2,
            ),
            -120.0,
            "baseline offset 3 and tilt 8 across the line",
        ),
        (
            line("syn_c.ft1", 160.0, [(256, 4, 100), (512, 6, 65), (768, 3, -45), (900, 2, 40)], seed=3),
            160.0,
            "one negative line",
        ),
    ]
    with open(OUT / "synthetic.tsv", "w") as f:
        f.write("file\tps_p0\tnotes\n")
        for name, p0, note in rows:
            f.write(f"{name}\t{p0}\t{note}\n")


if __name__ == "__main__":
    main()
