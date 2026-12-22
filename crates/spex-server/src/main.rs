use std::net::SocketAddr;

use std::path::PathBuf;

use spex_server::{ServerConfig, build, origin::AllowedOrigins};
use spex_service::NmrPipeConfig;
use tracing_subscriber::EnvFilter;

/// Default listen address; override with `SPEX_ADDR` (e.g. `127.0.0.1:9000`).
const DEFAULT_ADDR: &str = "127.0.0.1:8787";

/// Workspace roots clients may open files from: `SPEX_DATA_ROOT`, a list
/// separated like `PATH`. Defaults to the current directory.
fn data_roots() -> Vec<PathBuf> {
    match std::env::var_os("SPEX_DATA_ROOT") {
        Some(v) if !v.is_empty() => std::env::split_paths(&v).collect(),
        _ => vec![std::env::current_dir().expect("current directory is readable")],
    }
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::from_default_env().add_directive(
                "spex_server=info"
                    .parse()
                    .expect("static tracing directive is valid"),
            ),
        )
        .init();

    let addr: SocketAddr = std::env::var("SPEX_ADDR")
        .unwrap_or_else(|_| DEFAULT_ADDR.to_owned())
        .parse()
        .expect("SPEX_ADDR must be a socket address such as 127.0.0.1:8787");
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .unwrap_or_else(|e| panic!("cannot bind {addr}: {e}"));
    let roots = data_roots();
    // NMRBASE: SPEX_NMRBASE, else spex.toml next to the first data root.
    let nmrpipe = NmrPipeConfig::from_env_and_dir(roots.first().map(PathBuf::as_path))
        .unwrap_or_else(|e| panic!("invalid NMRPipe configuration: {e}"));
    let allowed_origins =
        AllowedOrigins::parse(&std::env::var("SPEX_ALLOWED_ORIGINS").unwrap_or_default())
            .unwrap_or_else(|e| panic!("invalid SPEX_ALLOWED_ORIGINS: {e}"));
    let (router, service) = build(ServerConfig {
        data_roots: roots.clone(),
        nmrpipe,
        allowed_origins,
    })
    .unwrap_or_else(|e| panic!("invalid SPEX_DATA_ROOT {roots:?}: {e}"));
    tracing::info!("spex-server listening on http://{addr}, serving files under {roots:?}");
    tokio::select! {
        r = async { axum::serve(listener, router).await } => r.expect("server error"),
        () = spex_runner::shutdown_signal() => {}
    }
    tracing::info!("stopping: cancelling running jobs");
    service.jobs().shutdown().await;
}
