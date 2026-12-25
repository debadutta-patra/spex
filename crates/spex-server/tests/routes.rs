//! Route tests for the P1-05 surface: every endpoint, sandbox escapes and
//! unknown ids. Writes go to a temporary copy of `fixtures/golden`.

use std::path::{Path, PathBuf};

use axum::Router;
use axum::body::{Body, Bytes};
use axum::http::{HeaderMap, Method, Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use spex_core::reader::{PlaneRequest, SpectrumReader};
use spex_core::storage::Spectrum;
use spex_core::wire::encode_f32_le;
use spex_server::{ServerConfig, build, build_router};
use spex_service::ServiceEvent;
use tower::ServiceExt;

/// A file of the system, outside every root.
const OUTSIDE: &str = if cfg!(windows) {
    "C:/Windows/win.ini"
} else {
    "/etc/passwd"
};

fn golden() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/golden")
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for e in std::fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        let dest = to.join(e.file_name());
        if e.file_type().unwrap().is_dir() {
            copy_dir(&e.path(), &dest);
        } else {
            std::fs::copy(e.path(), dest).unwrap();
        }
    }
}

/// A server over a private copy of the golden fixtures.
struct Fixture {
    root: PathBuf,
    app: Router,
}

impl Fixture {
    fn new(tag: &str) -> Self {
        let root = std::env::temp_dir().join(format!("spex-routes-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        copy_dir(&golden(), &root);
        let app = build_router(ServerConfig {
            data_roots: vec![root.clone()],
            nmrpipe: None,
            allowed_origins: Default::default(),
            ..ServerConfig::default()
        })
        .unwrap();
        Self { root, app }
    }

    async fn send(&self, req: Request<Body>) -> (StatusCode, HeaderMap, Bytes) {
        let response = self.app.clone().oneshot(req).await.unwrap();
        let status = response.status();
        let headers = response.headers().clone();
        (
            status,
            headers,
            response.into_body().collect().await.unwrap().to_bytes(),
        )
    }

    async fn json(&self, method: Method, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
        let mut req = Request::builder().method(method).uri(uri);
        let body = match body {
            Some(v) => {
                req = req.header("content-type", "application/json");
                Body::from(v.to_string())
            }
            None => Body::empty(),
        };
        let (status, _, bytes) = self.send(req.body(body).unwrap()).await;
        let value = if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes)
                .unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&bytes).into()))
        };
        (status, value)
    }

    async fn get_bin(&self, uri: &str) -> (StatusCode, HeaderMap, Bytes) {
        self.send(Request::get(uri).body(Body::empty()).unwrap())
            .await
    }

    async fn open(&self, path: &str) -> Value {
        let (status, meta) = self
            .json(
                Method::POST,
                "/api/v1/spectra/open",
                Some(json!({ "path": path })),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{meta}");
        meta
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn core_plane(path: &Path, x: usize, y: usize, fixed: [usize; 4]) -> Vec<u8> {
    let s = Spectrum::open(path).unwrap();
    let mut req = PlaneRequest::new(x, y);
    req.fixed_indices = fixed;
    encode_f32_le(&s.read_plane_le(&req).unwrap().data)
}

#[tokio::test]
async fn metadata_v2_describes_every_axis() {
    let f = Fixture::new("meta");
    let meta = f.open("cube3d/test%03d.ft3").await;
    assert_eq!(meta["path"], "cube3d/test%03d.ft3");
    assert_eq!(meta["dims"], 3);
    assert_eq!(meta["fileTemplate"], "test%03d.ft3");
    assert_eq!(meta["axes"].as_array().unwrap().len(), 3);
    for axis in meta["axes"].as_array().unwrap() {
        for key in [
            "label", "size", "swHz", "origHz", "obsMhz", "complex", "domain",
        ] {
            assert!(!axis[key].is_null(), "{key} missing in {axis}");
        }
    }
    assert!(meta["noiseMad"].is_number());

    let meta = f.open("2d_real.ft2").await;
    assert_eq!(meta["fileTemplate"], Value::Null);
    assert_eq!(meta["axes"][0]["domain"], "freq");
    assert!(meta["dataRange"]["max"].as_f64().unwrap() > 119.0);
}

/// The protocol-level gate: a multi-file cube through HTTP, plane for plane
/// identical to spex-core.
#[tokio::test]
async fn cube_planes_over_http_match_spex_core() {
    let f = Fixture::new("cube");
    let meta = f.open("cube3d/test%03d.ft3").await;
    let id = meta["id"].as_str().unwrap();
    let template = f.root.join("cube3d/test%03d.ft3");
    type Case<'a> = (&'a str, (usize, usize, [usize; 4]));
    let cases: [Case; 4] = [
        ("z=0", (0, 1, [0, 0, 0, 0])),
        ("z=5", (0, 1, [0, 0, 5, 0])),
        ("xAxis=0&yAxis=2&y=3", (0, 2, [0, 3, 0, 0])),
        ("xAxis=1&yAxis=2&x=7", (1, 2, [7, 0, 0, 0])),
    ];
    for (query, (x, y, fixed)) in cases {
        let (status, headers, body) = f
            .get_bin(&format!("/api/v1/spectra/{id}/plane?{query}"))
            .await;
        assert_eq!(status, StatusCode::OK, "{query}");
        assert_eq!(body, core_plane(&template, x, y, fixed), "{query}");
        let expected = Spectrum::open(&template).unwrap();
        let w = expected.layout().points(x);
        assert_eq!(headers["x-dim-x"], w.to_string().as_str());
    }
    // A region crops the plane.
    let (status, headers, body) = f
        .get_bin(&format!("/api/v1/spectra/{id}/plane?x0=2&x1=6&y0=1&y1=3"))
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        (&headers["x-dim-x"], &headers["x-dim-y"]),
        (&"4".parse().unwrap(), &"2".parse().unwrap())
    );
    assert_eq!(body.len(), 4 * 2 * 4);
}

#[tokio::test]
async fn plane_requests_outside_the_data_are_bad_requests() {
    let f = Fixture::new("badplane");
    let id = f.open("cube3d/test%03d.ft3").await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    for query in [
        "z=99",
        "xAxis=0&yAxis=0",
        "xAxis=3",
        "x0=1&x1=2",
        "x0=5&x1=2&y0=0&y1=1",
        "component=imag",
        "component=bogus",
    ] {
        let (status, _, _) = f
            .get_bin(&format!("/api/v1/spectra/{id}/plane?{query}"))
            .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{query}");
    }
    let (status, _, _) = f.get_bin("/api/v1/spectra/nope/plane").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn slices_are_binary_and_flag_complex_data() {
    let f = Fixture::new("slice");
    let id = f.open("2d_real.ft2").await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let (status, headers, body) = f
        .get_bin(&format!(
            "/api/v1/spectra/{id}/slice1d?axis=1&x=32&complex=true"
        ))
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(headers["x-dim-x"], "64");
    assert_eq!(headers["x-dim-y"], "1");
    assert_eq!(headers["x-frame-flags"], "0", "real data stays real");
    let s = Spectrum::open(f.root.join("2d_real.ft2")).unwrap();
    let expected = s.read_slice_1d(1, [32, 0, 0, 0], false).unwrap().real;
    assert_eq!(body, encode_f32_le(&expected));

    // A complex X interleaves real and imaginary values. The rows of a FID
    // count one by one: 32 stored rows, not 16 complex points.
    let meta = f.open("2d_hypercomplex.fid").await;
    let (x, y) = (&meta["axes"][0], &meta["axes"][1]);
    assert_eq!((&x["size"], &x["complex"]), (&json!(64), &json!(true)));
    assert_eq!(x.get("interleaved"), None);
    assert_eq!((&y["size"], &y["complex"]), (&json!(32), &json!(false)));
    assert_eq!(y["interleaved"], json!(true));
    let id = meta["id"].as_str().unwrap().to_owned();
    let (status, headers, body) = f
        .get_bin(&format!(
            "/api/v1/spectra/{id}/slice1d?axis=0&y=2&complex=true"
        ))
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(headers["x-frame-flags"], "1");
    let s = Spectrum::open(f.root.join("2d_hypercomplex.fid")).unwrap();
    let sl = s.read_slice_1d(0, [0, 1, 0, 0], true).unwrap();
    let n: usize = headers["x-dim-x"].to_str().unwrap().parse().unwrap();
    assert_eq!(n, sl.real.len());
    let interleaved: Vec<f32> = sl
        .real
        .iter()
        .zip(sl.imag.as_ref().unwrap())
        .flat_map(|(r, i)| [*r, *i])
        .collect();
    assert_eq!(body, encode_f32_le(&interleaved));

    let (status, _, _) = f
        .get_bin(&format!("/api/v1/spectra/{id}/slice1d?axis=2"))
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _, _) = f.get_bin("/api/v1/spectra/nope/slice1d?axis=0").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn strips_come_back_as_one_batch_frame() {
    let f = Fixture::new("strips");
    let id = f.open("cube3d/test%03d.ft3").await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let body = json!([
        {"id": "a", "xAxis": 0, "yAxis": 2, "fixedIndices": [0, 2, 0, 0], "xRange": [1, 4], "yRange": [0, 3]},
        {"id": "b", "xAxis": 0, "yAxis": 1, "fixedIndices": [0, 0, 4, 0], "xRange": [0, 2], "yRange": [5, 6]}
    ]);
    let req = Request::post(format!("/api/v1/spectra/{id}/strips"))
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let (status, headers, bytes) = f.send(req).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(headers["content-type"], "application/octet-stream");
    assert_eq!(&bytes[0..4], &2u32.to_le_bytes());
    assert_eq!(&bytes[4..8], &3u32.to_le_bytes());
    assert_eq!(&bytes[8..12], &3u32.to_le_bytes());
    let s = Spectrum::open(f.root.join("cube3d/test%03d.ft3")).unwrap();
    let mut req = PlaneRequest::new(0, 2);
    req.fixed_indices = [0, 2, 0, 0];
    req.region = Some(spex_core::Region2D {
        x: [1, 4],
        y: [0, 3],
    });
    let first = encode_f32_le(&s.read_plane_le(&req).unwrap().data);
    assert_eq!(&bytes[20..20 + 36], first.as_slice());
    let second = 20 + 36;
    assert_eq!(&bytes[second..second + 4], &2u32.to_le_bytes());
    assert_eq!(bytes.len(), second + 16 + 2 * 4);

    let bad = json!([{"id": "a", "xAxis": 0, "yAxis": 1, "xRange": [0, 999], "yRange": [0, 1]}]);
    let (status, _) = f
        .json(
            Method::POST,
            &format!("/api/v1/spectra/{id}/strips"),
            Some(bad.clone()),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = f
        .json(Method::POST, "/api/v1/spectra/nope/strips", Some(bad))
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn close_forgets_the_spectrum() {
    let f = Fixture::new("close");
    let id = f.open("2d_real.ft2").await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let (status, _) = f
        .json(Method::DELETE, &format!("/api/v1/spectra/{id}"), None)
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _) = f
        .json(Method::GET, &format!("/api/v1/spectra/{id}"), None)
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = f
        .json(Method::DELETE, &format!("/api/v1/spectra/{id}"), None)
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn tab_files_read_and_write_inside_the_sandbox() {
    let f = Fixture::new("tab");
    let (status, mut doc) = f
        .json(Method::GET, "/api/v1/files/tab?path=peaks.tab", None)
        .await;
    assert_eq!(status, StatusCode::OK, "{doc}");
    assert_eq!(doc["vars"][6], "ASS");
    assert_eq!(doc["rows"][0][6], "G12");
    doc["rows"][0][6] = json!("G13");
    let (status, written) = f
        .json(
            Method::PUT,
            "/api/v1/files/tab?path=new.tab",
            Some(doc.clone()),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{written}");
    assert_eq!(written, doc);
    assert!(
        std::fs::read_to_string(f.root.join("new.tab"))
            .unwrap()
            .contains("G13")
    );

    for path in ["../escape.tab", OUTSIDE, "../../Cargo.toml"] {
        let (status, _) = f
            .json(Method::GET, &format!("/api/v1/files/tab?path={path}"), None)
            .await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{path}");
    }
    let (status, _) = f
        .json(
            Method::PUT,
            "/api/v1/files/tab?path=../escape.tab",
            Some(doc.clone()),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = f
        .json(Method::GET, "/api/v1/files/tab?path=missing.tab", None)
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = f
        .json(Method::GET, "/api/v1/files/tab?path=2d_real.ft2", None)
        .await;
    assert!(
        status == StatusCode::UNPROCESSABLE_ENTITY || status == StatusCode::INTERNAL_SERVER_ERROR
    );
    doc["rows"][0][0] = json!("not an int");
    let (status, _) = f
        .json(Method::PUT, "/api/v1/files/tab?path=new.tab", Some(doc))
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn com_scripts_read_write_and_patch_ps() {
    let f = Fixture::new("com");
    let (status, doc) = f
        .json(Method::GET, "/api/v1/files/com?path=nmrproc.com", None)
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(doc["psStages"].as_array().unwrap().len(), 2);
    assert_eq!(doc["psStages"][0], json!({"dim": 0, "p0": 0.0, "p1": 0.0}));

    let (status, out) = f
        .json(
            Method::POST,
            "/api/v1/files/com/patch-ps",
            Some(json!({"path": "nmrproc.com", "p0": 37.5, "p1": -112.0, "dim": 1})),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["stagesPatched"], 1);
    assert_eq!(out["diff"][0]["line"], 3);
    assert!(
        out["text"]
            .as_str()
            .unwrap()
            .contains("-p0 37.5 -p1 -112.0 -di | nmrPipe -fn TP")
    );
    let on_disk = std::fs::read_to_string(f.root.join("nmrproc.com")).unwrap();
    assert_eq!(
        on_disk,
        doc["text"].as_str().unwrap(),
        "patch without write leaves the file"
    );

    let (status, written) = f
        .json(
            Method::PUT,
            "/api/v1/files/com?path=copy.com",
            Some(json!({"text": out["text"]})),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(written["psStages"][1]["p0"], 37.5);
    assert_eq!(
        std::fs::read_to_string(f.root.join("copy.com")).unwrap(),
        out["text"].as_str().unwrap()
    );

    let (status, _) = f
        .json(
            Method::POST,
            "/api/v1/files/com/patch-ps",
            Some(json!({"path": "nmrproc.com", "p0": 1.0, "p1": 0.0, "dim": 3})),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = f
        .json(
            Method::POST,
            "/api/v1/files/com/patch-ps",
            Some(json!({"path": "../x.com", "p0": 1.0, "p1": 0.0, "dim": 0})),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = f
        .json(Method::GET, "/api/v1/files/com?path=../../x.com", None)
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = f
        .json(
            Method::PUT,
            "/api/v1/files/com?path=nodir/x.com",
            Some(json!({"text": ""})),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn directories_list_inside_the_sandbox() {
    let f = Fixture::new("list");
    std::fs::write(f.root.join(".hidden"), b"").unwrap();
    let (status, root) = f.json(Method::GET, "/api/v1/files/list", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(root["path"], "");
    assert!(root["parent"].is_null(), "the root has no parent to list");
    let entries = root["entries"].as_array().unwrap();
    let first_file = entries.iter().position(|e| e["dir"] == false).unwrap();
    assert!(entries[..first_file].iter().all(|e| e["dir"] == true));
    assert!(entries.iter().all(|e| e["name"] != ".hidden"));
    assert!(entries.contains(&json!({"name": "cube3d", "path": "cube3d", "dir": true})));
    assert!(entries.contains(&json!({"name": "peaks.tab", "path": "peaks.tab", "dir": false})));

    let (status, sub) = f
        .json(Method::GET, "/api/v1/files/list?path=cube3d", None)
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(sub["path"], "cube3d");
    assert_eq!(sub["parent"], "");
    assert!(
        sub["entries"]
            .as_array()
            .unwrap()
            .iter()
            .all(|e| e["path"].as_str().unwrap().starts_with("cube3d/"))
    );

    let (status, _) = f
        .json(Method::GET, "/api/v1/files/list?path=..", None)
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = f
        .json(Method::GET, "/api/v1/files/list?path=missing", None)
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = f
        .json(Method::GET, "/api/v1/files/list?path=peaks.tab", None)
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn conversion_inspects_and_emits() {
    let f = Fixture::new("conv");
    let (status, spec) = f
        .json(
            Method::POST,
            "/api/v1/conversion/inspect",
            Some(json!({"dir": "bruker_2d"})),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{spec}");
    assert_eq!(spec["vendor"], "bruker");
    assert_eq!(spec["options"]["vendor"], "bruker");
    let (status, out) = f
        .json(Method::POST, "/api/v1/conversion/emit", Some(spec.clone()))
        .await;
    assert_eq!(status, StatusCode::OK);
    let raw = spex_conv::spec_from_path(&f.root.join("bruker_2d")).unwrap();
    assert_eq!(out["text"], spex_conv::emit_fid_com(&raw).unwrap());

    let (status, _) = f
        .json(
            Method::POST,
            "/api/v1/conversion/inspect",
            Some(json!({"dir": "cube3d"})),
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, _) = f
        .json(
            Method::POST,
            "/api/v1/conversion/inspect",
            Some(json!({"dir": "../.."})),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let mut unsafe_label = spec.clone();
    unsafe_label["dims"][0]["label"] = json!("`date`");
    let (status, e) = f
        .json(Method::POST, "/api/v1/conversion/emit", Some(unsafe_label))
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(e.to_string().contains("X axis label"), "{e}");
    let mut bad = spec;
    bad["vendor"] = json!("varian");
    let (status, _) = f
        .json(Method::POST, "/api/v1/conversion/emit", Some(bad))
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn conversion_calibrates_and_tells_file_sizes() {
    let f = Fixture::new("conv-options");
    let car = async |options: serde_json::Value| {
        let (status, spec) = f
            .json(
                Method::POST,
                "/api/v1/conversion/inspect",
                Some(json!({"dir": "bruker_2d", "options": options})),
            )
            .await;
        (
            status,
            spec["dims"][0]["carPpm"].as_f64(),
            spec["temperature"].as_f64(),
        )
    };
    let (_, by_file, recorded) = car(json!({})).await;
    assert!(recorded.is_some());
    // 20 K more moves water, and with it the carrier, by 0.191 ppm.
    let (_, warmer, t) = car(json!({"temperature": recorded.unwrap() + 20.0})).await;
    assert!((by_file.unwrap() - warmer.unwrap() - 0.19104).abs() < 1e-9);
    assert_eq!(t, Some(recorded.unwrap() + 20.0));
    let (_, o1, t) = car(json!({"calibration": "o1"})).await;
    assert_ne!(o1, by_file);
    assert_eq!(t, None);
    let (status, ..) = car(json!({"temperature": -5.0})).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let size = async |dir: &str, file: &str| {
        f.json(
            Method::POST,
            "/api/v1/conversion/file-size",
            Some(json!({"dir": dir, "file": file})),
        )
        .await
    };
    let (status, body) = size("bruker_2d", "./ser").await;
    assert_eq!((status, &body["bytes"]), (StatusCode::OK, &json!(32768)));
    for missing in ["./nothing", ".", "ser/below"] {
        let (status, body) = size("bruker_2d", missing).await;
        assert_eq!((status, &body["bytes"]), (StatusCode::OK, &json!(null)));
    }
    for outside in ["../../ser", OUTSIDE] {
        let (status, _) = size("bruker_2d", outside).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{outside}");
    }
}

#[tokio::test]
async fn conversion_expands_nus_into_ser_full() {
    let f = Fixture::new("nus");
    let dir = f.root.join("bruker_2d");
    // 4 sampled increments of 16: keep 8 FIDs (re, im per sample) of 1 KiB.
    let ser = std::fs::read(dir.join("ser")).unwrap();
    std::fs::write(dir.join("ser"), &ser[..8 * 1024]).unwrap();
    std::fs::write(dir.join("nuslist"), "0\n3\n5\n9\n").unwrap();
    let (status, spec) = f
        .json(
            Method::POST,
            "/api/v1/conversion/inspect",
            Some(json!({"dir": "bruker_2d"})),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{spec}");
    assert_eq!(spec["input"], "./ser_full");
    assert_eq!(spec["dims"][1]["n"], 20);
    let (status, out) = f
        .json(
            Method::POST,
            "/api/v1/conversion/expand-nus",
            Some(json!({"dir": "bruker_2d", "spec": spec})),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out, json!({"file": "ser_full"}));
    let full = std::fs::read(dir.join("ser_full")).unwrap();
    assert_eq!(full.len(), 20 * 1024);
    // Increment 3 (records 6, 7) holds sample 1 (records 2, 3); 1 is zero.
    assert_eq!(full[6 * 1024..8 * 1024], ser[2 * 1024..4 * 1024]);
    assert!(full[2 * 1024..4 * 1024].iter().all(|b| *b == 0));

    let (status, _) = f
        .json(
            Method::POST,
            "/api/v1/conversion/expand-nus",
            Some(json!({"dir": "../..", "spec": spec})),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // The mask needs the converted FID, which only NMRPipe writes; stand in
    // a 2D header: 4 complex X points, 10 complex Y increments.
    let body = json!({"dir": "bruker_2d", "spec": spec});
    let (status, _) = f
        .json(
            Method::POST,
            "/api/v1/conversion/nus-mask",
            Some(body.clone()),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let mut h = spex_core::FdataHeader::new(2).unwrap();
    h.set(spex_core::fdata::FDSIZE, 4.0);
    h.set(spex_core::fdata::FDSPECNUM, 20.0);
    h.set(spex_core::fdata::FD2DPHASE, 2.0);
    for code in [1u8, 2] {
        h.set(spex_core::fdata::dim_indices(code).unwrap().quad_flag, 0.0);
    }
    let mut fid = h.to_bytes().to_vec();
    fid.resize(2048 + 20 * 8 * 4, 0);
    std::fs::write(dir.join("test.fid"), fid).unwrap();
    let (status, out) = f
        .json(Method::POST, "/api/v1/conversion/nus-mask", Some(body))
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out, json!({"file": "./mask.fid"}));
    let mask = std::fs::read(dir.join("mask.fid")).unwrap();
    let row =
        |k: usize| f32::from_le_bytes(mask[2048 + k * 32..2048 + k * 32 + 4].try_into().unwrap());
    // Increments 0, 3, 5, 9 sampled: rows 0/1, 6/7, 10/11, 18/19.
    let sampled: Vec<usize> = (0..20).filter(|&k| row(k) == 1.0).collect();
    assert_eq!(sampled, [0, 1, 6, 7, 10, 11, 18, 19]);
}

#[tokio::test]
async fn jobs_report_missing_nmrpipe_and_unknown_ids() {
    let f = Fixture::new("jobs");
    let (status, body) = f
        .json(
            Method::POST,
            "/api/v1/jobs",
            Some(json!({"scriptPath": "nmrproc.com"})),
        )
        .await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    let want = spex_runner::JOBS_UNSUPPORTED.unwrap_or("NMRPipe not configured");
    assert!(body["error"].as_str().unwrap().contains(want), "{body}");
    let (status, list) = f.json(Method::GET, "/api/v1/jobs", None).await;
    assert_eq!((status, list), (StatusCode::OK, json!([])));
    let (status, _) = f.json(Method::DELETE, "/api/v1/jobs/j9", None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    // Spectrum routes keep working without NMRPipe.
    f.open("2d_real.ft2").await;
}

#[tokio::test]
async fn script_templates_say_why_there_are_none_and_the_macro_header_works() {
    let f = Fixture::new("templates");
    let (status, body) = f
        .json(Method::GET, "/api/v1/processing/templates", None)
        .await;
    // No error: a browser would log each one, and the editor works without.
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["menus"], json!([]));
    let reason = body["unavailable"].as_str().unwrap();
    assert!(reason.contains("NMRPipe"), "{reason}");

    let uri = "/api/v1/processing/macro-header";
    let ask =
        |output: &str| json!({"p0": [-98.0], "p1": [], "input": "test.fid", "output": output});
    let (status, body) = f.json(Method::POST, uri, Some(ask("a!b.ft2"))).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let text = body["text"].as_str().unwrap();
    assert!(text.starts_with("#!/bin/csh\n\nset XP0 = -98.00; set YP0 =   0.00;"));
    assert!(text.ends_with("set INNAME  = test.fid\nset OUTNAME = 'a'\\!'b.ft2'\n"));
    let (status, _) = f.json(Method::POST, uri, Some(ask("a\nrm b"))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

/// A made-up installation: its `nmrPipe` is `/bin/sh`, its one menu ours.
#[cfg(target_os = "linux")]
#[tokio::test]
async fn script_templates_come_from_the_installation() {
    let mut f = Fixture::new("templates-nmr");
    let nmr = f.root.join("nmr");
    for d in ["com", "nmrtxt", "nmrbin.fake_64"] {
        std::fs::create_dir_all(nmr.join(d)).unwrap();
    }
    std::fs::copy("/bin/sh", nmr.join("nmrbin.fake_64/nmrPipe")).unwrap();
    std::fs::write(nmr.join("com/nmrInit.fake_64.com"), "").unwrap();
    std::fs::write(
        nmr.join("nmrtxt/proc.tab"),
        ">Mine\n#Zero\n| nmrPipe -fn ZF \\\n?\n@nmrPipe.ZF.help\n#Wish\nnmrWish x\n?\n<\n",
    )
    .unwrap();
    std::fs::write(nmr.join("nmrtxt/nmrPipe.ZF.help"), "zero filling\n").unwrap();
    f.app = build_router(ServerConfig {
        data_roots: vec![f.root.clone()],
        nmrpipe: Some(spex_service::NmrPipeConfig {
            bintype: "fake_64".into(),
            ..spex_service::NmrPipeConfig::new(&nmr)
        }),
        ..ServerConfig::default()
    })
    .unwrap();
    let (status, body) = f
        .json(Method::GET, "/api/v1/processing/templates", None)
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["unavailable"], Value::Null);
    let entries = &body["menus"][0]["entries"];
    assert_eq!(body["menus"][0]["label"], "Mine");
    assert_eq!(entries[0]["text"], "| nmrPipe -fn ZF \\\n");
    assert_eq!(entries[0]["help"], json!(["nmrPipe.ZF"]));
    assert_eq!(entries[0]["unavailable"], Value::Null);
    assert!(
        entries[1]["unavailable"]
            .as_str()
            .unwrap()
            .contains("nmrWish")
    );
    assert_eq!(body["help"][0]["text"], "zero filling\n");
}

#[tokio::test]
async fn openapi_lists_every_route() {
    let doc: Value = serde_json::from_str(&spex_server::openapi_json()).unwrap();
    for (path, method) in [
        ("/api/v1/spectra/{id}", "delete"),
        ("/api/v1/spectra/{id}/slice1d", "get"),
        ("/api/v1/spectra/{id}/strips", "post"),
        ("/api/v1/files/tab", "get"),
        ("/api/v1/files/tab", "put"),
        ("/api/v1/files/com", "get"),
        ("/api/v1/files/com", "put"),
        ("/api/v1/files/com/patch-ps", "post"),
        ("/api/v1/files/list", "get"),
        ("/api/v1/conversion/inspect", "post"),
        ("/api/v1/conversion/file-size", "post"),
        ("/api/v1/conversion/emit", "post"),
        ("/api/v1/processing/parm/read", "post"),
        ("/api/v1/processing/parm/write", "post"),
        ("/api/v1/processing/projections", "post"),
        ("/api/v1/processing/quant", "post"),
        ("/api/v1/processing/templates", "get"),
        ("/api/v1/processing/macro-header", "post"),
        ("/api/v1/jobs", "post"),
        ("/api/v1/jobs", "get"),
        ("/api/v1/jobs/{id}", "delete"),
        ("/api/v1/ws", "get"),
    ] {
        assert!(doc["paths"][path][method].is_object(), "{method} {path}");
    }
    assert!(doc["components"]["schemas"]["ServiceEvent"].is_object());
}

#[tokio::test]
async fn processing_defaults_emit_and_parse() {
    let f = Fixture::new("proc");
    let (status, d) = f
        .json(
            Method::POST,
            "/api/v1/processing/defaults",
            Some(json!({"fid": "2d_hypercomplex.fid"})),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{d}");
    assert_eq!(d["script"], "nmrproc.com");
    assert_eq!(d["params"]["input"], "2d_hypercomplex.fid");
    assert_eq!(d["params"]["y"]["apod"]["q3"], "1");

    let mut params = d["params"].clone();
    params["x"]["p0"] = json!("-98.0");
    let (status, out) = f
        .json(
            Method::POST,
            "/api/v1/processing/emit",
            Some(params.clone()),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let text = out["text"].as_str().unwrap();
    assert!(text.contains("| nmrPipe -fn PS -p0 -98.0 -p1 0.0 -di \\\n"));

    let (status, back) = f
        .json(
            Method::POST,
            "/api/v1/processing/parse",
            Some(json!({"text": text})),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(back["params"]["x"]["p0"], "-98.0");
    assert_eq!(back["params"]["output"], params["output"]);
    let (_, hand) = f
        .json(
            Method::POST,
            "/api/v1/processing/parse",
            Some(json!({"text": "nmrPipe -in a.fid -out b.ft2\n"})),
        )
        .await;
    assert_eq!(hand["params"], Value::Null);

    params["x"]["p0"] = json!("1; rm -rf ~");
    let (status, _) = f
        .json(Method::POST, "/api/v1/processing/emit", Some(params))
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    for (body, expected) in [
        (json!({"fid": "../../x.fid"}), StatusCode::FORBIDDEN),
        (json!({"fid": "missing.fid"}), StatusCode::NOT_FOUND),
        (
            json!({"fid": "2d_hypercomplex.fid", "pseudo3d": true}),
            StatusCode::BAD_REQUEST,
        ),
        (
            json!({"fid": "2d_hypercomplex.fid", "script": "/nmrproc.com"}),
            StatusCode::FORBIDDEN,
        ),
        (
            json!({"fid": "2d_hypercomplex.fid", "script": "bruker_2d/nmrproc.com"}),
            StatusCode::BAD_REQUEST,
        ),
    ] {
        let (status, err) = f
            .json(
                Method::POST,
                "/api/v1/processing/defaults",
                Some(body.clone()),
            )
            .await;
        assert_eq!(status, expected, "{body}: {err}");
    }
}

#[tokio::test]
async fn proc_parm_files_are_written_and_read() {
    let f = Fixture::new("parm");
    let (_, d) = f
        .json(
            Method::POST,
            "/api/v1/processing/defaults",
            Some(json!({"fid": "2d_hypercomplex.fid"})),
        )
        .await;
    let mut params = d["params"].clone();
    params["y"]["ft"]["neg"] = json!(true);
    let (status, w) = f
        .json(
            Method::POST,
            "/api/v1/processing/parm/write",
            Some(json!({
                "path": "procParm.txt",
                "fid": "2d_hypercomplex.fid",
                "params": params,
                "ftScript": "nmrproc.com",
            })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{w}");
    let text = std::fs::read_to_string(f.root.join("procParm.txt")).unwrap();
    assert_eq!(w["text"], text);
    assert!(text.contains("yFT_VAL         1 neg\n"));

    let (status, r) = f
        .json(
            Method::POST,
            "/api/v1/processing/parm/read",
            Some(json!({"path": "procParm.txt", "fid": "2d_hypercomplex.fid"})),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{r}");
    assert_eq!(r["params"], params);
    assert_eq!(r["ftScript"], "nmrproc.com");

    for (route, body, expected) in [
        (
            "read",
            json!({"path": "missing.txt", "fid": "2d_hypercomplex.fid"}),
            StatusCode::NOT_FOUND,
        ),
        (
            "read",
            json!({"path": OUTSIDE, "fid": "2d_hypercomplex.fid"}),
            StatusCode::FORBIDDEN,
        ),
        (
            "write",
            json!({"path": "../../procParm.txt", "fid": "2d_hypercomplex.fid",
                   "params": params, "ftScript": "nmrproc.com"}),
            StatusCode::FORBIDDEN,
        ),
        (
            "write",
            json!({"path": "procParm.txt", "fid": "2d_hypercomplex.fid",
                   "params": params, "ftScript": "a/b.com"}),
            StatusCode::BAD_REQUEST,
        ),
    ] {
        let (status, err) = f
            .json(
                Method::POST,
                &format!("/api/v1/processing/parm/{route}"),
                Some(body.clone()),
            )
            .await;
        assert_eq!(status, expected, "{route} {body}: {err}");
    }
}

#[tokio::test]
async fn projections_are_written_beside_the_cube() {
    let f = Fixture::new("proj");
    let (status, w) = f
        .json(
            Method::POST,
            "/api/v1/processing/projections",
            Some(json!({"input": "cube3d/test%03d.ft3", "outDir": "ftproj"})),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{w}");
    assert_eq!(
        w["files"],
        json!([
            {"pair": "XY", "path": "ftproj/projXY.dat"},
            {"pair": "XZ", "path": "ftproj/projXZ.dat"},
            {"pair": "YZ", "path": "ftproj/projYZ.dat"},
        ])
    );
    // The projection opens as the 2D it is.
    let meta = f.open("ftproj/projYZ.dat").await;
    assert_eq!(meta["axes"].as_array().unwrap().len(), 2);

    for (body, expected) in [
        (
            json!({"input": "2d_real.ft2", "outDir": "ftproj"}),
            StatusCode::BAD_REQUEST,
        ),
        (
            json!({"input": "cube3d/test%03d.ft3", "outDir": "../../ftproj"}),
            StatusCode::FORBIDDEN,
        ),
        (
            json!({"input": "missing/test%03d.ft3", "outDir": "ftproj"}),
            StatusCode::NOT_FOUND,
        ),
    ] {
        let (status, err) = f
            .json(
                Method::POST,
                "/api/v1/processing/projections",
                Some(body.clone()),
            )
            .await;
        assert_eq!(status, expected, "{body}: {err}");
    }
}

/// Phase 3 job planning keeps every path inside the roots, and without
/// NMRPipe it refuses before writing anything.
#[tokio::test]
async fn quant_jobs_are_sandboxed() {
    let f = Fixture::new("quant");
    let ipap = |ip: &str, out: &str| json!({"kind": "ipap", "inPhase": ip, "antiPhase": "2d_real.ft2", "outDir": out});
    for (body, expected) in [
        (ipap("2d_real.ft2", "../../fit"), StatusCode::FORBIDDEN),
        (ipap(OUTSIDE, "fit"), StatusCode::FORBIDDEN),
        (ipap("missing.ft2", "fit"), StatusCode::NOT_FOUND),
        (ipap("2d_real.ft2", "fit"), StatusCode::SERVICE_UNAVAILABLE),
    ] {
        let (status, err) = f
            .json(Method::POST, "/api/v1/processing/quant", Some(body.clone()))
            .await;
        assert_eq!(status, expected, "{body}: {err}");
    }
}

#[tokio::test]
async fn a_script_larger_than_two_megabytes_can_be_saved() {
    let f = Fixture::new("large");
    let text = "# a long comment line in a generated script\n".repeat(80_000);
    assert!(text.len() > 3 * 1024 * 1024);
    let (status, doc) = f
        .json(
            Method::PUT,
            "/api/v1/files/com?path=big.com",
            Some(json!({ "text": text })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{doc}");
    assert_eq!(
        std::fs::read_to_string(f.root.join("big.com")).unwrap(),
        text
    );
}

/// What another program writes reaches the clients: a spectrum rewritten
/// outside spex reloads under its id, and a closed one is left alone.
#[tokio::test]
async fn an_outside_rewrite_reloads_an_open_spectrum() {
    let root = std::env::temp_dir().join(format!("spex-routes-watch-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    std::fs::copy(golden().join("2d_real.ft2"), root.join("a.ft2")).unwrap();
    let (app, service) = build(ServerConfig {
        data_roots: vec![root.clone()],
        nmrpipe: None,
        allowed_origins: Default::default(),
        ..ServerConfig::default()
    })
    .unwrap();
    let fx = Fixture {
        root: root.clone(),
        app,
    };
    let (status, meta) = fx
        .json(
            Method::POST,
            "/api/v1/spectra/open",
            Some(json!({"path": "a.ft2"})),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let id = meta["id"].as_str().unwrap().to_owned();
    let mut events = service.subscribe();
    let mut update = async |wait_ms: u64| {
        let next = async {
            loop {
                if let ServiceEvent::FileUpdated(f) = events.recv().await.unwrap() {
                    return f;
                }
            }
        };
        tokio::time::timeout(std::time::Duration::from_millis(wait_ms), next)
            .await
            .ok()
    };

    // In place, as `nmrPipe -ov -out` in a terminal does it. Not `fs::copy`:
    // on Windows that keeps the source's date, and both sources can have the
    // same one, so the file would look unchanged.
    let rewrite = |name: &str| {
        let bytes = std::fs::read(golden().join(name)).unwrap();
        std::fs::write(root.join("a.ft2"), bytes).unwrap();
    };
    rewrite("2d_real_be.ft2");
    let f = update(10_000).await.expect("no fileUpdated");
    assert_eq!(f.spectrum_ids, std::slice::from_ref(&id));

    let (status, _) = fx
        .json(Method::DELETE, &format!("/api/v1/spectra/{id}"), None)
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    rewrite("2d_real.ft2");
    assert!(update(1_000).await.is_none(), "a closed spectrum reloaded");
}
