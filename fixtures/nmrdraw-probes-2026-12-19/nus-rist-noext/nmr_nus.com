#!/bin/csh
ist3D.com -in fid/test%03d.fid -mask mask/test%03d.fid \
          -out rist_nonuszf/test%03d.ft3 -retain -xEXTX1 3% -xEXTXN 47% \
          -xBASEARG_FINAL POLY,auto,ord=2 -nonusZF -yNUSZF zf=0 \
          -zNUSZF zf=0 
proj3D.tcl -in rist_nonuszf/test%03d.ft3 -axis -outDir nusproj
