#!/bin/csh -f
# Makes the drb2d1 HSQC with chosen X/Y phases (see README.md).
# Usage (from a folder holding test.fid): process.csh out.ft2 xP0 xP1 yP0 yP1
source /softwares/nmrpipe/com/nmrInit.linux239_64.com
nmrPipe -in test.fid \
| nmrPipe -fn SOL \
| nmrPipe -fn SP -off 0.5 -end 0.95 -pow 2 -c 0.5 \
| nmrPipe -fn ZF -zf 1 -auto \
| nmrPipe -fn FT \
| nmrPipe -fn PS -p0 $2 -p1 $3 -di \
| nmrPipe -fn EXT -x1 3% -xn 47% -sw \
| nmrPipe -fn TP \
| nmrPipe -fn SP -off 0.5 -end 0.95 -pow 1 -c 0.5 \
| nmrPipe -fn ZF -zf 1 -auto \
| nmrPipe -fn FT \
| nmrPipe -fn PS -p0 $4 -p1 $5 -di \
| nmrPipe -fn TP \
  -out $1 -ov
