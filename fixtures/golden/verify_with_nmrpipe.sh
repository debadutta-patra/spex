#!/usr/bin/env bash
# Cross-check the golden fixtures against a local 64-bit NMRPipe install.
# Thin wrapper kept for docs/specs/P0_BOOTSTRAP.md; see verify_with_nmrpipe.py.
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec python3 "$DIR/verify_with_nmrpipe.py" "$@"
