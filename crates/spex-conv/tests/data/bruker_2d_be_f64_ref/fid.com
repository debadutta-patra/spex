#!/bin/csh

bruk2pipe -verb -in ./ser \
  -bad 0.0 -ext -noaswap -AMX -decim 2000 -dspfvs 20 -grpdly 67.9841766357422 -ws 8 -noi2f  \
  -xN               256  -yN                32  \
  -xT               128  -yT                16  \
  -xMODE            DQD  -yMODE  Echo-AntiEcho  \
  -xSW        11160.714  -ySW         2432.794  \
  -xOBS         800.134  -yOBS          81.086  \
  -xCAR           4.700  -yCAR         118.000  \
  -xLAB              HN  -yLAB             15N  \
  -ndim               2  -aq2D         Complex  \
  -out ./test.fid -ov

