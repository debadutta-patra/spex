#!/bin/csh

nusExpand.tcl -mode bruker -sampleCount 924 -avg -off 0 \
 -in ./ser -out ./ser_full -sample ./nuslist

bruk2pipe -verb -in ./ser_full \
  -bad 0.0 -ext -aswap -AMX -decim 2080 -dspfvs 20 -grpdly 68  \
  -xN              2048  -yN                48  -zN               220  \
  -xT              1024  -yT                24  -zT               110  \
  -xMODE            DQD  -yMODE  Echo-AntiEcho  -zMODE        Complex  \
  -xSW         9615.385  -ySW         1764.096  -zSW         9811.249  \
  -xOBS         600.263  -yOBS          60.831  -zOBS         150.942  \
  -xCAR           4.772  -yCAR         116.478  -zCAR          45.734  \
  -xLAB              HN  -yLAB             15N  -zLAB             13C  \
  -ndim               3  -aq2D         Complex                         \
| nmrPipe -fn MULT -c 2.54313e-03 \
| pipe2xyz -x -out ./fid/test%03d.fid -ov

xyz2pipe -in ./fid/test%03d.fid -noWr \
| nusExpand.tcl -mask -noexpand -mode pipe -sampleCount 924 -avg -off 0 \
  -in stdin -out ./mask/test%03d.fid -sample ./nuslist

#
# nmrDraw -process -in fid/test%03d.fid -fid fid/test%03d.fid \
#         -mask mask/test%03d.fid -sample nuslist -nus

sleep 5
