# basicFT listings with NUS-style extrapolation

`basicFT2.com`/`basicFT3.com` (NMRPipe 2026.007.17.28) run with `-list
-noexec` on 2026-12-18 for ticket `P1-28`, in a scratch folder holding the
HSQC cut (`test.fid`, 2D, `HN`) or the HNCA cut (`fid/test%03d.fid`, 3D)
made by `../make_recon_cut.py`. `nmrWish` and `nmrDraw` were tripwires;
`prettyPrintCmnd.tcl` was a stand-in that printed `-nocomment` commands on
one line (the real one wraps them, as `nmr_nus.com` shows), so the
reconstruction call here is one line.

| File | Arguments after `-in … -out …` |
|---|---|
| `ft2_ist.com` | `-nusZF -ist` |
| `ft2_rist.com` | `-ist -retain` |
| `ft2_ist_zf2.com` | `-nusZF -ist -yNUSZF zf=2` |
| `p2_ist.com` | `-nusZF -ist -xP0 11 -xP1 -3 -yP0 -90 -yP1 180 -yFTARG neg -yQ1 0.42` |
| `ft2_smile.com` | `-smile` |
| `ft3_ist.com` | `-nusZF -ist` |
| `ft3_rist.com` | `-ist -retain` |
| `ft3_ist_zf.com` | `-nusZF -ist -yNUSZF zf=2 -zNUSZF zf=0` |
| `ft3_smile.com` | `-smile` |

spex writes the IST and RIST forms (`proc_script::emit` with
`ProcParams::extrap`); the SMILE listings are kept for the follow-up that
writes SMILE extrapolation.
