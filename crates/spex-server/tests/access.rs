//! `SPEX_TOKEN` and `SPEX_ACCESS`: what the server refuses, on every route.

use std::path::{Path, PathBuf};

use axum::Router;
use axum::body::Body;
use axum::http::{HeaderMap, Method, Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use spex_server::access::{ROUTES, Token};
use spex_server::origin::AllowedOrigins;
use spex_server::{ServerConfig, build_router};
use spex_service::{Access, NmrPipeConfig};
use tokio_tungstenite::tungstenite::{self, client::IntoClientRequest};
use tower::ServiceExt;

const TOKEN: &str = "0123456789abcdef-test";

/// A folder with one spectrum, removed at the end of the test.
struct Data(PathBuf);

impl Data {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("spex-access-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let golden = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/golden");
        std::fs::copy(golden.join("2d_real.ft2"), dir.join("test.ft2")).unwrap();
        std::fs::copy(golden.join("nmrproc.com"), dir.join("nmrproc.com")).unwrap();
        Self(dir)
    }

    fn app(&self, access: Access, token: Option<&str>) -> Router {
        build_router(ServerConfig {
            data_roots: vec![self.0.clone()],
            nmrpipe: None,
            allowed_origins: AllowedOrigins::parse("https://host.example.org").unwrap(),
            token: token.map(|t| Token::parse(t).unwrap()),
            access,
        })
        .unwrap()
    }

    /// Every file with its content, to see that nothing was written.
    fn files(&self) -> Vec<(PathBuf, Vec<u8>)> {
        let mut out = Vec::new();
        let mut dirs = vec![self.0.clone()];
        while let Some(d) = dirs.pop() {
            for e in std::fs::read_dir(d).unwrap() {
                let p = e.unwrap().path();
                if p.is_dir() {
                    dirs.push(p);
                } else {
                    let bytes = std::fs::read(&p).unwrap();
                    out.push((p, bytes));
                }
            }
        }
        out.sort();
        out
    }
}

impl Drop for Data {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

async fn send(
    app: &Router,
    method: &str,
    uri: &str,
    headers: &[(&str, &str)],
    body: &Value,
) -> (StatusCode, HeaderMap, Value) {
    let mut req = Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json");
    for (k, v) in headers {
        req = req.header(*k, *v);
    }
    let res = app
        .clone()
        .oneshot(req.body(Body::from(body.to_string())).unwrap())
        .await
        .unwrap();
    let (status, headers) = (res.status(), res.headers().clone());
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (
        status,
        headers,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

fn uri(route: &str) -> String {
    route.replace("{id}", "none")
}

/// The refusal of `access::guard`, not one of a handler.
fn refused(status: StatusCode, body: &Value) -> bool {
    let why = body["error"].as_str().unwrap_or_default();
    status == StatusCode::FORBIDDEN
        && [
            "this server is for viewing only",
            "this server runs no jobs",
        ]
        .contains(&why)
}

#[tokio::test]
async fn every_route_is_refused_below_its_level_and_reached_at_it() {
    let data = Data::new("levels");
    for access in [Access::View, Access::Edit, Access::Full] {
        let app = data.app(access, None);
        for (method, route, needs) in ROUTES {
            let (status, _, body) = send(&app, method, &uri(route), &[], &json!({})).await;
            assert_eq!(
                refused(status, &body),
                access < *needs,
                "{access:?}: {method} {route} gave {status} {body}"
            );
        }
    }
}

#[tokio::test]
async fn viewing_writes_nothing() {
    let data = Data::new("view");
    let before = data.files();
    let app = data.app(Access::View, None);
    let (status, _, meta) = send(
        &app,
        "POST",
        "/api/v1/spectra/open",
        &[],
        &json!({"path": "test.ft2"}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{meta}");
    let id = meta["id"].as_str().unwrap();
    for (method, uri, body) in [
        (
            "PUT",
            "/api/v1/files/com?path=new.com".to_owned(),
            json!({"text": "x"}),
        ),
        (
            "PUT",
            "/api/v1/files/tab?path=new.tab".to_owned(),
            json!({"vars": ["A"], "formats": ["%d"], "remarks": [], "data": [], "rows": [["1"]]}),
        ),
        (
            "POST",
            "/api/v1/processing/extract".to_owned(),
            json!({"input": "test.ft2", "output": "ext.dat", "axes": [0], "coords": [0, 0, 0, 0]}),
        ),
        (
            "POST",
            format!("/api/v1/spectra/{id}/calibrate"),
            json!({"shifts": []}),
        ),
    ] {
        let (status, _, body) = send(&app, method, &uri, &[], &body).await;
        assert!(refused(status, &body), "{method} {uri}: {status} {body}");
    }
    assert!(data.files() == before, "a file changed");
    // With `edit` the same request writes.
    let app = data.app(Access::Edit, None);
    let (status, _, body) = send(
        &app,
        "PUT",
        "/api/v1/files/com?path=new.com",
        &[],
        &json!({"text": "x"}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(data.0.join("new.com").is_file());
}

/// Neither a job nor what `spex.toml` names is used without `full`.
#[tokio::test]
async fn editing_runs_no_job() {
    let data = Data::new("edit");
    let nmrpipe = Some(NmrPipeConfig {
        nmrbase: data.0.join("mine"),
        bintype: "linux212_64".into(),
    });
    for (access, want) in [
        (Access::Edit, "this server runs no jobs"),
        (Access::Full, "NMRPipe not configured"),
    ] {
        let app = build_router(ServerConfig {
            data_roots: vec![data.0.clone()],
            nmrpipe: nmrpipe.clone().filter(|_| access == Access::Edit),
            access,
            ..ServerConfig::default()
        })
        .unwrap();
        let job = json!({"scriptPath": "nmrproc.com"});
        let (_, _, body) = send(&app, "POST", "/api/v1/jobs", &[], &job).await;
        let error = body["error"].as_str().unwrap();
        let want = match (access, spex_runner::JOBS_UNSUPPORTED) {
            (Access::Full, Some(why)) => why,
            _ => want,
        };
        assert!(error.contains(want), "{access:?}: {error}");
    }
}

#[tokio::test]
async fn without_the_token_only_the_health_report_answers() {
    let data = Data::new("token");
    let app = data.app(Access::Full, Some(TOKEN));
    let right = format!("Bearer {TOKEN}");
    let wrong = format!("Bearer {}", TOKEN.replace("test", "tess"));
    for (method, route, _) in ROUTES {
        let health = route.ends_with("/health");
        for headers in [&[][..], &[("authorization", wrong.as_str())]] {
            let (status, h, body) = send(&app, method, &uri(route), headers, &json!({})).await;
            if health {
                assert_eq!(status, StatusCode::OK);
            } else {
                assert_eq!(status, StatusCode::UNAUTHORIZED, "{method} {route}");
                assert_eq!(h["www-authenticate"], "Bearer");
                assert!(!body.to_string().contains(TOKEN));
            }
        }
        let headers = [("authorization", right.as_str())];
        let (status, ..) = send(&app, method, &uri(route), &headers, &json!({})).await;
        assert_ne!(status, StatusCode::UNAUTHORIZED, "{method} {route}");
    }
    // Paths that do not exist say so only to those who may ask.
    for path in [
        "/api/v1/nothing",
        "/",
        "/api/v1/health/x",
        "/api/v1//health",
    ] {
        let (status, ..) = send(&app, "GET", path, &[], &Value::Null).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{path}");
        let headers = [("authorization", right.as_str())];
        let (status, ..) = send(&app, "GET", path, &headers, &Value::Null).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{path}");
    }
}

/// The token does not replace the check of the page a request comes from.
#[tokio::test]
async fn the_origin_check_stays_with_a_token() {
    let data = Data::new("origin");
    let app = data.app(Access::Full, Some(TOKEN));
    let auth = format!("Bearer {TOKEN}");
    let list = |headers: Vec<(&'static str, String)>| {
        let app = app.clone();
        async move {
            let headers: Vec<(&str, &str)> = headers.iter().map(|(k, v)| (*k, &**v)).collect();
            send(&app, "GET", "/api/v1/jobs", &headers, &Value::Null)
                .await
                .0
        }
    };
    let host = ("host", "127.0.0.1:8787".to_owned());
    let auth = ("authorization", auth);
    let other = ("origin", "https://unrelated.example".to_owned());
    let rebound = ("host", "rebind.example:8787".to_owned());
    assert_eq!(list(vec![host.clone(), auth.clone()]).await, StatusCode::OK);
    assert_eq!(
        list(vec![host, auth.clone(), other]).await,
        StatusCode::FORBIDDEN
    );
    assert_eq!(list(vec![rebound, auth]).await, StatusCode::FORBIDDEN);
}

/// A preflight never carries the token; the request after it must.
#[tokio::test]
async fn listed_origins_get_their_preflights_answered() {
    let data = Data::new("preflight");
    let app = data.app(Access::Full, Some(TOKEN));
    let headers = [
        ("host", "127.0.0.1:8787"),
        ("origin", "https://host.example.org"),
        ("access-control-request-method", "GET"),
    ];
    let jobs = "/api/v1/jobs";
    let (status, h, _) = send(&app, Method::OPTIONS.as_str(), jobs, &headers, &json!({})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(h["access-control-allow-origin"], "https://host.example.org");
    let (status, ..) = send(&app, "GET", jobs, &headers[..2], &json!({})).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn health_reports_the_level() {
    let data = Data::new("health");
    for (access, name) in [
        (Access::View, "view"),
        (Access::Edit, "edit"),
        (Access::Full, "full"),
    ] {
        let app = data.app(access, Some(TOKEN));
        let (status, _, body) = send(&app, "GET", "/api/v1/health", &[], &Value::Null).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["access"], name);
    }
}

#[tokio::test]
async fn websockets_need_the_token() {
    let data = Data::new("ws");
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = data.app(Access::View, Some(TOKEN));
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let connect = |token: Option<&str>| {
        let mut req = format!("ws://{addr}/api/v1/ws")
            .into_client_request()
            .unwrap();
        if let Some(t) = token {
            req.headers_mut()
                .insert("authorization", format!("Bearer {t}").parse().unwrap());
        }
        async move { tokio_tungstenite::connect_async(req).await.map(|_| ()) }
    };
    connect(Some(TOKEN)).await.unwrap();
    for bad in [None, Some("0123456789abcdef")] {
        match connect(bad).await {
            Err(tungstenite::Error::Http(res)) => {
                assert_eq!(res.status(), StatusCode::UNAUTHORIZED)
            }
            other => panic!("expected 401, got {other:?}"),
        }
    }
}
