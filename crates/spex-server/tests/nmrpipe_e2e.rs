//! P1-05 gate against a local 64-bit NMRPipe (runs only with
//! `SPEX_NMRPIPE=1`; `NMRBASE` defaults to `/softwares/nmrpipe`).
//!
//! `fixtures/golden/nmrproc.com` runs through `POST /jobs` on a real
//! server; `/ws` reports the job and a `fileUpdated` for the open output,
//! and refetching the plane returns the new data.

use std::path::{Path, PathBuf};
use std::time::Duration;

use futures_util::StreamExt;
use serde_json::{Value, json};
use spex_core::storage::Spectrum;
use spex_core::wire::encode_f32_le;
use spex_server::{ServerConfig, build_router};
use spex_service::NmrPipeConfig;
use tokio_tungstenite::tungstenite::Message;

fn enabled() -> bool {
    std::env::var("SPEX_NMRPIPE").as_deref() == Ok("1")
}

fn nmrbase() -> PathBuf {
    std::env::var_os("NMRBASE")
        .map(PathBuf::from)
        .unwrap_or_else(|| "/softwares/nmrpipe".into())
}

fn golden(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/golden")
        .join(name)
}

/// Minimal HTTP/1.1 client over a fresh TCP connection.
async fn http(addr: &str, method: &str, path: &str, body: Option<Value>) -> (u16, Vec<u8>) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
    let body = body.map(|b| b.to_string()).unwrap_or_default();
    let req = format!(
        "{method} {path} HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(req.as_bytes()).await.unwrap();
    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).await.unwrap();
    let split = raw.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
    let head = String::from_utf8_lossy(&raw[..split]).to_string();
    let status: u16 = head.split(' ').nth(1).unwrap().parse().unwrap();
    let mut rest = raw[split + 4..].to_vec();
    if head
        .to_ascii_lowercase()
        .contains("transfer-encoding: chunked")
    {
        let mut out = Vec::new();
        loop {
            let line_end = rest.windows(2).position(|w| w == b"\r\n").unwrap();
            let size =
                usize::from_str_radix(std::str::from_utf8(&rest[..line_end]).unwrap().trim(), 16)
                    .unwrap();
            if size == 0 {
                break;
            }
            out.extend_from_slice(&rest[line_end + 2..line_end + 2 + size]);
            rest.drain(..line_end + 2 + size + 2);
        }
        rest = out;
    }
    (status, rest)
}

async fn json_req(addr: &str, method: &str, path: &str, body: Option<Value>) -> (u16, Value) {
    let (status, bytes) = http(addr, method, path, body).await;
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

#[tokio::test]
async fn nmrproc_job_updates_the_open_spectrum_over_ws() {
    if !enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    let root = std::env::temp_dir().join(format!("spex-e2e-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    for f in ["nmrproc.com", "2d_hypercomplex.fid"] {
        std::fs::copy(golden(f), root.join(f)).unwrap();
    }
    let router = build_router(ServerConfig {
        data_roots: vec![root.clone()],
        nmrpipe: Some(NmrPipeConfig::new(nmrbase())),
        allowed_origins: Default::default(),
        ..ServerConfig::default()
    })
    .unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap().to_string();
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });

    let (mut ws, _) = tokio_tungstenite::connect_async(format!("ws://{addr}/api/v1/ws"))
        .await
        .unwrap();
    let mut next_event = async || -> Value {
        loop {
            let msg = tokio::time::timeout(Duration::from_secs(60), ws.next())
                .await
                .expect("event in time")
                .unwrap()
                .unwrap();
            if let Message::Text(t) = msg {
                return serde_json::from_str(&t).unwrap();
            }
        }
    };

    // First run creates 2d_processed.ft2.
    let (status, job) = json_req(
        &addr,
        "POST",
        "/api/v1/jobs",
        Some(json!({"scriptPath": "nmrproc.com"})),
    )
    .await;
    assert_eq!(status, 200, "{job}");
    assert_eq!(job["outputs"], json!(["2d_processed.ft2"]));
    let mut saw_update = false;
    loop {
        let ev = next_event().await;
        if ev["type"] == "fileUpdated" {
            assert_eq!(ev["path"], "2d_processed.ft2");
            saw_update = true;
        }
        if ev["type"] == "job" && ev["event"]["kind"] != "started" && ev["event"]["kind"] != "log" {
            assert_eq!(
                ev["event"],
                json!({"kind": "finished", "exitCode": 0}),
                "{ev}"
            );
            break;
        }
    }
    assert!(saw_update);

    let (status, meta) = json_req(
        &addr,
        "POST",
        "/api/v1/spectra/open",
        Some(json!({"path": "2d_processed.ft2"})),
    )
    .await;
    assert_eq!(status, 200, "{meta}");
    let id = meta["id"].as_str().unwrap().to_owned();
    let (_, before) = http(&addr, "GET", &format!("/api/v1/spectra/{id}/plane"), None).await;

    // Rephase and rerun: the open spectrum must be swapped under its id.
    let (status, _) = json_req(
        &addr,
        "POST",
        "/api/v1/files/com/patch-ps",
        Some(json!({"path": "nmrproc.com", "p0": 90.0, "p1": 0.0, "dim": 0, "write": true})),
    )
    .await;
    assert_eq!(status, 200);
    let (status, job) = json_req(
        &addr,
        "POST",
        "/api/v1/jobs",
        Some(json!({"scriptPath": "nmrproc.com"})),
    )
    .await;
    assert_eq!(status, 200, "{job}");
    let job_id = job["id"].clone();
    let mut update = Value::Null;
    loop {
        let ev = next_event().await;
        if ev["type"] == "fileUpdated" {
            update = ev;
        } else if ev["jobId"] == job_id && ev["event"]["kind"] == "finished" {
            assert_eq!(ev["event"]["exitCode"], 0);
            break;
        }
    }
    assert_eq!(update["spectrumIds"], json!([id]));

    let (status, after) = http(&addr, "GET", &format!("/api/v1/spectra/{id}/plane"), None).await;
    assert_eq!(status, 200);
    assert_ne!(after, before, "the plane changed after rephasing");
    let expected = Spectrum::open(root.join("2d_processed.ft2"))
        .unwrap()
        .read_plane_2d()
        .unwrap();
    assert_eq!(after, encode_f32_le(&expected.data));

    let (status, jobs) = json_req(&addr, "GET", "/api/v1/jobs", None).await;
    assert_eq!(status, 200);
    assert_eq!(jobs.as_array().unwrap().len(), 2);
    let _ = std::fs::remove_dir_all(root);
}
