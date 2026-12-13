//! Write the server's OpenAPI document to the path `@spex/protocol` reads it from.
//!
//! Usage: `cargo run -p spex-server --bin export-openapi [OUTPUT]`
//! (default: `packages/spex-protocol/openapi/spex-server.openapi.json` in this workspace).

use std::path::PathBuf;

fn main() {
    let out = std::env::args_os()
        .nth(1)
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../..")
                .join(spex_server::OPENAPI_EXPORT_PATH)
        });
    if let Some(dir) = out.parent() {
        std::fs::create_dir_all(dir)
            .unwrap_or_else(|e| panic!("cannot create {}: {e}", dir.display()));
    }
    std::fs::write(&out, spex_server::openapi_json())
        .unwrap_or_else(|e| panic!("cannot write {}: {e}", out.display()));
    println!("wrote {}", out.display());
}
