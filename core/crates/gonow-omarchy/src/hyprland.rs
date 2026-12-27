//! Hyprland `.socket2.sock` live socket discovery, rounding query, and event listener.

use std::path::{Path, PathBuf};
use std::time::Duration;

#[cfg(unix)]
use std::{
    fs,
    io::{BufRead, BufReader, ErrorKind, Read, Write},
    os::unix::net::UnixStream,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Condvar, Mutex,
    },
    thread::{self, JoinHandle},
    time::SystemTime,
};

#[cfg(unix)]
use crate::palette::clamp_radius;

const DEFAULT_INITIAL_BACKOFF: Duration = Duration::from_millis(100);
const DEFAULT_MAX_BACKOFF: Duration = Duration::from_secs(30);
#[cfg(unix)]
const SOCKET_IO_TIMEOUT: Duration = Duration::from_millis(500);
#[cfg(unix)]
const EVENT_READ_POLL_TIMEOUT: Duration = Duration::from_millis(200);
#[cfg(unix)]
const MAX_OPTION_RESPONSE_BYTES: u64 = 4096;

/// Bounded exponential backoff calculator for Hyprland event socket reconnects.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReconnectBackoff {
    initial: Duration,
    max: Duration,
    current: Duration,
}

impl ReconnectBackoff {
    #[must_use]
    pub const fn new(initial: Duration, max: Duration) -> Self {
        Self { initial, max, current: initial }
    }

    #[must_use]
    pub fn next_delay(&mut self) -> Duration {
        let delay = self.current;
        self.current = self.current.saturating_mul(2).min(self.max);
        delay
    }

    pub fn reset(&mut self) { self.current = self.initial; }
}

impl Default for ReconnectBackoff {
    fn default() -> Self { Self::new(DEFAULT_INITIAL_BACKOFF, DEFAULT_MAX_BACKOFF) }
}

/// Parses a single Hyprland `.socket2.sock` line formatted as `EVENT>>DATA`.
#[must_use]
pub fn parse_hyprland_event_line(line: &str) -> Option<(&str, &str)> {
    line.trim_end_matches(['\r', '\n']).split_once(">>")
}

/// Discovers the live Hyprland `.socket2.sock` by checking `instance_signature` first
/// and then probing `$XDG_RUNTIME_DIR/hypr/*/.socket2.sock` in `mtime`-descending order
/// without ever deleting stale sockets.
#[must_use]
pub fn discover_live_hyprland_socket(
    xdg_runtime_dir: &Path,
    instance_signature: Option<&str>,
) -> Option<PathBuf> {
    #[cfg(unix)]
    { discover_live_hyprland_socket_unix(xdg_runtime_dir, instance_signature) }
    #[cfg(not(unix))]
    { let _ = (xdg_runtime_dir, instance_signature); None }
}

/// Queries `decoration:rounding` from the sibling `.socket.sock` next to `socket2_path`.
#[must_use]
pub fn query_hyprland_rounding(socket2_path: &Path) -> Option<f64> {
    #[cfg(unix)]
    { query_hyprland_rounding_unix(socket2_path) }
    #[cfg(not(unix))]
    { let _ = socket2_path; None }
}

/// Background listener for Hyprland `configreloaded` events with RAII shutdown on drop.
#[derive(Debug)]
pub struct HyprlandListenerGuard {
    #[cfg(unix)]
    stop: Arc<AtomicBool>,
    #[cfg(unix)]
    wake: Arc<(Mutex<bool>, Condvar)>,
    #[cfg(unix)]
    handle: Option<JoinHandle<()>>,
}

impl HyprlandListenerGuard {
    #[cfg(unix)]
    pub fn spawn<F>(
        xdg_runtime_dir: PathBuf,
        instance_signature: Option<String>,
        backoff: ReconnectBackoff,
        on_rounding: F,
    ) -> Self
    where
        F: Fn(f64) + Send + 'static,
    {
        let stop = Arc::new(AtomicBool::new(false));
        let wake = Arc::new((Mutex::new(false), Condvar::new()));
        let stop_flag = Arc::clone(&stop);
        let wake_pair = Arc::clone(&wake);

        let handle = thread::Builder::new()
            .name("gonow-omarchy-hypr".to_owned())
            .spawn(move || {
                run_hyprland_loop(
                    &xdg_runtime_dir,
                    instance_signature.as_deref(),
                    backoff,
                    &stop_flag,
                    &wake_pair,
                    &on_rounding,
                );
            })
            .ok();

        Self { stop, wake, handle }
    }

    #[cfg(not(unix))]
    pub fn spawn<F>(
        _xdg_runtime_dir: PathBuf,
        _instance_signature: Option<String>,
        _backoff: ReconnectBackoff,
        _on_rounding: F,
    ) -> Self
    where
        F: Fn(f64) + Send + 'static,
    {
        Self {}
    }
}

impl Drop for HyprlandListenerGuard {
    fn drop(&mut self) {
        #[cfg(unix)]
        {
            self.stop.store(true, Ordering::Release);
            if let Ok(mut stopped) = self.wake.0.lock() {
                *stopped = true;
                self.wake.1.notify_all();
            }
            if let Some(handle) = self.handle.take() {
                if handle.join().is_err() {
                    tracing::debug!("hyprland listener thread terminated with panic");
                }
            }
        }
    }
}

#[cfg(unix)]
fn discover_live_hyprland_socket_unix(
    xdg_runtime_dir: &Path,
    instance_signature: Option<&str>,
) -> Option<PathBuf> {
    connect_live_hyprland_socket_unix(xdg_runtime_dir, instance_signature).map(|(path, _)| path)
}

#[cfg(unix)]
fn connect_live_hyprland_socket_unix(
    xdg_runtime_dir: &Path,
    instance_signature: Option<&str>,
) -> Option<(PathBuf, UnixStream)> {
    let hypr_dir = xdg_runtime_dir.join("hypr");
    if let Some(sig) = sanitize_signature(instance_signature) {
        let preferred = hypr_dir.join(sig).join(".socket2.sock");
        if let Ok(stream) = UnixStream::connect(&preferred) {
            return Some((preferred, stream));
        }
    }

    let entries = match fs::read_dir(&hypr_dir) {
        Ok(rd) => rd,
        Err(err) => {
            tracing::debug!(path = %hypr_dir.display(), %err, "hypr runtime dir unavailable");
            return None;
        }
    };

    let mut candidates: Vec<(SystemTime, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let sock = entry.path().join(".socket2.sock");
        if let Ok(meta) = fs::symlink_metadata(&sock) {
            let mtime = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
            candidates.push((mtime, sock));
        }
    }

    candidates.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));

    candidates.into_iter().find_map(|(_, sock_path)| {
        UnixStream::connect(&sock_path)
            .ok()
            .map(|stream| (sock_path, stream))
    })
}

#[cfg(unix)]
fn sanitize_signature(signature: Option<&str>) -> Option<&str> {
    let sig = signature?.trim();
    if sig.is_empty() || sig == "." || sig == ".." || sig.contains('/') || sig.contains('\\') {
        return None;
    }
    Some(sig)
}

#[cfg(unix)]
fn query_hyprland_rounding_unix(socket2_path: &Path) -> Option<f64> {
    let socket1_path = socket2_path.parent()?.join(".socket.sock");
    let mut stream = UnixStream::connect(&socket1_path).ok()?;
    if let Err(err) = stream.set_read_timeout(Some(SOCKET_IO_TIMEOUT)) {
        tracing::debug!(%err, "socket1 read timeout ignored");
    }
    if let Err(err) = stream.set_write_timeout(Some(SOCKET_IO_TIMEOUT)) {
        tracing::debug!(%err, "socket1 write timeout ignored");
    }
    stream.write_all(b"j/getoption decoration:rounding").ok()?;
    stream.flush().ok()?;
    let mut response = String::new();
    stream.take(MAX_OPTION_RESPONSE_BYTES).read_to_string(&mut response).ok()?;
    parse_rounding_json(&response)
}

#[cfg(unix)]
pub(crate) fn parse_rounding_json(raw: &str) -> Option<f64> {
    let value: serde_json::Value = serde_json::from_str(raw).ok()?;
    let number = value
        .get("int")
        .and_then(serde_json::Value::as_f64)
        .or_else(|| value.get("float").and_then(serde_json::Value::as_f64))?;
    Some(clamp_radius(number))
}

#[cfg(unix)]
fn run_hyprland_loop<F>(
    xdg_runtime_dir: &Path,
    instance_signature: Option<&str>,
    mut backoff: ReconnectBackoff,
    stop: &AtomicBool,
    wake: &(Mutex<bool>, Condvar),
    on_rounding: &F,
) where
    F: Fn(f64),
{
    while !stop.load(Ordering::Acquire) {
        let Some((sock2, stream)) =
            connect_live_hyprland_socket_unix(xdg_runtime_dir, instance_signature)
        else {
            wait_interruptible(wake, backoff.next_delay());
            continue;
        };

        backoff.reset();
        if let Some(radius) = query_hyprland_rounding_unix(&sock2) {
            on_rounding(radius);
        }

        if let Err(err) = stream.set_read_timeout(Some(EVENT_READ_POLL_TIMEOUT)) {
            tracing::debug!(%err, "failed to set socket2 read timeout");
        }
        let mut reader = BufReader::new(stream);
        let mut line = String::new();
        while !stop.load(Ordering::Acquire) {
            line.clear();
            match reader.read_line(&mut line) {
                Ok(0) => break,
                Ok(_) => {
                    if let Some(("configreloaded", _)) = parse_hyprland_event_line(&line) {
                        if let Some(radius) = query_hyprland_rounding_unix(&sock2) {
                            on_rounding(radius);
                        }
                    }
                }
                Err(err) if matches!(err.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {}
                Err(err) => {
                    tracing::debug!(%err, "hyprland socket2 disconnected");
                    break;
                }
            }
        }
        if !stop.load(Ordering::Acquire) {
            wait_interruptible(wake, backoff.next_delay());
        }
    }
}

#[cfg(unix)]
fn wait_interruptible(wake: &(Mutex<bool>, Condvar), delay: Duration) {
    if let Ok(guard) = wake.0.lock() {
        if !*guard && wake.1.wait_timeout(guard, delay).is_err() {
            tracing::debug!("hyprland backoff condvar poisoned");
        }
    }
}
