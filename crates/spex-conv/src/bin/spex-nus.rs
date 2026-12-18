//! `spex-nus`: native stand-ins for NMRPipe's `nusExpand.tcl` and
//! `nusCompress.tcl` (which run under `nmrWish`). Run it through a link
//! named after the script, or as `spex-nus nusExpand.tcl <args>`. See
//! `spex_conv::nus::cli`.

fn main() {
    let argv: Vec<String> = std::env::args().collect();
    std::process::exit(spex_conv::nus::cli::main_with(&argv));
}
