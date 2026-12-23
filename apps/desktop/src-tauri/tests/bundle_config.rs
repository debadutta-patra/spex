//! What each platform's bundle holds: the `spex-nus` stand-in where the
//! runner looks for it (P1-34), the package kinds, and no paid signature
//! (docs/specs/CROSS_PLATFORM.md §6).

use std::path::Path;

use serde_json::{Value, json};

fn config(name: &str) -> Value {
    let p = Path::new(env!("CARGO_MANIFEST_DIR")).join(name);
    serde_json::from_str(&std::fs::read_to_string(&p).unwrap()).unwrap()
}

#[test]
fn each_platform_builds_its_own_packages() {
    let main = config("tauri.conf.json");
    // A list there would reach the platforms whose file does not replace it.
    assert!(main["bundle"].get("targets").is_none());
    for (file, targets) in [
        ("tauri.linux.conf.json", json!(["appimage", "deb", "rpm"])),
        ("tauri.macos.conf.json", json!(["app", "dmg"])),
        ("tauri.windows.conf.json", json!(["nsis"])),
    ] {
        assert_eq!(config(file)["bundle"]["targets"], targets, "{file}");
    }
    for icon in main["bundle"]["icon"].as_array().unwrap() {
        let icon = Path::new(env!("CARGO_MANIFEST_DIR")).join(icon.as_str().unwrap());
        assert!(icon.is_file(), "{} missing", icon.display());
    }

    // ARM Macs run nothing without a signature; "-" is the free ad-hoc one.
    // Safari 16 (macOS 13) is the first with the policy's 'wasm-unsafe-eval'.
    let mac = &config("tauri.macos.conf.json")["bundle"]["macOS"];
    assert_eq!(mac["signingIdentity"], "-");
    assert_eq!(mac["minimumSystemVersion"], "13.0");
    let windows = config("tauri.windows.conf.json");
    assert!(windows["bundle"].get("windows").is_none(), "unsigned");
}

#[test]
fn bundle_ships_spex_nus_beside_the_app() {
    let main = config("tauri.conf.json");
    assert_eq!(main["bundle"]["active"], true);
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

    // `pnpm bundle:desktop` adds that config, except on Windows, and mends the
    // AppImage on Linux.
    let read = |path: &str| {
        std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join(path)).unwrap()
    };
    let pkg: Value = serde_json::from_str(&read("../package.json")).unwrap();
    assert_eq!(pkg["scripts"]["bundle"], "node scripts/bundle.mjs");
    let script = read("../scripts/bundle.mjs");
    for part in [
        "src-tauri/tauri.bundle.conf.json",
        "scripts/fix-appimage-glycin.mjs",
    ] {
        assert!(script.contains(part), "{part} missing in bundle.mjs");
    }
    read("../scripts/fix-appimage-glycin.mjs");
}

#[cfg(target_os = "linux")]
#[test]
fn appimage_glycin_patch_sanitizes_snap_env_and_rewrites_loaders() {
    use std::fs;
    use std::process::Command;

    let scratch = std::env::temp_dir().join(format!(
        "spex-glycin-test-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let host_root = scratch.join("host");
    let app_dir = scratch.join("spex.AppDir");
    let run_dir = scratch.join("run");

    // Mock host glycin loaders, configs, and MIME cache.
    fs::create_dir_all(host_root.join("usr/libexec/glycin-loaders/2+")).unwrap();
    fs::create_dir_all(host_root.join("usr/share/glycin-loaders/2+/conf.d")).unwrap();
    fs::create_dir_all(host_root.join("usr/share/mime")).unwrap();
    fs::write(
        host_root.join("usr/libexec/glycin-loaders/2+/glycin-image-rs"),
        b"#!/bin/sh\nexit 0\n",
    )
    .unwrap();
    fs::write(
        host_root.join("usr/libexec/glycin-loaders/2+/glycin-svg"),
        b"#!/bin/sh\nexit 0\n",
    )
    .unwrap();
    fs::write(
        host_root.join("usr/share/glycin-loaders/2+/conf.d/glycin-image-rs.conf"),
        "[loader:image/png]\nExec=/usr/libexec/glycin-loaders/2+/glycin-image-rs\n",
    )
    .unwrap();
    fs::write(
        host_root.join("usr/share/glycin-loaders/2+/conf.d/glycin-svg.conf"),
        "[loader:image/svg+xml]\nExec=/usr/libexec/glycin-loaders/2+/glycin-svg\n",
    )
    .unwrap();
    fs::write(host_root.join("usr/share/mime/mime.cache"), b"fake-mime").unwrap();

    // Mock AppDir built by linuxdeploy-plugin-gtk.
    fs::create_dir_all(app_dir.join("usr/lib/gdk-pixbuf-2.0/2.10.0/loaders")).unwrap();
    fs::create_dir_all(app_dir.join("apprun-hooks")).unwrap();
    fs::create_dir_all(&run_dir).unwrap();
    fs::write(app_dir.join("usr/lib/libglycin-2.so.0"), b"elf").unwrap();
    fs::write(
        app_dir.join("apprun-hooks/linuxdeploy-plugin-gtk.sh"),
        concat!(
            "#! /usr/bin/env bash\n",
            "export APPDIR=\"${APPDIR:-\"$(dirname \"$(realpath \"$0\")\")\"}\"\n",
            "export XDG_DATA_DIRS=\"$APPDIR/usr/share:/usr/share:$XDG_DATA_DIRS\"\n",
            "export GDK_PIXBUF_MODULE_FILE=\"$APPDIR//usr/lib/gdk-pixbuf-2.0/2.10.0/loaders.cache\"\n",
        ),
    )
    .unwrap();

    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/fix-appimage-glycin.mjs");
    let status = Command::new("node")
        .arg(&script)
        .arg("--patch-appdir-only")
        .arg(&app_dir)
        .arg("--host-root")
        .arg(&host_root)
        .status()
        .expect("node must run fix-appimage-glycin.mjs");
    assert!(status.success(), "fix-appimage-glycin.mjs failed");

    assert!(
        app_dir
            .join("usr/libexec/glycin-loaders/2+/glycin-image-rs")
            .is_file()
    );
    assert!(app_dir.join("usr/share/mime/mime.cache").is_file());
    let tmpl =
        fs::read_to_string(app_dir.join("usr/share/glycin-loaders/2+/conf.d/glycin-image-rs.conf"))
            .unwrap();
    assert!(
        tmpl.contains("Exec=@APPDIR@/usr/libexec/glycin-loaders/2+/glycin-image-rs"),
        "{tmpl}"
    );

    // Source the patched hook with polluted Snap GTK environment variables.
    let hook = app_dir.join("apprun-hooks/linuxdeploy-plugin-gtk.sh");
    let out = Command::new("bash")
        .arg("-c")
        .arg(
            "set -e; source \"$1\"; \
             printf 'MODULEDIR=%s\\n' \"$GDK_PIXBUF_MODULEDIR\"; \
             printf 'XDG=%s\\n' \"$XDG_DATA_DIRS\"; \
             printf 'LD=%s\\n' \"${LD_LIBRARY_PATH:-}\"; \
             printf 'SNAP=%s\\n' \"$SNAP\"; \
             printf 'CLEAN_S=%s\\n' \"$SPEX_APPIMAGE_CLEAN_SNAP\"; \
             printf 'CLEAN_G=%s\\n' \"$SPEX_APPIMAGE_CLEAN_GLYCIN\"; \
             printf 'GLYCIN=%s\\n' \"$GLYCIN_DATA_DIR\"",
        )
        .arg("_")
        .arg(&hook)
        .env("APPDIR", &app_dir)
        .env("GDK_PIXBUF_MODULEDIR", "/snap/code/285/loaders")
        .env("GTK_PATH", "/snap/code/285/gtk-3.0")
        .env("XDG_DATA_DIRS", "/snap/code/285/usr/share:/usr/share")
        .env("LD_LIBRARY_PATH", "/snap/ghostty/1016/lib:/usr/local/lib")
        .env("XDG_RUNTIME_DIR", &run_dir)
        .env_remove("SNAP")
        .output()
        .expect("bash failed to source hook");
    assert!(
        out.status.success(),
        "hook stderr: {}",
        String::from_utf8_lossy(&out.stderr)
    );

    let stdout = String::from_utf8_lossy(&out.stdout);
    let mut vars = std::collections::HashMap::new();
    for line in stdout.lines() {
        if let Some((k, v)) = line.split_once('=') {
            vars.insert(k.to_string(), v.to_string());
        }
    }

    let expected_moddir = app_dir
        .join("usr/lib/gdk-pixbuf-2.0/2.10.0/loaders")
        .to_string_lossy()
        .to_string();
    assert_eq!(
        vars.get("MODULEDIR").map(String::as_str),
        Some(expected_moddir.as_str())
    );
    assert!(!vars["XDG"].contains("/snap/"), "XDG={}", vars["XDG"]);
    assert!(!vars["LD"].contains("/snap/"), "LD={}", vars["LD"]);
    assert!(vars["LD"].contains("/usr/local/lib"), "LD={}", vars["LD"]);
    assert_eq!(vars.get("SNAP").map(String::as_str), Some("spex-appimage"));
    assert_eq!(vars.get("CLEAN_S").map(String::as_str), Some("1"));
    assert_eq!(vars.get("CLEAN_G").map(String::as_str), Some("1"));

    let glycin_dir = Path::new(&vars["GLYCIN"]);
    let resolved_conf =
        fs::read_to_string(glycin_dir.join("glycin-loaders/2+/conf.d/glycin-image-rs.conf"))
            .unwrap();
    let expected_exec = format!(
        "Exec={}/usr/libexec/glycin-loaders/2+/glycin-image-rs",
        app_dir.display()
    );
    assert!(
        resolved_conf.contains(&expected_exec),
        "expected {expected_exec} in:\n{resolved_conf}"
    );
    assert!(!resolved_conf.contains("@APPDIR@"));

    let _ = fs::remove_dir_all(&scratch);
}
