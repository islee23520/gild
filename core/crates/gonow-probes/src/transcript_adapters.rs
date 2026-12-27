use serde_json::{Map, Value};

use crate::timestamp::parse_timestamp_ms;
use crate::transcript_text::{
    extract_text_blocks, format_questions_value, is_synthetic_codex_user, normalize_role,
    unwrap_user_request,
};
use crate::TranscriptTurn;

pub(crate) fn push_agy_record(records: &mut Vec<Map<String, Value>>, obj: Map<String, Value>) -> bool {
    let si = obj.get("step_index").and_then(Value::as_i64);
    let last_si = records
        .last()
        .and_then(|r| r.get("step_index"))
        .and_then(Value::as_i64);
    if let (Some(step), Some(last_step)) = (si, last_si) {
        if step <= last_step {
            while let Some(back) = records.last() {
                let Some(back_step) = back.get("step_index").and_then(Value::as_i64) else {
                    break;
                };
                if back_step < step {
                    break;
                }
                if back_step == step && back == &obj {
                    return false;
                }
                records.pop();
            }
        }
    }
    records.push(obj);
    true
}

pub(crate) fn reduce_generic_record(obj: &Map<String, Value>) -> Option<TranscriptTurn> {
    let role = normalize_role(obj.get("role")?.as_str()?);
    let text = obj.get("text").and_then(Value::as_str)?.trim().to_owned();
    let timestamp_ms = obj
        .get("timestamp_ms")
        .or_else(|| obj.get("timestampMs"))
        .or_else(|| obj.get("timestamp"))
        .or_else(|| obj.get("at"))
        .or_else(|| obj.get("created_at"))
        .and_then(parse_timestamp_ms);
    Some(TranscriptTurn {
        role,
        text,
        timestamp_ms,
    })
}

pub(crate) fn reduce_agy_record(obj: &Map<String, Value>) -> Option<TranscriptTurn> {
    let ty = obj.get("type")?.as_str()?;
    let ts = obj.get("created_at").and_then(parse_timestamp_ms);
    match ty {
        "USER_INPUT" => {
            if let Some(src) = obj.get("source").and_then(Value::as_str) {
                if src != "USER_EXPLICIT" {
                    return None;
                }
            }
            let raw = obj.get("content").and_then(Value::as_str).unwrap_or("");
            let text = unwrap_user_request(raw);
            (!text.is_empty()).then(|| TranscriptTurn {
                role: "user".to_owned(),
                text,
                timestamp_ms: ts,
            })
        }
        "PLANNER_RESPONSE" => {
            let mut parts = Vec::new();
            if let Some(content) = obj.get("content").and_then(Value::as_str) {
                let trimmed = content.trim();
                if !trimmed.is_empty() {
                    parts.push(trimmed.to_owned());
                }
            }
            if let Some(calls) = obj.get("tool_calls").and_then(Value::as_array) {
                for call in calls {
                    if call.get("name").and_then(Value::as_str) == Some("ask_question") {
                        if let Some(q_text) = call
                            .get("args")
                            .and_then(|a| a.get("questions"))
                            .and_then(format_questions_value)
                        {
                            parts.push(q_text);
                        }
                    }
                }
            }
            (!parts.is_empty()).then(|| TranscriptTurn {
                role: "assistant".to_owned(),
                text: parts.join("\n\n"),
                timestamp_ms: ts,
            })
        }
        _ => None,
    }
}

pub(crate) fn reduce_codex_record(obj: &Map<String, Value>) -> Option<TranscriptTurn> {
    if obj.get("type").and_then(Value::as_str)? != "response_item" {
        return None;
    }
    let payload = obj.get("payload")?.as_object()?;
    let ts = obj.get("timestamp").and_then(parse_timestamp_ms);
    match payload.get("type").and_then(Value::as_str)? {
        "message" => {
            let role = payload.get("role").and_then(Value::as_str)?;
            if matches!(role, "developer" | "system") {
                return None;
            }
            let text = extract_text_blocks(payload.get("content")?);
            if role == "user" && is_synthetic_codex_user(&text) {
                return None;
            }
            (!text.is_empty()).then(|| TranscriptTurn {
                role: normalize_role(role),
                text,
                timestamp_ms: ts,
            })
        }
        "function_call" | "custom_tool_call"
            if payload.get("name").and_then(Value::as_str) == Some("request_user_input") =>
        {
            let args = payload.get("arguments").or_else(|| payload.get("input"))?;
            let q_val = match args {
                Value::String(s) => serde_json::from_str::<Value>(s).ok(),
                other => Some(other.clone()),
            }?;
            let text = q_val.get("questions").and_then(format_questions_value)?;
            Some(TranscriptTurn {
                role: "assistant".to_owned(),
                text,
                timestamp_ms: ts,
            })
        }
        _ => None,
    }
}

pub(crate) fn reduce_omo_record(obj: &Map<String, Value>) -> Option<TranscriptTurn> {
    if obj.get("type").and_then(Value::as_str)? != "message" {
        return None;
    }
    let msg = obj.get("message")?.as_object()?;
    let role = msg.get("role").and_then(Value::as_str)?;
    let ts = obj.get("timestamp").and_then(parse_timestamp_ms);
    match role {
        "user" => {
            let text = extract_text_blocks(msg.get("content")?);
            (!text.is_empty()).then(|| TranscriptTurn {
                role: "user".to_owned(),
                text,
                timestamp_ms: ts,
            })
        }
        "assistant" => {
            let mut parts = Vec::new();
            let content = msg.get("content")?;
            let text = extract_text_blocks(content);
            if !text.is_empty() {
                parts.push(text);
            }
            if let Some(arr) = content.as_array() {
                for item in arr {
                    let kind = item.get("type").and_then(Value::as_str).unwrap_or("");
                    let name = item.get("name").and_then(Value::as_str).unwrap_or("");
                    if matches!(kind, "toolCall" | "tool_use")
                        && matches!(name, "ask_user_question" | "request_user_input")
                    {
                        if let Some(q_text) = item
                            .get("arguments")
                            .or_else(|| item.get("input"))
                            .and_then(|a| a.get("questions"))
                            .and_then(format_questions_value)
                        {
                            parts.push(q_text);
                        }
                    }
                }
            }
            (!parts.is_empty()).then(|| TranscriptTurn {
                role: "assistant".to_owned(),
                text: parts.join("\n\n"),
                timestamp_ms: ts,
            })
        }
        _ => None,
    }
}
