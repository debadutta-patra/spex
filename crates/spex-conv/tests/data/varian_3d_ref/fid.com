#!/bin/csh

var2pipe -verb -in ./fid \
 -noaswap  \
  -xN              1024  -yN               128  -zN                16  \
  -xT               512  -yT                64  -zT                 8  \
  -xMODE        Complex  -yMODE        Complex  -zMODE        Complex  \
  -xSW         8000.000  -ySW         2000.000  -zSW         3000.000  \
  -xOBS         599.894  -yOBS          60.790  -zOBS         150.846  \
  -xCAR           4.700  -yCAR          56.015  -zCAR          23.328  \
  -xLAB              HN  -yLAB             N15  -zLAB             C13  \
  -ndim               3  -aq2D         Complex                         \
  -out ./data/test%03d.fid -ov

