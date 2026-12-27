use serde::{Deserialize, Serialize};

use crate::ansi::strip_ansi;
use crate::TranscriptTurn;

const FOOTER_TAIL_LINES: usize = 30;
const FALLBACK_MAX_LINES: usize = 24;

/// Terminal screen-footer metadata not present in JSONL transcripts.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenFooter {
    pub context_percent: Option<u8>,
    pub quota_summary: Option<String>,
    pub needs_answer: bool,
    pub prompt_summary: Option<String>,
}

/// Extracts `ctx%`, quota info, and `NEEDS ANSWER` prompts from terminal screen text.
#[must_use]
pub fn parse_screen_footer(screen_text: &str) -> ScreenFooter {
    let mut footer = ScreenFooter::default();
    if screen_text.trim().is_empty() {
        return footer;
    }
    let cleaned = strip_ansi(screen_text).replace("\r\n", "\n");
    let lines: Vec<&str> = cleaned.lines().collect();
    let start = lines.len().saturating_sub(FOOTER_TAIL_LINES);
    let mut quota_parts: Vec<String> = Vec::new();

    for raw in &lines[start..] {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        if let Some(pct) = extract_context_percent(line) {
            footer.context_percent = Some(pct);
        }
        for part in extract_quota_parts(line) {
            if !quota_parts.iter().any(|existing| existing == &part) {
                quota_parts.push(part);
            }
        }
        if let Some(prompt) = extract_needs_answer_prompt(line) {
            footer.needs_answer = true;
            footer.prompt_summary = prompt;
        }
    }

    if !quota_parts.is_empty() {
        footer.quota_summary = Some(quota_parts.join(" / "));
    }
    footer
}

/// Builds fallback chat turns from raw `hc read` screen output without blanking the feed.
#[must_use]
pub fn extract_fallback_turns(screen_text: &str) -> Vec<TranscriptTurn> {
    let cleaned = strip_ansi(screen_text).replace("\r\n", "\n");
    let meaningful: Vec<String> = cleaned
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !is_divider_or_pure_footer(line))
        .map(str::to_owned)
        .collect();
    if meaningful.is_empty() {
        return Vec::new();
    }
    let start = meaningful.len().saturating_sub(FALLBACK_MAX_LINES);
    vec![TranscriptTurn {
        role: "assistant".to_owned(),
        text: meaningful[start..].join("\n"),
        timestamp_ms: None,
    }]
}

fn is_divider_or_pure_footer(line: &str) -> bool {
    if line
        .chars()
        .all(|c| matches!(c, '─' | '━' | '═' | '│' | '-' | '=' | '_' | ' ' | '·' | '|'))
    {
        return true;
    }
    if extract_needs_answer_prompt(line).is_some() {
        return false;
    }
    let has_ctx = extract_context_percent(line).is_some();
    let has_quota = !extract_quota_parts(line).is_empty();
    if (has_ctx || has_quota) && line.len() <= 160 {
        let mut segs = line
            .split(['|', '│', '·'])
            .map(str::trim)
            .filter(|seg| !seg.is_empty());
        return segs.all(|seg| {
            let sl = seg.to_ascii_lowercase();
            extract_context_percent(seg).is_some()
                || !extract_quota_parts(seg).is_empty()
                || sl.starts_with("model-")
                || sl.starts_with("quota")
        }) || (has_ctx && !line.contains(' '));
    }
    false
}

fn extract_context_percent(line: &str) -> Option<u8> {
    let lower = line.to_ascii_lowercase();
    if let Some(idx) = find_word(&lower, "ctx") {
        let after = lower[idx.saturating_add(3)..].trim_start_matches([' ', ':', '=']);
        if let Some(pct) = parse_leading_percent(after) {
            return Some(pct);
        }
    }
    if let Some(idx) = lower.find("context left") {
        let before = lower[..idx].trim_end();
        if let Some(pct) = parse_trailing_percent(before) {
            return Some(100u8.saturating_sub(pct));
        }
    }
    if let Some(idx) = lower.find("context") {
        let before = lower[..idx].trim_end();
        if let Some(pct) = parse_trailing_percent(before) {
            return Some(pct);
        }
        let after = lower[idx.saturating_add(7)..].trim_start_matches([' ', ':', '=']);
        if let Some(pct) = parse_leading_percent(after) {
            return Some(pct);
        }
    }
    if let Some(open) = lower.rfind('(') {
        if lower[..open].contains('/') {
            let inside = lower[open.saturating_add(1)..].trim_start();
            if let Some(pct) = parse_leading_percent(inside) {
                return Some(pct);
            }
        }
    }
    None
}

fn extract_quota_parts(line: &str) -> Vec<String> {
    let mut parts = Vec::new();
    for raw_seg in line.split(['|', '│', '·']) {
        let seg = raw_seg.trim();
        if seg.is_empty() {
            continue;
        }
        let lower = seg.to_ascii_lowercase();
        let body = lower
            .strip_prefix("quota ")
            .or_else(|| lower.strip_prefix("quota:"))
            .map(|rest| seg[seg.len().saturating_sub(rest.len())..].trim())
            .unwrap_or(seg);
        if body.contains('%') && has_quota_window_token(&body.to_ascii_lowercase()) {
            for sub in body.split('/').map(str::trim) {
                if sub.contains('%') && !sub.is_empty() {
                    parts.push(sub.to_owned());
                }
            }
        }
    }
    parts
}

fn has_quota_window_token(seg_lower: &str) -> bool {
    seg_lower.split_whitespace().any(|tok| {
        matches!(
            tok,
            "5h" | "7d" | "g5h" | "g7d" | "3p5h" | "3p7d" | "codex" | "claude" | "quota"
        )
    })
}

fn extract_needs_answer_prompt(line: &str) -> Option<Option<String>> {
    let upper = line.to_ascii_uppercase();
    for marker in ["NEEDS ANSWER", "NEEDS_ANSWER"] {
        if let Some(idx) = upper.find(marker) {
            let after = line[idx.saturating_add(marker.len())..]
                .trim_start_matches([':', '-', ' '])
                .trim();
            return Some((!after.is_empty()).then(|| after.to_owned()));
        }
    }
    let trimmed_low = line.to_ascii_lowercase();
    let is_yn_prompt = line.len() <= 160
        && (trimmed_low.ends_with("[y/n]")
            || trimmed_low.ends_with("(y/n)")
            || trimmed_low.ends_with("[yes/no]"));
    is_yn_prompt.then(|| Some(line.to_owned()))
}

fn find_word(haystack: &str, needle: &str) -> Option<usize> {
    let mut offset = 0;
    while let Some(rel) = haystack[offset..].find(needle) {
        let start = offset.saturating_add(rel);
        let end = start.saturating_add(needle.len());
        let left_ok = start == 0
            || !haystack[..start]
                .chars()
                .next_back()
                .is_some_and(char::is_alphanumeric);
        let right_ok = end == haystack.len()
            || !haystack[end..]
                .chars()
                .next()
                .is_some_and(char::is_alphanumeric);
        if left_ok && right_ok {
            return Some(start);
        }
        offset = start.saturating_add(1);
    }
    None
}

fn parse_leading_percent(s: &str) -> Option<u8> {
    parse_clamped_percent(s[..s.find('%')?].trim())
}

fn parse_trailing_percent(s: &str) -> Option<u8> {
    parse_clamped_percent(s.strip_suffix('%')?.split_whitespace().next_back()?)
}

fn parse_clamped_percent(raw: &str) -> Option<u8> {
    if raw.is_empty() || !raw.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
        return None;
    }
    let val: f64 = raw.parse().ok()?;
    if !val.is_finite() {
        return None;
    }
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "rounded value is clamped to finite integer range 0.0..=100.0"
    )]
    Some(val.round().clamp(0.0, 100.0) as u8)
}
