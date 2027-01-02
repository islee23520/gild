//! Deterministic session grouping by workspace/space with cockpit ordering and monograms.

use std::collections::BTreeMap;

use crate::types::{GildSession, GildSpaceGroup};

struct GroupAcc {
    display_name: String,
    sessions: Vec<GildSession>,
}

/// Groups sessions by case-insensitive space/workspace name, sorting pinned and urgent items first.
pub(crate) fn group_sessions_by_space(sessions: &[GildSession]) -> Vec<GildSpaceGroup> {
    let mut buckets: BTreeMap<String, GroupAcc> = BTreeMap::new();
    for session in sessions {
        let space = normalized_space_label(session);
        let key = space.to_ascii_lowercase();
        buckets
            .entry(key)
            .or_insert_with(|| GroupAcc {
                display_name: space,
                sessions: Vec::new(),
            })
            .sessions
            .push(session.clone());
    }

    let mut groups: Vec<GildSpaceGroup> = buckets
        .into_values()
        .map(|mut acc| {
            acc.sessions.sort_by(|a, b| {
                b.is_pinned
                    .cmp(&a.is_pinned)
                    .then_with(|| status_rank(&a.status).cmp(&status_rank(&b.status)))
                    .then_with(|| b.created_ms.cmp(&a.created_ms))
                    .then_with(|| a.address.cmp(&b.address))
            });
            let working_count = count_status(&acc.sessions, "working");
            let blocked_count = count_status(&acc.sessions, "blocked");
            let total_count = u32::try_from(acc.sessions.len()).unwrap_or(u32::MAX);
            GildSpaceGroup {
                monogram: build_monogram(&acc.display_name),
                space: acc.display_name,
                total_count,
                working_count,
                blocked_count,
                sessions: acc.sessions,
            }
        })
        .collect();

    groups.sort_by(|a, b| {
        (b.blocked_count > 0)
            .cmp(&(a.blocked_count > 0))
            .then_with(|| (b.working_count > 0).cmp(&(a.working_count > 0)))
            .then_with(|| a.space.to_ascii_lowercase().cmp(&b.space.to_ascii_lowercase()))
    });
    groups
}

fn normalized_space_label(session: &GildSession) -> String {
    let ws = session.workspace.trim();
    if !ws.is_empty() {
        return ws.to_owned();
    }
    let name = session.name.trim();
    if !name.is_empty() {
        return name.to_owned();
    }
    if session.is_direct_bot {
        return "DirectBot".to_owned();
    }
    "Default".to_owned()
}

fn status_rank(status: &str) -> u8 {
    match status.trim().to_ascii_lowercase().as_str() {
        "blocked" => 0,
        "working" => 1,
        "idle" => 2,
        "done" => 3,
        _ => 4,
    }
}

fn count_status(sessions: &[GildSession], target: &str) -> u32 {
    u32::try_from(
        sessions
            .iter()
            .filter(|s| s.status.eq_ignore_ascii_case(target))
            .count(),
    )
    .unwrap_or(u32::MAX)
}

fn build_monogram(space: &str) -> String {
    let trimmed = space.trim_start_matches(|c: char| !c.is_alphanumeric());
    if trimmed.is_empty() {
        return "HC".to_owned();
    }
    let parts: Vec<&str> = trimmed
        .split(|c: char| matches!(c, '-' | '_' | '/' | ' ' | '\t'))
        .filter(|s| !s.is_empty())
        .collect();
    if parts.len() >= 2 {
        let mut out = String::new();
        if let Some(c) = parts[0].chars().next() {
            out.extend(c.to_uppercase());
        }
        if let Some(c) = parts[1].chars().next() {
            out.extend(c.to_uppercase());
        }
        return out;
    }
    trimmed
        .chars()
        .take(2)
        .flat_map(char::to_uppercase)
        .collect()
}
