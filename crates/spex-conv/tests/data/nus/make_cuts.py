#!/usr/bin/env python3
"""Cuts the hand-made NUS references down to fixtures (P1-27).

The references (docs/specs/P1_NUS.md §0, made with NMRPipe 12.6 on
2026-12-18) are too large to commit:

- hnca/: the NMRPipe NUS demo HNCA expanded by nusExpand.tcl (fid/) and its
  sampling mask (mask/, nusExpand.tcl -mask -noexpand -mode pipe).
- hsqc-resample/: nmrDraw -resample on the drb2d1 HSQC (resampleNMR.com,
  nusCompress.tcl -mode pipe -nocompress): test.fid in, nus.fid, mask.fid
  and nuslist_us out.

A cut keeps the first K complex X points of every vector and sets FDSIZE to
K; nothing else changes. The mask header is the FID header with only Y/Z
fields rewritten and its rows are constant, and resampling is a pointwise
product, so cutting commutes with both: spex's output on a cut input must
equal the cut of NMRPipe's output, byte for byte.

Usage: make_cuts.py [REF_DIR]   (default $SPEX_NUS_REF or ~/spex-try/nus-ref)
"""

import os
import struct
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
K = 2  # complex X points kept
FDSIZE = 99
FDQUADFLAG_X = 56  # NDQUADFLAG of F2, the direct dimension (FDDIMORDER1 = 2)
HNCA_MASK_PLANES = [1, 2, 31, 32, 97, 98, 127, 128]


def cut(src, dst):
    data = open(src, "rb").read()
    hdr = list(struct.unpack("<512f", data[:2048]))
    assert abs(hdr[2] - 2.345) < 1e-6, f"{src}: not little-endian NMRPipe"
    n = int(hdr[FDSIZE])
    q = 2 if int(hdr[FDQUADFLAG_X]) == 0 else 1
    body = data[2048:]
    row = 4 * n * q
    assert len(body) % row == 0, f"{src}: {len(body)} bytes is not whole rows"
    out = bytearray(data[:2048])
    out[4 * FDSIZE : 4 * FDSIZE + 4] = struct.pack("<f", float(K))
    for r in range(len(body) // row):
        v = body[r * row : (r + 1) * row]
        for part in range(q):
            out += v[4 * n * part : 4 * (n * part + K)]
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    open(dst, "wb").write(out)


def copy(src, dst):
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    open(dst, "wb").write(open(src, "rb").read())


def main():
    ref = sys.argv[1] if len(sys.argv) > 1 else os.environ.get(
        "SPEX_NUS_REF", os.path.expanduser("~/spex-try/nus-ref"))
    h = os.path.join(ref, "hnca")
    out = os.path.join(HERE, "hnca_cut")
    copy(os.path.join(h, "nuslist"), os.path.join(out, "nuslist"))
    cut(os.path.join(h, "fid/test001.fid"), os.path.join(out, "fid/test001.fid"))
    for p in HNCA_MASK_PLANES:
        name = "mask/test%03d.fid" % p
        cut(os.path.join(h, name), os.path.join(out, name))

    s = os.path.join(ref, "hsqc-resample")
    out = os.path.join(HERE, "hsqc_resample_cut")
    copy(os.path.join(s, "nuslist_us"), os.path.join(out, "nuslist_us"))
    for name in ["test.fid", "nus.fid", "mask.fid"]:
        cut(os.path.join(s, name), os.path.join(out, name))


if __name__ == "__main__":
    main()
