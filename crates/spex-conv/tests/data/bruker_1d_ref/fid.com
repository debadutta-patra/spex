#!/bin/csh

bruk2pipe -verb -in ./fid \
  -bad 0.0 -ext -aswap -AMX -decim 2000 -dspfvs 20 -grpdly 67.9841766357422  \
  -xN               256  \
  -xT               128  \
  -xMODE            DQD  \
  -xSW        11160.714  \
  -xOBS         800.134  \
  -xCAR           4.700  \
  -xLAB              1H  \
  -ndim               1  \
  -out ./test.fid -ov

