//! Which web pages may call the server.
//!
//! The API runs scripts and reads and writes files, so a page from another
//! site must not reach it through the user's browser. [`guard`] checks every
//! request, WebSocket upgrades included (browsers do not apply CORS to them):
//!
//! - **`Host`** must be `localhost`, an IP address or the host of an allowed
//!   origin. A site that points its own domain at this machine (DNS
//!   rebinding) counts as same-origin in the browser, but still sends its own
//!   name here.
//! - **`Origin`**, which browsers send with every cross-origin request that
//!   is not a plain `GET`/`HEAD` and with every WebSocket upgrade, must be the
//!   server's own (same host and port as `Host`) or an allowed one.
//!
//! Clients that are not browsers send no `Origin` and are not affected: this
//! is not authentication.

use std::net::IpAddr;
use std::sync::Arc;

use axum::extract::{Request, State};
use axum::http::header::{HOST, ORIGIN};
use axum::http::uri::Authority;
use axum::http::{HeaderValue, StatusCode, Uri};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use tower_http::cors::{Any, CorsLayer};

use crate::error::ApiError;

/// Origins, besides the server's own, whose pages may call the API.
#[derive(Debug, Clone, Default)]
pub struct AllowedOrigins(Vec<AllowedOrigin>);

#[derive(Debug, Clone)]
struct AllowedOrigin {
    /// As browsers send it: `scheme://host[:port]`, lower case.
    value: HeaderValue,
    host: String,
}

impl AllowedOrigins {
    /// Parses a comma-separated list such as
    /// `https://spex.example.org, http://localhost:3000`.
    pub fn parse(list: &str) -> Result<Self, String> {
        list.split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(AllowedOrigin::parse)
            .collect::<Result<_, _>>()
            .map(Self)
    }

    fn contains(&self, origin: &HeaderValue) -> bool {
        self.0.iter().any(|o| o.value == origin)
    }

    fn allows_host(&self, host: &str) -> bool {
        let bare = host.trim_start_matches('[').trim_end_matches(']');
        let host = host.to_ascii_lowercase();
        bare.parse::<IpAddr>().is_ok()
            || host == "localhost"
            || host.ends_with(".localhost")
            || self.0.iter().any(|o| o.host == host)
    }

    /// CORS headers for the allowed origins; other origins get none.
    pub(crate) fn cors_layer(&self) -> CorsLayer {
        CorsLayer::new()
            .allow_origin(self.0.iter().map(|o| o.value.clone()).collect::<Vec<_>>())
            .allow_methods(Any)
            .allow_headers(Any)
            .expose_headers(Any)
    }
}

impl AllowedOrigin {
    fn parse(text: &str) -> Result<Self, String> {
        let bad = || format!("{text:?} is not an origin such as https://spex.example.org");
        let origin = text.trim_end_matches('/').to_ascii_lowercase();
        let authority = origin
            .strip_prefix("http://")
            .or_else(|| origin.strip_prefix("https://"))
            .ok_or_else(bad)?;
        // A path, user name or wildcard would never match a browser's `Origin`.
        if authority.contains(['/', '?', '#', '@', '*']) {
            return Err(bad());
        }
        let host = authority
            .parse::<Authority>()
            .map_err(|_| bad())?
            .host()
            .to_owned();
        Ok(Self {
            value: origin.parse().map_err(|_| bad())?,
            host,
        })
    }
}

/// Refuses requests made by other sites' pages; see the module docs.
pub(crate) async fn guard(
    State(allowed): State<Arc<AllowedOrigins>>,
    req: Request,
    next: Next,
) -> Response {
    match check(&allowed, &req) {
        Ok(()) => next.run(req).await,
        Err(message) => {
            tracing::warn!("refused {} {}: {message}", req.method(), req.uri().path());
            ApiError::new(StatusCode::FORBIDDEN, message).into_response()
        }
    }
}

fn check(allowed: &AllowedOrigins, req: &Request) -> Result<(), String> {
    // HTTP/2 carries the host in the URI. Browsers always send one.
    let host = match req.headers().get(HOST) {
        Some(h) => Some(
            h.to_str()
                .ok()
                .and_then(|h| h.parse::<Authority>().ok())
                .ok_or("invalid Host header")?,
        ),
        None => req.uri().authority().cloned(),
    };
    if let Some(host) = &host
        && !allowed.allows_host(host.host())
    {
        return Err(format!(
            "host {:?} is not allowed; add its origin to SPEX_ALLOWED_ORIGINS",
            host.host()
        ));
    }

    let Some(origin) = req.headers().get(ORIGIN) else {
        return Ok(());
    };
    let own = origin
        .to_str()
        .ok()
        .and_then(|o| o.parse::<Uri>().ok())
        .and_then(|o| o.authority().cloned())
        .is_some_and(|o| host.as_ref() == Some(&o));
    if own || allowed.contains(origin) {
        Ok(())
    } else {
        Err(format!(
            "origin {origin:?} is not allowed; add it to SPEX_ALLOWED_ORIGINS"
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_a_list_of_origins() {
        let o =
            AllowedOrigins::parse(" https://Spex.example.org/, http://localhost:3000,").unwrap();
        assert!(o.contains(&HeaderValue::from_static("https://spex.example.org")));
        assert!(o.contains(&HeaderValue::from_static("http://localhost:3000")));
        assert!(!o.contains(&HeaderValue::from_static("http://spex.example.org")));
        assert!(AllowedOrigins::parse("").unwrap().0.is_empty());
    }

    #[test]
    fn rejects_what_is_not_an_origin() {
        for bad in [
            "*",
            "null",
            "spex.example.org",
            "https://",
            "https://*.example.org",
            "https://example.org/app",
            "https://user@example.org",
            "file:///tmp",
        ] {
            assert!(AllowedOrigins::parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn hosts_are_local_names_addresses_or_listed() {
        let o = AllowedOrigins::parse("https://spex.example.org").unwrap();
        for ok in [
            "localhost",
            "LOCALHOST",
            "app.localhost",
            "127.0.0.1",
            "[::1]",
            "192.168.1.5",
            "spex.example.org",
        ] {
            assert!(o.allows_host(ok), "{ok}");
        }
        for bad in [
            "rebind.example",
            "localhost.rebind.example",
            "127.0.0.1.rebind.example",
            "notlocalhost",
            "example.org",
        ] {
            assert!(!o.allows_host(bad), "{bad}");
        }
    }
}
