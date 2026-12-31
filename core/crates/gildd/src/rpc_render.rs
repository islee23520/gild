//! Offloaded CPU-heavy Markdown/table block parsing and terminal prompt detection RPCs.

use std::time::Instant;

use gild_probes::{parse_rendered_blocks_with_max_tables, parse_screen_footer, strip_ansi};
use serde_json::{json, Value};

use crate::artifact_review::detect_agy_artifact_pending_prompt;
use crate::rpc_data::RpcResponse;

const MAX_RENDER_BODY_BYTES: usize = 512 * 1024;
const PROMPT_TAIL_BYTES: usize = 4096;

pub(crate) fn handle_render_markdown(body: Option<&str>) -> RpcResponse {
    let start = Instant::now();
    let parsed = match parse_bounded_json(body.unwrap_or("")) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let Some(text) = parsed.get("text").and_then(Value::as_str) else { return RpcResponse::json(400, &json!({ "ok": false, "error": "text string required" })); };
    let max_tables = parsed.get("maxTables").and_then(Value::as_u64).map(|n| usize::try_from(n).unwrap_or(24).clamp(1, 24));
    let blocks = parse_rendered_blocks_with_max_tables(text, max_tables);
    RpcResponse::json(200, &json!({ "ok": true, "blocks": blocks, "elapsedUs": elapsed_us(start) }))
}

pub(crate) fn handle_render_prompt(body: Option<&str>) -> RpcResponse {
    let start = Instant::now();
    let parsed = match parse_bounded_json(body.unwrap_or("{}")) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let status = parsed.get("status").and_then(Value::as_str).unwrap_or("");
    let tail = utf8_tail(parsed.get("rawScreen").and_then(Value::as_str).unwrap_or(""), PROMPT_TAIL_BYTES);
    let footer = parse_screen_footer(tail);
    let prompt = detect_prompt_fast(status, tail);
    RpcResponse::json(200, &json!({ "ok": true, "prompt": prompt, "footer": footer, "elapsedUs": elapsed_us(start) }))
}

fn parse_bounded_json(raw: &str) -> Result<Value, RpcResponse> {
    if raw.len() > MAX_RENDER_BODY_BYTES { return Err(RpcResponse::json(413, &json!({ "ok": false, "code": "payload_too_large", "error": "body exceeds 512 KiB" }))); }
    serde_json::from_str::<Value>(raw).map_err(|_| RpcResponse::json(400, &json!({ "ok": false, "error": "invalid json" })))
}

fn elapsed_us(start: Instant) -> u64 { u64::try_from(start.elapsed().as_micros()).unwrap_or(u64::MAX) }

fn utf8_tail(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes { return s; }
    let mut start = s.len().saturating_sub(max_bytes);
    while start < s.len() && !s.is_char_boundary(start) { start += 1; }
    &s[start..]
}

fn clean_tail_lines(raw: &str) -> Vec<String> {
    let mut lines: Vec<String> = strip_ansi(raw).split('\n')
        .map(|l| l.trim_end_matches('\r').trim_end().to_owned())
        .filter(|l| { let t = l.trim(); !(t.is_empty() || t.chars().count() >= 6 && t.chars().all(|c| "─━═┄┈-_".contains(c))) })
        .collect();
    if lines.len() > 28 { lines.drain(0..lines.len().saturating_sub(28)); }
    lines
}

fn has_prompt_hint(s: &str) -> bool {
    let low = s.to_ascii_lowercase();
    s.contains(['❯', '›', '▸', '>', '☐', '☑'])
        || ["[ ]", "[x]", "(y/n)", "[y/n]", "/artifact to review", "action required", "approve/reject"].iter().any(|k| low.contains(k))
}

fn is_menu_hint(s: &str) -> bool {
    let low = s.to_ascii_lowercase();
    ["press enter", "enter to select", "enter to confirm", "enter to submit", "space to select", "space to toggle", "use arrow", "arrow keys", "↑/↓", "tab to switch"]
        .iter().any(|k| low.contains(k)) || s.contains("번호 선택") || s.contains("번호를 선택")
}

fn is_footer_line(s: &str) -> bool {
    let t = s.trim_start();
    let low = t.to_ascii_lowercase();
    t.starts_with(['▸', '>', '❯'])
        || ["esc to cancel", "esc to interrupt", "accept-edits", "plan mode", "ultraworking", "mem:", "ctx ", "goal g", "todo ", "codex "].iter().any(|k| low.contains(k))
        || contains_word(&low, "working") || contains_word(&low, "idle")
}

fn is_after_turn(s: &str) -> bool {
    let t = s.trim_start();
    if matches!(t, ">" | "❯") { return true; }
    let Some(first) = t.chars().next() else { return false };
    let low = t[first.len_utf8()..].trim_start().to_ascii_lowercase();
    ("○●▸".contains(first) && ["thought", "ran", "edited", "explored", "running", "called"].iter().any(|w| low.starts_with(w)))
        || ("⣾⣽⣻⢿⡿⣟⣯⣷".contains(first) && low.starts_with("running"))
}

fn has_blocking_aftermath(tail: &[String], last_idx: usize) -> bool {
    let after = tail.get(last_idx + 1..).unwrap_or(&[]);
    after.iter().any(|l| is_after_turn(l)) || after.iter().filter(|l| !is_footer_line(l) && !is_menu_hint(l)).count() > 3
}

fn is_active_work(tail: &[String]) -> bool {
    tail.iter().any(|l| {
        let low = l.to_ascii_lowercase();
        ["esc to cancel", "esc to interrupt", "generating...", "thinking...", "running command...", "ultraworking", "thought for ", "ran "].iter().any(|k| low.contains(k))
            || contains_word(&low, "working")
    })
}

fn has_confirm_text(line: &str) -> bool {
    let low = line.to_ascii_lowercase();
    ["(y/n)", "[y/n]", "do you want to proceed", "do you want to continue", "do you want to run", "do you want to allow", "do you want to apply", "allow this", "allow once", "allow always", "proceed?"]
        .iter().any(|k| low.contains(k)) || contains_word(&low, "approve") || contains_word(&low, "confirm")
}

fn contains_word(hay: &str, needle: &str) -> bool {
    let mut off = 0usize;
    while let Some(rel) = hay[off..].find(needle) {
        let (st, en) = (off + rel, off + rel + needle.len());
        let l_ok = st == 0 || !hay[..st].chars().next_back().is_some_and(char::is_alphanumeric);
        let r_ok = en == hay.len() || !hay[en..].chars().next().is_some_and(char::is_alphanumeric);
        if l_ok && r_ok { return true; }
        off = en;
    }
    false
}

fn is_recommended(label: &str) -> bool { label.to_ascii_lowercase().contains("(recommended)") || label.contains("추천") }

fn strip_cursor(line: &str) -> (bool, &str) {
    let s = line.trim_start();
    s.chars().next().filter(|c| "❯›▸>".contains(*c)).map_or((false, s), |c| (true, s[c.len_utf8()..].trim_start()))
}

fn parse_numbered_opt(line: &str) -> Option<(bool, usize, String)> {
    let (cursor, mut s) = strip_cursor(line);
    if !cursor { if let Some(c) = s.chars().next().filter(|c| "*●•".contains(*c)) { s = s[c.len_utf8()..].trim_start(); } }
    let d = s.bytes().take_while(u8::is_ascii_digit).count();
    if d == 0 || d > 2 { return None; }
    let after = s.get(d..)?.strip_prefix(['.', ')'])?.trim();
    let idx = s[..d].parse::<usize>().ok()?;
    (!after.is_empty()).then(|| (cursor, idx, after.to_owned()))
}

fn parse_checkbox_opt(line: &str) -> Option<(bool, String)> {
    let (cursor, s) = strip_cursor(line);
    let rest = ["[ ]", "[x]", "[X]", "☐", "☑"].iter().find_map(|p| s.strip_prefix(p))?.trim();
    (!rest.is_empty()).then(|| (cursor, rest.to_owned()))
}

struct ParsedMenu { json: Value, has_cursor: bool, after_lines: Vec<String> }

fn finalize_menu(tail: &[String], best: &[(usize, usize, String, bool)], screen_tail: &[String], multi: bool) -> Option<ParsedMenu> {
    let last_idx = best.last()?.0;
    if has_blocking_aftermath(tail, last_idx) { return None; }
    let first_idx = best.first()?.0;
    let ctx: Vec<&str> = tail[first_idx.saturating_sub(4)..first_idx].iter().map(String::as_str).collect();
    let fallback = if multi { "복수 선택이 필요합니다" } else { "선택이 필요합니다" };
    let title = ctx.iter().rev().find(|l| !l.trim().is_empty()).map_or(fallback, |l| l.trim());
    let options: Vec<Value> = best.iter().take(8).map(|o| json!({ "index": o.1, "label": o.2, "recommended": is_recommended(&o.2), "keys": [o.1.to_string(), "enter"] })).collect();
    let json = if multi {
        json!({ "kind": "questions", "title": title, "contextLines": [], "screenTail": screen_tail, "options": options, "questions": [{ "question": title, "multi": true, "options": options }], "multi": true, "source": "screen" })
    } else {
        json!({ "kind": "choice", "title": title, "contextLines": ctx, "screenTail": screen_tail, "options": options, "source": "screen" })
    };
    Some(ParsedMenu { json, has_cursor: best.iter().any(|o| o.3), after_lines: tail[last_idx + 1..].to_vec() })
}

fn parse_menu(tail: &[String], screen_tail: &[String], multi: bool) -> Option<ParsedMenu> {
    let (mut groups, mut cur, mut skip) = (Vec::<Vec<(usize, usize, String, bool)>>::new(), Vec::new(), 0usize);
    let flush = |groups: &mut Vec<Vec<(usize, usize, String, bool)>>, cur: &mut Vec<(usize, usize, String, bool)>| {
        if cur.len() >= 2 { groups.push(std::mem::take(cur)); } else { cur.clear(); }
    };
    for (i, ln) in tail.iter().enumerate() {
        let hit = if multi { parse_checkbox_opt(ln).map(|(c, l)| (c, cur.len() + 1, l)) } else { parse_numbered_opt(ln) };
        if let Some((cursor, idx, label)) = hit {
            skip = 0;
            if multi || cur.last().is_some_and(|p: &(usize, usize, String, bool)| idx == p.1 + 1) || (cur.is_empty() && idx == 1) {
                cur.push((i, idx, label, cursor));
            } else { flush(&mut groups, &mut cur); if idx == 1 { cur.push((i, idx, label, cursor)); } }
        } else if !multi && !cur.is_empty() && !is_footer_line(ln) && !is_menu_hint(ln) && !is_after_turn(ln) && skip < 6 {
            skip += 1; if let Some(last) = cur.last_mut() { last.0 = i; }
        } else { flush(&mut groups, &mut cur); skip = 0; }
    }
    flush(&mut groups, &mut cur);
    finalize_menu(tail, &groups.pop()?, screen_tail, multi)
}

fn detect_prompt_fast(status: &str, tail_raw: &str) -> Value {
    let blocked = status == "blocked";
    if !blocked && (tail_raw.is_empty() || !has_prompt_hint(tail_raw)) { return Value::Null; }
    let tail = clean_tail_lines(tail_raw);
    let screen_tail: Vec<String> = tail[tail.len().saturating_sub(6)..].to_vec();
    let mut art = detect_agy_artifact_pending_prompt(tail_raw);
    if !art.is_null() {
        if let Some(obj) = art.as_object_mut() { obj.entry("screenTail".to_owned()).or_insert_with(|| json!(screen_tail)); }
        return art;
    }
    let (menu, checks) = (parse_menu(&tail, &screen_tail, false), parse_menu(&tail, &screen_tail, true));
    let spin = |ls: &[String]| ls.iter().any(|l| ["generating...", "thinking...", "running command..."].iter().any(|k| l.to_ascii_lowercase().contains(k)));
    let live = menu.as_ref().is_some_and(|m| m.has_cursor && !spin(&m.after_lines)) || checks.as_ref().is_some_and(|c| c.has_cursor && !spin(&c.after_lines));
    if !blocked && status == "working" && is_active_work(&tail) && !live { return Value::Null; }
    if let Some(m) = menu.filter(|m| blocked || (m.has_cursor && m.after_lines.iter().any(|l| is_menu_hint(l)))) { return m.json; }
    if let Some(c) = checks.filter(|c| blocked || (c.has_cursor && c.after_lines.iter().any(|l| is_menu_hint(l)))) { return c.json; }
    let last_ten = &tail[tail.len().saturating_sub(10)..];
    if let Some((rev_idx, hit)) = last_ten.iter().enumerate().rev().find(|(_, l)| has_confirm_text(l)) {
        let abs = tail.len().saturating_sub(last_ten.len()) + rev_idx;
        let low = hit.to_ascii_lowercase();
        if blocked || ((low.contains("(y/n)") || low.contains("[y/n]")) && !has_blocking_aftermath(&tail, abs) && tail.len().saturating_sub(1 + abs) <= 2) {
            return json!({ "kind": "confirm", "title": hit.trim(), "contextLines": &last_ten[last_ten.len().saturating_sub(4)..], "screenTail": screen_tail, "options": [{ "index": 1, "label": "Yes / Allow (y)", "recommended": hit.contains("[Y/n]"), "keys": ["y", "enter"] }, { "index": 2, "label": "No / Deny (n)", "recommended": false, "keys": ["n", "enter"] }], "source": "screen" });
        }
    }
    if blocked {
        return json!({ "kind": "blocked", "title": "응답 또는 승인이 필요합니다", "contextLines": &tail[tail.len().saturating_sub(4)..], "screenTail": screen_tail, "options": [], "source": "status" });
    }
    Value::Null
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_markdown_and_rejects_oversize() {
        let ok = handle_render_markdown(Some(r#"{"text":"| A | B |\n|---|---|\n| 1 | 2 |"}"#));
        assert_eq!(ok.status, 200);
        let v: Value = serde_json::from_slice(&ok.body).unwrap_or(Value::Null);
        assert_eq!(v["ok"], true);
        assert_eq!(v["blocks"][0]["type"], "table");
        assert!(v["elapsedUs"].is_u64());
        assert_eq!(handle_render_markdown(Some(&format!(r#"{{"text":"{}"}}"#, "a".repeat(MAX_RENDER_BODY_BYTES + 16)))).status, 413);
    }

    #[test]
    fn detects_numbered_menu_utf8_tail_and_idle() {
        let body = json!({ "status": "idle", "rawScreen": format!("{}Pick one:\n❯ 1. Alpha (Recommended)\n  2. Beta\nPress Enter to select\nctx 42%", "한".repeat(2000)) }).to_string();
        let resp = handle_render_prompt(Some(&body));
        assert_eq!(resp.status, 200);
        let v: Value = serde_json::from_slice(&resp.body).unwrap_or(Value::Null);
        assert_eq!(v["prompt"]["kind"], "choice");
        assert_eq!(v["footer"]["contextPercent"], 42);
        let iv: Value = serde_json::from_slice(&handle_render_prompt(Some(r#"{"status":"idle","rawScreen":"all good\n"}"#)).body).unwrap_or(Value::Null);
        assert!(iv["prompt"].is_null());
        let cv: Value = serde_json::from_slice(&handle_render_prompt(Some(r#"{"status":"idle","rawScreen":"Proceed? [Y/n]\n"}"#)).body).unwrap_or(Value::Null);
        assert_eq!(cv["prompt"]["kind"], "confirm");
        assert_eq!(cv["prompt"]["options"][0]["recommended"], true);
        let av: Value = serde_json::from_slice(&handle_render_prompt(Some(r#"{"status":"idle","rawScreen":"2 artifacts · /artifact to review\n> "}"#)).body).unwrap_or(Value::Null);
        assert_eq!(av["prompt"]["kind"], "artifact-approval");
        assert!(av["prompt"]["screenTail"].is_array());
        let bad = handle_render_markdown(Some("not-json"));
        assert_eq!(bad.status, 400);
    }
}
