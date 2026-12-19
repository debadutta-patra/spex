//! The `spex-nus` lookup in the desktop bundle's installed layout (P1-34):
//! Tauri installs the `externalBin` sidecar `binaries/spex-nus-<triple>` as
//! `usr/bin/spex-nus`, beside the app binary `usr/bin/spex`, in both the
//! AppImage (mounted under `/tmp/.mount_*`) and the `.deb` (under `/`).

use std::path::Path;

use spex_runner::env::nus_standin_beside;

fn touch(p: &Path) {
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, b"\x7fELF\x02").unwrap();
}

#[test]
fn finds_spex_nus_in_the_bundle_layout() {
    let root = std::env::temp_dir().join(format!("spex-bundle-layout-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let bin = root.join("squashfs-root/usr/bin");
    let app = bin.join("spex");
    touch(&app);

    // Before the sidecar is there, nothing is found.
    assert_eq!(nus_standin_beside(&app), None);

    // Tauri strips the target triple when it installs the sidecar.
    touch(&bin.join(format!("spex-nus-{}", std::env::consts::ARCH)));
    assert_eq!(nus_standin_beside(&app), None);
    touch(&bin.join("spex-nus"));
    assert_eq!(nus_standin_beside(&app), Some(bin.join("spex-nus")));

    // A directory of that name is not the stand-in.
    let other = root.join("other/bin");
    std::fs::create_dir_all(other.join("spex-nus")).unwrap();
    assert_eq!(nus_standin_beside(&other.join("spex")), None);

    std::fs::remove_dir_all(&root).unwrap();
}
