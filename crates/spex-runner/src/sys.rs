//! What running programs needs from the operating system.
//!
//! Jobs run on Unix only. NMRPipe has no Windows build, so on Windows
//! [`JOBS_UNSUPPORTED`] says why, [`Toolchain::discover`](crate::Toolchain)
//! fails with it, and the executor starts nothing. Scripts can still be read,
//! written and generated there.

#[cfg(not(unix))]
pub(crate) use other::*;
#[cfg(not(unix))]
pub use other::{local_time, shutdown_signal};
#[cfg(unix)]
pub(crate) use unix::*;
#[cfg(unix)]
pub use unix::{local_time, shutdown_signal};

/// Why this operating system runs no jobs at all; `None` where it does.
pub const JOBS_UNSUPPORTED: Option<&str> = if cfg!(unix) {
    None
} else {
    Some("processing needs NMRPipe, which does not run on Windows")
};

#[cfg(unix)]
mod unix {
    use std::fs::{Metadata, Permissions};
    use std::io;
    use std::os::unix::fs::PermissionsExt;
    use std::path::Path;

    use tokio::process::Command;

    /// Makes the child the leader of a process group of its own.
    pub(crate) fn own_group(cmd: &mut Command) {
        cmd.process_group(0);
    }

    fn signal_group(pgid: u32, sig: libc::c_int) {
        // SAFETY: kill(2) with a negative pid signals the process group we
        // created for this child; it has no memory-safety preconditions.
        unsafe {
            libc::kill(-(pgid as libc::pid_t), sig);
        }
    }

    /// Asks every process of the group to end.
    pub(crate) fn terminate_group(pgid: u32) {
        signal_group(pgid, libc::SIGTERM);
    }

    /// Ends every process of the group.
    pub(crate) fn kill_group(pgid: u32) {
        signal_group(pgid, libc::SIGKILL);
    }

    pub(crate) fn symlink(target: &Path, link: &Path) -> io::Result<()> {
        std::os::unix::fs::symlink(target, link)
    }

    pub(crate) fn make_executable(path: &Path) -> io::Result<()> {
        std::fs::set_permissions(path, Permissions::from_mode(0o755))
    }

    pub(crate) fn is_executable(meta: &Metadata) -> bool {
        meta.is_file() && meta.permissions().mode() & 0o111 != 0
    }

    /// Resolves when this process is asked to end: `SIGTERM`, `SIGINT`
    /// (Ctrl-C) or `SIGHUP` (its terminal closed). Children are in process
    /// groups of their own, which none of these reach, so a host cancels its
    /// jobs before it exits. A signal the process was started to ignore
    /// (`nohup`) stays ignored.
    pub async fn shutdown_signal() {
        use tokio::signal::unix::{SignalKind, signal};
        let mut wanted = Vec::new();
        for sig in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP] {
            if !is_ignored(sig)
                && let Ok(s) = signal(SignalKind::from_raw(sig))
            {
                wanted.push(s);
            }
        }
        std::future::poll_fn(|cx| {
            if wanted.iter_mut().any(|s| s.poll_recv(cx).is_ready()) {
                std::task::Poll::Ready(())
            } else {
                std::task::Poll::Pending
            }
        })
        .await;
    }

    /// `ms` after 1970 as the clock here shows it, with its offset from UTC:
    /// `2026-12-26 09:56:58 +0530`.
    pub fn local_time(ms: u64) -> Option<String> {
        let secs = libc::time_t::try_from(ms / 1000).ok()?;
        // SAFETY: localtime_r(3) reads `secs` and writes `t`, which is a
        // valid, zeroed `tm`; its result is null when it could not.
        let t = unsafe {
            let mut t: libc::tm = std::mem::zeroed();
            if libc::localtime_r(&secs, &mut t).is_null() {
                return None;
            }
            t
        };
        let minutes = t.tm_gmtoff / 60;
        Some(format!(
            "{}-{:02}-{:02} {:02}:{:02}:{:02} {}{:02}{:02}",
            i64::from(t.tm_year) + 1900,
            t.tm_mon + 1,
            t.tm_mday,
            t.tm_hour,
            t.tm_min,
            t.tm_sec,
            if minutes < 0 { '-' } else { '+' },
            minutes.abs() / 60,
            minutes.abs() % 60,
        ))
    }

    fn is_ignored(sig: libc::c_int) -> bool {
        // SAFETY: with a null new action, sigaction(2) only writes the current
        // one into `current`, which is a valid, zeroed `sigaction`.
        unsafe {
            let mut current: libc::sigaction = std::mem::zeroed();
            libc::sigaction(sig, std::ptr::null(), &mut current) == 0
                && current.sa_sigaction == libc::SIG_IGN
        }
    }
}

#[cfg(not(unix))]
mod other {
    use std::fs::Metadata;
    use std::io;
    use std::path::Path;

    use tokio::process::Command;

    // No job starts here ([`JOBS_UNSUPPORTED`](super::JOBS_UNSUPPORTED)), so
    // there is no process group to make or to end.
    pub(crate) fn own_group(_cmd: &mut Command) {}
    pub(crate) fn terminate_group(_pgid: u32) {}
    pub(crate) fn kill_group(_pgid: u32) {}

    pub(crate) fn symlink(_target: &Path, _link: &Path) -> io::Result<()> {
        Err(io::ErrorKind::Unsupported.into())
    }

    pub(crate) fn make_executable(_path: &Path) -> io::Result<()> {
        Err(io::ErrorKind::Unsupported.into())
    }

    pub(crate) fn is_executable(meta: &Metadata) -> bool {
        meta.is_file()
    }

    /// Only jobs are dated, and none runs here.
    pub fn local_time(_ms: u64) -> Option<String> {
        None
    }

    /// Resolves when this process is asked to end: Ctrl-C, its console
    /// closed, the user logging off, or the system shutting down.
    pub async fn shutdown_signal() {
        use tokio::signal::windows::{ctrl_c, ctrl_close, ctrl_logoff, ctrl_shutdown};
        let (mut c, mut close) = (ctrl_c().ok(), ctrl_close().ok());
        let (mut logoff, mut shutdown) = (ctrl_logoff().ok(), ctrl_shutdown().ok());
        std::future::poll_fn(|cx| {
            let asked = c.as_mut().is_some_and(|s| s.poll_recv(cx).is_ready())
                || close.as_mut().is_some_and(|s| s.poll_recv(cx).is_ready())
                || logoff.as_mut().is_some_and(|s| s.poll_recv(cx).is_ready())
                || shutdown
                    .as_mut()
                    .is_some_and(|s| s.poll_recv(cx).is_ready());
            if asked {
                std::task::Poll::Ready(())
            } else {
                std::task::Poll::Pending
            }
        })
        .await;
    }
}

#[cfg(all(test, unix))]
mod tests {
    /// In whatever zone the test runs: the time less its offset is UTC.
    #[test]
    fn a_time_is_shown_with_its_offset() {
        let shown = super::local_time(1_798_000_000_000).unwrap();
        let out = std::process::Command::new("date")
            .args(if cfg!(target_os = "macos") {
                ["-r", "1798000000"]
            } else {
                ["-d", "@1798000000"]
            })
            .arg("+%Y-%m-%d %H:%M:%S %z")
            .output()
            .unwrap();
        assert_eq!(shown, String::from_utf8_lossy(&out.stdout).trim_end());
    }
}
