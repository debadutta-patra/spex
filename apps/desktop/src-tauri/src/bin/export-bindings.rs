//! Writes the tauri-specta TypeScript bindings for `@spex/protocol`.
//!
//! Usage: `cargo run -p spex-desktop --bin export-bindings [OUTPUT_PATH]`

use std::path::PathBuf;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let path = std::env::args_os()
        .nth(1)
        .map(PathBuf::from)
        .unwrap_or_else(spex_desktop_lib::default_bindings_path);
    spex_desktop_lib::export_bindings(&path)?;
    println!("wrote {}", path.display());
    Ok(())
}
