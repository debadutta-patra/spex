use std::path::PathBuf;

use axum::Router;
use axum::body::{Body, Bytes};
use axum::http::{HeaderMap, Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use spex_server::{ServerConfig, build_router};
use tower::ServiceExt;

fn golden() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/golden")
}

fn router() -> Router {
    build_router(ServerConfig {
        data_roots: vec![golden()],
        nmrpipe: None,
        allowed_origins: Default::default(),
        ..ServerConfig::default()
    })
    .unwrap()
}

async fn send(app: &Router, request: Request<Body>) -> (StatusCode, HeaderMap, Bytes) {
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let headers = response.headers().clone();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (status, headers, bytes)
}

async fn get_json(uri: &str) -> (StatusCode, Value) {
    get_json_on(&router(), uri).await
}

async fn get_json_on(app: &Router, uri: &str) -> (StatusCode, Value) {
    let (status, _, bytes) = send(app, Request::get(uri).body(Body::empty()).unwrap()).await;
    (status, serde_json::from_slice(&bytes).unwrap())
}

async fn open(app: &Router, path: &str) -> (StatusCode, Value) {
    let request = Request::post("/api/v1/spectra/open")
        .header("content-type", "application/json")
        .body(Body::from(json!({ "path": path }).to_string()))
        .unwrap();
    let (status, _, bytes) = send(app, request).await;
    (status, serde_json::from_slice(&bytes).unwrap())
}

#[tokio::test]
async fn opens_a_2d_spectrum_and_reports_calibration() {
    let app = router();
    let (status, meta) = open(&app, "2d_real.ft2").await;
    assert_eq!(status, StatusCode::OK, "{meta}");
    assert_eq!(meta["path"], "2d_real.ft2");
    assert_eq!(meta["dims"], 2);
    assert_eq!(meta["axes"][0]["label"], "HN");
    assert_eq!(meta["axes"][0]["size"], 128);
    assert_eq!(meta["axes"][0]["swHz"], 4800.0);
    assert_eq!(meta["axes"][1]["label"], "N15");
    assert_eq!(meta["axes"][1]["size"], 64);

    let id = meta["id"].as_str().unwrap();
    let (status, again) = get_json_on(&app, &format!("/api/v1/spectra/{id}")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(again, meta);
}

#[tokio::test]
async fn serves_the_plane_as_little_endian_f32() {
    let app = router();
    let (_, meta) = open(&app, "2d_real_be.ft2").await;
    let uri = format!("/api/v1/spectra/{}/plane", meta["id"].as_str().unwrap());
    let (status, headers, body) = send(&app, Request::get(uri).body(Body::empty()).unwrap()).await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(headers["content-type"], "application/octet-stream");
    assert_eq!(headers["x-dim-x"], "128");
    assert_eq!(headers["x-dim-y"], "64");
    assert_eq!(headers["x-dtype"], "float32-le");
    let noise: f32 = headers["x-noise-mad"].to_str().unwrap().parse().unwrap();
    assert!(noise > 0.1 && noise < 1.0, "noise {noise}");

    // The big-endian file must arrive as little-endian, identical to spex-core's read.
    let expected = spex_core::storage::Spectrum::open(golden().join("2d_real.ft2"))
        .unwrap()
        .read_plane_2d()
        .unwrap();
    assert_eq!(headers["x-frame-flags"], "0");
    assert_eq!(body, spex_core::wire::encode_f32_le(&expected.data));
}

#[tokio::test]
async fn rejects_paths_outside_the_workspace_and_missing_files() {
    let app = router();
    assert_eq!(
        open(&app, "../../Cargo.toml").await.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(open(&app, "missing.ft2").await.0, StatusCode::NOT_FOUND);
    assert_eq!(
        open(&app, "peaks.tab").await.0,
        StatusCode::UNPROCESSABLE_ENTITY
    );
}

#[tokio::test]
async fn plane_errors_are_json() {
    let app = router();
    let (status, body) = get_json_on(&app, "/api/v1/spectra/nope/plane").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(body["error"].as_str().unwrap().contains("nope"));

    let (_, meta) = open(&app, "1d_real.ft1").await;
    assert_eq!(meta["dims"], 1);
    let uri = format!("/api/v1/spectra/{}/plane", meta["id"].as_str().unwrap());
    let (status, _) = get_json_on(&app, &uri).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn health_reports_ok_and_version() {
    let (status, body) = get_json("/api/v1/health").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "ok");
    assert_eq!(body["version"], env!("CARGO_PKG_VERSION"));
}

#[tokio::test]
async fn served_openapi_matches_library_and_lists_health() {
    let (status, served) = get_json(spex_server::OPENAPI_ROUTE).await;
    assert_eq!(status, StatusCode::OK);
    let expected: Value = serde_json::from_str(&spex_server::openapi_json()).unwrap();
    assert_eq!(served, expected);
    assert!(served["paths"]["/api/v1/health"]["get"].is_object());
    assert!(served["components"]["schemas"]["HealthResponse"].is_object());
    assert!(served["paths"]["/api/v1/spectra/{id}/plane"]["get"].is_object());
}

/// The committed spec is what `@spex/protocol` generates types from, so it must
/// never fall behind the server.
#[test]
fn committed_openapi_is_up_to_date() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join(spex_server::OPENAPI_EXPORT_PATH);
    let committed = std::fs::read_to_string(&path).unwrap_or_default();
    assert!(
        committed == spex_server::openapi_json(),
        "{} is missing or stale; run `pnpm openapi:export`",
        path.display()
    );
}
