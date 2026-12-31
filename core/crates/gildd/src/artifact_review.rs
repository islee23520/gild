//! Native `agy` `/artifact` TUI detection and `POST /api/artifact/review` handler for `gildd`.

use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde_json::{json, Value};

use crate::rpc_data::RpcResponse;
use crate::rpc_terminal::parse_json_body;
use crate::runtime::DaemonState;

static INFLIGHT_REVIEWS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

struct InflightGuard(String);

impl InflightGuard {
    fn acquire(addr: &str) -> Option<Self> {
        let lock = INFLIGHT_REVIEWS.get_or_init(|| Mutex::new(HashSet::new()));
        let mut set = match lock.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        if set.insert(addr.to_owned()) {
            Some(Self(addr.to_owned()))
        } else {
            None
        }
    }
}

impl Drop for InflightGuard {
    fn drop(&mut self) {
        if let Some(lock) = INFLIGHT_REVIEWS.get() {
            let mut set = match lock.lock() {
                Ok(g) => g,
                Err(poisoned) => poisoned.into_inner(),
            };
            set.remove(&self.0);
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AgyTuiMode {
    Picker,
    Detail,
    Banner,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgyPickerItem {
    pub index: usize,
    pub name: String,
    pub status: &'static str,
    pub focused: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgyArtifactTui {
    pub mode: AgyTuiMode,
    pub pending_count: usize,
    pub cursor_index: usize,
    pub has_cursor: bool,
    pub items: Vec<AgyPickerItem>,
}

fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' && chars.peek() == Some(&'[') {
            chars.next();
            for next in chars.by_ref() {
                if next.is_ascii_alphabetic() {
                    break;
                }
            }
            continue;
        }
        out.push(c);
    }
    out
}

fn clean_tail_lines(raw: &str, max_lines: usize) -> Vec<String> {
    let cleaned = strip_ansi(raw);
    let mut lines: Vec<String> = cleaned
        .lines()
        .map(|l| l.trim_end().to_owned())
        .filter(|l| {
            let tr = l.trim();
            !tr.is_empty() && !tr.to_ascii_lowercase().starts_with("[hc] ")
        })
        .collect();
    if lines.len() > max_lines {
        let keep_from = lines.len().saturating_sub(max_lines);
        lines.drain(0..keep_from);
    }
    lines
}

fn parse_action_required_count(lower: &str) -> Option<usize> {
    let pos = lower.find("action required")?;
    let tail = &lower[pos..];
    let open = tail.find('(')?;
    let rest = &tail[open + 1..];
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() || !rest.contains("left)") {
        return None;
    }
    digits.parse::<usize>().ok()
}

fn parse_banner_count(lower: &str) -> Option<usize> {
    let pos = lower.find("/artifact to review")?;
    let prefix = lower[..pos].trim_end_matches(|c: char| c.is_whitespace() || c == '·' || c == '•' || c == '|' || c == '-');
    let without_word = prefix
        .strip_suffix("artifacts")
        .or_else(|| prefix.strip_suffix("artifact"))?
        .trim_end();
    let rev_digits: String = without_word.chars().rev().take_while(|c| c.is_ascii_digit()).collect();
    if rev_digits.is_empty() {
        return Some(1);
    }
    let digits: String = rev_digits.chars().rev().collect();
    digits.parse::<usize>().ok().map(|n| n.max(1))
}

fn parse_picker_row(line: &str) -> Option<(bool, &'static str, String)> {
    let mut s = line.trim_start();
    let focused = matches!(s.chars().next(), Some('›' | '❯' | '▸' | '>'));
    if focused {
        if let Some(ch) = s.chars().next() {
            s = s[ch.len_utf8()..].trim_start();
        }
    }
    let (mark, rest) = if let Some(after) = s.strip_prefix('[') {
        let close = after.find(']')?;
        if close > 4 {
            return None;
        }
        (&after[..close], after[close + 1..].trim_start())
    } else if let Some(after) = s.strip_prefix('□') {
        ("□", after.trim_start())
    } else if let Some(after) = s.strip_prefix('☐') {
        ("☐", after.trim_start())
    } else if let Some(after) = s.strip_prefix('☑') {
        ("☑", after.trim_start())
    } else if let Some(after) = s.strip_prefix('✓') {
        ("✓", after.trim_start())
    } else if let Some(after) = s.strip_prefix('✗') {
        ("✗", after.trim_start())
    } else {
        return None;
    };
    let lower_line = line.to_ascii_lowercase();
    let status = if mark == "✓" || mark == "✔" || mark == "☑" || (mark.eq_ignore_ascii_case("x") && lower_line.contains("approved")) {
        "approved"
    } else if mark == "✗" || mark == "✘" || lower_line.contains("rejected") {
        "rejected"
    } else {
        "pending"
    };
    let mut name = rest;
    for tag in ["new ", "mod ", "modified ", "updated ", "del ", "deleted ", "approved ", "rejected "] {
        if name.get(..tag.len()).is_some_and(|p| p.eq_ignore_ascii_case(tag)) {
            name = name[tag.len()..].trim_start();
            break;
        }
    }
    let mut trimmed = name.trim().to_owned();
    let lower_trim = trimmed.to_ascii_lowercase();
    if let Some(idx) = lower_trim.rfind("open") {
        if trimmed.is_char_boundary(idx) {
            let tail = lower_trim[idx..].split_whitespace().collect::<Vec<_>>();
            if tail == ["open", "approve", "reject"] {
                trimmed.truncate(idx);
                trimmed = trimmed.trim().to_owned();
            }
        }
    }
    for suffix in [" approved", " rejected"] {
        if let Some(cut) = trimmed.len().checked_sub(suffix.len()) {
            if trimmed.is_char_boundary(cut)
                && trimmed.get(cut..).is_some_and(|s| s.eq_ignore_ascii_case(suffix))
            {
                trimmed.truncate(cut);
                trimmed = trimmed.trim().to_owned();
            }
        }
    }
    if trimmed.is_empty() {
        return None;
    }
    Some((focused, status, trimmed))
}

pub fn detect_agy_artifact_tui(raw_screen: &str) -> Option<AgyArtifactTui> {
    let lines = clean_tail_lines(raw_screen, 44);
    if lines.is_empty() {
        return None;
    }
    let ends_bare_prompt = lines
        .last()
        .map(|l| matches!(l.trim(), ">" | "❯"))
        .unwrap_or(false);
    let tail_start = lines.len().saturating_sub(6);
    let tail_lower = lines[tail_start..].join("\n").to_ascii_lowercase();
    let has_picker_keys = !ends_bare_prompt
        && (tail_lower.contains("y/n approve/reject")
            || tail_lower.contains("shift+a approve all")
            || (tail_lower.contains("p preview") && tail_lower.contains("esc done")));
    let mut last_hdr_idx: Option<usize> = None;
    let mut hdr_cnt: Option<usize> = None;
    for (idx, ln) in lines.iter().enumerate().rev() {
        let low = ln.to_ascii_lowercase();
        if let Some(cnt) = parse_action_required_count(&low) {
            last_hdr_idx = Some(idx);
            hdr_cnt = Some(cnt);
            break;
        }
    }
    let footer_idx = if has_picker_keys {
        lines[tail_start..]
            .iter()
            .position(|l| {
                let low = l.to_ascii_lowercase();
                low.contains("y/n approve/reject")
                    || low.contains("shift+a approve all")
                    || (low.contains("p preview") && low.contains("esc done"))
            })
            .map(|rel| tail_start + rel)
            .unwrap_or(lines.len())
    } else {
        lines.len()
    };
    let mut block_lines: Vec<&str> = Vec::new();
    if has_picker_keys {
        if let Some(hdr_i) = last_hdr_idx.filter(|&i| i < footer_idx) {
            block_lines.extend(lines[hdr_i..footer_idx].iter().map(String::as_str));
        } else {
            for ln in lines[..footer_idx].iter().rev().take(18) {
                if parse_picker_row(ln).is_none() && !ln.starts_with("  ") {
                    break;
                }
                block_lines.push(ln.as_str());
            }
            block_lines.reverse();
        }
    }
    let mut items = Vec::new();
    let mut cursor_index: Option<usize> = None;
    for ln in &block_lines {
        if let Some((focused, status, name)) = parse_picker_row(ln) {
            if focused {
                cursor_index = Some(items.len());
            }
            items.push(AgyPickerItem {
                index: items.len(),
                name,
                status,
                focused,
            });
        }
    }
    let has_cursor = cursor_index.is_some();
    let has_live_picker = has_picker_keys && (has_cursor || items.len() <= 1);
    if has_live_picker {
        let pending_in_items = items.iter().filter(|i| i.status == "pending").count();
        let fallback_cnt = if pending_in_items > 0 { pending_in_items } else { items.len() };
        let pending_count = hdr_cnt.unwrap_or(fallback_cnt).max(1);
        return Some(AgyArtifactTui {
            mode: AgyTuiMode::Picker,
            pending_count,
            cursor_index: cursor_index.unwrap_or(0),
            has_cursor,
            items,
        });
    }
    let footer_start = lines.len().saturating_sub(6);
    let footer_lower = lines[footer_start..].join("\n").to_ascii_lowercase();
    if !ends_bare_prompt
        && (footer_lower.contains("c comment") || footer_lower.contains("m mermaid") || footer_lower.contains("t outline"))
        && footer_lower.contains("esc")
    {
        return Some(AgyArtifactTui {
            mode: AgyTuiMode::Detail,
            pending_count: 1,
            cursor_index: 0,
            has_cursor: false,
            items: Vec::new(),
        });
    }
    let banner_start = lines.len().saturating_sub(12);
    for ln in &lines[banner_start..] {
        let trimmed_lower = ln.trim().to_ascii_lowercase();
        if trimmed_lower.ends_with("/artifact to review") {
            let cnt = parse_banner_count(&trimmed_lower).unwrap_or(1);
            return Some(AgyArtifactTui {
                mode: AgyTuiMode::Banner,
                pending_count: cnt.max(1),
                cursor_index: 0,
                has_cursor: false,
                items: Vec::new(),
            });
        }
    }
    None
}

pub fn detect_agy_artifact_pending_prompt(raw_screen: &str) -> Value {
    let Some(tui) = detect_agy_artifact_tui(raw_screen) else {
        return Value::Null;
    };
    let mode_str = match tui.mode {
        AgyTuiMode::Picker => "picker",
        AgyTuiMode::Detail => "detail",
        AgyTuiMode::Banner => "banner",
    };
    let artifacts: Vec<Value> = tui
        .items
        .iter()
        .filter(|it| it.status == "pending")
        .map(|it| json!({ "path": "", "name": it.name, "summary": "", "status": it.status }))
        .collect();
    let first_name = tui.items.iter().find(|it| it.status == "pending").or_else(|| tui.items.first()).map(|it| it.name.as_str()).unwrap_or("");
    let title_name = if first_name.is_empty() { "artifacts" } else { first_name };
    let title = if tui.pending_count > 1 {
        format!("아티팩트 {}건 리뷰 대기: {}", tui.pending_count, title_name)
    } else {
        format!("아티팩트 승인 대기: {}", title_name)
    };
    json!({
        "kind": "artifact-approval",
        "title": title,
        "contextLines": if tui.mode == AgyTuiMode::Banner { json!(["/artifact 리뷰 대기 중 · 채팅에서 바로 승인/코멘트 가능"]) } else { json!([]) },
        "artifact": { "path": "", "name": first_name, "summary": "" },
        "artifacts": artifacts,
        "pendingCount": tui.pending_count,
        "tuiMode": mode_str,
        "hasScreenMenu": tui.mode == AgyTuiMode::Picker,
        "options": [],
        "source": "screen",
    })
}

fn norm_basename(raw: &str) -> String {
    raw.trim()
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase()
}

pub fn build_agy_picker_keys(
    tui: &AgyArtifactTui,
    action: &str,
    artifact_name: &str,
    approve_all: bool,
) -> Option<Vec<&'static str>> {
    if approve_all && action != "approve" && action != "approve-all" {
        return None;
    }
    if action == "approve-all" || (approve_all && action == "approve") {
        return Some(vec!["shift+a", "esc"]);
    }
    if action == "reject-all" {
        return Some(vec!["shift+r", "esc"]);
    }
    if action == "comment" || action == "review" || action == "feedback" {
        return Some(vec!["esc"]);
    }
    if tui.items.is_empty() || (tui.items.len() > 1 && !tui.has_cursor) {
        return None;
    }
    let want = norm_basename(artifact_name);
    let target_idx = if !want.is_empty() {
        let matches: Vec<(usize, &AgyPickerItem)> = tui
            .items
            .iter()
            .enumerate()
            .filter(|(_, it)| norm_basename(&it.name) == want)
            .collect();
        if matches.len() != 1 || matches[0].1.status != "pending" {
            return None;
        }
        matches[0].0
    } else {
        let pending: Vec<usize> = tui
            .items
            .iter()
            .enumerate()
            .filter(|(_, it)| it.status == "pending")
            .map(|(idx, _)| idx)
            .collect();
        if pending.len() != 1 || tui.pending_count != 1 {
            return None;
        }
        pending[0]
    };
    let mut keys = if target_idx > tui.cursor_index {
        vec!["down"; target_idx - tui.cursor_index]
    } else if tui.cursor_index > target_idx {
        vec!["up"; tui.cursor_index - target_idx]
    } else {
        Vec::new()
    };
    keys.push(if action == "reject" { "n" } else { "y" });
    keys.push("esc");
    Some(keys)
}

fn format_comments_block(comments: &[Value]) -> String {
    let mut lines = Vec::new();
    for item in comments {
        let Some(obj) = item.as_object() else { continue };
        let text = obj.get("text").and_then(Value::as_str).unwrap_or("").trim();
        if text.is_empty() {
            continue;
        }
        let name = obj
            .get("name")
            .or_else(|| obj.get("artifactName"))
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .map(str::trim)
            .unwrap_or("artifact");
        let sec = obj
            .get("section")
            .and_then(Value::as_str)
            .unwrap_or("")
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        let hdr = if sec.is_empty() {
            format!("[{name}]")
        } else {
            format!("[{name} · \"{sec}\"]")
        };
        lines.push(format!("{}. {} {}", lines.len() + 1, hdr, text));
    }
    lines.join("\n")
}

pub fn build_artifact_review_text(
    action: &str,
    artifact_name: &str,
    artifact_path: &str,
    comment: &str,
    comments: &[Value],
) -> String {
    let target = if !artifact_name.trim().is_empty() {
        artifact_name.trim()
    } else {
        artifact_path
            .rsplit(['/', '\\'])
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or("artifact")
    };
    let block = format_comments_block(comments);
    let sep = if block.is_empty() { " " } else { "\n" };
    let note = comment.trim();
    let combined = match (block.is_empty(), note.is_empty()) {
        (true, true) => String::new(),
        (false, true) => block,
        (true, false) => note.to_owned(),
        (false, false) => format!("{block}\n{note}"),
    };
    match action {
        "approve-all" => {
            if combined.is_empty() {
                format!("Approved all artifacts ({target}). Please proceed.")
            } else {
                format!("[Approved All] {target}\n{combined}")
            }
        }
        "approve" => {
            if combined.is_empty() {
                format!("Approved {target}. Please proceed.")
            } else {
                format!("Approved {target}:{sep}{combined}")
            }
        }
        "reject-all" => {
            if combined.is_empty() {
                format!("Rejected all artifacts ({target}). Please revise before proceeding.")
            } else {
                format!("[Rejected All] {target}\n{combined}")
            }
        }
        "reject" => {
            if combined.is_empty() {
                format!("Changes requested on {target}. Please revise before proceeding.")
            } else {
                format!("Rejected {target}:{sep}{combined}")
            }
        }
        _ => {
            if combined.is_empty() {
                format!("Please review {target}.")
            } else {
                format!("Review feedback on {target}:{sep}{combined}")
            }
        }
    }
}

fn has_legacy_approval_menu(raw_screen: &str) -> bool {
    let lower = strip_ansi(raw_screen).to_ascii_lowercase();
    let has_verb = lower.contains("review")
        || lower.contains("approve")
        || lower.contains("proceed")
        || lower.contains("reject");
    let has_choice = lower.contains("1. approve")
        || lower.contains("enter to confirm")
        || lower.contains("enter to select")
        || lower.contains("enter to submit");
    has_verb && has_choice
}

struct BatchDecision {
    path: String,
    name: String,
    decision: &'static str,
}

fn parse_batch_decisions(raw: Option<&Value>) -> Vec<BatchDecision> {
    let Some(arr) = raw.and_then(Value::as_array) else { return Vec::new() };
    let mut out = Vec::new();
    for item in arr {
        let Some(obj) = item.as_object() else { continue };
        let dec_raw = obj.get("decision").and_then(Value::as_str).unwrap_or("").trim();
        let decision = match dec_raw {
            "approve" | "approved" => "approved",
            "reject" | "rejected" => "rejected",
            _ => continue,
        };
        let path = obj.get("path").or_else(|| obj.get("artifactPath")).and_then(Value::as_str).unwrap_or("").trim().to_owned();
        let name_raw = obj.get("name").or_else(|| obj.get("artifactName")).and_then(Value::as_str).unwrap_or("").trim();
        let name = if !name_raw.is_empty() {
            name_raw.to_owned()
        } else if let Some(b) = path.rsplit(['/', '\\']).next().filter(|s| !s.is_empty()) {
            b.to_owned()
        } else {
            continue;
        };
        out.push(BatchDecision { path, name, decision });
    }
    out
}

fn build_batch_review_text(decisions: &[BatchDecision], comments: &[Value]) -> String {
    if decisions.len() == 1 {
        let one = &decisions[0];
        let act = if one.decision == "rejected" { "reject" } else { "approve" };
        return build_artifact_review_text(act, &one.name, &one.path, "", comments);
    }
    let block = format_comments_block(comments);
    let all_app = decisions.iter().all(|d| d.decision == "approved");
    let all_rej = decisions.iter().all(|d| d.decision == "rejected");
    let names = decisions.iter().map(|d| d.name.as_str()).collect::<Vec<_>>().join(", ");
    if all_app {
        return if block.is_empty() { format!("[Approved All] {names}") } else { format!("[Approved All] {names}\n{block}") };
    }
    if all_rej {
        return if block.is_empty() { format!("[Rejected All] {names}") } else { format!("[Rejected All] {names}\n{block}") };
    }
    let lines = decisions
        .iter()
        .map(|d| format!("- [{}] {}", if d.decision == "rejected" { "Rejected" } else { "Approved" }, d.name))
        .collect::<Vec<_>>()
        .join("\n");
    let head = format!("[Artifact Review Summary ({})]\n{lines}", decisions.len());
    if block.is_empty() { head } else { format!("{head}\n\n[Artifact Review Comments]\n{block}") }
}

pub(crate) async fn handle_artifact_review(state: &DaemonState, body: Option<&str>) -> RpcResponse {
    let b = parse_json_body(body);
    let addr = b.get("address").and_then(Value::as_str).unwrap_or("").trim();
    if addr.is_empty() || addr.starts_with("dori://") {
        return RpcResponse::json(400, &json!({ "error": "valid agent address required" }));
    }
    let Some(hc) = state.hc() else {
        return RpcResponse::json(503, &DaemonState::hc_required_payload());
    };
    let batch = parse_batch_decisions(b.get("decisions"));
    let raw_action = b.get("action").and_then(Value::as_str).unwrap_or(if batch.is_empty() { "comment" } else { "batch" }).trim();
    let explicit_approve_all = b.get("approveAll").and_then(Value::as_bool).unwrap_or(false);
    if explicit_approve_all && raw_action != "approve" && raw_action != "approve-all" {
        return RpcResponse::json(400, &json!({ "ok": false, "code": "contradictory_action", "error": "approveAll is only valid with approve action" }));
    }
    let approve_all = explicit_approve_all || raw_action == "approve-all";
    let action = match raw_action {
        "approve" if approve_all => "approve-all",
        "approve" | "approve-all" | "reject" | "reject-all" | "comment" | "batch" => raw_action,
        "review" => "comment",
        _ => "comment",
    };
    let Some(_inflight_guard) = InflightGuard::acquire(addr) else {
        return RpcResponse::json(409, &json!({ "ok": false, "code": "review_in_flight", "error": "artifact review already in progress for this session" }));
    };
    let art_name = b.get("artifactName").and_then(Value::as_str).unwrap_or("");
    let art_path = b.get("artifactPath").and_then(Value::as_str).unwrap_or("");
    let comment = b.get("comment").and_then(Value::as_str).unwrap_or("").trim();
    let comments = b.get("comments").and_then(Value::as_array).cloned().unwrap_or_default();
    let has_notes = !comment.is_empty()
        || comments.iter().any(|c| {
            c.get("text")
                .and_then(Value::as_str)
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false)
        });
    let text = if !batch.is_empty() {
        build_batch_review_text(&batch, &comments)
    } else {
        build_artifact_review_text(action, art_name, art_path, comment, &comments)
    };

    let scr = hc
        .terminal_read_with_history(addr, 40)
        .await
        .map(|r| r.text)
        .unwrap_or_default();
    let mut tui = detect_agy_artifact_tui(&scr);
    if matches!(tui.as_ref().map(|t| &t.mode), Some(AgyTuiMode::Detail)) {
        let _ = hc.terminal_keys(addr, &["esc"]).await;
        for _ in 0..4 {
            tokio::time::sleep(Duration::from_millis(55)).await;
            if let Ok(r) = hc.terminal_read_with_history(addr, 40).await {
                if let Some(next_tui) = detect_agy_artifact_tui(&r.text) {
                    tui = Some(next_tui.clone());
                    if next_tui.mode == AgyTuiMode::Picker { break; }
                }
            }
        }
    }
    let wants_picker = !batch.is_empty() || matches!(action, "approve" | "approve-all" | "reject" | "reject-all");
    if matches!(tui.as_ref().map(|t| &t.mode), Some(AgyTuiMode::Banner)) && wants_picker {
        let _ = hc.terminal_keys(addr, &["ctrl+r"]).await;
        for _ in 0..4 {
            tokio::time::sleep(Duration::from_millis(60)).await;
            if let Ok(r) = hc.terminal_read_with_history(addr, 40).await {
                if let Some(opened) = detect_agy_artifact_tui(&r.text) {
                    if opened.mode == AgyTuiMode::Picker {
                        tui = Some(opened);
                        break;
                    }
                }
            }
        }
    }
    if !batch.is_empty() {
        if let Some(mut picker) = tui.clone().filter(|t| t.mode == AgyTuiMode::Picker) {
            let all_app = batch.iter().all(|d| d.decision == "approved");
            let all_rej = batch.iter().all(|d| d.decision == "rejected");
            let covers_all = picker.pending_count > 0
                && batch.len() >= picker.pending_count
                && picker.items.iter().filter(|it| it.status == "pending").all(|it| {
                    let bn = norm_basename(&it.name);
                    batch.iter().any(|d| norm_basename(&d.name) == bn)
                });
            if (all_app || all_rej) && covers_all {
                let seq = [if all_rej { "shift+r" } else { "shift+a" }, "esc"];
                for (i, k) in seq.iter().enumerate() {
                    if let Err(err) = hc.terminal_keys(addr, &[*k]).await {
                        return RpcResponse::json(502, &json!({ "ok": false, "via": "agy-tui", "error": err.to_string() }));
                    }
                    if i + 1 < seq.len() {
                        tokio::time::sleep(Duration::from_millis(65)).await;
                    }
                }
            } else {
                let mut marked = 0usize;
                for item in &batch {
                    if marked > 0 {
                        tokio::time::sleep(Duration::from_millis(45)).await;
                        if let Ok(r) = hc.terminal_read_with_history(addr, 40).await {
                            if let Some(next_p) = detect_agy_artifact_tui(&r.text).filter(|t| t.mode == AgyTuiMode::Picker) {
                                picker = next_p;
                            } else {
                                break;
                            }
                        }
                    }
                    let want = norm_basename(&item.name);
                    let matches: Vec<(usize, &AgyPickerItem)> = picker.items.iter().enumerate().filter(|(_, it)| norm_basename(&it.name) == want).collect();
                    if matches.len() != 1 {
                        let _ = hc.terminal_keys(addr, &["esc"]).await;
                        return RpcResponse::json(409, &json!({ "ok": false, "code": "artifact_target_mismatch", "error": format!("artifact {} not uniquely matched in /artifact picker", item.name) }));
                    }
                    if matches[0].1.status == item.decision || matches[0].1.status != "pending" {
                        continue;
                    }
                    let target_idx = matches[0].0;
                    let mut keys = if target_idx > picker.cursor_index {
                        vec!["down"; target_idx - picker.cursor_index]
                    } else if picker.cursor_index > target_idx {
                        vec!["up"; picker.cursor_index - target_idx]
                    } else {
                        Vec::new()
                    };
                    keys.push(if item.decision == "rejected" { "n" } else { "y" });
                    if let Err(err) = hc.terminal_keys(addr, &keys).await {
                        return RpcResponse::json(502, &json!({ "ok": false, "via": "agy-tui", "error": err.to_string() }));
                    }
                    marked += 1;
                }
                tokio::time::sleep(Duration::from_millis(45)).await;
                if let Err(err) = hc.terminal_keys(addr, &["esc"]).await {
                    return RpcResponse::json(502, &json!({ "ok": false, "via": "agy-tui", "error": err.to_string() }));
                }
            }
            if has_notes {
                tokio::time::sleep(Duration::from_millis(100)).await;
                let c_block = format_comments_block(&comments);
                let note_text = if !c_block.is_empty() {
                    format!("[Artifact Review Comments ({})]\n{c_block}", comments.len())
                } else {
                    text.clone()
                };
                return match hc.terminal_send(addr, &note_text).await {
                    Ok(_) => RpcResponse::json(200, &json!({ "ok": true, "via": "agy-tui+chat", "text": note_text, "count": batch.len() })),
                    Err(err) => RpcResponse::json(502, &json!({ "ok": false, "via": "agy-tui+chat", "error": err.to_string() })),
                };
            }
            return RpcResponse::json(200, &json!({ "ok": true, "via": "agy-tui", "count": batch.len() }));
        }
    }
    if let Some(ref picker) = tui {
        if picker.mode == AgyTuiMode::Picker {
            let Some(keys) = build_agy_picker_keys(picker, action, art_name, approve_all) else {
                return RpcResponse::json(409, &json!({ "ok": false, "code": "artifact_target_mismatch", "error": "artifact not uniquely matched in /artifact picker" }));
            };
            for (i, k) in keys.iter().enumerate() {
                if let Err(err) = hc.terminal_keys(addr, &[*k]).await {
                    return RpcResponse::json(502, &json!({ "ok": false, "via": "agy-tui", "error": err.to_string() }));
                }
                if i + 1 < keys.len() {
                    tokio::time::sleep(Duration::from_millis(65)).await;
                }
            }
            if has_notes || action == "comment" {
                tokio::time::sleep(Duration::from_millis(220)).await;
                return match hc.terminal_send(addr, &text).await {
                    Ok(_) => RpcResponse::json(200, &json!({ "ok": true, "via": "agy-tui+chat", "text": text })),
                    Err(err) => RpcResponse::json(502, &json!({ "ok": false, "via": "agy-tui+chat", "error": err.to_string() })),
                };
            }
            return RpcResponse::json(200, &json!({ "ok": true, "via": "agy-tui", "keys": keys }));
        }
    }
    if action == "approve" && !has_notes && has_legacy_approval_menu(&scr) {
        return match hc.terminal_keys(addr, &["1", "enter"]).await {
            Ok(_) => RpcResponse::json(200, &json!({ "ok": true, "via": "tui-menu" })),
            Err(err) => RpcResponse::json(502, &json!({ "ok": false, "via": "tui-menu", "error": err.to_string() })),
        };
    }
    match hc.terminal_send(addr, &text).await {
        Ok(_) => RpcResponse::json(200, &json!({ "ok": true, "via": "chat", "text": text })),
        Err(err) => RpcResponse::json(502, &json!({ "ok": false, "via": "chat", "error": err.to_string() })),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_picker_banner_and_builds_keys() {
        let picker_scr = "Action required (2 left)\n› [ ] new plan.md   open  approve reject\n  [ ] new report.md\nKeyboard: ↑/↓ Navigate  y/n Approve/reject  shift+a Approve all  p Preview  esc Done";
        let tui = detect_agy_artifact_tui(picker_scr).expect("picker detected");
        assert_eq!(tui.mode, AgyTuiMode::Picker);
        assert_eq!(tui.pending_count, 2);
        assert_eq!(tui.items.len(), 2);
        assert_eq!(build_agy_picker_keys(&tui, "approve", "report.md", false), Some(vec!["down", "y", "esc"]));
        assert_eq!(build_agy_picker_keys(&tui, "approve-all", "", true), Some(vec!["shift+a", "esc"]));
        assert_eq!(build_agy_picker_keys(&tui, "approve", "missing.md", false), None);
        assert_eq!(build_agy_picker_keys(&tui, "reject", "plan.md", true), None);

        // Stale scrollback containing only Action required header or stale footer followed by bare prompt must NOT match
        assert!(detect_agy_artifact_tui("Action required (2 left)\nDone\n> ").is_none());
        assert!(detect_agy_artifact_tui("Keyboard: y/n Approve/reject  esc Done\nDone\n> ").is_none());
        // Unrelated earlier [ ] old.md before the active Action required block must NOT be included
        let layered = "[ ] old.md\nAction required (1 left)\n› [ ] new current.md   open  approve reject\nKeyboard: y/n Approve/reject  esc Done";
        let l_tui = detect_agy_artifact_tui(layered).expect("layered picker");
        assert_eq!(l_tui.items.len(), 1);
        assert_eq!(l_tui.items[0].name, "current.md");
        assert_eq!(build_agy_picker_keys(&l_tui, "approve", "", false), Some(vec!["y", "esc"]));
        assert_eq!(build_agy_picker_keys(&l_tui, "approve", "old.md", false), None);
        // Clipped picker saying 2 left with only 1 visible pending row must reject unnamed approve
        let clipped = "Action required (2 left)\n› [ ] new only_visible.md   open  approve reject\nKeyboard: y/n Approve/reject  esc Done";
        let c_tui = detect_agy_artifact_tui(clipped).expect("clipped picker");
        assert_eq!(build_agy_picker_keys(&c_tui, "approve", "", false), None);
        assert_eq!(build_agy_picker_keys(&c_tui, "approve", "only_visible.md", false), Some(vec!["y", "esc"]));

        let banner_scr = "   3 artifacts · /artifact to review\n> ";
        let banner = detect_agy_artifact_tui(banner_scr).expect("banner detected");
        assert_eq!(banner.mode, AgyTuiMode::Banner);
        assert_eq!(banner.pending_count, 3);

        // Prose mentioning /artifact to review mid-sentence must NOT false-trigger
        let prose_scr = "You can run /artifact to review plans anytime.\n> ";
        assert!(detect_agy_artifact_tui(prose_scr).is_none());

        // Unicode / Korean filenames and real agy 1.6.6 □ checkbox + statusline + [hc] meta footer
        let unicode_scr = "Action required (2 left)\n› □ new 계획서.md   open  approve reject\n  □ new open_plan.md\n  ✓ approved prev.md\nKeyboard: ↑/↓ Navigate  y/n Approve/reject  shift+a Approve all  p Preview  esc Done\naccept-edits · Orchestrator\n◎ REVIEW │ agy\n[hc] only its screen: it is blocked";
        let u_tui = detect_agy_artifact_tui(unicode_scr).expect("unicode picker detected");
        assert_eq!(u_tui.items.len(), 3);
        assert_eq!(u_tui.items[0].name, "계획서.md");
        assert_eq!(u_tui.items[0].status, "pending");
        assert_eq!(u_tui.items[1].name, "open_plan.md");
        assert_eq!(u_tui.items[2].name, "prev.md");
        assert_eq!(u_tui.items[2].status, "approved");
    }

    #[test]
    fn formats_multi_comment_review_payload() {
        let comments = vec![
            json!({ "name": "plan.md", "section": "Step 2", "text": "Use streaming parser" }),
            json!({ "name": "plan.md", "text": "Add unit test" }),
        ];
        let out = build_artifact_review_text("approve", "plan.md", "/tmp/plan.md", "", &comments);
        assert!(out.contains("Approved plan.md:"));
        assert!(out.contains("1. [plan.md · \"Step 2\"] Use streaming parser"));
        assert!(out.contains("2. [plan.md] Add unit test"));

        let batch = parse_batch_decisions(Some(&json!([
            { "name": "plan.md", "path": "/tmp/plan.md", "decision": "approved" },
            { "name": "notes.md", "path": "/tmp/notes.md", "decision": "rejected" },
        ])));
        assert_eq!(batch.len(), 2);
        let batch_txt = build_batch_review_text(&batch, &comments);
        assert!(batch_txt.contains("[Artifact Review Summary (2)]"));
        assert!(batch_txt.contains("- [Approved] plan.md"));
        assert!(batch_txt.contains("- [Rejected] notes.md"));
        assert!(batch_txt.contains("[Artifact Review Comments]"));
    }
}
