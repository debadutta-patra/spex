#!/bin/csh

set tauList = (20.0 60.0 100.0 200.0 600.0 800.0 1200.0 20.0 60.0 600.0)

bruk2pipe -verb -in ./ser \
  -bad 0.0 -ext -aswap -AMX -decim 2440 -dspfvs 20 -grpdly 68  \
  -xN              1024  -yN                10  -zN               128  \
  -xT               512  -yT                10  -zT                64  \
  -xMODE            DQD  -yMODE           Real  -zMODE  Echo-AntiEcho  \
  -xSW         8196.721  -ySW           10.000  -zSW         2311.604  \
  -xOBS         600.133  -yOBS           1.000  -zOBS          60.818  \
  -xCAR           4.773  -yCAR           0.000  -zCAR         120.102  \
  -xLAB              HN  -yLAB             Tau  -zLAB             15N  \
  -ndim               3  -aq2D         Complex                         \
| nmrPipe -fn MULT -c 7.81250e+00 \
| nmrPipe -fn TP  -exch -noord -nohdr \
| nmrPipe -fn ZTP -exch -noord \
| nmrPipe -fn TP  -exch -noord -nohdr \
| pipe2xyz -x -out ./fid/test%03d.fid -ov

sortPlanes.com -in ./fid/test%03d.fid -out ./fid/test%03d.fid -tau $tauList -title

#
# nmrDraw -process -in fid/test%03d.fid -fid fid/test%03d.fid -pseudo3D

sleep 5
