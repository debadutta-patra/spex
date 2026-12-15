#!/bin/csh

bruk2pipe -verb -in ./ser \
  -bad 0.0 -ext -aswap -AMX -decim 2666.66666666667 -dspfvs 20 -grpdly 67.9861755371094  \
  -xN              1024  -yN               512  \
  -xT               512  -yT               256  \
  -xMODE            DQD  -yMODE        Complex  \
  -xSW         7500.000  -ySW         1672.777  \
  -xOBS         600.237  -yOBS          60.828  \
  -xCAR           4.740  -yCAR         116.541  \
  -xLAB              HN  -yLAB             15N  \
  -ndim               2  -aq2D         Complex  \
| nmrPipe -fn MULT -c 9.76562e-01 \
  -out ./test.fid -ov

#
# nmrDraw -process -in test.fid -fid test.fid

sleep 5
