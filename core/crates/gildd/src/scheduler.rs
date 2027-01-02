//! Tier-2 `gildd` maintenance scheduler with single-flight locking, `changeOnly` hashing, and HotL pause detection.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::{ffi::OsStr, fs, future::Future, io::ErrorKind, pin::Pin, time::Duration};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::process::Command;
use tokio::sync::{watch, Mutex as AsyncMutex};

use crate::events::{now_epoch_ms, EventHub};

pub const DEFAULT_SCHEDULER_INTERVAL_SEC: u64 = 60;
pub const MIN_SCHEDULER_INTERVAL_SEC: u64 = 10;
const STATE_FILE: &str = ".scheduler-state.json";
const STATE_TMP_FILE: &str = ".scheduler-state.json.tmp";
const SUMMARY_MAX_CHARS: usize = 240;
const VOLATILE_KEYS: &[&str] = &["ts", "timestamp", "checkedAt", "generatedAt", "elapsed_ms", "duration_ms", "ranAtMs", "updatedAt"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TaskStatus { Ok, SkippedMissingBin, Timeout, Error }

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledTask {
    pub id: String, pub args: Vec<String>, pub min_interval_sec: u64,
    pub timeout_sec: u64, pub cwd: Option<PathBuf>,
}

#[derive(Debug, Clone)]
pub struct TaskOutput {
    pub status: TaskStatus, pub exit_code: Option<i32>, pub stdout: String, pub stderr: String,
}

impl TaskOutput {
    fn fail(status: TaskStatus, stderr: impl Into<String>) -> Self {
        Self { status, exit_code: None, stdout: String::new(), stderr: stderr.into() }
    }
}

pub type TaskRunner = Arc<dyn Fn(ScheduledTask) -> Pin<Box<dyn Future<Output = TaskOutput> + Send>> + Send + Sync>;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskRecord {
    pub id: String, pub status: TaskStatus, pub exit_code: Option<i32>, pub last_run_at_ms: u64,
    pub last_hash: String, pub changed: bool, pub paused_hotl: bool, pub summary: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SchedulerState {
    pub last_tick_at_ms: Option<u64>, pub paused_hotl: Vec<String>, pub tasks: BTreeMap<String, TaskRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TickReport {
    pub ok: bool, pub skipped_busy: bool, pub changed: bool,
    pub paused_hotl: Vec<String>, pub ran_at_ms: u64, pub results: Vec<TaskRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SchedulerStatus {
    pub ok: bool, pub enabled: bool, pub interval_sec: u64, pub busy: bool,
    pub last_tick_at_ms: Option<u64>, pub paused_hotl: Vec<String>,
    pub configured_tasks: Vec<ScheduledTask>, pub tasks: BTreeMap<String, TaskRecord>,
}

struct SchedulerInner {
    data_dir: PathBuf, enabled: bool, interval_sec: u64, tasks: Vec<ScheduledTask>,
    runner: TaskRunner, run_lock: AsyncMutex<()>, state: Mutex<SchedulerState>,
}

#[derive(Clone)]
pub struct SchedulerHandle { inner: Arc<SchedulerInner> }

impl SchedulerHandle {
    #[must_use]
    pub fn new(data_dir: PathBuf, gild_bin: Option<PathBuf>, enabled: bool, interval_sec: u64) -> Self {
        Self::new_with_workspaces(data_dir, gild_bin, enabled, interval_sec, &[])
    }

    #[must_use]
    pub fn new_with_workspaces(data_dir: PathBuf, gild_bin: Option<PathBuf>, enabled: bool, interval_sec: u64, workspaces: &[PathBuf]) -> Self {
        let runner: TaskRunner = Arc::new(move |task| {
            let bin = gild_bin.clone();
            Box::pin(async move { run_task_process(bin.as_deref(), &task).await })
        });
        Self::with_runner(data_dir, tasks_for_workspaces(workspaces), enabled, interval_sec, runner)
    }

    #[must_use]
    pub fn with_runner(data_dir: PathBuf, tasks: Vec<ScheduledTask>, enabled: bool, interval_sec: u64, runner: TaskRunner) -> Self {
        let state = Mutex::new(load_state(&data_dir));
        let inner = SchedulerInner { data_dir, enabled, interval_sec: interval_sec.max(MIN_SCHEDULER_INTERVAL_SEC), tasks, runner, run_lock: AsyncMutex::new(()), state };
        Self { inner: Arc::new(inner) }
    }

    #[must_use]
    pub fn interval_sec(&self) -> u64 { self.inner.interval_sec }

    #[must_use]
    pub fn status(&self) -> SchedulerStatus {
        let busy = self.inner.run_lock.try_lock().is_err();
        let snap = self.inner.state.lock().unwrap_or_else(|e| e.into_inner()).clone();
        SchedulerStatus { ok: true, enabled: self.inner.enabled, interval_sec: self.inner.interval_sec, busy, last_tick_at_ms: snap.last_tick_at_ms, paused_hotl: snap.paused_hotl, configured_tasks: self.inner.tasks.clone(), tasks: snap.tasks }
    }

    pub async fn tick(&self, events: &EventHub, force: bool) -> TickReport {
        let Ok(_guard) = self.inner.run_lock.try_lock() else {
            return TickReport { ok: true, skipped_busy: true, changed: false, paused_hotl: Vec::new(), ran_at_ms: now_epoch_ms(), results: Vec::new() };
        };
        let started_ms = now_epoch_ms();
        let prev_map = self.inner.state.lock().unwrap_or_else(|e| e.into_inner()).tasks.clone();
        let (mut results, mut any_changed, mut tick_paused) = (Vec::new(), false, Vec::new());
        for task in &self.inner.tasks {
            let not_due = prev_map.get(&task.id).is_some_and(|p| started_ms.saturating_sub(p.last_run_at_ms) < task.min_interval_sec.saturating_mul(1000));
            if !force && not_due { continue; }
            let task_started_ms = now_epoch_ms();
            let rec = build_record(&task.id, task_started_ms, prev_map.get(&task.id), &(self.inner.runner)(task.clone()).await);
            any_changed |= rec.changed;
            if rec.paused_hotl { tick_paused.push(rec.id.clone()); }
            results.push(rec);
        }
        let ran_at_ms = now_epoch_ms();
        let save_ok = results.is_empty() || self.commit_results(ran_at_ms, &results);
        if any_changed || !tick_paused.is_empty() {
            events.publish_json("scheduler.updated", &json!({ "type": "scheduler.updated", "changed": any_changed, "pausedHotl": tick_paused, "ranAtMs": ran_at_ms, "results": results }));
        }
        TickReport { ok: save_ok, skipped_busy: false, changed: any_changed, paused_hotl: tick_paused, ran_at_ms, results }
    }

    fn commit_results(&self, ran_at_ms: u64, results: &[TaskRecord]) -> bool {
        let snapshot = {
            let mut guard = self.inner.state.lock().unwrap_or_else(|e| e.into_inner());
            guard.last_tick_at_ms = Some(ran_at_ms);
            for rec in results { guard.tasks.insert(rec.id.clone(), rec.clone()); }
            guard.paused_hotl = guard.tasks.values().filter(|r| r.paused_hotl).map(|r| r.id.clone()).collect();
            guard.clone()
        };
        if let Err(err) = save_state_atomic(&self.inner.data_dir, &snapshot) {
            tracing::warn!(%err, "failed to persist scheduler state");
            return false;
        }
        true
    }

    pub fn spawn(self, events: EventHub, mut shutdown_rx: watch::Receiver<bool>) -> tokio::task::JoinHandle<()> {
        let interval = Duration::from_secs(self.inner.interval_sec);
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval_at(tokio::time::Instant::now() + interval, interval);
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            while !*shutdown_rx.borrow() {
                tokio::select! {
                    _ = shutdown_rx.changed() => { if *shutdown_rx.borrow() { break; } }
                    _ = ticker.tick() => { let _ = self.tick(&events, false).await; }
                }
            }
        })
    }
}

#[must_use]
pub fn default_tasks() -> Vec<ScheduledTask> { tasks_for_workspaces(&[]) }

#[must_use]
pub fn tasks_for_workspaces(workspaces: &[PathBuf]) -> Vec<ScheduledTask> {
    let t = |id: String, args: &[&str], min_interval_sec: u64, timeout_sec: u64, cwd: Option<PathBuf>| ScheduledTask {
        id, args: args.iter().map(|s| (*s).to_owned()).collect(), min_interval_sec, timeout_sec, cwd,
    };
    let canvas_args = &["canvas", "schedule", "tick", "--execute", "--json", "--timeout", "180", "--max-total-sec", "540"];
    let mut tasks = vec![
        t("memory_autolink".to_owned(), &["memory", "autolink"], 300, 60, None),
        t("memory_debloat".to_owned(), &["memory", "debloat"], 3600, 60, None),
        t("memory_audit".to_owned(), &["memory", "audit"], 1800, 60, None),
        t("fleet_health".to_owned(), &["doctor", "--json"], 300, 30, None),
    ];
    if workspaces.is_empty() {
        tasks.push(t("canvas_schedule_tick".to_owned(), canvas_args, 0, 600, None));
    } else {
        for (idx, ws) in workspaces.iter().enumerate() {
            let raw = ws.file_name().and_then(|s| s.to_str()).unwrap_or("ws");
            let clean: String = raw.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').take(24).collect();
            let id = if workspaces.len() == 1 { "canvas_schedule_tick".to_owned() } else { format!("canvas_schedule_tick:{}:{}", idx + 1, if clean.is_empty() { "ws" } else { &clean }) };
            tasks.push(t(id, canvas_args, 0, 600, Some(ws.clone())));
        }
    }
    tasks
}

#[must_use]
pub fn resolve_gild_bin(override_bin: Option<&Path>, path_env: Option<&OsStr>) -> Option<PathBuf> {
    if let Some(bin) = override_bin { return bin.is_file().then(|| bin.to_path_buf()); }
    find_in_path("gild", path_env).or_else(|| find_in_path("agy-omo", path_env))
}

fn find_in_path(bin: &str, path_env: Option<&OsStr>) -> Option<PathBuf> {
    for dir in std::env::split_paths(path_env?).filter(|d| !d.as_os_str().is_empty()) {
        let candidate = dir.join(bin);
        if candidate.is_file() { return Some(candidate); }
        #[cfg(windows)]
        if dir.join(format!("{bin}.exe")).is_file() { return Some(dir.join(format!("{bin}.exe"))); }
    }
    None
}

async fn run_task_process(override_bin: Option<&Path>, task: &ScheduledTask) -> TaskOutput {
    let path_env = std::env::var_os("PATH");
    let Some(bin) = resolve_gild_bin(override_bin, path_env.as_deref()) else {
        return TaskOutput::fail(TaskStatus::SkippedMissingBin, "gild binary not found");
    };
    let mut cmd = Command::new(&bin);
    cmd.args(&task.args).kill_on_drop(true);
    if let Some(cwd) = &task.cwd { cmd.current_dir(cwd); }
    match tokio::time::timeout(Duration::from_secs(task.timeout_sec.max(1)), cmd.output()).await {
        Ok(Ok(out)) => {
            let exit_code = out.status.code();
            let status = if matches!(exit_code, Some(0 | 2)) { TaskStatus::Ok } else { TaskStatus::Error };
            TaskOutput { status, exit_code, stdout: String::from_utf8_lossy(&out.stdout).into_owned(), stderr: String::from_utf8_lossy(&out.stderr).into_owned() }
        }
        Ok(Err(err)) if err.kind() == ErrorKind::NotFound => TaskOutput::fail(TaskStatus::SkippedMissingBin, err.to_string()),
        Ok(Err(err)) => TaskOutput::fail(TaskStatus::Error, err.to_string()),
        Err(_) => TaskOutput::fail(TaskStatus::Timeout, "task timed out"),
    }
}

fn build_record(id: &str, started_at_ms: u64, prev: Option<&TaskRecord>, out: &TaskOutput) -> TaskRecord {
    let parsed = serde_json::from_str::<Value>(out.stdout.trim()).ok();
    let paused_hotl = out.exit_code == Some(2) || json_has_paused(parsed.as_ref());
    let last_hash = hash_output(out.status, out.exit_code, &out.stdout, parsed.as_ref());
    let changed = prev.map(|r| r.last_hash.as_str()) != Some(last_hash.as_str());
    let src = if out.stdout.trim().is_empty() { out.stderr.trim() } else { out.stdout.trim() };
    TaskRecord {
        id: id.to_owned(), status: out.status, exit_code: out.exit_code, last_run_at_ms: started_at_ms,
        last_hash, changed, paused_hotl, summary: src.chars().take(SUMMARY_MAX_CHARS).collect(),
    }
}

fn strip_volatile(val: Value) -> Value {
    match val {
        Value::Object(map) => Value::Object(map.into_iter().filter(|(k, _)| !VOLATILE_KEYS.contains(&k.as_str())).map(|(k, v)| (k, strip_volatile(v))).collect()),
        Value::Array(items) => Value::Array(items.into_iter().map(strip_volatile).collect()),
        other => other,
    }
}

fn json_has_paused(value: Option<&Value>) -> bool {
    value.and_then(Value::as_object).is_some_and(|obj| {
        obj.get("status").and_then(Value::as_str) == Some("paused")
            || obj.get("paused").and_then(Value::as_array).is_some_and(|a| !a.is_empty())
    })
}

fn hash_output(status: TaskStatus, exit_code: Option<i32>, stdout: &str, parsed: Option<&Value>) -> String {
    let mut h = Sha256::new();
    let tag = match status { TaskStatus::Ok => "ok", TaskStatus::SkippedMissingBin => "skippedMissingBin", TaskStatus::Timeout => "timeout", TaskStatus::Error => "error" };
    h.update(tag.as_bytes());
    h.update(b":");
    if let Some(code) = exit_code { h.update(code.to_string().as_bytes()); }
    h.update(b":");
    match parsed { Some(v) => h.update(serde_json::to_vec(&strip_volatile(v.clone())).unwrap_or_default()), None => h.update(stdout.trim().as_bytes()) }
    hex::encode(h.finalize())
}

fn load_state(data_dir: &Path) -> SchedulerState {
    fs::read_to_string(data_dir.join(STATE_FILE)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn save_state_atomic(data_dir: &Path, state: &SchedulerState) -> std::io::Result<()> {
    fs::create_dir_all(data_dir)?;
    let (tmp, dest) = (data_dir.join(STATE_TMP_FILE), data_dir.join(STATE_FILE));
    fs::write(&tmp, serde_json::to_vec_pretty(state).map_err(|e| std::io::Error::new(ErrorKind::InvalidData, e))?)?;
    #[cfg(unix)]
    { use std::os::unix::fs::PermissionsExt; fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))?; }
    fs::rename(&tmp, &dest)
}
