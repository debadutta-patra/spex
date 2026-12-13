#!/bin/csh

var2pipe -verb -in ./fid \
 -noaswap  \
  -xN              1024  -yN               128  \
  -xT               512  -yT                64  \
  -xMODE        Complex  -yMODE        Complex  \
  -xSW         8000.000  -ySW         2000.000  \
  -xOBS         599.894  -yOBS          60.790  \
  -xCAR           4.700  -yCAR          56.015  \
  -xLAB              HN  -yLAB             N15  \
  -ndim               2  -aq2D         Complex  \
  -out ./test.fid -ov

