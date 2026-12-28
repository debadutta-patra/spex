//! The desktop app's log file (`docs/specs/LOG_FILE.md`): what `tracing`
//! reports, how jobs end, panics, and the errors of the interface. It stays on
//! this computer.
//!
//! Nothing here may stop the app: a file that cannot be written is left out.

use std::fs::{File, OpenOptions};
use std::io::{self, IsTerminal, Write};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use tracing_subscriber::layer::SubscriberExt;
use tracing_subscriber::util::SubscriberInitExt;
use tracing_subscriber::{EnvFilter, fmt};

pub const FILE: &str = "spex.log";
/// The one before, replaced when `FILE` has grown too large.
pub const OLD_FILE: &str = "spex.old.log";
/// Changes what is written, for example `SPEX_LOG=spex_runner=debug`.
pub const LEVEL_ENV: &str = "SPEX_LOG";

/// A file larger than this at start becomes [`OLD_FILE`].
const KEEP_BYTES: u64 = 2_000_000;
/// The most that one run writes.
const RUN_BYTES: usize = 5_000_000;

/// The most messages of the interface in one run: an error that comes back on
/// every frame must not push the others out.
const FROM_INTERFACE: usize = 50;
/// The most of one such message, in bytes.
const INTERFACE_BYTES: usize = 8000;

const CRATES: [&str; 5] = [
    "spex_desktop_lib",
    "spex_service",
    "spex_runner",
    "spex_conv",
    "spex_core",
];

/// Sends `tracing` messages and panics to the log file in `dir` and to
/// stderr. Call it once.
pub fn start(dir: Option<&Path>) {
    let opened = dir
        .ok_or_else(|| io::Error::other("this account has no folder for it"))
        .and_then(|dir| LogFile::open(dir, KEEP_BYTES, RUN_BYTES));
    let (file, problem) = match opened {
        Ok(f) => (Some(Arc::new(f)), None),
        Err(e) => (None, Some(e)),
    };
    let (filter, refused) = filter(std::env::var(LEVEL_ENV).ok().as_deref());
    // A message that cannot be written must not become another one: with
    // stderr closed, that would be a panic.
    let to_file = file.map(|f| {
        fmt::layer()
            .with_ansi(false)
            .log_internal_errors(false)
            .with_writer(f)
    });
    let to_stderr = fmt::layer()
        .with_ansi(io::stderr().is_terminal())
        .log_internal_errors(false)
        .with_writer(io::stderr);
    let installed = tracing_subscriber::registry()
        .with(filter)
        .with(to_file)
        .with(to_stderr)
        .try_init();
    if installed.is_err() {
        return;
    }
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let thread = std::thread::current();
        tracing::error!("panic in {}: {info}", thread.name().unwrap_or("a thread"));
        previous(info);
    }));
    if let Some(e) = problem {
        tracing::warn!("no log file: {e}");
    }
    if let Some(e) = refused {
        tracing::warn!("{LEVEL_ENV} is not used: {e}");
    }
}

/// How much a message of the interface matters.
#[derive(Debug, Clone, Copy, serde::Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum InterfaceLevel {
    Info,
    Error,
}

/// Writes a message of the interface, whose own console nobody sees in an
/// installed app.
pub fn from_interface(level: InterfaceLevel, message: &str, detail: &str) {
    static WRITTEN: AtomicUsize = AtomicUsize::new(0);
    let before = WRITTEN.fetch_add(1, Ordering::Relaxed);
    if before >= FROM_INTERFACE {
        return;
    }
    let text = interface_text(message, detail);
    match level {
        InterfaceLevel::Info => tracing::info!("interface: {text}"),
        InterfaceLevel::Error => tracing::error!("interface: {text}"),
    }
    if before + 1 == FROM_INTERFACE {
        tracing::warn!("interface: no more of its messages are written in this run");
    }
}

/// The message, then `detail` (a stack), cut at [`INTERFACE_BYTES`]. Every
/// line but the first is indented, so that none can pass for a message of
/// its own.
fn interface_text(message: &str, detail: &str) -> String {
    let mut text = String::new();
    for line in message.trim().lines().chain(detail.trim_end().lines()) {
        if !text.is_empty() {
            text.push_str("\n    ");
        }
        text.push_str(line.trim_end());
        if text.len() > INTERFACE_BYTES {
            text.truncate(text.floor_char_boundary(INTERFACE_BYTES));
            text.push('…');
            break;
        }
    }
    text
}

/// `info` for spex, `warn` for the libraries, changed by `wanted`: a level
/// alone is for all of spex, `target=level` for that target. Also says why
/// `wanted` cannot be used.
fn filter(wanted: Option<&str>) -> (EnvFilter, Option<String>) {
    let with = |level: &str, more: &str| {
        let spex = CRATES.map(|c| format!("{c}={level}")).join(",");
        format!("warn,{spex}{more}")
    };
    let text = match wanted.map(str::trim).filter(|w| !w.is_empty()) {
        None => with("info", ""),
        Some(w) if w.contains('=') => with("info", &format!(",{w}")),
        Some(level) => with(level, ""),
    };
    match EnvFilter::try_new(text) {
        Ok(f) => (f, None),
        Err(e) => (EnvFilter::new(with("info", "")), Some(e.to_string())),
    }
}

/// Takes one message for each `write` and adds it to the file: with the
/// process id in front, since two copies of spex share the file, and with
/// the home folder as `~`, since its name is often a person's.
struct LogFile {
    state: Mutex<State>,
    homes: Vec<String>,
}

struct State {
    file: File,
    /// Bytes this run may still write.
    left: usize,
}

impl LogFile {
    fn open(dir: &Path, keep: u64, run: usize) -> io::Result<Self> {
        std::fs::create_dir_all(dir)?;
        let path = dir.join(FILE);
        if std::fs::metadata(&path).is_ok_and(|m| m.len() > keep) {
            // Windows refuses while another copy of spex writes to it: then
            // this one goes on in the same file.
            let _ = std::fs::rename(&path, dir.join(OLD_FILE));
        }
        let mut options = OpenOptions::new();
        options.create(true).append(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        Ok(Self {
            state: Mutex::new(State {
                file: options.open(&path)?,
                left: run,
            }),
            homes: homes(),
        })
    }
}

impl Write for &LogFile {
    fn write(&mut self, message: &[u8]) -> io::Result<usize> {
        let text = shorten_all(&String::from_utf8_lossy(message), &self.homes);
        let pid = std::process::id();
        let mut line = format!("[{pid}] {text}");
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if state.left == 0 {
            return Ok(message.len());
        }
        if line.len() > state.left {
            line = format!("[{pid}] this run has written its share: nothing more follows\n");
            state.left = 0;
        } else {
            state.left -= line.len();
        }
        // One call for each message, so that two copies do not mix lines.
        let _ = state.file.write_all(line.as_bytes());
        Ok(message.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// `text` with the home folder as `~`: for what a user may send to others.
pub fn without_home(text: &str) -> String {
    shorten_all(text, &homes())
}

fn homes() -> Vec<String> {
    std::env::home_dir()
        .map(|h| spellings(&h))
        .unwrap_or_default()
}

fn shorten_all(text: &str, homes: &[String]) -> String {
    homes
        .iter()
        .fold(text.to_owned(), |text, home| shorten(&text, home))
}

/// The ways the home folder appears in messages: as it is, with its links
/// followed, and on Windows with either separator, also escaped.
fn spellings(home: &Path) -> Vec<String> {
    let mut all: Vec<String> = Vec::new();
    for path in [Some(home.to_path_buf()), home.canonicalize().ok()]
        .into_iter()
        .flatten()
        // `/` as home (a service account) would turn every path into `~`.
        .filter(|p| p.file_name().is_some())
    {
        let text = path.to_string_lossy();
        let text = text
            .trim_end_matches(['/', '\\'])
            .trim_start_matches(r"\\?\");
        for spelling in [
            text.to_owned(),
            text.replace('\\', "/"),
            text.replace('\\', r"\\"),
        ] {
            if !all.contains(&spelling) {
                all.push(spelling);
            }
        }
    }
    all
}

/// Writes `home` as `~` where it is a whole folder name: not in `/home/ann2`,
/// `/home/ann.old` or `/mnt/home/ann`.
fn shorten(text: &str, home: &str) -> String {
    let in_name = |c: char| c.is_alphanumeric() || matches!(c, '_' | '-');
    let mut out = String::with_capacity(text.len());
    let mut done = 0;
    for (at, _) in text.match_indices(home) {
        let mut after = text[at + home.len()..].chars();
        let goes_on = match after.next() {
            Some('.') => after.next().is_some_and(in_name),
            next => next.is_some_and(in_name),
        };
        let before = text[..at].chars().next_back();
        if goes_on || before.is_some_and(|c| in_name(c) || c == '.') {
            continue;
        }
        out.push_str(&text[done..at]);
        out.push('~');
        done = at + home.len();
    }
    out.push_str(&text[done..]);
    out
}

/// The system and its version, for the first line and the About window.
pub fn system() -> String {
    let name = os_name().unwrap_or_else(|| std::env::consts::OS.to_owned());
    format!("{name}, {}", std::env::consts::ARCH)
}

#[cfg(target_os = "linux")]
fn os_name() -> Option<String> {
    let release = std::fs::read_to_string("/etc/os-release").ok()?;
    let name = release
        .lines()
        .find_map(|l| l.strip_prefix("PRETTY_NAME="))?
        .trim_matches('"')
        .to_owned();
    // The kernel's name also tells WSL from a computer that runs Linux.
    let kernel = std::fs::read_to_string("/proc/sys/kernel/osrelease").unwrap_or_default();
    Some(format!("{name}, Linux {}", kernel.trim()))
}

#[cfg(target_os = "macos")]
fn os_name() -> Option<String> {
    let plist = std::fs::read_to_string("/System/Library/CoreServices/SystemVersion.plist").ok()?;
    let (_, rest) = plist.split_once("<key>ProductVersion</key>")?;
    let (_, rest) = rest.split_once("<string>")?;
    let (version, _) = rest.split_once("</string>")?;
    Some(format!("macOS {version}"))
}

#[cfg(windows)]
fn os_name() -> Option<String> {
    let v = windows_version::OsVersion::current();
    Some(format!("Windows {}.{}.{}", v.major, v.minor, v.build))
}

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
fn os_name() -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("spex-log-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn read(dir: &Path, name: &str) -> String {
        std::fs::read_to_string(dir.join(name)).unwrap()
    }

    #[test]
    fn a_large_file_is_kept_once_as_the_old_one() {
        let dir = folder("keep");
        let say = |text: &str, keep| {
            let log = LogFile::open(&dir, keep, 1000).unwrap();
            (&log).write_all(text.as_bytes()).unwrap();
        };
        say("first\n", 1000);
        say("second\n", 1000);
        assert_eq!(read(&dir, FILE).lines().count(), 2);
        say("third\n", 10);
        assert!(read(&dir, OLD_FILE).ends_with("second\n"));
        assert!(read(&dir, FILE).ends_with("third\n"));
        say("fourth\n", 10);
        assert!(read(&dir, OLD_FILE).ends_with("third\n"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn one_run_writes_only_its_share() {
        let dir = folder("share");
        let log = LogFile::open(&dir, 1000, 100).unwrap();
        for _ in 0..50 {
            (&log).write_all(b"twenty characters ..\n").unwrap();
        }
        let text = read(&dir, FILE);
        assert!(text.len() < 200, "{text}");
        assert!(text.ends_with("nothing more follows\n"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn two_copies_share_the_file_line_by_line() {
        let dir = folder("two");
        std::thread::scope(|s| {
            for name in ["a", "b"] {
                let log = LogFile::open(&dir, 1_000_000, 1_000_000).unwrap();
                s.spawn(move || {
                    for _ in 0..500 {
                        (&log)
                            .write_all(format!("{}\n", name.repeat(60)).as_bytes())
                            .unwrap();
                    }
                });
            }
        });
        let text = read(&dir, FILE);
        let pid = format!("[{}] ", std::process::id());
        assert_eq!(text.lines().count(), 1000);
        for line in text.lines() {
            let said = line.strip_prefix(&pid).unwrap();
            assert!(said == "a".repeat(60) || said == "b".repeat(60), "{line}");
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_home_folder_is_not_named() {
        let short = |text: &str| shorten(text, "/home/ann");
        assert_eq!(
            short("read /home/ann/a.ft2, /home/ann."),
            "read ~/a.ft2, ~."
        );
        assert_eq!(short("file:///home/ann"), "file://~");
        for other in ["/home/ann2/a", "/home/ann.old/a", "/mnt/home/ann/a"] {
            assert_eq!(short(other), other);
        }
        assert!(spellings(Path::new("/")).is_empty());
        #[cfg(windows)]
        assert_eq!(
            spellings(Path::new(r"C:\no such\ann")),
            [r"C:\no such\ann", "C:/no such/ann", r"C:\\no such\\ann"]
        );
    }

    #[test]
    fn a_message_of_the_interface_is_one_entry_of_limited_length() {
        assert_eq!(
            interface_text(" a is not a function\nnext\n", "App@app.js:1\n[1] fake\n\n"),
            "a is not a function\n    next\n    App@app.js:1\n    [1] fake"
        );
        assert_eq!(interface_text("no stack", ""), "no stack");
        for long in ["é".repeat(INTERFACE_BYTES), "é\n".repeat(INTERFACE_BYTES)] {
            for text in [interface_text(&long, "x"), interface_text("x", &long)] {
                assert!(text.len() <= INTERFACE_BYTES + 3 && text.ends_with('…'));
            }
        }
    }

    #[test]
    fn the_level_can_be_changed() {
        let shows = |wanted| filter(wanted).0.to_string();
        assert!(shows(None).contains("spex_runner=info"));
        assert!(shows(Some("debug")).contains("spex_runner=debug"));
        let one = shows(Some("spex_runner=debug"));
        assert!(one.contains("spex_runner=debug") && one.contains("spex_service=info"));
        let (used, refused) = filter(Some("spex_runner=loud"));
        assert!(refused.is_some());
        assert!(used.to_string().contains("spex_runner=info"));
    }

    /// Runs itself again: the hook and the subscriber are for a whole process.
    #[test]
    fn messages_and_panics_reach_the_file() {
        const DIR: &str = "SPEX_LOG_TEST_DIR";
        if let Some(dir) = std::env::var_os(DIR) {
            start(Some(Path::new(&dir)));
            tracing::info!("a message");
            tracing::debug!("a detail");
            for i in 0..FROM_INTERFACE + 10 {
                from_interface(InterfaceLevel::Error, &format!("broken {i}."), "at App");
            }
            let ended = std::thread::Builder::new()
                .name("worker".into())
                .spawn(|| panic!("out of luck"))
                .unwrap()
                .join();
            assert!(ended.is_err());
            return;
        }
        let run = |dir: &Path| {
            std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "logfile::tests::messages_and_panics_reach_the_file",
                ])
                .arg("--nocapture")
                .env(DIR, dir)
                .env_remove(LEVEL_ENV)
                .output()
                .unwrap()
        };
        let dir = folder("panic");
        let out = run(&dir);
        assert!(out.status.success(), "{out:?}");
        let text = read(&dir, FILE);
        assert!(
            text.contains("INFO spex_desktop_lib::logfile::tests: a message"),
            "{text}"
        );
        assert!(!text.contains("a detail"));
        assert!(
            text.contains("ERROR spex_desktop_lib::logfile: interface: broken 0.\n    at App\n"),
            "{text}"
        );
        assert_eq!(text.matches("interface: broken ").count(), FROM_INTERFACE);
        assert_eq!(text.matches("no more of its messages").count(), 1);
        assert!(
            text.contains("panic in worker") && text.contains("out of luck"),
            "{text}"
        );
        assert!(text.contains("logfile.rs:"), "{text}");

        // A file stands where the folder should be: spex runs without a log.
        let out = run(&dir.join(FILE));
        assert!(out.status.success(), "{out:?}");
        assert!(String::from_utf8_lossy(&out.stderr).contains("no log file"));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
