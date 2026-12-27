use serde_json::Value;

pub(crate) fn normalize_role(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "agent" | "assistant" => "assistant".to_owned(),
        other => other.to_owned(),
    }
}

pub(crate) fn extract_text_blocks(value: &Value) -> String {
    match value {
        Value::String(s) => s.trim().to_owned(),
        Value::Array(items) => items
            .iter()
            .filter_map(|item| {
                let kind = item.get("type").and_then(Value::as_str)?;
                matches!(kind, "text" | "input_text" | "output_text")
                    .then(|| item.get("text").and_then(Value::as_str))
                    .flatten()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

pub(crate) fn unwrap_user_request(raw: &str) -> String {
    if let Some(start) = raw.find("<USER_REQUEST>") {
        let after = &raw[start.saturating_add("<USER_REQUEST>".len())..];
        if let Some(end) = after.rfind("</USER_REQUEST>") {
            return after[..end].trim().to_owned();
        }
    }
    let stripped = strip_tag_block(raw, "ADDITIONAL_METADATA");
    strip_tag_block(&stripped, "CONTEXT_SUMMARY").trim().to_owned()
}

pub(crate) fn is_synthetic_codex_user(text: &str) -> bool {
    let lower = text.trim_start().to_ascii_lowercase();
    [
        "# agents.md instructions",
        "<instructions>",
        "<environment_context>",
        "<permissions instructions>",
        "<collaboration_mode>",
        "<skills_instructions>",
        "<user_instructions>",
        "<app-context>",
        "<turn_aborted>",
    ]
    .iter()
    .any(|prefix| lower.starts_with(prefix))
}

pub(crate) fn format_questions_value(raw: &Value) -> Option<String> {
    let owned;
    let items = match raw {
        Value::Array(arr) => arr,
        Value::String(s) => {
            owned = serde_json::from_str::<Value>(s).ok()?;
            owned.as_array()?
        }
        _ => return None,
    };
    let mut lines = Vec::new();
    for item in items {
        let q = item.get("question").and_then(Value::as_str).map(str::trim).unwrap_or("");
        if !q.is_empty() {
            lines.push(q.to_owned());
        }
        if let Some(opts) = item.get("options").and_then(Value::as_array) {
            for opt in opts.iter().take(8) {
                let text = opt
                    .as_str()
                    .or_else(|| opt.get("label").and_then(Value::as_str))
                    .map(str::trim)
                    .unwrap_or("");
                if !text.is_empty() {
                    lines.push(format!("- {text}"));
                }
            }
        }
    }
    (!lines.is_empty()).then(|| lines.join("\n"))
}

fn strip_tag_block(raw: &str, tag: &str) -> String {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let mut out = raw.to_owned();
    while let Some(start) = out.find(&open) {
        if let Some(rel_end) = out[start..].find(&close) {
            let end = start.saturating_add(rel_end).saturating_add(close.len());
            out.replace_range(start..end, "");
        } else {
            break;
        }
    }
    out
}
