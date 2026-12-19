#!/bin/csh
ist3D.com -in fid/test%03d.fid -mask mask/test%03d.fid \
          -out ist/test%03d.ft3 -xEXTX1 3% -xEXTXN 47% -xBASEARG_FINAL POLY,auto,ord=2 \
          -nusZF 
proj3D.tcl -in ist/test%03d.ft3 -axis -outDir nusproj
