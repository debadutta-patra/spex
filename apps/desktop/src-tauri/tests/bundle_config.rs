//! The Linux bundle ships the `spex-nus` stand-in where the runner looks
//! for it (P1-34).

use std::path::Path;

use serde_json::Value;

fn config(name: &str) -> Value {
    let p = Path::new(env!("CARGO_MANIFEST_DIR")).join(name);
    serde_json::from_str(&std::fs::read_to_string(&p).unwrap()).unwrap()
}

#[test]
fn bundle_ships_spex_nus_beside_the_app() {
    let main = config("tauri.conf.json");
    assert_eq!(main["bundle"]["active"], true);
    let targets = main["bundle"]["targets"].as_array().unwrap();
    for t in ["appimage", "deb"] {
        assert!(targets.iter().any(|v| v == t), "bundle target {t} missing");
    }
    // tauri-build copies every externalBin while compiling and fails if it
    // is missing, so the sidecar lives in the bundle-only config: plain
    // `cargo build`/`cargo test` must not need it.
    assert!(main["bundle"].get("externalBin").is_none());

    let bundle = config("tauri.bundle.conf.json");
    let bins: Vec<&str> = bundle["bundle"]["externalBin"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap())
        .collect();
    assert_eq!(bins, ["binaries/spex-nus"]);
    // Tauri installs `binaries/spex-nus-<triple>` as `spex-nus` beside the
    // app binary: the name `spex_runner::env::nus_standin_beside` wants.
    let installed = Path::new(bins[0]).file_name().unwrap();
    let app = Path::new("/usr/bin/spex");
    assert_eq!(
        app.with_file_name(installed),
        Path::new("/usr/bin/spex-nus")
    );
    // The sidecar is built before cargo compiles the desktop crate.
    let before = bundle["build"]["beforeBuildCommand"].as_str().unwrap();
    assert!(before.contains("scripts/build-sidecar.mjs"), "{before}");
    assert!(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../scripts/build-sidecar.mjs")
            .is_file()
    );
}
