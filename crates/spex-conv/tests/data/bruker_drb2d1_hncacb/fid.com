#!/bin/csh

bruk2pipe -verb -in ./ser \
  -bad 0.0 -ext -aswap -AMX -decim 2666.66666666667 -dspfvs 20 -grpdly 67.9861755371094  \
  -xN              1024  -yN                44  -zN               160  \
  -xT               512  -yT                22  -zT                80  \
  -xMODE            DQD  -yMODE        Complex  -zMODE        Complex  \
  -xSW         7500.000  -ySW         1672.777  -zSW         9659.859  \
  -xOBS         600.237  -yOBS          60.828  -zOBS         150.935  \
  -xCAR           4.740  -yCAR         116.541  -zCAR          44.695  \
  -xLAB              HN  -yLAB             15N  -zLAB             13C  \
  -ndim               3  -aq2D         Complex                         \
| nmrPipe -fn MULT -c 9.76562e-01 \
| pipe2xyz -x -out ./fid/test%03d.fid -ov

#
# nmrDraw -process -in fid/test%03d.fid -fid fid/test%03d.fid

sleep 5
