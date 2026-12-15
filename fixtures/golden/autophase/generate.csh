#!/bin/csh -f
# Auto-phase parity references for P1-19 (spex-core dsp::autophase).
# Runs NMRPipe's own interim processing, HT and phaseNMR; never nmrDraw or
# nmrWish, and only the 64-bit linux239_64 tree.
#
#   csh -f generate.csh <out_dir> <this_dir> [hsqc_fid|None] [NMRBASE] [hnco_dir|None]
#
# <this_dir> holds the committed inputs (syn_*.ft1, hsqc_band.ft2,
# hnco_plane.ft2). With the HNCO's Bruker folder (acqus, ser), the script
# rebuilds hnco_plane.ft2: its first 1H-15N plane, converted with
# bruk2pipe and put through the same interim basicFT2.com. With an
# HSQC FID (the drb2d1 test.fid whose header matches
# crates/spex-runner/tests/data/proc_script/hsqc_test.fid.hdr), the script
# also rebuilds hsqc_band.ft2 from it and writes results_full.tsv for the
# whole plane, which holds nmrDraw's anchor (basicAutoPhase.com: -98.0).
#
# phaseNMR's region flags default to "0", which folds to the LAST point, so
# every case names its X and Y limits.
#
# A flag given twice counts once, at its first place (NMRPipe's flagLoc).
#
# Output lines (results*.tsv): file <TAB> phaseNMR flags <TAB> the -verb line
# "p0 p1 p0First .. ix1 .. iyn .. score ..". Regenerate the committed copies
# with:  csh -f generate.csh fixtures/golden/autophase fixtures/golden/autophase \
#          ~/spex-try/hsqc/test.fid /softwares/nmrpipe ~/spex-try/hnco
if ($#argv < 2) then
  echo "usage: generate.csh out_dir this_dir [hsqc_fid|None] [NMRBASE]"
  exit 2
endif
set out = $1
set here = `cd $2 && pwd`
set fid = None
if ($#argv >= 3) set fid = $3
set base = /softwares/nmrpipe
if ($#argv >= 4) set base = $4
set hnco = None
if ($#argv >= 5) set hnco = $5
source $base/com/nmrInit.linux239_64.com >& /dev/null
set path = ($base/nmrbin.linux239_64 $base/com $path)
mkdir -p $out
set out = `cd $out && pwd`
set work = $out/work.$$
mkdir -p $work
cd $work

# ---- HSQC: the interim spectrum basicAutoPhase.com builds -------------------
# Same command basicAutoPhase.com runs for 2D data with default settings
# (X P0 = 0, no extract), then HT. The committed band is rows 170-201 of that
# plane (real, 1024 x 32): the first rows of the default Y region (33%-66%).
if ("$fid" != "None") then
  cp $fid test.fid
  basicFT2.com -in test.fid -out ft.dat -yPlane 1 -zPlane 1 -aPlane 1 \
     -xELB 0.0 -xGLB 0.0 -yELB 0.0 -yGLB 0.0 -xEXTX1 0% -xEXTXN 100% \
     -xP1 0.0 -yP0 0.0 -yP1 0.0 -yFTARG None -script ft.com -noverb >& ft.log || exit 1
  nmrPipe -in ft.dat -fn HT -nowarn -out full_ht.dat -ov -verb 0 || exit 1
  # The whole interim plane (2 MB, git-ignored): tests/autophase_parity.rs
  # checks the anchor on it when it is present.
  cp ft.dat $out/hsqc_full.ft2
  nmrPipe -in ft.dat -fn TP | nmrPipe -fn EXT -x1 170 -xn 201 -sw \
    | nmrPipe -fn TP -out $out/hsqc_band.ft2.new -ov -verb 0 || exit 1
  mv $out/hsqc_band.ft2.new $out/hsqc_band.ft2
  # Whole plane, as basicAutoPhase.com searches it (plus the other metrics).
  set full = $out/results_full.tsv.new
  rm -f $full
  foreach m (sumNeg sum min max rms balance)
    set args = (-ix1 15% -ixn 45% -iy1 33% -iyn 66% -xP0First -200 -xP0Last 200 -xP0Step 1 -ord 0 -window 8 -$m -bdx 0.1ppm)
    printf "hsqc_full.ft2\t%s\t%s\n" "$args" "`phaseNMR -in full_ht.dat $args -verb`" >> $full
  end
  mv $full $out/results_full.tsv
else
  if ("$here" != "$out") cp $here/hsqc_band.ft2 $out/hsqc_band.ft2
endif
if ("$here" != "$out") cp $here/syn_?.ft1 $out/

# ---- HNCO: first 1H-15N plane, basicAutoPhase.com's interim ---------------
# Carriers are O1/BF1 from acqus/acqu2s/acqu3s; FnMODE 6 = Echo-AntiEcho
# (15N), 5 = States-TPPI (13C). Only the first 13C plane is used.
if ("$hnco" != "None") then
  bruk2pipe -verb 0 -in $hnco/ser -bad 0.0 -ext -aswap -AMX -decim 2666.66666666667 \
     -dspfvs 20 -grpdly 67.9861755371094 \
     -xN 1024 -yN 40 -zN 132 -xT 512 -yT 20 -zT 66 \
     -xMODE DQD -yMODE Echo-AntiEcho -zMODE States-TPPI \
     -xSW 7500 -ySW 1672.77738836504 -zSW 1660.50659691826 \
     -xOBS 600.237 -yOBS 60.828 -zOBS 150.955 \
     -xCAR 4.705 -yCAR 116.50 -zCAR 173.50 \
     -xLAB HN -yLAB 15N -zLAB 13C -ndim 3 -aq2D States \
     -out ./hnco/test%03d.fid -ov >& bruk.log || exit 1
  basicFT2.com -in hnco/test%03d.fid -out hnco_ft.dat -yPlane 1 -zPlane 1 -aPlane 1 \
     -xELB 0.0 -xGLB 0.0 -yELB 0.0 -yGLB 0.0 -xEXTX1 0% -xEXTXN 100% \
     -xP1 0.0 -yP0 0.0 -yP1 0.0 -yFTARG None -script hnco_ft.com -noverb >& hnco_ft.log || exit 1
  # One plane of the 3D: record it as the 2D it is.
  nmrPipe -in hnco_ft.dat -out $out/hnco_plane.ft2.new -ov -verb 0 || exit 1
  sethdr $out/hnco_plane.ft2.new -ndim 2 || exit 1
  mv $out/hnco_plane.ft2.new $out/hnco_plane.ft2
else
  if ("$here" != "$out") cp $here/hnco_plane.ft2 $out/hnco_plane.ft2
endif

# ---- HT and phaseNMR on the committed inputs -------------------------------
set res = $out/results.tsv.new
rm -f $res
foreach f (hsqc_band.ft2 hnco_plane.ft2 syn_a.ft1 syn_b.ft1 syn_c.ft1)
  nmrPipe -in $out/$f -fn HT -nowarn -out ht.dat -ov -verb 0 || exit 1
  if ($f == hsqc_band.ft2) then
    set reg = (-ix1 15% -ixn 45% -iy1 1 -iyn 32)
    set yreg = (-iy1 1 -iyn 32)
    set bx = (-bx1 8.5ppm -bxn 8.3ppm)
  else if ($f == hnco_plane.ft2) then
    # basicAutoPhase.com's region for an HN axis: 55%-95% of X.
    set reg = (-ix1 55% -ixn 95% -iy1 33% -iyn 66%)
    set yreg = (-iy1 33% -iyn 66%)
    set bx = (-bx1 6.0ppm -bxn 5.5ppm)
  else
    set reg = (-ix1 5% -ixn 95%)
    set yreg = ()
    set bx = (-bx1 40 -bxn 100)
  endif
  set range = (-xP0First -200 -xP0Last 200 -xP0Step 1)
  foreach m (sumNeg sum min max rms balance)
    foreach bl ("-ord -1" "-ord 0 -window 8" "-ord 1 -window 8" "-ord 2 -window 16" "-ord 0 $bx")
      set args = ($reg $range $bl -$m -bdx 0.1ppm)
      printf "%s\t%s\t%s\n" $f "$args" "`phaseNMR -in ht.dat $args -verb`" >> $res
    end
  end
  # Flags and units: explicit -adj180/-noadj180, finer and coarser steps,
  # other ranges, ppm/Hz/point regions, bdx in points and Hz.
  foreach extra ("-sumNeg -adj180 -ord 0" "-rms -noadj180 -ord 0" "-balance -noadj180 -ord -1 -bdx 5" \
                 "-sumNeg -ord 0 -xP0Step 0.5" "-max -ord 1 -xP0Step 2.5" "-min -ord -1 -xP0Step 0.1" \
                 "-balance -ord 0 -bdx 40Hz" "-sumNeg -ord 0 -window 4%" "-sumNeg -ord 0 -window 30Hz")
    set args = ($reg $extra $range)
    printf "%s\t%s\t%s\n" $f "$args" "`phaseNMR -in ht.dat $args -verb`" >> $res
  end
  foreach extra ("-ix1 10ppm -ixn 6ppm" "-ix1 5000Hz -ixn 2500Hz" "-ix1 101 -ixn 900" "-ix1 900pts -ixn 101pts")
    set args = ($extra $yreg -xP0First -180 -xP0Last 180 -xP0Step 1 -sumNeg -ord 0)
    printf "%s\t%s\t%s\n" $f "$args" "`phaseNMR -in ht.dat $args -verb`" >> $res
  end
end
mv $res $out/results.tsv
cd $out
rm -rf $work
