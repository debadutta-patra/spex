#!/bin/csh

bruk2pipe -verb -in ./ser \
  -bad 0.0 -ext -aswap -AMX -decim 2666.66666666667 -dspfvs 20 -grpdly 67.9861755371094  \
  -xN              1024  -yN                40  -zN               132  \
  -xT               512  -yT                20  -zT                66  \
  -xMODE            DQD  -yMODE        Complex  -zMODE        Complex  \
  -xSW         7500.000  -ySW         1672.777  -zSW         1660.507  \
  -xOBS         600.237  -yOBS          60.828  -zOBS         150.955  \
  -xCAR           4.740  -yCAR         116.541  -zCAR         176.167  \
  -xLAB              HN  -yLAB             15N  -zLAB             13C  \
  -ndim               3  -aq2D         Complex                         \
| nmrPipe -fn MULT -c 4.88281e-01 \
| pipe2xyz -x -out ./fid/test%03d.fid -ov

#
# nmrDraw -process -in fid/test%03d.fid -fid fid/test%03d.fid

sleep 5
