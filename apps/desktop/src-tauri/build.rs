fn main() {
    // `tauri::generate_context!` refuses to compile when `frontendDist` is
    // missing. `dist/` is build output (git-ignored, and emptied by `vite build`),
    // so make sure it exists for `cargo check` on a clean clone.
    let dist = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist");
    std::fs::create_dir_all(&dist).expect("cannot create apps/desktop/dist");

    tauri_build::build()
}
