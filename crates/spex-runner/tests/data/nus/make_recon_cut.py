#!/usr/bin/env python3
"""Cuts the demo HNCA NUS data down for the reconstruction tests (P1-28).

Input: the hand-made reference hnca/ (docs/specs/P1_NUS.md §0): fid/ and
mask/ written by the demo's fid.com (nusExpand.tcl), and nuslist.
Output: <OUT>/fid/test%03d.fid, <OUT>/mask/test%03d.fid and <OUT>/nuslist,
with only the first K complex X points of every vector kept, and the X size
fields (FDSIZE, NDAPOD and NDTDSIZE of F2) set to K; nothing else changes. Y and Z, and so the sampling pattern, are whole.

It also writes a 2D NUS input from the uniform HSQC (hsqc-resample/test.fid):
<OUT2>/test.fid (a copy) and <OUT2>/nuslist, a fixed schedule of about half
the 256 complex Y increments (always 0). nus.fid and mask.fid are then made
from them with spex-nus as nusCompress.tcl -mode pipe -nocompress (P1-27,
byte-identical to NMRPipe's).

The IST and SMILE references in ~/spex-try/nus-ref/ist-ref/ were made from
this cut (README there), and crates/spex-runner/tests/nus_recon.rs runs
spex's jobs on the same cut.

Usage: make_recon_cut.py [REF_DIR [OUT_DIR [OUT2_DIR]]]
  REF_DIR default: $SPEX_NUS_REF or ~/spex-try/nus-ref
  OUT_DIR default: REF_DIR/ist-ref/hnca_cut
  OUT2_DIR default: REF_DIR/ist-ref/hsqc_cut
"""

import os
import struct
import sys

K = 128  # complex X points kept (NMRPipe's SOL aborts on 64)
FDSIZE = 99
FDF2APOD = 95
FDF2TDSIZE = 386
FDQUADFLAG_X = 56  # NDQUADFLAG of F2, the direct dimension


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
    for i in (FDSIZE, FDF2APOD, FDF2TDSIZE):
        out[4 * i : 4 * i + 4] = struct.pack("<f", float(K))
    for r in range(len(body) // row):
        v = body[r * row : (r + 1) * row]
        for part in range(q):
            out += v[4 * n * part : 4 * (n * part + K)]
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    open(dst, "wb").write(out)


def main():
    ref = sys.argv[1] if len(sys.argv) > 1 else os.environ.get(
        "SPEX_NUS_REF", os.path.expanduser("~/spex-try/nus-ref"))
    out = sys.argv[2] if len(sys.argv) > 2 else os.path.join(ref, "ist-ref", "hnca_cut")
    h = os.path.join(ref, "hnca")
    for sub in ["fid", "mask"]:
        names = sorted(os.listdir(os.path.join(h, sub)))
        for name in names:
            cut(os.path.join(h, sub, name), os.path.join(out, sub, name))
    os.makedirs(out, exist_ok=True)
    open(os.path.join(out, "nuslist"), "wb").write(open(os.path.join(h, "nuslist"), "rb").read())

    out2 = sys.argv[3] if len(sys.argv) > 3 else os.path.join(ref, "ist-ref", "hsqc_cut")
    os.makedirs(out2, exist_ok=True)
    src = os.path.join(ref, "hsqc-resample", "test.fid")
    open(os.path.join(out2, "test.fid"), "wb").write(open(src, "rb").read())
    rows = [i for i in range(256) if i == 0 or (i * 37) % 100 < 50]
    with open(os.path.join(out2, "nuslist"), "w") as f:
        for i in rows:
            f.write(f"{i}\n")


if __name__ == "__main__":
    main()
