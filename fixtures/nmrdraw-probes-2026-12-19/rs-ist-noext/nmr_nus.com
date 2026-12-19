#!/bin/csh
resampleNMR.com -in test.fid -sample nuslist_us -out nus.fid -mask mask.fid
ist2D.com -in nus.fid -mask mask.fid -out ist_nonuszf_us.ft2 \
          -xEXTX1 3% -xEXTXN 47% -nonusZF -yNUSZF zf=0 
