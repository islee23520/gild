//! Incremental JSONL/SQLite transcript probes, screen-footer parsing, and `git` status adapter.

mod ansi;
mod footer;
mod git;
pub mod markdown;
mod sqlite;
mod tailer;
mod timestamp;
mod transcript;
mod transcript_adapters;
mod transcript_text;
mod watcher;

use serde::{Deserialize, Serialize};
use thiserror::Error;

pub use ansi::strip_ansi;
pub use footer::{extract_fallback_turns, parse_screen_footer, ScreenFooter};
pub use git::{git_diff, git_short_log, git_status, GitCommitSummary, GitRepoStatus};
pub use markdown::{parse_rendered_blocks, parse_rendered_blocks_with_max_tables, RenderedBlock};
pub use sqlite::probe_sqlite_readonly;
pub use tailer::{FileCursor, JsonlTailer};
pub use transcript::{probe_jsonl_with_fallback, reduce_jsonl_lines};
pub use watcher::{should_reconcile, TranscriptWatcher, DEFAULT_RECONCILE_INTERVAL};

/// Typed errors emitted by transcript and workspace probes.
#[derive(Debug, Error)]
pub enum ProbeError {
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("sqlite database busy or locked")]
    SqliteBusy,
    #[error("sqlite database corrupt or incompatible: {0}")]
    SqliteCorrupt(String),
    #[error("git command failed: {0}")]
    GitFailed(String),
    #[error("malformed transcript payload: {0}")]
    MalformedTranscript(String),
}

/// Supported coding-agent transcript providers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AgentKind {
    Agy,
    Codex,
    Omo,
    Generic,
}

/// Normalized chat turn extracted from a transcript or `hc read` fallback.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptTurn {
    pub role: String,
    pub text: String,
    pub timestamp_ms: Option<u64>,
}

/// Combined transcript and screen-footer result with graceful degradation status.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeOutput {
    pub turns: Vec<TranscriptTurn>,
    pub footer: ScreenFooter,
    pub degraded_to_hc_read: bool,
}

pub(crate) fn degraded_output(screen_text: &str) -> ProbeOutput {
    ProbeOutput {
        turns: extract_fallback_turns(screen_text),
        footer: parse_screen_footer(screen_text),
        degraded_to_hc_read: true,
    }
}
