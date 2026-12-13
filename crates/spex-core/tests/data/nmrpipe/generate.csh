#!/bin/csh -f
# Regenerates the NMRPipe reference outputs in this directory with a local
# 64-bit NMRPipe install. Never uses the 32-bit nmrbin.linux9 tree.
#
#   csh -f generate.csh <out_dir> <fixtures_golden_dir> [NMRBASE]
#
# tests/nmrpipe_parity.rs checks the committed outputs without NMRPipe, and
# (with SPEX_NMRPIPE=1) reruns this script and checks the fresh outputs too.
if ($#argv < 2) then
  echo "usage: generate.csh out_dir fixtures_golden_dir [NMRBASE]"
  exit 2
endif
set out = $1
set gold = $2
if ($#argv >= 3) then
  set base = $3
else
  set base = /softwares/nmrpipe
endif
source $base/com/nmrInit.linux239_64.com >& /dev/null
set path = ($base/nmrbin.linux239_64 $path)
set echo_style = both
mkdir -p $out/ht $out/cube $out/d4
cd $out

# Hilbert transform and phase correction of a real 1D spectrum (512 points),
# and of its first 500 points, where -zf pads to the next power of two.
set in = $gold/1d_real.ft1
nmrPipe -in $in -fn HT -ps0-0 -out ht/ht.ft1 -ov -verb 0 || exit 1
nmrPipe -in $in -fn HT -ps0-0 -zf -out ht/htzf.ft1 -ov -verb 0 || exit 1
nmrPipe -in $in -fn HT -ps0-0 | nmrPipe -fn PS -p0 37.5 -p1 -112.0 -out ht/htps.ft1 -ov -verb 0 || exit 1
nmrPipe -in $in -fn HT -ps0-0 | nmrPipe -fn PS -p0 37.5 -p1 -112.0 -inv -out ht/htpsinv.ft1 -ov -verb 0 || exit 1
nmrPipe -in $in -fn EXT -x1 1 -xn 500 | nmrPipe -fn HT -ps0-0 -out ht/ht500.ft1 -ov -verb 0 || exit 1
nmrPipe -in $in -fn EXT -x1 1 -xn 500 | nmrPipe -fn HT -ps0-0 -zf | nmrPipe -fn PS -p0 -61.25 -p1 245.5 -out ht/ht500zfps.ft1 -ov -verb 0 || exit 1

# Complex FT along X of the hypercomplex FID.
nmrPipe -in $gold/2d_hypercomplex.fid -fn FT -out ht/ft.fid -ov -verb 0 || exit 1

# 3D: the golden cube cropped to 8x8x8, as %03d planes, as a single-file
# stream, with complex Z (HT along Z), and Z-transposed.
xyz2pipe -in $gold/cube3d/test%03d.ft3 -x \
  | nmrPipe -fn EXT -x1 1 -xn 8 -verb 0 \
  | nmrPipe -fn TP -verb 0 | nmrPipe -fn EXT -x1 9 -xn 16 -verb 0 | nmrPipe -fn TP -verb 0 \
  | pipe2xyz -out cube/real/t%03d.ft3 -ov || exit 1
xyz2pipe -in cube/real/t%03d.ft3 -x > cube/stream.ft3 || exit 1
xyz2pipe -in cube/real/t%03d.ft3 -z | nmrPipe -fn HT -ps0-0 \
  | pipe2xyz -z -out cube/zcplx/t%03d.ft3 -ov || exit 1
xyz2pipe -in cube/real/t%03d.ft3 -x | nmrPipe -fn ZTP \
  | pipe2xyz -out cube/ztp/t%03d.ft3 -ov || exit 1

# 4D: a tiny all-complex time-domain stream and its %02d%03d file set.
simTimeND -in None -ndim 4 -xN 8 -xT 4 -yN 4 -yT 2 -zN 6 -zT 3 -aN 4 -aT 2 \
  -xMODE Complex -yMODE Complex -zMODE Complex -aMODE Complex \
  -xSW 1000 -ySW 500 -zSW 400 -aSW 300 -xOBS 600 -yOBS 60 -zOBS 150 -aOBS 100 \
  -xLAB HX -yLAB NY -zLAB CZ -aLAB CA -rms 1.0 -out d4/stream.fid -ov || exit 1
xyz2pipe -in d4/stream.fid -x | pipe2xyz -out d4/m/t%02d%03d.fid -ov || exit 1
exit 0
