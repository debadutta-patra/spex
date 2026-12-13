//! Fails when the committed tauri-specta bindings no longer match the commands.

#[test]
fn committed_bindings_are_up_to_date() {
    let dir = std::env::temp_dir().join(format!("spex-bindings-{}", std::process::id()));
    let fresh = dir.join("tauri.ts");
    spex_desktop_lib::export_bindings(&fresh).expect("export bindings");
    let generated = std::fs::read_to_string(&fresh).expect("read generated bindings");
    let _ = std::fs::remove_dir_all(&dir);

    let committed_path = spex_desktop_lib::default_bindings_path();
    let committed = std::fs::read_to_string(&committed_path).unwrap_or_default();
    assert!(
        committed == generated,
        "{} is stale. Run `pnpm bindings:export`.",
        committed_path.display()
    );
}
