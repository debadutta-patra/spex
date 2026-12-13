#!/bin/csh

nmrPipe -in 2d_hypercomplex.fid | nmrPipe -fn SP -off 0.5 -end 0.98 -pow 2 -c 0.5 | nmrPipe -fn ZF -auto | nmrPipe -fn FT -auto | nmrPipe -fn PS -p0 0.0 -p1 0.0 -di | nmrPipe -fn TP | nmrPipe -fn SP -off 0.5 -end 0.98 -pow 1 -c 0.5 | nmrPipe -fn ZF -auto | nmrPipe -fn FT -auto | nmrPipe -fn PS -p0 0.0 -p1 0.0 -di | nmrPipe -fn TP   -ov -out 2d_processed.ft2
