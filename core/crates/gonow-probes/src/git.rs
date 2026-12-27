use std::path::Path;
use std::process::Command;

use serde::{Deserialize, Serialize};

use crate::ProbeError;

const MAX_DIFF_BYTES: usize = 256 * 1024;
const MAX_ERR_CHARS: usize = 240;

/// Summary of repository git state via the `git` CLI adapter.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitRepoStatus {
    pub branch: String,
    pub dirty: bool,
    pub staged: usize,
    pub modified: usize,
    pub untracked: usize,
}

/// Compact commit row returned by [`git_short_log`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitSummary {
    pub hash: String,
    pub author: String,
    pub date: String,
    pub subject: String,
}

/// Runs the `git` CLI adapter against `repo_dir`.
///
/// # Errors
/// Returns [`ProbeError::GitFailed`] if `repo_dir` is not a git repository or `git` exits non-zero.
pub fn git_status(repo_dir: &Path) -> Result<GitRepoStatus, ProbeError> {
    let stdout = run_git(repo_dir, &["status", "--porcelain=v2", "--branch", "-unormal"])?;
    Ok(parse_porcelain_v2_status(&stdout))
}

/// Returns a bounded unified diff for `repo_dir` (against `HEAD`, or working-tree diff on unborn repos).
///
/// # Errors
/// Returns [`ProbeError::GitFailed`] if `repo_dir` is not a git repository or `git` fails.
pub fn git_diff(repo_dir: &Path) -> Result<String, ProbeError> {
    let has_head = run_git(repo_dir, &["rev-parse", "--verify", "HEAD"]).is_ok();
    let args = if has_head {
        &["diff", "--no-color", "HEAD"][..]
    } else {
        &["diff", "--no-color"][..]
    };
    let mut out = run_git(repo_dir, args)?;
    if out.len() > MAX_DIFF_BYTES {
        let mut cut = MAX_DIFF_BYTES;
        while cut > 0 && !out.is_char_boundary(cut) {
            cut = cut.saturating_sub(1);
        }
        out.truncate(cut);
    }
    Ok(out)
}

/// Returns up to `limit` recent commits from `repo_dir` (empty on unborn repositories).
///
/// # Errors
/// Returns [`ProbeError::GitFailed`] if `repo_dir` is not a git repository.
pub fn git_short_log(repo_dir: &Path, limit: usize) -> Result<Vec<GitCommitSummary>, ProbeError> {
    run_git(repo_dir, &["rev-parse", "--is-inside-work-tree"])?;
    if run_git(repo_dir, &["rev-parse", "--verify", "HEAD"]).is_err() {
        return Ok(Vec::new());
    }
    let n = limit.clamp(1, 200).to_string();
    let stdout = run_git(
        repo_dir,
        &[
            "log",
            "-n",
            &n,
            "--date=short",
            "--pretty=format:%h%x1f%an%x1f%ad%x1f%s",
        ],
    )?;
    let commits = stdout
        .lines()
        .filter_map(|line| {
            let mut parts = line.splitn(4, '\x1f');
            let hash = parts.next()?.trim().to_owned();
            let author = parts.next()?.trim().to_owned();
            let date = parts.next()?.trim().to_owned();
            let subject = parts.next()?.trim().to_owned();
            (!hash.is_empty()).then_some(GitCommitSummary {
                hash,
                author,
                date,
                subject,
            })
        })
        .collect();
    Ok(commits)
}

fn parse_porcelain_v2_status(output: &str) -> GitRepoStatus {
    let mut branch = String::new();
    let mut oid = String::new();
    let mut staged = 0usize;
    let mut modified = 0usize;
    let mut untracked = 0usize;

    for line in output.lines() {
        if let Some(head) = line.strip_prefix("# branch.head ") {
            branch = head.trim().to_owned();
        } else if let Some(raw_oid) = line.strip_prefix("# branch.oid ") {
            oid = raw_oid.trim().to_owned();
        } else if line.starts_with("1 ") || line.starts_with("2 ") {
            let mut fields = line.split_whitespace();
            let _tag = fields.next();
            if let Some(xy) = fields.next() {
                let mut chars = xy.chars();
                if matches!(chars.next(), Some(c) if c != '.') {
                    staged = staged.saturating_add(1);
                }
                if matches!(chars.next(), Some(c) if c != '.') {
                    modified = modified.saturating_add(1);
                }
            }
        } else if line.starts_with("u ") {
            modified = modified.saturating_add(1);
        } else if line.starts_with("? ") {
            untracked = untracked.saturating_add(1);
        }
    }

    if branch == "(detached)" {
        let short = oid.get(..7).unwrap_or(oid.as_str());
        branch = if short.is_empty() || short == "(initia" {
            "HEAD".to_owned()
        } else {
            format!("HEAD@{short}")
        };
    }

    let dirty = staged > 0 || modified > 0 || untracked > 0;
    GitRepoStatus {
        branch,
        dirty,
        staged,
        modified,
        untracked,
    }
}

fn run_git(repo_dir: &Path, args: &[&str]) -> Result<String, ProbeError> {
    if !repo_dir.is_dir() {
        return Err(ProbeError::GitFailed(format!(
            "not a directory: {}",
            repo_dir.display()
        )));
    }
    let output = Command::new("git")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .arg("-c")
        .arg("core.quotepath=false")
        .args(args)
        .current_dir(repo_dir)
        .output()
        .map_err(|err| ProbeError::GitFailed(err.to_string()))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let trimmed: String = stderr.trim().chars().take(MAX_ERR_CHARS).collect();
        let detail = if trimmed.is_empty() {
            format!("git exited with status {}", output.status)
        } else {
            trimmed
        };
        return Err(ProbeError::GitFailed(detail));
    }

    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}
