//! Who may use the server, and for what.
//!
//! - **`SPEX_TOKEN`**: when set, every request but `GET /health` needs it as
//!   `Authorization: Bearer <token>`, WebSocket upgrades included. The
//!   backend of the application that embeds spex adds it; a browser never
//!   sees it. It says "this is that backend", not which user is asking: one
//!   server is one user.
//! - **`SPEX_ACCESS`**: how far that user may go ([`Access`]).
//!
//! [`ROUTES`] gives the level of every route. A route missing there needs
//! `full`, and a test compares the list with the OpenAPI document.
//!
//! This comes on top of [`origin`](crate::origin), which keeps other sites'
//! pages out, and of the [`PathSandbox`](crate::sandbox::PathSandbox).

use std::fmt;
use std::sync::Arc;

use axum::extract::{MatchedPath, Request, State};
use axum::http::header::{AUTHORIZATION, WWW_AUTHENTICATE};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use spex_service::Access;

use crate::error::ApiError;

const HEALTH: &str = "/api/v1/health";

/// The level each route needs. `Edit` is whatever writes a file. The routes
/// that only prepare a job need `Full` like the job itself: some write its
/// input files.
#[rustfmt::skip]
pub const ROUTES: &[(&str, &str, Access)] = &[
    ("GET",    HEALTH,                                  Access::View),
    ("GET",    "/api/v1/openapi.json",                  Access::View),
    ("POST",   "/api/v1/spectra/open",                  Access::View),
    ("GET",    "/api/v1/spectra/{id}",                  Access::View),
    ("DELETE", "/api/v1/spectra/{id}",                  Access::View),
    ("GET",    "/api/v1/spectra/{id}/header",           Access::View),
    ("GET",    "/api/v1/spectra/{id}/versions",         Access::View),
    ("GET",    "/api/v1/spectra/{id}/plane",            Access::View),
    ("GET",    "/api/v1/spectra/{id}/slice1d",          Access::View),
    ("POST",   "/api/v1/spectra/{id}/strips",           Access::View),
    ("POST",   "/api/v1/spectra/{id}/strips/from-table", Access::View),
    ("POST",   "/api/v1/spectra/{id}/projection",       Access::View),
    ("POST",   "/api/v1/spectra/{id}/peaks/pick",       Access::View),
    ("POST",   "/api/v1/spectra/{id}/peaks/center",     Access::View),
    ("POST",   "/api/v1/spectra/{id}/calibrate",        Access::Edit),
    ("GET",    "/api/v1/files/tab",                     Access::View),
    ("PUT",    "/api/v1/files/tab",                     Access::Edit),
    ("GET",    "/api/v1/files/com",                     Access::View),
    ("PUT",    "/api/v1/files/com",                     Access::Edit),
    ("POST",   "/api/v1/files/com/patch-ps",            Access::Edit),
    ("GET",    "/api/v1/files/list",                    Access::View),
    ("POST",   "/api/v1/conversion/inspect",            Access::View),
    ("POST",   "/api/v1/conversion/file-size",          Access::View),
    ("POST",   "/api/v1/conversion/emit",               Access::View),
    ("POST",   "/api/v1/conversion/expand-nus",         Access::Edit),
    ("POST",   "/api/v1/conversion/nus-mask",           Access::Edit),
    ("POST",   "/api/v1/processing/defaults",           Access::View),
    ("POST",   "/api/v1/processing/emit",               Access::View),
    ("POST",   "/api/v1/processing/parse",              Access::View),
    ("POST",   "/api/v1/processing/nus/script",         Access::View),
    ("POST",   "/api/v1/processing/nus/resample",       Access::Edit),
    ("POST",   "/api/v1/processing/parm/read",          Access::View),
    ("POST",   "/api/v1/processing/parm/write",         Access::Edit),
    ("POST",   "/api/v1/processing/projections",        Access::Edit),
    ("POST",   "/api/v1/processing/extract",            Access::Edit),
    ("POST",   "/api/v1/processing/proc1d",             Access::Full),
    ("GET",    "/api/v1/processing/templates",          Access::View),
    ("POST",   "/api/v1/processing/macro-header",       Access::View),
    ("POST",   "/api/v1/processing/quant",              Access::Full),
    ("GET",    "/api/v1/jobs",                          Access::View),
    ("POST",   "/api/v1/jobs",                          Access::Full),
    ("DELETE", "/api/v1/jobs/{id}",                     Access::Full),
    ("GET",    "/api/v1/ws",                            Access::View),
];

/// The secret of `SPEX_TOKEN`. It never shows in logs.
#[derive(Clone)]
pub struct Token(String);

impl Token {
    /// Shorter ones could be guessed.
    pub const MIN_LEN: usize = 16;

    /// Fails on what cannot be a token, so that a mistake stops the server
    /// instead of leaving it open.
    pub fn parse(text: &str) -> Result<Self, String> {
        if text.len() < Self::MIN_LEN {
            return Err(format!("it needs at least {} characters", Self::MIN_LEN));
        }
        if !text.bytes().all(|b| b.is_ascii_graphic()) {
            return Err("it may hold only visible ASCII characters without spaces".into());
        }
        Ok(Self(text.to_owned()))
    }

    /// Takes as long for a nearly right token as for a wrong one.
    fn matches(&self, given: &[u8]) -> bool {
        let own = self.0.as_bytes();
        let differ = own
            .iter()
            .zip(given)
            .fold(0u8, |d, (a, b)| std::hint::black_box(d | (a ^ b)));
        own.len() == given.len() && differ == 0
    }

    /// Whether `headers` carry this token, once.
    fn is_in(&self, headers: &HeaderMap) -> bool {
        let mut values = headers.get_all(AUTHORIZATION).iter();
        let (Some(value), None) = (values.next(), values.next()) else {
            return false;
        };
        let value = value.as_bytes();
        match value.split_at_checked(b"Bearer ".len()) {
            Some((scheme, token)) => {
                scheme.eq_ignore_ascii_case(b"Bearer ") && self.matches(token.trim_ascii())
            }
            None => false,
        }
    }
}

impl fmt::Debug for Token {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Token(…)")
    }
}

/// The settings [`guard`] enforces.
#[derive(Debug)]
pub(crate) struct Policy {
    pub token: Option<Token>,
    pub access: Access,
}

fn needed(method: &Method, route: &str) -> Access {
    // axum answers HEAD with the GET route.
    let method = if method == Method::HEAD {
        "GET"
    } else {
        method.as_str()
    };
    ROUTES
        .iter()
        .find(|(m, r, _)| *m == method && *r == route)
        .map_or(Access::Full, |(.., access)| *access)
}

/// Refuses requests without the token, and those above the server's level.
pub(crate) async fn guard(State(policy): State<Arc<Policy>>, req: Request, next: Next) -> Response {
    let route = req.extensions().get::<MatchedPath>();
    let health = route.is_some_and(|r| r.as_str() == HEALTH);
    if let Some(token) = &policy.token
        && !health
        && !token.is_in(req.headers())
    {
        tracing::warn!("refused {} {}: no token", req.method(), req.uri().path());
        let mut res = ApiError::new(
            StatusCode::UNAUTHORIZED,
            "this server needs its SPEX_TOKEN as a bearer token",
        )
        .into_response();
        res.headers_mut()
            .insert(WWW_AUTHENTICATE, HeaderValue::from_static("Bearer"));
        return res;
    }
    // Without a route the answer is 404, whatever the level.
    if let Some(route) = route
        && policy.access < needed(req.method(), route.as_str())
    {
        tracing::warn!(
            "refused {} {}: access is {:?}",
            req.method(),
            req.uri().path(),
            policy.access
        );
        let message = match policy.access {
            Access::View => "this server is for viewing only",
            _ => "this server runs no jobs",
        };
        return ApiError::new(StatusCode::FORBIDDEN, message).into_response();
    }
    next.run(req).await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A new route must be put into the list by someone who thought about it.
    #[test]
    fn every_route_has_a_level() {
        let doc: serde_json::Value = serde_json::from_str(&crate::openapi_json()).unwrap();
        let mut served: Vec<(String, String)> = doc["paths"]
            .as_object()
            .unwrap()
            .iter()
            .flat_map(|(path, methods)| {
                methods
                    .as_object()
                    .unwrap()
                    .keys()
                    .map(move |m| (m.to_uppercase(), path.clone()))
            })
            .collect();
        served.push(("GET".into(), crate::OPENAPI_ROUTE.into()));
        served.sort();
        let mut listed: Vec<(String, String)> = ROUTES
            .iter()
            .map(|(m, r, _)| ((*m).to_owned(), (*r).to_owned()))
            .collect();
        listed.sort();
        assert_eq!(listed, served);
    }

    #[test]
    fn an_unlisted_route_needs_full_access() {
        assert_eq!(needed(&Method::PATCH, "/api/v1/files/tab"), Access::Full);
        assert_eq!(needed(&Method::POST, "/api/v1/new"), Access::Full);
        assert_eq!(needed(&Method::HEAD, "/api/v1/files/tab"), Access::View);
    }

    #[test]
    fn tokens_are_long_and_plain() {
        for bad in [
            "",
            "short",
            "with a space inside",
            "sixteen-chars-é",
            "line\nbreak-line\nbreak",
        ] {
            assert!(Token::parse(bad).is_err(), "{bad:?}");
        }
        let t = Token::parse("0123456789abcdef").unwrap();
        assert_eq!(format!("{t:?}"), "Token(…)");
    }

    #[test]
    fn only_the_whole_token_matches() {
        let t = Token::parse("0123456789abcdef").unwrap();
        let has = |values: &[&str]| {
            let mut h = HeaderMap::new();
            for v in values {
                h.append(AUTHORIZATION, v.parse().unwrap());
            }
            t.is_in(&h)
        };
        assert!(has(&["Bearer 0123456789abcdef"]));
        assert!(has(&["bearer  0123456789abcdef"]));
        for bad in [
            &[][..],
            &["Bearer"],
            &["Bearer "],
            &["0123456789abcdef"],
            &["Basic 0123456789abcdef"],
            &["Bearer 0123456789abcde"],
            &["Bearer 0123456789abcdef0"],
            &["Bearer 0123456789abcdeF"],
            &["Bearer 0123456789abcdef", "Bearer other"],
        ] {
            assert!(!has(bad), "{bad:?}");
        }
    }
}
