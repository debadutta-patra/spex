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
mkdir -p $out/ht $out/cube $out/d4 $out/layout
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
# Sizing rule (P1-09): FDSPECNUM counts complex Y points when X is real and
# Y complex, stored Y vectors otherwise; FDF3SIZE/FDF4SIZE always count
# stored planes/cubes. A 16x8-complex crop of the hypercomplex FID, in every
# X/Y quadrature, untransposed and after TP. (EXT -y counts FDSPECNUM units:
# stored rows when X is complex, complex Y points when X is real.)
set lay = layout
nmrPipe -in $gold/2d_hypercomplex.fid -fn EXT -x1 1 -xn 16 -y1 1 -yn 16 -out $lay/fid.fid -ov -verb 0 || exit 1
nmrPipe -in $lay/fid.fid -fn FT -out $lay/cc.ft2 -ov -verb 0 || exit 1
nmrPipe -in $lay/fid.fid -fn FT -di -out $lay/rc.ft2 -ov -verb 0 || exit 1
nmrPipe -in $lay/cc.ft2 -fn TP | nmrPipe -fn FT -di | nmrPipe -fn TP -out $lay/cr.ft2 -ov -verb 0 || exit 1
nmrPipe -in $lay/rc.ft2 -fn TP | nmrPipe -fn FT -di | nmrPipe -fn TP -out $lay/rr.ft2 -ov -verb 0 || exit 1
foreach k (cc rc cr rr)
  nmrPipe -in $lay/$k.ft2 -fn TP -out $lay/${k}_tp.ft2 -ov -verb 0 || exit 1
end
# Rows cut from the real-X/complex-Y plane: one complex row has FDSPECNUM 1.
nmrPipe -in $lay/rc.ft2 -fn EXT -y1 1 -yn 1 -out $lay/rc_row1.ft2 -ov -verb 0 || exit 1
nmrPipe -in $lay/rc.ft2 -fn EXT -y1 3 -yn 3 -out $lay/rc_row3.ft2 -ov -verb 0 || exit 1
nmrPipe -in $lay/rc.ft2 -fn EXT -y1 2 -yn 5 -out $lay/rc_rows2_5.ft2 -ov -verb 0 || exit 1
# A complex row cut from the FID (two stored vectors), then FT -di; and a
# single stored vector, which FT -di turns into FDSPECNUM 0.5 (unreadable).
nmrPipe -in $lay/fid.fid -fn EXT -y1 5 -yn 6 | nmrPipe -fn FT -di -out $lay/fid_row3_di.ft2 -ov -verb 0 || exit 1
nmrPipe -in $lay/fid.fid -fn EXT -y1 5 -yn 5 | nmrPipe -fn FT -di -out $lay/fid_vec5_di.ft2 -ov -verb 0 || exit 1

# 3D with real X and complex Z: Y complex (simTimeND, FT -di along X) and
# Y real (the HT-along-Z cube above), each as a stream and a %03d set.
simTimeND -in None -ndim 3 -xN 16 -xT 8 -yN 4 -yT 2 -zN 4 -zT 2 \
  -xMODE Complex -yMODE Complex -zMODE Complex \
  -xSW 1000 -ySW 500 -zSW 400 -xOBS 600 -yOBS 60 -zOBS 150 \
  -xLAB HX -yLAB NY -zLAB CZ -rms 1.0 -out $lay/sim3d.fid -ov >& /dev/null || exit 1
xyz2pipe -in $lay/sim3d.fid -x | nmrPipe -fn FT -di > $lay/rcc.ft3 || exit 1
xyz2pipe -in $lay/sim3d.fid -x | nmrPipe -fn FT -di | pipe2xyz -out $lay/rcc/t%03d.ft3 -ov || exit 1
rm -f $lay/sim3d.fid
xyz2pipe -in cube/zcplx/t%03d.ft3 -x > $lay/rrc.ft3 || exit 1

# 4D stream with real X (FT -di of the 4D FID above).
xyz2pipe -in d4/stream.fid -x | nmrPipe -fn FT -di > $lay/rccc.ft4 || exit 1
exit 0
