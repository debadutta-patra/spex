#!/bin/csh -f
# prepare.csh <NMRPipe base> <demo folder> <output folder>
# Processes the public NMRPipe demo data for e2e/real-data.spec.ts:
#   ft/test001..008.ft2  15N relaxation series      (demo/relax)
#   cosy.ft2, diag.ft2   800 MHz COSY: without, and only, the diagonal (demo/acme)
#   ipap/{ip,ap}.ft2     IP/AP pair with J = 93 Hz: the first relaxation FID,
#                        its 15N evolution multiplied by cos and sin(pi J t)
# The demo folder is only read. All tools are 64-bit; no display is needed.
if ($#argv != 3) exit 2
source $1/com/nmrInit.linux239_64.com
set demo = $2
mkdir -p $3/fid $3/ft $3/ipap $3/acme
cd $3
set i = 1
foreach tau (8 64 136 232 336 472 664 800)
  csh -f $demo/relax/fid.com $demo/relax/$i/ser.Z fid/test00$i.fid $tau 00$i-$tau
  if ($status) exit 1
  csh -f $demo/relax/ft2.com fid/test00$i.fid ft/test00$i.ft2
  if ($status) exit 1
  @ i++
end
seriesT.com ft/test*.ft2
if ($status) exit 1

foreach m (cos sin)
  nmrPipe -in fid/test001.fid \
  | nmrPipe -fn POLY -time \
  | nmrPipe -fn GM -g1 10 -g2 15 -c 0.5 \
  | nmrPipe -fn ZF -zf 2 -auto \
  | nmrPipe -fn FT \
  | nmrPipe -fn EXT -x1 5.8ppm -xn 9.8ppm -sw \
  | nmrPipe -fn PS -p0 -88.2 -p1 1.2 -di \
  | nmrPipe -fn TP \
  | nmrPipe -fn JMOD -$m -j 93 -noup \
  | nmrPipe -fn GM -g1 3 -g2 8 -c 0.5 \
  | nmrPipe -fn ZF -zf 2 -auto \
  | nmrPipe -fn FT \
  | nmrPipe -fn PS -p0 0.0 -p1 0.0 -di \
  | nmrPipe -fn TP \
  | nmrPipe -fn POLY -auto -out ipap/$m.ft2 -ov
  if ($status) exit 1
end
mv ipap/cos.ft2 ipap/ip.ft2
mv ipap/sin.ft2 ipap/ap.ft2

cd acme
ln -s $demo/acme/ser.Z ser.Z
csh -f $demo/acme/fid.com
if ($status) exit 1
sh $demo/acme/ft2.com
if ($status) exit 1
sh $demo/acme/diag.com
if ($status) exit 1
mv diag.ft2 ../diag.ft2
mv test.ft2 ../cosy.ft2
