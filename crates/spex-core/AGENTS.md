# spex-core Agent Rules

- **Strict Purity:** NEVER add dependencies on `axum`, `tauri`, `tokio::process`, or any UI/HTTP crate.
- **WASM Compatibility:** All `std::fs` code MUST be gated behind `#[cfg(feature = "native-io")]`. Verify with `cargo check -p spex-core --target wasm32-unknown-unknown --no-default-features`.
- **No Memory Maps:** Read spectrum files with positioned reads (`PlaneBytes`). Other programs truncate them in place, and touching a mapped byte that is gone kills the process.
- **Canonical Spec:** All `FDATA` offsets and axis formulas MUST match `docs/reference/NMRPIPE_FORMAT_SPEC.md` and pass against `fixtures/golden/manifest.json`.
- **Endianness:** Never assume little-endian on disk. Always check `FDFLTORDER` (index 2 == `2.345`) and output little-endian IEEE 754 `f32` bytes on the wire.
