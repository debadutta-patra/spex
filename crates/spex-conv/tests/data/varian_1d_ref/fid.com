#!/bin/csh

var2pipe -verb -in ./fid \
 -noaswap  \
  -xN              1024  \
  -xT               512  \
  -xMODE        Complex  \
  -xSW         8000.000  \
  -xOBS         599.894  \
  -xCAR           4.700  \
  -xLAB              HN  \
  -ndim               1  \
  -out ./test.fid -ov

