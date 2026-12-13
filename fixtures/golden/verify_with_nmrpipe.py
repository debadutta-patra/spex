#!/usr/bin/env python3
"""Cross-check the golden fixtures against a local 64-bit NMRPipe install.

For every fixture in manifest.json that has an "nmrpipe" section, this runs
NMRPipe's `showhdr` and checks that NMRPipe reads the header the way the
generator intended: dimensions, byte order, quad/2D mode, file count, data
range, and per-axis size, SW, OBS, ORIG, label, mode and domain. It also
checks that the file length NMRPipe predicts matches the real one.

NMRPipe is a C-shell environment, so the tools are run through `csh -f` after
sourcing NMRPipe's own init script. The init script is found, in order, from:
  1. --init PATH, or the NMRPIPE_INIT environment variable
  2. $NMRBASE/com/nmrInit.$NMRBINTYPE.com, if both are set
  3. the same two variables as seen by a csh login shell (your ~/.cshrc)

Exit codes: 0 all checks passed (or NMRPipe not found, unless --require),
1 a check failed, 2 NMRPipe not found and --require was given.
Uses the Python standard library only.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import shlex
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent


def find_init(explicit: str | None) -> Path | None:
    candidates: list[str] = []
    if explicit:
        candidates.append(explicit)
    if os.environ.get("NMRPIPE_INIT"):
        candidates.append(os.environ["NMRPIPE_INIT"])
    base, bintype = os.environ.get("NMRBASE"), os.environ.get("NMRBINTYPE")
    if base and bintype:
        candidates.append(f"{base}/com/nmrInit.{bintype}.com")
    if not candidates and shutil.which("csh"):
        # Ask a csh login shell, which reads ~/.cshrc, where NMRPipe users set these.
        out = subprocess.run(
            ["csh", "-c", 'echo "$NMRBASE" "$NMRBINTYPE"'],
            capture_output=True,
            text=True,
            timeout=30,
            stdin=subprocess.DEVNULL,
        )
        parts = out.stdout.split()
        if out.returncode == 0 and len(parts) == 2:
            candidates.append(f"{parts[0]}/com/nmrInit.{parts[1]}.com")
    for c in candidates:
        if Path(c).is_file():
            return Path(c)
    return None


def run_csh(init: Path, command: str) -> str:
    """Run one command in a clean csh with only NMRPipe's init script sourced."""
    script = f"source {shlex.quote(str(init))} >& /dev/null; {command}"
    out = subprocess.run(
        ["csh", "-f", "-c", script],
        capture_output=True,
        text=True,
        timeout=60,
        stdin=subprocess.DEVNULL,
    )
    if out.returncode != 0:
        raise RuntimeError(f"`{command}` failed ({out.returncode}): {out.stderr.strip()}")
    return out.stdout


def is_elf64(path: Path) -> bool:
    with path.open("rb") as fh:
        ident = fh.read(5)
    return ident[:4] == b"\x7fELF" and ident[4] == 2  # EI_CLASS == ELFCLASS64


def parse_showhdr(text: str) -> dict:
    """Parse the summary block `showhdr` prints (NMRPipe linux239_64 format)."""
    h: dict = {"axes": {}}
    if m := re.search(r"DIM:\s*(\d+)\s+QUAD:\s*(\w+)\s+2DMODE:\s*(\w+)", text):
        h["dims"], h["quad"], h["mode_2d"] = int(m[1]), m[2], m[3]
    if m := re.search(r"BYTES:\s*(\d+)\s+PRED:\s*(\d+)\s+MIN:\s*(\S+)\s+MAX:\s*(\S+)\s+VALID:\s*(\d+)", text):
        h["bytes"], h["pred"] = int(m[1]), int(m[2])
        h["min"], h["max"], h["valid"] = float(m[3]), float(m[4]), m[5] != "0"
    if m := re.search(r"ORDER:\s*([\d ]+?)\s+PIPE:.*?FILES:\s*(\d+)(.*)", text):
        h["order"] = [int(v) for v in m[1].split()]
        h["file_count"] = int(m[2])
        h["swapped"] = "Swapped" in m[3]
    rows = {
        "size": r"DATA SIZE:",
        "sw_hz": r"SW Hz:",
        "obs_mhz": r"OBS MHz:",
        "orig_hz": r"ORIG Hz:",
        "domain": r"DOMAIN:",
        "mode": r"MODE:",
        "label": r"NAME:",
    }
    for key, label in rows.items():
        if m := re.search(rf"^{label}(.*)$", text, re.M):
            h["axes"][key] = m[1].split()
    return h


def close(actual: float, expected: float, rel: float, abs_: float) -> bool:
    return math.isclose(actual, expected, rel_tol=rel, abs_tol=abs_)


def check_fixture(name: str, path: Path, expect: dict, init: Path) -> list[str]:
    errors: list[str] = []
    hdr = parse_showhdr(run_csh(init, f"showhdr {shlex.quote(str(path))}"))

    def need(cond: bool, msg: str) -> None:
        if not cond:
            errors.append(f"{name}: {msg}")

    need(hdr.get("bytes") == hdr.get("pred"), f"file is {hdr.get('bytes')} bytes but NMRPipe predicts {hdr.get('pred')}")
    for key in ("dims", "quad", "swapped", "order", "file_count"):
        need(hdr.get(key) == expect[key], f"{key}: showhdr says {hdr.get(key)!r}, expected {expect[key]!r}")
    if expect["mode_2d"] is not None:
        need(hdr.get("mode_2d") == expect["mode_2d"], f"2DMODE: showhdr says {hdr.get('mode_2d')!r}, expected {expect['mode_2d']!r}")
    need(hdr.get("valid") == expect["scale_valid"], f"VALID: showhdr says {hdr.get('valid')}, expected {expect['scale_valid']}")
    if expect["scale_valid"]:
        # showhdr prints 6 significant figures.
        for key in ("min", "max"):
            need(close(hdr.get(key, math.nan), expect[key], 1e-5, 1e-4), f"{key.upper()}: showhdr says {hdr.get(key)}, expected {expect[key]}")

    axes = hdr["axes"]
    for i, ax in enumerate(expect["axes"]):
        def col(key: str) -> str | None:
            values = axes.get(key, [])
            return values[i] if i < len(values) else None

        need(col("size") == str(ax["size"]), f"axis {i + 1} size: showhdr says {col('size')}, expected {ax['size']}")
        for key in ("sw_hz", "obs_mhz", "orig_hz"):
            # Values are stored as f32, then printed with 6 decimals.
            got = col(key)
            ok = got is not None and close(float(got), ax[key], 1e-6, 2e-3)
            need(ok, f"axis {i + 1} {key}: showhdr says {got}, expected {ax[key]}")
        for key in ("label", "mode", "domain"):
            need(col(key) == ax[key], f"axis {i + 1} {key}: showhdr says {col(key)!r}, expected {ax[key]!r}")
    return errors


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--init", help="path to NMRPipe's nmrInit.<type>.com")
    ap.add_argument("--require", action="store_true", help="fail (exit 2) if NMRPipe is not found")
    args = ap.parse_args()

    if not shutil.which("csh"):
        print("csh not found; NMRPipe needs the C shell. Skipping native NMRPipe verification.")
        return 2 if args.require else 0
    init = find_init(args.init)
    if init is None:
        print("NMRPipe init script not found (set NMRPIPE_INIT or NMRBASE/NMRBINTYPE). Skipping.")
        return 2 if args.require else 0

    showhdr = Path(run_csh(init, "which showhdr").strip())
    print(f"NMRPipe init: {init}\nshowhdr:      {showhdr}")
    if not is_elf64(showhdr):
        print(f"FAIL: {showhdr} is not a 64-bit ELF binary (AGENTS.md invariant 1).")
        return 1

    manifest = json.loads((HERE / "manifest.json").read_text(encoding="utf-8"))
    errors: list[str] = []
    checked = 0
    for name, fx in manifest["fixtures"].items():
        expect = fx.get("nmrpipe")
        if expect is None:
            continue
        rel = fx.get("file") or fx["template"] % 1
        errors += check_fixture(name, HERE / rel, expect, init)
        checked += 1
        print(f"  checked {name} ({rel})")

    if errors:
        print(f"\nFAIL: {len(errors)} mismatch(es) between NMRPipe and manifest.json:")
        for e in errors:
            print(f"  - {e}")
        return 1
    print(f"\nOK: NMRPipe agrees with manifest.json for all {checked} fixtures.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
