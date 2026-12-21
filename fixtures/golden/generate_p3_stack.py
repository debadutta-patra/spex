#!/usr/bin/env python3
"""Generate compact Phase 3 P3-04 golden image stack under fixtures/golden/imagestack/.

Produces 6 rank-2 32×32 2D NMRPipe planes (`frame001.ft3` .. `frame006.ft3`)
so both `open_spectrum("frame%03d.ft3")` (3D stack) and individual 2D frame
loading work seamlessly.
"""

from __future__ import annotations

import struct
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "imagestack"
OUT.mkdir(parents=True, exist_ok=True)


def write_3d_plane(path: Path, plane: np.ndarray, n_frames: int) -> None:
    ny, nx = plane.shape
    fdata = np.zeros(512, dtype="<f4")
    fdata[1] = struct.unpack("<f", bytes.fromhex("eeeeeeee"))[0]
    fdata[2] = 2.345
    fdata[9] = 3.0  # 3D plane series
    fdata[10] = 1.0  # FDF3OBS
    fdata[11] = float(n_frames)
    fdata[12] = 0.0
    fdata[13] = 1.0
    fdata[15] = float(n_frames)  # FDF3SIZE
    fdata[24], fdata[25], fdata[26], fdata[27] = 2.0, 1.0, 3.0, 4.0
    fdata[51] = 1.0  # FDF3QUADFLAG real
    fdata[55] = 1.0  # FDF1QUADFLAG real
    fdata[56] = 1.0  # FDF2QUADFLAG real
    fdata[99] = float(nx)
    fdata[100] = 3200.0
    fdata[101] = 600.0
    fdata[106] = 1.0
    fdata[119] = 600.0
    fdata[218] = 60.0
    fdata[219] = float(ny)
    fdata[220] = 1.0
    fdata[222] = 1.0
    fdata[229] = 1200.0
    fdata[247] = float(np.max(plane))
    fdata[248] = float(np.min(plane))
    fdata[249] = 6000.0
    fdata[250] = 1.0
    fdata[442] = float(n_frames)  # FDFILECOUNT
    fdata[443] = 1.0  # FDSLICECOUNT
    for idx, lbl in [(16, "1H"), (18, "15N"), (20, "FRAME")]:
        raw = lbl.encode("ascii")[:8].ljust(8, b"\x00")
        fdata[idx], fdata[idx + 1] = struct.unpack("<2f", raw)
    with path.open("wb") as fh:
        fh.write(fdata.tobytes())
        fh.write(plane.astype("<f4").tobytes())


def main() -> None:
    nx, ny = 32, 32
    yy, xx = np.mgrid[0:ny, 0:nx]
    # Two distinct spatial blobs (class 1 upper-left, class 2 lower-right)
    blob1 = np.exp(-((xx - 10.0) ** 2 + (yy - 10.0) ** 2) / 14.0)
    blob2 = np.exp(-((xx - 22.0) ** 2 + (yy - 22.0) ** 2) / 16.0)

    w1 = [1.00, 0.82, 0.65, 0.48, 0.32, 0.18]
    w2 = [0.15, 0.35, 0.70, 1.00, 0.72, 0.38]

    for k, (a, b) in enumerate(zip(w1, w2), start=1):
        plane = (100.0 * a * blob1 + 80.0 * b * blob2).astype("<f4")
        write_3d_plane(OUT / f"frame{k:03d}.ft3", plane, len(w1))
    print(f"Wrote P3-04 golden fixtures to {OUT}")


if __name__ == "__main__":
    main()
