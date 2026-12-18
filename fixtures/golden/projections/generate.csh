#!/bin/csh -f
# Projection references for P1-24 (spex-core project.rs).
#
# proj3D.tcl, which nmrDraw's scripts call, runs under nmrWish, which spex
# never runs. Its skyline projection keeps the value of largest magnitude
# with its sign (checked on proj3D.tcl's own output, see README.md), which
# is exactly what `addNMR -max` does to two planes. So this script builds
# each projection from 64-bit NMRPipe tools only: xyz2pipe/pipe2xyz turn
# the cube so the projected axis is the plane axis, then addNMR folds the
# planes (-max for skyline, -add for an unscaled sum). Never nmrDraw or
# nmrWish, and only the linux239_64 tree.
#
#   csh -f generate.csh <out_dir> <this_dir> [hnco_ft_template|None] [NMRBASE]
#
# <this_dir> holds the committed cut (hnco_cut/). Given the HNCO's
# processed cube (ft/test%03d.ft3, 1024 x 64 x 256, from ~/spex-try/hnco),
# the script first rebuilds the cut: X points 201-296 (the amide peaks),
# Y 1-32, Z 1-24, each with EXT -sw so the calibration follows.
#
# Output: <out_dir>/ref/<set>/{skyline,sum}/proj{XY,XZ,YZ}.dat for the sets
# cube3d (fixtures/golden/cube3d) and hnco_cut. Regenerate the committed
# copies with:
#   csh -f generate.csh fixtures/golden/projections fixtures/golden/projections \
#      ~/spex-try/hnco/ft/test%03d.ft3 /softwares/nmrpipe
# Internal: -fold <cube dir> <addNMR action> <result> folds the planes of
# the cube (test*.ft3, in order) into one with addNMR.
if ($#argv == 4 && "$1" == "-fold") then
  set f = (`ls $2`)
  cp $2/$f[1] $4 || exit 1
  foreach p ($f[2-])
    addNMR -in1 $4 -in2 $2/$p -out $4 $3 >& /dev/null || exit 1
  end
  exit 0
endif
if ("$0" =~ */*) then
  set self = `cd $0:h && pwd`/$0:t
else
  set self = `pwd`/$0
endif
if ($#argv < 2) then
  echo "usage: generate.csh out_dir this_dir [hnco_ft_template|None] [NMRBASE]"
  exit 2
endif
set out = $1
set here = `cd $2 && pwd`
set hnco = None
if ($#argv >= 3) set hnco = "$3"
set base = /softwares/nmrpipe
if ($#argv >= 4) set base = $4
source $base/com/nmrInit.linux239_64.com >& /dev/null
set path = ($base/nmrbin.linux239_64 $path)
mkdir -p $out
set out = `cd $out && pwd`
set work = $out/work.$$
mkdir -p $work
cd $work

# ---- The HNCO cut ---------------------------------------------------------
if ("$hnco" != "None") then
  xyz2pipe -in "$hnco" -x \
    | nmrPipe -fn EXT -x1 201 -xn 296 -sw \
    | nmrPipe -fn TP | nmrPipe -fn EXT -x1 1 -xn 32 -sw | nmrPipe -fn TP \
    | pipe2xyz -out t1/test%03d.ft3 -x -ov >& cut1.log || exit 1
  xyz2pipe -in t1/test%03d.ft3 -z \
    | nmrPipe -fn EXT -x1 1 -xn 24 -sw \
    | pipe2xyz -out cut/test%03d.ft3 -z -ov >& cut2.log || exit 1
  rm -rf $out/hnco_cut.new
  mv cut $out/hnco_cut.new
  rm -rf $out/hnco_cut
  mv $out/hnco_cut.new $out/hnco_cut
else
  if ("$here" != "$out") then
    rm -rf $out/hnco_cut
    cp -r $here/hnco_cut $out/hnco_cut
  endif
endif

foreach set (cube3d hnco_cut)
  if ($set == cube3d) then
    set in = $here/../cube3d/test%03d.ft3
  else
    set in = $out/hnco_cut/test%03d.ft3
  endif
  rm -rf xz yzt yz
  # XZ: planes indexed by Y (x = X, y = Z).
  xyz2pipe -in $in -z | pipe2xyz -out xz/test%03d.ft3 -y -ov >& /dev/null || exit 1
  # YZ: planes indexed by X (x = Z, y = Y), transposed after folding.
  xyz2pipe -in $in -y | pipe2xyz -out yzt/test%03d.ft3 -x -ov >& /dev/null || exit 1
  xyz2pipe -in yzt/test%03d.ft3 -z | pipe2xyz -out yz/test%03d.ft3 -x -ov >& /dev/null || exit 1
  set xy = `dirname $in`
  foreach mode (skyline sum)
    if ($mode == skyline) then
      set act = -max
    else
      set act = -add
    endif
    set dest = $out/ref/$set/$mode
    mkdir -p $dest
    csh -f $self -fold $xy $act xy.dat || exit 1
    csh -f $self -fold xz $act xz.dat || exit 1
    csh -f $self -fold yz $act yzt.dat || exit 1
    foreach f (xy.dat xz.dat yzt.dat)
      sethdr $f -ndim 2 >& /dev/null || exit 1
    end
    nmrPipe -in yzt.dat -fn TP -out yz.dat -ov -verb 0 >& /dev/null || exit 1
    mv xy.dat $dest/projXY.dat
    mv xz.dat $dest/projXZ.dat
    mv yz.dat $dest/projYZ.dat
  end
end
cd $out
rm -rf $work
