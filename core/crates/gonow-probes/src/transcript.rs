use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use serde_json::{Map, Value};

use crate::transcript_adapters::{
    push_agy_record, reduce_agy_record, reduce_codex_record, reduce_generic_record,
    reduce_omo_record,
};
use crate::{degraded_output, parse_screen_footer, AgentKind, ProbeError, ProbeOutput, TranscriptTurn};

const MAX_JSONL_READ_BYTES: u64 = 2 * 1024 * 1024;
const MAX_TURNS: usize = 40;

/// Probes a JSONL transcript file, degrading cleanly to `fallback_screen` (`hc read`)
/// when encountering I/O errors, truncated UTF-8, or malformed records.
///
/// # Errors
/// Returns [`ProbeError`] only when probing fails and `fallback_screen` is `None`.
pub fn probe_jsonl_with_fallback(
    path: &Path,
    kind: AgentKind,
    fallback_screen: Option<&str>,
) -> Result<ProbeOutput, ProbeError> {
    let bytes = match read_tail_bytes(path, MAX_JSONL_READ_BYTES) {
        Ok(data) => data,
        Err(err) => {
            return match fallback_screen {
                Some(screen) => {
                    tracing::warn!(%err, path = %path.display(), "degrading jsonl probe to hc read");
                    Ok(degraded_output(screen))
                }
                None => Err(err),
            };
        }
    };

    let text = match std::str::from_utf8(&bytes) {
        Ok(s) => s,
        Err(err) => {
            return match fallback_screen {
                Some(screen) => {
                    tracing::warn!(%err, path = %path.display(), "truncated utf-8 in jsonl; degrading to hc read");
                    Ok(degraded_output(screen))
                }
                None => Err(ProbeError::MalformedTranscript(format!("invalid utf-8: {err}"))),
            };
        }
    };

    let (turns, malformed_lines) = reduce_jsonl_lines(text.lines(), kind);
    let footer = fallback_screen.map(parse_screen_footer).unwrap_or_default();

    if malformed_lines > 0 && turns.is_empty() {
        return match fallback_screen {
            Some(screen) => {
                tracing::warn!(
                    malformed_lines,
                    path = %path.display(),
                    "corrupt jsonl with no valid turns; degrading to hc read"
                );
                Ok(degraded_output(screen))
            }
            None => Err(ProbeError::MalformedTranscript(format!(
                "{malformed_lines} malformed jsonl line(s)"
            ))),
        };
    }

    Ok(ProbeOutput {
        turns,
        footer,
        degraded_to_hc_read: malformed_lines > 0,
    })
}

/// Reduces parsed JSONL lines into normalized [`TranscriptTurn`] entries for `kind`.
///
/// Returns `(turns, malformed_line_count)` so callers can surface degradation cleanly.
#[must_use]
pub fn reduce_jsonl_lines<'a, I>(lines: I, kind: AgentKind) -> (Vec<TranscriptTurn>, usize)
where
    I: IntoIterator<Item = &'a str>,
{
    let mut records: Vec<Map<String, Value>> = Vec::new();
    let mut malformed = 0usize;

    for raw in lines {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        match serde_json::from_str::<Value>(trimmed) {
            Ok(Value::Object(obj)) => {
                if kind == AgentKind::Agy {
                    if !push_agy_record(&mut records, obj) {
                        continue;
                    }
                } else {
                    records.push(obj);
                }
            }
            Ok(_) | Err(_) => {
                malformed = malformed.saturating_add(1);
            }
        }
    }

    let mut turns = Vec::new();
    for obj in &records {
        let extracted = match kind {
            AgentKind::Agy => reduce_agy_record(obj).or_else(|| reduce_generic_record(obj)),
            AgentKind::Codex => reduce_codex_record(obj).or_else(|| reduce_generic_record(obj)),
            AgentKind::Omo => reduce_omo_record(obj).or_else(|| reduce_generic_record(obj)),
            AgentKind::Generic => reduce_generic_record(obj),
        };
        if let Some(turn) = extracted {
            if !turn.text.is_empty() {
                turns.push(turn);
            }
        }
    }

    if turns.len() > MAX_TURNS {
        let drop_count = turns.len().saturating_sub(MAX_TURNS);
        turns.drain(..drop_count);
    }
    (turns, malformed)
}

fn read_tail_bytes(path: &Path, max_bytes: u64) -> Result<Vec<u8>, ProbeError> {
    let mut file = File::open(path)?;
    let len = file.metadata()?.len();
    let truncated = len > max_bytes;
    if truncated {
        file.seek(SeekFrom::Start(len.saturating_sub(max_bytes)))?;
    }
    let mut buf = Vec::new();
    file.read_to_end(&mut buf)?;
    if truncated {
        if let Some(nl) = buf.iter().position(|&b| b == b'\n') {
            buf.drain(..nl.saturating_add(1));
        } else {
            buf.clear();
        }
    }
    Ok(buf)
}
