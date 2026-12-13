use std::path::{Path, PathBuf};
use std::sync::Arc;

use specta_typescript::Typescript;
use spex_core::wire::{PlaneFrameHeader, encode_plane_frame};
use spex_service::{HealthResponse, ServiceError, SpectrumMetadata, SpectrumService};
use tauri::State;
use tauri_specta::{Builder, collect_commands};

/// Where the generated command bindings live, relative to the repository root.
pub const BINDINGS_EXPORT_PATH: &str = "packages/spex-protocol/src/generated/tauri.ts";

/// Directory that relative paths are resolved against: `SPEX_DATA_ROOT` if
/// set, else the current directory.
fn data_root() -> PathBuf {
    std::env::var_os("SPEX_DATA_ROOT")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::current_dir().ok())
        .unwrap_or_default()
}

/// Opens `path` (relative paths resolve against `base`) and describes it.
pub fn open_spectrum(
    service: &SpectrumService,
    base: &Path,
    path: &str,
) -> Result<SpectrumMetadata, ServiceError> {
    service.open(&base.join(path))
}

/// Reads the plane of an open spectrum as a §3.1 IPC frame.
pub fn plane_frame(service: &SpectrumService, id: &str) -> Result<Vec<u8>, String> {
    let plane = service.plane(id).map_err(|e| e.to_string())?;
    let header = PlaneFrameHeader {
        width: plane.width as u32,
        height: plane.height as u32,
        noise_mad: plane.noise_mad,
        flags: 0,
    };
    encode_plane_frame(&header, &plane.data).map_err(|e| e.to_string())
}

#[tauri::command]
fn spex_health() -> HealthResponse {
    HealthResponse::ok(env!("CARGO_PKG_VERSION"))
}

/// Opens an NMRPipe file. Relative paths resolve against `SPEX_DATA_ROOT`,
/// or the current directory when it is unset.
#[tauri::command]
async fn spex_open_spectrum(
    service: State<'_, Arc<SpectrumService>>,
    path: String,
) -> Result<SpectrumMetadata, String> {
    let service = Arc::clone(&service);
    tauri::async_runtime::spawn_blocking(move || {
        open_spectrum(&service, &data_root(), &path).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Returns the 2D plane of an open spectrum as a binary frame: the 16-byte
/// header from `SYSTEM_ARCHITECTURE.md` §3.1, then little-endian `f32` values.
#[tauri::command]
async fn spex_get_plane(
    service: State<'_, Arc<SpectrumService>>,
    id: String,
) -> Result<tauri::ipc::Response, String> {
    let service = Arc::clone(&service);
    let bytes = tauri::async_runtime::spawn_blocking(move || plane_frame(&service, &id))
        .await
        .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

/// The single list of IPC commands: it drives both the invoke handler and the
/// generated TypeScript bindings, so the two cannot drift apart.
pub fn specta_builder() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new().commands(collect_commands![
        spex_health,
        spex_open_spectrum,
        spex_get_plane
    ])
}

/// Default location of the bindings file, resolved from this crate's manifest
/// directory so the result does not depend on the current working directory.
pub fn default_bindings_path() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../..")
        .join(BINDINGS_EXPORT_PATH)
}

/// Writes the TypeScript command bindings to `path`.
pub fn export_bindings(path: &Path) -> Result<(), Box<dyn std::error::Error>> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    specta_builder().export(Typescript::default(), path)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = specta_builder();

    tauri::Builder::default()
        .manage(Arc::new(SpectrumService::new()))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(builder.invoke_handler())
        .run(tauri::generate_context!())
        .expect("error while running spex desktop application");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn golden() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/golden")
    }

    #[test]
    fn opens_and_frames_the_golden_plane() {
        let service = SpectrumService::new();
        let meta = open_spectrum(&service, &golden(), "2d_real.ft2").unwrap();
        assert_eq!(meta.dims, 2);
        assert_eq!(
            (meta.axes[0].label.as_str(), meta.axes[0].size),
            ("HN", 128)
        );
        assert_eq!(
            (meta.axes[1].label.as_str(), meta.axes[1].size),
            ("N15", 64)
        );

        let frame = plane_frame(&service, &meta.id).unwrap();
        assert_eq!(&frame[0..4], &128u32.to_le_bytes());
        assert_eq!(&frame[4..8], &64u32.to_le_bytes());
        let expected = spex_core::storage::Spectrum::open(golden().join("2d_real.ft2"))
            .unwrap()
            .read_plane_2d()
            .unwrap();
        assert_eq!(
            &frame[16..],
            spex_core::wire::encode_f32_le(&expected.data).as_slice()
        );
    }

    #[test]
    fn reports_unknown_ids_and_unreadable_files() {
        let service = SpectrumService::new();
        assert!(plane_frame(&service, "s99").is_err());
        assert!(open_spectrum(&service, &golden(), "peaks.tab").is_err());
    }
}
