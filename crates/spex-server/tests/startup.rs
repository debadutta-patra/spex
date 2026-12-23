//! The `spex-server` program as a host starts it.

use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdout, Command, Stdio};

const TOKEN: &str = "0123456789abcdef-test";

struct Dir(PathBuf);

impl Dir {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("spex-startup-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn command(root: &Path, env: &[(&str, &str)]) -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_spex-server"));
    for name in ["SPEX_NMRBASE", "SPEX_TOKEN", "SPEX_ACCESS", "RUST_LOG"] {
        cmd.env_remove(name);
    }
    cmd.env("SPEX_DATA_ROOT", root)
        .env("SPEX_ADDR", "127.0.0.1:0")
        .env("NO_COLOR", "1")
        .envs(env.iter().copied())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    cmd
}

struct Server {
    child: Child,
    out: BufReader<ChildStdout>,
    /// What it wrote up to the line with its address.
    start: String,
}

impl Server {
    fn start(root: &Path, env: &[(&str, &str)]) -> Self {
        let mut child = command(root, env).spawn().unwrap();
        let mut out = BufReader::new(child.stdout.take().unwrap());
        let mut start = String::new();
        while !start.contains("listening on") {
            assert!(out.read_line(&mut start).unwrap() > 0, "it ended: {start}");
        }
        Self { child, out, start }
    }

    /// Stops it and gives everything it wrote.
    fn stop(mut self) -> String {
        self.child.kill().unwrap();
        self.child.wait().unwrap();
        self.out.read_to_string(&mut self.start).unwrap();
        self.start
    }
}

fn status(addr: &str, headers: &str) -> String {
    use std::io::Write;
    let mut s = std::net::TcpStream::connect(addr).unwrap();
    write!(
        s,
        "GET /api/v1/jobs HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n{headers}\r\n"
    )
    .unwrap();
    let mut line = String::new();
    BufReader::new(s).read_line(&mut line).unwrap();
    line.split(' ').nth(1).unwrap().to_owned()
}

/// A host lets the system choose the port and reads it from the log.
#[test]
fn the_start_message_has_the_port_and_not_the_token() {
    let dir = Dir::new("port");
    let server = Server::start(&dir.0, &[("SPEX_TOKEN", TOKEN)]);
    let addr = server
        .start
        .split_once("listening on http://")
        .and_then(|(_, rest)| rest.split_once(','))
        .map(|(addr, _)| addr.to_owned())
        .unwrap_or_else(|| panic!("no address in {:?}", server.start));
    assert!(!addr.ends_with(":0"), "{addr}");
    assert_eq!(status(&addr, ""), "401");
    let auth = format!("Authorization: Bearer {TOKEN}\r\n");
    assert_eq!(status(&addr, &auth), "200");
    let log = server.stop();
    assert!(log.contains("refused GET /api/v1/jobs"), "{log}");
    assert!(!log.contains(TOKEN), "{log}");
}

/// A user who may write files could put a `spex.toml` there.
#[test]
fn only_full_access_reads_the_nmrpipe_configuration() {
    let dir = Dir::new("toml");
    std::fs::write(dir.0.join("spex.toml"), "[nmrpipe\n").unwrap();
    for access in ["view", "edit"] {
        Server::start(&dir.0, &[("SPEX_ACCESS", access)]).stop();
    }
    refuses(&dir.0, &[("SPEX_ACCESS", "full")], "NMRPipe");
}

fn refuses(root: &Path, env: &[(&str, &str)], why: &str) {
    let out = command(root, env).output().unwrap();
    let err = String::from_utf8_lossy(&out.stderr);
    assert!(!out.status.success(), "{env:?} was accepted");
    assert!(err.contains(why), "{env:?}: {err}");
}

/// A mistake must not leave the server open.
#[test]
fn settings_that_are_not_understood_stop_it() {
    let dir = Dir::new("bad");
    for (name, value) in [
        ("SPEX_TOKEN", ""),
        ("SPEX_TOKEN", "short"),
        ("SPEX_ACCESS", ""),
        ("SPEX_ACCESS", "read"),
    ] {
        refuses(&dir.0, &[(name, value)], name);
    }
}
