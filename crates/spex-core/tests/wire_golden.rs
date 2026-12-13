//! Cross-language wire fixtures for `@spex/protocol`.
//!
//! The TypeScript tests decode these committed files and assert they yield the
//! same bytes over HTTP and Tauri IPC. This test fails when the Rust encoder and
//! the committed files disagree. After an intentional format change, rewrite them:
//!
//! ```text
//! SPEX_UPDATE_GOLDEN=1 cargo test -p spex-core --test wire_golden
//! ```

use std::fs;
use std::path::PathBuf;

use spex_core::wire::{PlaneFrameHeader, encode_f32_le, encode_plane_frame};

const WIDTH: u32 = 4;
const HEIGHT: u32 = 3;
const NOISE_MAD: f32 = 0.125;

/// Row-major plane values given as exact bit patterns, so edge cases survive
/// the round trip through the JSON manifest.
const BITS: [u32; 12] = [
    0x0000_0000, // +0
    0x8000_0000, // -0
    0x3f80_0000, // 1
    0xc020_0000, // -2.5
    0x7f7f_ffff, // f32::MAX
    0x0000_0001, // smallest subnormal
    0x7f80_0000, // +inf
    0xff80_0000, // -inf
    0x7fc0_0001, // quiet NaN with a payload (must not be canonicalized)
    0x4049_0fdb, // pi
    0x4b18_9680, // 1e7
    0xbdcc_cccd, // -0.1
];

fn fixture_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../packages/spex-protocol/fixtures/wire")
}

fn manifest() -> String {
    let bits: Vec<String> = BITS.iter().map(|b| format!("\"0x{b:08x}\"")).collect();
    format!(
        "{{\n  \"width\": {WIDTH},\n  \"height\": {HEIGHT},\n  \"noise_mad\": {NOISE_MAD},\n  \"flags\": 0,\n  \"bits\": [{}]\n}}\n",
        bits.join(", ")
    )
}

fn expected_files() -> Vec<(&'static str, Vec<u8>)> {
    let values: Vec<f32> = BITS.iter().map(|b| f32::from_bits(*b)).collect();
    let header = PlaneFrameHeader {
        width: WIDTH,
        height: HEIGHT,
        noise_mad: NOISE_MAD,
        flags: 0,
    };
    vec![
        ("plane.json", manifest().into_bytes()),
        ("plane.http.bin", encode_f32_le(&values)),
        (
            "plane.tauri.bin",
            encode_plane_frame(&header, &values).expect("header matches payload"),
        ),
    ]
}

#[test]
fn committed_wire_fixtures_match_the_encoder() {
    let dir = fixture_dir();
    let update = std::env::var_os("SPEX_UPDATE_GOLDEN").is_some();
    for (name, bytes) in expected_files() {
        let path = dir.join(name);
        if update {
            fs::create_dir_all(&dir).unwrap();
            fs::write(&path, &bytes).unwrap();
            continue;
        }
        let committed = fs::read(&path).unwrap_or_else(|e| {
            panic!(
                "{}: {e}. Run `SPEX_UPDATE_GOLDEN=1 cargo test -p spex-core --test wire_golden`.",
                path.display()
            )
        });
        assert!(
            committed == bytes,
            "{} is stale. Run `SPEX_UPDATE_GOLDEN=1 cargo test -p spex-core --test wire_golden`.",
            path.display()
        );
    }
}
