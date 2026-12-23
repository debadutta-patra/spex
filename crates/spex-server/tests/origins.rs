//! Other sites' pages cannot use the API through the user's browser.

use std::path::PathBuf;

use axum::Router;
use axum::body::Body;
use axum::http::{HeaderMap, Method, Request, StatusCode};
use spex_server::origin::AllowedOrigins;
use spex_server::{ServerConfig, build_router};
use tokio_tungstenite::tungstenite::{self, client::IntoClientRequest};
use tower::ServiceExt;

const LISTED: &str = "https://spex.example.org";

fn app(allowed: &str) -> Router {
    build_router(ServerConfig {
        data_roots: vec![PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/golden")],
        nmrpipe: None,
        allowed_origins: AllowedOrigins::parse(allowed).unwrap(),
        ..ServerConfig::default()
    })
    .unwrap()
}

async fn send(
    allowed: &str,
    method: Method,
    uri: &str,
    headers: &[(&str, &str)],
) -> (StatusCode, HeaderMap) {
    let mut req = Request::builder().method(method).uri(uri);
    for (k, v) in headers {
        req = req.header(*k, *v);
    }
    let res = app(allowed)
        .oneshot(req.body(Body::empty()).unwrap())
        .await
        .unwrap();
    (res.status(), res.headers().clone())
}

async fn health(allowed: &str, headers: &[(&str, &str)]) -> StatusCode {
    send(allowed, Method::GET, "/api/v1/health", headers)
        .await
        .0
}

#[tokio::test]
async fn the_servers_own_pages_and_other_programs_are_served() {
    for headers in [
        // curl and scripts: no Origin.
        &[("host", "127.0.0.1:8787")][..],
        // The web app, through Vite's proxy (which keeps both headers).
        &[
            ("host", "localhost:5173"),
            ("origin", "http://localhost:5173"),
        ],
        &[("host", "[::1]:8787"), ("origin", "http://[::1]:8787")],
        // Reached by address over the network.
        &[
            ("host", "192.168.1.5:8787"),
            ("origin", "http://192.168.1.5:8787"),
        ],
    ] {
        assert_eq!(health("", headers).await, StatusCode::OK, "{headers:?}");
    }
}

#[tokio::test]
async fn other_sites_are_refused() {
    for origin in [
        "https://unrelated.example",
        "null",
        // Another program's page on this machine.
        "http://localhost:3000",
        "http://localhost:8787.unrelated.example",
    ] {
        let headers = [("host", "localhost:8787"), ("origin", origin)];
        for (method, uri) in [
            (Method::GET, "/api/v1/health"),
            (Method::POST, "/api/v1/jobs"),
            (Method::GET, "/api/v1/openapi.json"),
        ] {
            let (status, h) = send(LISTED, method, uri, &headers).await;
            assert_eq!(status, StatusCode::FORBIDDEN, "{origin} {uri}");
            assert!(!h.contains_key("access-control-allow-origin"), "{origin}");
        }
    }
}

#[tokio::test]
async fn a_rebound_domain_is_refused() {
    // The browser thinks this is same-origin, so Origin matches Host or is absent.
    for headers in [
        &[("host", "rebind.example:8787")][..],
        &[
            ("host", "rebind.example:8787"),
            ("origin", "http://rebind.example:8787"),
        ],
    ] {
        assert_eq!(health("", headers).await, StatusCode::FORBIDDEN);
    }
}

#[tokio::test]
async fn preflights_pass_only_for_listed_origins() {
    let preflight = |origin: &'static str| {
        [
            ("host", "127.0.0.1:8787"),
            ("origin", origin),
            ("access-control-request-method", "POST"),
            ("access-control-request-headers", "content-type"),
        ]
    };
    let options = |h: [(&'static str, &'static str); 4]| async move {
        send(LISTED, Method::OPTIONS, "/api/v1/jobs", &h).await
    };

    let (status, h) = options(preflight(LISTED)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(h["access-control-allow-origin"], LISTED);

    let (status, h) = options(preflight("https://unrelated.example")).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert!(!h.contains_key("access-control-allow-origin"));
}

#[tokio::test]
async fn a_listed_origin_may_call_and_may_host_the_server() {
    // Its page calls the server directly, and reads the frame headers.
    let direct = [("host", "127.0.0.1:8787"), ("origin", LISTED)];
    let (status, h) = send(LISTED, Method::GET, "/api/v1/health", &direct).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(h["access-control-allow-origin"], LISTED);
    assert_eq!(h["access-control-expose-headers"], "*");
    // A reverse proxy serves both under its name.
    let proxied = [("host", "spex.example.org"), ("origin", LISTED)];
    assert_eq!(health(LISTED, &proxied).await, StatusCode::OK);
}

#[tokio::test]
async fn websockets_are_checked_too() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app(LISTED)).await.unwrap() });

    let connect = |origin: Option<String>| async move {
        let mut req = format!("ws://{addr}/api/v1/ws")
            .into_client_request()
            .unwrap();
        if let Some(o) = origin {
            req.headers_mut().insert("origin", o.parse().unwrap());
        }
        tokio_tungstenite::connect_async(req).await.map(|_| ())
    };
    connect(None).await.unwrap();
    connect(Some(format!("http://{addr}"))).await.unwrap();
    connect(Some(LISTED.into())).await.unwrap();
    match connect(Some("https://unrelated.example".into())).await {
        Err(tungstenite::Error::Http(res)) => assert_eq!(res.status(), StatusCode::FORBIDDEN),
        other => panic!("expected 403, got {other:?}"),
    }
}
