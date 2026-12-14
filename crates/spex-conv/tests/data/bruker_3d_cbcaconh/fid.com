#!/bin/csh

bruk2pipe -in ./ser -noaswap -DMX -decim 16 -dspfvs 12 \
  -xN              1024  -yN                82  -zN                76  \
  -xT               512  -yT                41  -zT                38  \
  -xMODE            DQD  -yMODE        Complex  -zMODE        Complex  \
  -xSW         8992.806  -ySW         5952.381  -zSW         1457.726  \
  -xOBS         600.141  -yOBS         150.911  -zOBS          60.819  \
  -xCAR           4.754  -yCAR          46.000  -zCAR         118.020  \
  -xLAB              HN  -yLAB            CACB  -zLAB               N  \
  -ndim               3  -aq2D          States                         \
  -out ./fid/test%03d.fid -verb -ov
