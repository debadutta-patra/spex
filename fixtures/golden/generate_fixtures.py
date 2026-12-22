#!/usr/bin/env python3
"""Deterministic Phase 0 golden NMRPipe fixture generator for spex.

Generates compact (< 2 MB total), binary-valid NMRPipe datasets and a ground-truth
`manifest.json` using only Python stdlib + NumPy (zero NMRPipe runtime required).
Optionally verify outputs against local 64-bit `showHdr` via `verify_with_nmrpipe.sh`.
"""

from __future__ import annotations

import hashlib
import json
import math
import struct
from pathlib import Path
import numpy as np

OUT_DIR = Path(__file__).resolve().parent

# Verified 0-based FDATA indices from NMRPipe fdatap.h
FDMAGIC = 0
FDFLTFORMAT = 1
FDFLTORDER = 2
FDDIMCOUNT = 9
FDF3OBS = 10
FDF3SW = 11
FDF3ORIG = 12
FDF3FTFLAG = 13
FDF3SIZE = 15
FDF2LABEL = 16  # 2 floats (8 ASCII bytes)
FDF1LABEL = 18  # 2 floats (8 ASCII bytes)
FDF3LABEL = 20  # 2 floats (8 ASCII bytes)
FDDIMORDER1 = 24
FDDIMORDER2 = 25
FDDIMORDER3 = 26
FDDIMORDER4 = 27
FDF3QUADFLAG = 51
FDF1QUADFLAG = 55
FDF2QUADFLAG = 56
FDF2CAR = 66
FDF1CAR = 67
FDF3CAR = 68
FDSIZE = 99
FDF2SW = 100
FDF2ORIG = 101
FDQUADFLAG = 106
FDF2OBS = 119
FDF1OBS = 218
FDSPECNUM = 219
FDF2FTFLAG = 220
FDTRANSPOSED = 221
FDF1FTFLAG = 222
FDF1SW = 229
FDMAX = 247
FDMIN = 248
FDF1ORIG = 249
FDSCALEFLAG = 250
FD2DPHASE = 256
FDFILECOUNT = 442
FDSLICECOUNT = 443

# FD2DPHASE codes (fdatap.h)
FD_STATES = 2


def pack_label(fdata: np.ndarray, idx: int, label: str, endian: str) -> None:
    raw = label.encode("ascii")[:8].ljust(8, b"\x00")
    fmt = f"{endian}2f"
    f0, f1 = struct.unpack(fmt, raw)
    fdata[idx] = f0
    fdata[idx + 1] = f1


def make_base_fdata(dims: int, endian: str = "<") -> np.ndarray:
    fdata = np.zeros(512, dtype=f"{endian}f4")
    fdata[FDMAGIC] = 0.0
    # Standard NMRPipe IEEE float format marker (0xeeeeeeee)
    fdata[FDFLTFORMAT] = struct.unpack(f"{endian}f", bytes.fromhex("eeeeeeee"))[0]
    fdata[FDFLTORDER] = 2.345
    fdata[FDDIMCOUNT] = float(dims)
    fdata[FDDIMORDER1] = 2.0
    fdata[FDDIMORDER2] = 1.0
    fdata[FDDIMORDER3] = 3.0
    fdata[FDDIMORDER4] = 4.0
    return fdata


def point_to_ppm(idx: int, size: int, sw_hz: float, orig_hz: float, obs_mhz: float) -> float:
    hz = orig_hz + (sw_hz / size) * (size - 1 - idx)
    return hz / obs_mhz


def axis_expect(
    size: int, sw: float, obs: float, orig: float, label: str, *, complex_: bool, freq: bool
) -> dict:
    """What NMRPipe's `showhdr` should report for one axis.

    Built from the intended values, not read back from the header array, so a
    wrong offset in this generator shows up as a mismatch in verify_with_nmrpipe.
    """
    return {
        "size": size,
        "sw_hz": sw,
        "obs_mhz": obs,
        "orig_hz": orig,
        "label": label,
        "mode": "Complex" if complex_ else "Real",
        "domain": "Freq" if freq else "Time",
    }


def nmrpipe_expect(
    axes: list[dict],
    *,
    endian: str,
    mode_2d: str | None,
    data_range: tuple[float, float] | None,
    file_count: int = 1,
) -> dict:
    """Header facts that `showhdr` must agree with (see verify_with_nmrpipe.py)."""
    return {
        "dims": len(axes),
        "quad": "Complex" if any(a["mode"] == "Complex" for a in axes) else "Real",
        "mode_2d": mode_2d,
        "swapped": endian == ">",
        "order": [2, 1, 3, 4][: len(axes)],
        "file_count": file_count,
        "scale_valid": data_range is not None,
        "min": data_range[0] if data_range else None,
        "max": data_range[1] if data_range else None,
        "axes": axes,
    }


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    h.update(path.read_bytes())
    return h.hexdigest()


def write_pipe_file(path: Path, fdata: np.ndarray, data: np.ndarray, endian: str = "<") -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    header_bytes = np.asarray(fdata, dtype=f"{endian}f4").tobytes()
    body_bytes = np.asarray(data, dtype=f"{endian}f4").tobytes()
    assert len(header_bytes) == 2048
    path.write_bytes(header_bytes + body_bytes)
    return sha256_file(path)


def lorentzian_1d(x: np.ndarray, center: float, gamma: float, amp: float) -> np.ndarray:
    return amp * (gamma**2) / ((x - center) ** 2 + gamma**2)


def generate_1d_real() -> dict:
    rng = np.random.default_rng(42)
    nx = 512
    sw_x, obs_x, orig_x = 8000.0, 600.13, 1200.26  # ~2.0 to ~15.33 ppm
    x = np.arange(nx, dtype=np.float32)
    sig = (
        lorentzian_1d(x, 128.0, 4.0, 100.0)
        + lorentzian_1d(x, 256.0, 6.0, 65.0)
        + lorentzian_1d(x, 384.0, 3.0, -45.0)
        + rng.normal(0.0, 0.5, size=nx).astype(np.float32)
    )
    fdata = make_base_fdata(1, "<")
    fdata[FDSIZE] = float(nx)
    fdata[FDSPECNUM] = 1.0
    fdata[FDQUADFLAG] = 1.0
    fdata[FDF2QUADFLAG] = 1.0
    fdata[FDF2FTFLAG] = 1.0
    fdata[FDF2SW] = sw_x
    fdata[FDF2OBS] = obs_x
    fdata[FDF2ORIG] = orig_x
    fdata[FDF2CAR] = (orig_x + 0.5 * sw_x) / obs_x
    fdata[FDMAX] = float(np.max(sig))
    fdata[FDMIN] = float(np.min(sig))
    fdata[FDSCALEFLAG] = 1.0
    pack_label(fdata, FDF2LABEL, "1H", "<")

    p = OUT_DIR / "1d_real.ft1"
    digest = write_pipe_file(p, fdata, sig, "<")
    return {
        "file": "1d_real.ft1",
        "sha256": digest,
        "dims": 1,
        "endian": "le",
        "shape": [nx],
        "x_ppm_bounds": [
            point_to_ppm(0, nx, sw_x, orig_x, obs_x),
            point_to_ppm(nx - 1, nx, sw_x, orig_x, obs_x),
        ],
        "peak_at_128": float(sig[128]),
        "nmrpipe": nmrpipe_expect(
            [axis_expect(nx, sw_x, obs_x, orig_x, "1H", complex_=False, freq=True)],
            endian="<",
            mode_2d=None,
            data_range=(float(np.min(sig)), float(np.max(sig))),
        ),
    }


def generate_2d_real_pair() -> tuple[dict, dict, list[dict]]:
    rng = np.random.default_rng(101)
    ny, nx = 64, 128
    sw_x, obs_x, orig_x = 4800.0, 800.13, 4800.78  # 1H: ~6.0 to ~12.0 ppm
    sw_y, obs_y, orig_y = 2400.0, 81.08, 8513.40   # 15N: ~105.0 to ~134.6 ppm

    yy, xx = np.mgrid[0:ny, 0:nx].astype(np.float32)
    peaks_spec = [
        {"id": 1, "ass": "G12", "x": 32.0, "y": 16.0, "amp": 120.0, "gx": 2.2, "gy": 1.8},
        {"id": 2, "ass": "A24", "x": 64.0, "y": 32.0, "amp": 95.0, "gx": 2.0, "gy": 2.0},
        {"id": 3, "ass": "L47", "x": 96.0, "y": 48.0, "amp": -75.0, "gx": 2.5, "gy": 1.6},
    ]

    plane = rng.normal(0.0, 0.4, size=(ny, nx)).astype(np.float32)
    for pk in peaks_spec:
        lx = (pk["gx"] ** 2) / ((xx - pk["x"]) ** 2 + pk["gx"] ** 2)
        ly = (pk["gy"] ** 2) / ((yy - pk["y"]) ** 2 + pk["gy"] ** 2)
        plane += (pk["amp"] * lx * ly).astype(np.float32)

    def build_2d(endian: str, filename: str) -> dict:
        fdata = make_base_fdata(2, endian)
        fdata[FDSIZE] = float(nx)
        fdata[FDSPECNUM] = float(ny)
        fdata[FDQUADFLAG] = 1.0
        fdata[FDF2QUADFLAG] = 1.0
        fdata[FDF1QUADFLAG] = 1.0
        fdata[FDF2FTFLAG] = 1.0
        fdata[FDF1FTFLAG] = 1.0
        fdata[FDF2SW] = sw_x
        fdata[FDF2OBS] = obs_x
        fdata[FDF2ORIG] = orig_x
        fdata[FDF2CAR] = (orig_x + 0.5 * sw_x) / obs_x
        fdata[FDF1SW] = sw_y
        fdata[FDF1OBS] = obs_y
        fdata[FDF1ORIG] = orig_y
        fdata[FDF1CAR] = (orig_y + 0.5 * sw_y) / obs_y
        fdata[FDMAX] = float(np.max(plane))
        fdata[FDMIN] = float(np.min(plane))
        fdata[FDSCALEFLAG] = 1.0
        fdata[FD2DPHASE] = float(FD_STATES)
        pack_label(fdata, FDF2LABEL, "HN", endian)
        pack_label(fdata, FDF1LABEL, "N15", endian)

        p = OUT_DIR / filename
        digest = write_pipe_file(p, fdata, plane, endian)
        return {
            "file": filename,
            "sha256": digest,
            "dims": 2,
            "endian": "le" if endian == "<" else "be",
            "shape": [ny, nx],
            "x_ppm_bounds": [
                point_to_ppm(0, nx, sw_x, orig_x, obs_x),
                point_to_ppm(nx - 1, nx, sw_x, orig_x, obs_x),
            ],
            "y_ppm_bounds": [
                point_to_ppm(0, ny, sw_y, orig_y, obs_y),
                point_to_ppm(ny - 1, ny, sw_y, orig_y, obs_y),
            ],
            "sample_points": {
                "16_32": float(plane[16, 32]),
                "32_64": float(plane[32, 64]),
                "48_96": float(plane[48, 96]),
            },
            "nmrpipe": nmrpipe_expect(
                [
                    axis_expect(nx, sw_x, obs_x, orig_x, "HN", complex_=False, freq=True),
                    axis_expect(ny, sw_y, obs_y, orig_y, "N15", complex_=False, freq=True),
                ],
                endian=endian,
                mode_2d="States",
                data_range=(float(np.min(plane)), float(np.max(plane))),
            ),
        }

    le_meta = build_2d("<", "2d_real.ft2")
    be_meta = build_2d(">", "2d_real_be.ft2")

    # Populate expected peak coordinates for peaks.tab
    enriched_peaks = []
    for pk in peaks_spec:
        enriched_peaks.append({
            **pk,
            "x_ppm": point_to_ppm(int(pk["x"]), nx, sw_x, orig_x, obs_x),
            "y_ppm": point_to_ppm(int(pk["y"]), ny, sw_y, orig_y, obs_y),
            "height": float(plane[int(pk["y"]), int(pk["x"])]),
        })
    return le_meta, be_meta, enriched_peaks


def generate_2d_hypercomplex_fid() -> dict:
    """Unprocessed 2D hypercomplex FID: separated X (real[nx], imag[nx]) and interleaved Y."""
    ny_complex = 16
    ny_vectors = ny_complex * 2
    nx = 64
    sw_x, obs_x, orig_x = 8000.0, 600.13, 2800.0
    sw_y, obs_y, orig_y = 2000.0, 60.81, 6081.0

    t_x = np.arange(nx, dtype=np.float32) / sw_x
    t_y = np.arange(ny_complex, dtype=np.float32) / sw_y
    omega_x = 2.0 * math.pi * 1200.0
    omega_y = 2.0 * math.pi * 350.0
    p0_rad = math.radians(35.0)

    # Storage layout: each of ny_vectors rows has [nx real floats, nx imag floats]
    raw = np.zeros((ny_vectors, 2 * nx), dtype="<f4")
    for iy in range(ny_complex):
        env_y = math.exp(-t_y[iy] * 15.0)
        cos_y = env_y * math.cos(omega_y * t_y[iy])
        sin_y = env_y * math.sin(omega_y * t_y[iy])
        fid_x = np.exp(-t_x * 25.0) * np.exp(1j * (omega_x * t_x + p0_rad))
        # Even row: Y-real; Odd row: Y-imag
        raw[2 * iy, :nx] = (cos_y * fid_x.real).astype(np.float32)
        raw[2 * iy, nx:] = (cos_y * fid_x.imag).astype(np.float32)
        raw[2 * iy + 1, :nx] = (sin_y * fid_x.real).astype(np.float32)
        raw[2 * iy + 1, nx:] = (sin_y * fid_x.imag).astype(np.float32)

    fdata = make_base_fdata(2, "<")
    fdata[FDSIZE] = float(nx)
    fdata[FDSPECNUM] = float(ny_vectors)
    fdata[FDQUADFLAG] = 0.0
    fdata[FDF2QUADFLAG] = 0.0
    fdata[FDF1QUADFLAG] = 0.0
    fdata[FDF2FTFLAG] = 0.0
    fdata[FDF1FTFLAG] = 0.0
    fdata[FDF2SW] = sw_x
    fdata[FDF2OBS] = obs_x
    fdata[FDF2ORIG] = orig_x
    fdata[FDF1SW] = sw_y
    fdata[FDF1OBS] = obs_y
    fdata[FDF1ORIG] = orig_y
    fdata[FD2DPHASE] = float(FD_STATES)
    pack_label(fdata, FDF2LABEL, "1H", "<")
    pack_label(fdata, FDF1LABEL, "15N", "<")

    p = OUT_DIR / "2d_hypercomplex.fid"
    digest = write_pipe_file(p, fdata, raw, "<")
    return {
        "file": "2d_hypercomplex.fid",
        "sha256": digest,
        "dims": 2,
        "quad_x": "complex",
        "quad_y": "complex",
        "nx_complex_pairs": nx,
        "ny_vectors": ny_vectors,
        "row0_re0": float(raw[0, 0]),
        "row0_im0": float(raw[0, nx]),
        "nmrpipe": nmrpipe_expect(
            [
                axis_expect(nx, sw_x, obs_x, orig_x, "1H", complex_=True, freq=False),
                # FDSPECNUM counts real + imaginary rows together; showhdr confirms this.
                axis_expect(ny_vectors, sw_y, obs_y, orig_y, "15N", complex_=True, freq=False),
            ],
            endian="<",
            mode_2d="States",
            data_range=None,
        ),
    }


def generate_3d_multifile_cube() -> dict:
    rng = np.random.default_rng(303)
    nz, ny, nx = 8, 32, 64
    sw_x, obs_x, orig_x = 4000.0, 800.13, 5200.0
    sw_y, obs_y, orig_y = 12000.0, 201.19, 2011.9
    sw_z, obs_z, orig_z = 2400.0, 81.08, 8513.4

    zz, yy, xx = np.mgrid[0:nz, 0:ny, 0:nx].astype(np.float32)
    cube = rng.normal(0.0, 0.25, size=(nz, ny, nx)).astype(np.float32)
    # Two known 3D peaks across planes z=2 and z=5
    cube += (150.0 * np.exp(-(((zz - 2.0) / 1.0) ** 2 + ((yy - 10.0) / 2.0) ** 2 + ((xx - 20.0) / 2.5) ** 2))).astype(np.float32)
    cube += (110.0 * np.exp(-(((zz - 5.0) / 1.0) ** 2 + ((yy - 22.0) / 2.0) ** 2 + ((xx - 44.0) / 2.5) ** 2))).astype(np.float32)

    digests = []
    for iz in range(nz):
        fdata = make_base_fdata(3, "<")
        fdata[FDSIZE] = float(nx)
        fdata[FDSPECNUM] = float(ny)
        fdata[FDF3SIZE] = float(nz)
        fdata[FDFILECOUNT] = float(nz)
        fdata[FDSLICECOUNT] = float(ny)
        fdata[FDQUADFLAG] = 1.0
        fdata[FDF2QUADFLAG] = 1.0
        fdata[FDF1QUADFLAG] = 1.0
        fdata[FDF3QUADFLAG] = 1.0
        fdata[FDF2FTFLAG] = 1.0
        fdata[FDF1FTFLAG] = 1.0
        fdata[FDF3FTFLAG] = 1.0
        fdata[FDF2SW], fdata[FDF2OBS], fdata[FDF2ORIG] = sw_x, obs_x, orig_x
        fdata[FDF1SW], fdata[FDF1OBS], fdata[FDF1ORIG] = sw_y, obs_y, orig_y
        fdata[FDF3SW], fdata[FDF3OBS], fdata[FDF3ORIG] = sw_z, obs_z, orig_z
        fdata[FDMAX] = float(np.max(cube))
        fdata[FDMIN] = float(np.min(cube))
        fdata[FDSCALEFLAG] = 1.0
        fdata[FD2DPHASE] = float(FD_STATES)
        pack_label(fdata, FDF2LABEL, "HN", "<")
        pack_label(fdata, FDF1LABEL, "C13", "<")
        pack_label(fdata, FDF3LABEL, "N15", "<")

        rel = f"cube3d/test{iz + 1:03d}.ft3"
        digests.append(write_pipe_file(OUT_DIR / rel, fdata, cube[iz], "<"))

    return {
        "template": "cube3d/test%03d.ft3",
        "dims": 3,
        "shape": [nz, ny, nx],
        "file_count": nz,
        "plane_sha256": digests,
        "known_voxels": {
            "2_10_20": float(cube[2, 10, 20]),
            "5_22_44": float(cube[5, 22, 44]),
        },
        # Checked against the first plane file; every plane carries the same header.
        "nmrpipe": nmrpipe_expect(
            [
                axis_expect(nx, sw_x, obs_x, orig_x, "HN", complex_=False, freq=True),
                axis_expect(ny, sw_y, obs_y, orig_y, "C13", complex_=False, freq=True),
                axis_expect(nz, sw_z, obs_z, orig_z, "N15", complex_=False, freq=True),
            ],
            endian="<",
            mode_2d="States",
            data_range=(float(np.min(cube)), float(np.max(cube))),
            file_count=nz,
        ),
    }


def generate_supporting_fixtures(peaks: list[dict], plane_meta: dict) -> dict:
    # 1. GDB peaks.tab (DATA bounds are the exact first/last point ppm of 2d_real.ft2)
    ny, nx = plane_meta["shape"]
    (x_hi, x_lo), (y_hi, y_lo) = plane_meta["x_ppm_bounds"], plane_meta["y_ppm_bounds"]
    tab_lines = [
        "REMARK spex Phase 0 golden peak table",
        f"DATA X_AXIS HN 1 {nx} {x_hi:.3f}ppm {x_lo:.3f}ppm",
        f"DATA Y_AXIS N15 1 {ny} {y_hi:.3f}ppm {y_lo:.3f}ppm",
        "",
        "VARS   INDEX X_AXIS Y_AXIS X_PPM Y_PPM HEIGHT ASS",
        "FORMAT %5d %8.3f %8.3f %8.3f %8.3f %+e %s",
        "",
    ]
    for pk in peaks:
        tab_lines.append(
            f"{pk['id']:5d} {pk['x'] + 1.0:8.3f} {pk['y'] + 1.0:8.3f} "
            f"{pk['x_ppm']:8.3f} {pk['y_ppm']:8.3f} {pk['height']:+.6e} {pk['ass']}"
        )
    tab_path = OUT_DIR / "peaks.tab"
    tab_path.write_text("\n".join(tab_lines) + "\n", encoding="utf-8")

    # 2. Sample nmrproc.com
    com_text = """#!/bin/csh

nmrPipe -in 2d_hypercomplex.fid \
| nmrPipe -fn SP -off 0.5 -end 0.98 -pow 2 -c 0.5 \
| nmrPipe -fn ZF -auto \
| nmrPipe -fn FT -auto \
| nmrPipe -fn PS -p0 0.0 -p1 0.0 -di \
| nmrPipe -fn TP \
| nmrPipe -fn SP -off 0.5 -end 0.98 -pow 1 -c 0.5 \
| nmrPipe -fn ZF -auto \
| nmrPipe -fn FT -auto \
| nmrPipe -fn PS -p0 0.0 -p1 0.0 -di \
| nmrPipe -fn TP \
  -ov -out 2d_processed.ft2
"""
    com_path = OUT_DIR / "nmrproc.com"
    com_path.write_text(com_text, encoding="utf-8")

    # 3. Minimal Bruker 2D acqus / acqu2s / ser for spex-conv
    bruker_dir = OUT_DIR / "bruker_2d"
    bruker_dir.mkdir(parents=True, exist_ok=True)
    (bruker_dir / "acqus").write_text(
        "##TITLE= Parameter file, TopSpin 4.1\n"
        "##$BYTORDA= 0\n"
        "##$DECIM= 2000\n"
        "##$DSPFVS= 20\n"
        "##$DTYPA= 0\n"
        "##$GRPDLY= 67.9841766357422\n"
        "##$NUC1= <1H>\n"
        "##$O1= 3760.61\n"
        "##$SFO1= 800.1337606\n"
        "##$SW_h= 11160.7142857143\n"
        "##$TD= 256\n"
        "##END=\n",
        encoding="utf-8",
    )
    (bruker_dir / "acqu2s").write_text(
        "##TITLE= Parameter file, TopSpin 4.1\n"
        "##$FnMODE= 6\n"
        "##$NUC1= <15N>\n"
        "##$O1= 9567.44\n"
        "##$SFO1= 81.0859674\n"
        "##$SW_h= 2432.794\n"
        "##$TD= 32\n"
        "##END=\n",
        encoding="utf-8",
    )
    # 32 x 256 int32 little-endian dummy ser
    (bruker_dir / "ser").write_bytes(np.zeros((32, 256), dtype="<i4").tobytes())

    return {
        "peaks_tab": {"file": "peaks.tab", "sha256": sha256_file(tab_path), "rows": len(peaks)},
        "nmrproc_com": {"file": "nmrproc.com", "sha256": sha256_file(com_path)},
        "bruker_2d": {"dir": "bruker_2d", "td_x": 256, "td_y": 32, "fn_mode": 6},
    }


def generate_overlay_variants() -> dict:
    """Synthetic 2D variants for P2-02 overlay alignment tests:
    - `2d_overlay_shift.ft2`: same grid as `2d_real.ft2`, peaks shifted +0.200 ppm in 1H.
    - `2d_overlay_sw.ft2`: different size (96x48) and sweep widths, peaks at the EXACT
      same chemical shifts as `2d_real.ft2` so ppm-space alignment is verifiable to < 1 px.
    """
    # Exact peak chemical shifts of 2d_real.ft2 (128x64):
    # G12: (32, 16), A24: (64, 32), L47: (96, 48)
    base_peaks = [
        {"ass": "G12", "x_ppm": point_to_ppm(32, 128, 4800.0, 4800.78, 800.13), "y_ppm": point_to_ppm(16, 64, 2400.0, 8513.40, 81.08), "amp": 120.0},
        {"ass": "A24", "x_ppm": point_to_ppm(64, 128, 4800.0, 4800.78, 800.13), "y_ppm": point_to_ppm(32, 64, 2400.0, 8513.40, 81.08), "amp": 95.0},
        {"ass": "L47", "x_ppm": point_to_ppm(96, 128, 4800.0, 4800.78, 800.13), "y_ppm": point_to_ppm(48, 64, 2400.0, 8513.40, 81.08), "amp": -75.0},
    ]

    def ppm_to_pt(ppm: float, n: int, sw: float, orig: float, obs: float) -> float:
        return (n - 1) - (ppm * obs - orig) * n / sw

    def build_variant(filename: str, seed: int, nx: int, ny: int, sw_x: float, orig_x: float, sw_y: float, orig_y: float, dx_ppm: float) -> dict:
        rng = np.random.default_rng(seed)
        obs_x, obs_y = 800.13, 81.08
        yy, xx = np.mgrid[0:ny, 0:nx].astype(np.float32)
        plane = rng.normal(0.0, 0.35, size=(ny, nx)).astype(np.float32)
        for pk in base_peaks:
            px = ppm_to_pt(pk["x_ppm"] + dx_ppm, nx, sw_x, orig_x, obs_x)
            py = ppm_to_pt(pk["y_ppm"], ny, sw_y, orig_y, obs_y)
            gx, gy = 2.0, 1.8
            lx = (gx ** 2) / ((xx - px) ** 2 + gx ** 2)
            ly = (gy ** 2) / ((yy - py) ** 2 + gy ** 2)
            plane += (pk["amp"] * lx * ly).astype(np.float32)

        fdata = make_base_fdata(2, "<")
        fdata[FDSIZE] = float(nx)
        fdata[FDSPECNUM] = float(ny)
        fdata[FDQUADFLAG] = 1.0
        fdata[FDF2QUADFLAG] = 1.0
        fdata[FDF1QUADFLAG] = 1.0
        fdata[FDF2FTFLAG] = 1.0
        fdata[FDF1FTFLAG] = 1.0
        fdata[FDF2SW] = sw_x
        fdata[FDF2OBS] = obs_x
        fdata[FDF2ORIG] = orig_x
        fdata[FDF2CAR] = (orig_x + 0.5 * sw_x) / obs_x
        fdata[FDF1SW] = sw_y
        fdata[FDF1OBS] = obs_y
        fdata[FDF1ORIG] = orig_y
        fdata[FDF1CAR] = (orig_y + 0.5 * sw_y) / obs_y
        fdata[FDMAX] = float(np.max(plane))
        fdata[FDMIN] = float(np.min(plane))
        fdata[FDSCALEFLAG] = 1.0
        fdata[FD2DPHASE] = float(FD_STATES)
        pack_label(fdata, FDF2LABEL, "HN", "<")
        pack_label(fdata, FDF1LABEL, "N15", "<")

        p = OUT_DIR / filename
        digest = write_pipe_file(p, fdata, plane, "<")
        return {
            "file": filename,
            "sha256": digest,
            "dims": 2,
            "endian": "le",
            "shape": [ny, nx],
            "x_ppm_bounds": [point_to_ppm(0, nx, sw_x, orig_x, obs_x), point_to_ppm(nx - 1, nx, sw_x, orig_x, obs_x)],
            "y_ppm_bounds": [point_to_ppm(0, ny, sw_y, orig_y, obs_y), point_to_ppm(ny - 1, ny, sw_y, orig_y, obs_y)],
        }

    return {
        "2d_overlay_shift": build_variant("2d_overlay_shift.ft2", 202, 128, 64, 4800.0, 4800.78, 2400.0, 8513.40, +0.200),
        "2d_overlay_sw": build_variant("2d_overlay_sw.ft2", 203, 96, 48, 4000.0, 5200.84, 2000.0, 8756.64, 0.0),
    }


def generate_relaxation_tab() -> dict:
    """Synthetic T1 relaxation decay `.tab` for P3-01 XY plot, error bars,
    fit overlays, and GDB grid tests (`docs/specs/P3_FITTING_VIEWERS.md`)."""
    rng = np.random.default_rng(301)
    delays_ms = [10.0, 40.0, 80.0, 150.0, 250.0, 400.0, 600.0, 850.0, 1150.0, 1500.0]
    lines = [
        "REMARK spex Phase 3 synthetic T1 relaxation decay table",
        "DATA EXPERIMENT T1_15N_800MHz",
        "",
        "VARS   INDEX DELAY_MS INTENSITY_G12 DINT_G12 INTENSITY_A24 DINT_A24 NOTE",
        "FORMAT %5d %9.2f %12.4f %10.4f %12.4f %10.4f %s",
        "",
    ]
    for i, t in enumerate(delays_ms, start=1):
        y1 = 1000.0 * float(np.exp(-0.00145 * t)) + float(rng.normal(0.0, 8.0))
        e1 = 26.0 + float(rng.uniform(0.0, 8.0))
        y2 = 780.0 * float(np.exp(-0.00210 * t)) + float(rng.normal(0.0, 6.0))
        e2 = 20.0 + float(rng.uniform(0.0, 7.0))
        note = "None" if i in (4, 8) else "ok"
        lines.append(f"{i:5d} {t:9.2f} {y1:12.4f} {e1:10.4f} {y2:12.4f} {e2:10.4f} {note}")
    tab_path = OUT_DIR / "relaxation.tab"
    tab_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return {
        "relaxation_tab": {
            "file": "relaxation.tab",
            "sha256": sha256_file(tab_path),
            "rows": len(delays_ms),
        }
    }


def main() -> None:
    d1 = generate_1d_real()
    d2_le, d2_be, peaks = generate_2d_real_pair()
    d2_hc = generate_2d_hypercomplex_fid()
    d3 = generate_3d_multifile_cube()
    support = generate_supporting_fixtures(peaks, d2_le)
    overlays = generate_overlay_variants()
    relax = generate_relaxation_tab()

    manifest = {
        "generator_version": "0.3.0",
        "fixtures": {
            "1d_real": d1,
            "2d_real": d2_le,
            "2d_real_be": d2_be,
            "2d_hypercomplex": d2_hc,
            "cube3d": d3,
            **overlays,
            **support,
            **relax,
        },
    }
    manifest_path = OUT_DIR / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"Generated spex Phase 0 golden fixtures in {OUT_DIR}")


if __name__ == "__main__":
    main()
