use std::path::Path;
use std::time::Duration;

use rusqlite::types::ValueRef;
use rusqlite::{Connection, ErrorCode, OpenFlags};

use crate::timestamp::parse_iso8601_ms;
use crate::{degraded_output, parse_screen_footer, ProbeError, ProbeOutput, TranscriptTurn};

const MAX_SQLITE_TURNS: usize = 40;

/// Probes a SQLite transcript database in read-only mode (`?mode=ro`), degrading cleanly
/// to `fallback_screen` (`hc read`) when the database is busy, corrupt, or unrecognized.
///
/// # Errors
/// Returns [`ProbeError`] only when probing fails and `fallback_screen` is `None`.
pub fn probe_sqlite_readonly(
    db_path: &Path,
    fallback_screen: Option<&str>,
) -> Result<ProbeOutput, ProbeError> {
    match try_probe_sqlite(db_path) {
        Ok(turns) => Ok(ProbeOutput {
            turns,
            footer: fallback_screen.map(parse_screen_footer).unwrap_or_default(),
            degraded_to_hc_read: false,
        }),
        Err(err) => match fallback_screen {
            Some(screen) => {
                tracing::warn!(%err, path = %db_path.display(), "degrading sqlite probe to hc read");
                Ok(degraded_output(screen))
            }
            None => Err(err),
        },
    }
}

struct TranscriptSchema {
    table: &'static str,
    text_col: &'static str,
    ts_col: Option<&'static str>,
}

fn try_probe_sqlite(db_path: &Path) -> Result<Vec<TranscriptTurn>, ProbeError> {
    let uri = sqlite_readonly_uri(db_path);
    let flags =
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(&uri, flags).map_err(map_sqlite_error)?;
    conn.busy_timeout(Duration::from_millis(0))
        .map_err(map_sqlite_error)?;

    let tables = list_tables(&conn)?;
    let Some(schema) = pick_transcript_table(&conn, &tables)? else {
        return Err(ProbeError::SqliteCorrupt(
            "unrecognized sqlite transcript schema".into(),
        ));
    };

    let sql = match schema.ts_col {
        Some(ts) => format!(
            "SELECT role, {}, {ts} FROM {} ORDER BY rowid DESC LIMIT {MAX_SQLITE_TURNS}",
            schema.text_col, schema.table
        ),
        None => format!(
            "SELECT role, {}, NULL FROM {} ORDER BY rowid DESC LIMIT {MAX_SQLITE_TURNS}",
            schema.text_col, schema.table
        ),
    };

    let mut stmt = conn.prepare(&sql).map_err(map_sqlite_error)?;
    let mut rows = stmt.query([]).map_err(map_sqlite_error)?;
    let mut turns = Vec::new();
    while let Some(row) = rows.next().map_err(map_sqlite_error)? {
        let role_raw = value_to_string(row.get_ref(0).map_err(map_sqlite_error)?);
        let text = value_to_string(row.get_ref(1).map_err(map_sqlite_error)?);
        let timestamp_ms = value_to_timestamp_ms(row.get_ref(2).map_err(map_sqlite_error)?);
        if text.is_empty() {
            continue;
        }
        let role = match role_raw.trim().to_ascii_lowercase().as_str() {
            "agent" | "assistant" => "assistant".to_owned(),
            other if !other.is_empty() => other.to_owned(),
            _ => "assistant".to_owned(),
        };
        turns.push(TranscriptTurn {
            role,
            text,
            timestamp_ms,
        });
    }
    turns.reverse();
    Ok(turns)
}

fn list_tables(conn: &Connection) -> Result<Vec<String>, ProbeError> {
    let mut stmt = conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .map_err(map_sqlite_error)?;
    let mut rows = stmt.query([]).map_err(map_sqlite_error)?;
    let mut tables = Vec::new();
    while let Some(row) = rows.next().map_err(map_sqlite_error)? {
        let name: String = row.get(0).map_err(map_sqlite_error)?;
        tables.push(name);
    }
    Ok(tables)
}

fn pick_transcript_table(
    conn: &Connection,
    tables: &[String],
) -> Result<Option<TranscriptSchema>, ProbeError> {
    for candidate in ["turns", "messages", "items"] {
        if !tables.iter().any(|t| t == candidate) {
            continue;
        }
        let cols = table_columns(conn, candidate)?;
        if !cols.iter().any(|c| c == "role") {
            continue;
        }
        let text_col = ["text", "content"]
            .into_iter()
            .find(|name| cols.iter().any(|c| c == name));
        let Some(text_col) = text_col else {
            continue;
        };
        let ts_col = ["timestamp_ms", "created_at", "timestamp"]
            .into_iter()
            .find(|name| cols.iter().any(|c| c == name));
        return Ok(Some(TranscriptSchema {
            table: candidate,
            text_col,
            ts_col,
        }));
    }
    Ok(None)
}

fn table_columns(conn: &Connection, table: &str) -> Result<Vec<String>, ProbeError> {
    let sql = format!("PRAGMA table_info({table})");
    let mut stmt = conn.prepare(&sql).map_err(map_sqlite_error)?;
    let mut rows = stmt.query([]).map_err(map_sqlite_error)?;
    let mut cols = Vec::new();
    while let Some(row) = rows.next().map_err(map_sqlite_error)? {
        let name: String = row.get(1).map_err(map_sqlite_error)?;
        cols.push(name.to_ascii_lowercase());
    }
    Ok(cols)
}

fn sqlite_readonly_uri(path: &Path) -> String {
    let raw = path.to_string_lossy().replace('\\', "/");
    let mut encoded = String::with_capacity(raw.len());
    for byte in raw.bytes() {
        match byte {
            b'%' => encoded.push_str("%25"),
            b'?' => encoded.push_str("%3F"),
            b'#' => encoded.push_str("%23"),
            b' ' => encoded.push_str("%20"),
            _ => encoded.push(char::from(byte)),
        }
    }
    if !path.is_absolute() {
        format!("file:{encoded}?mode=ro")
    } else if encoded.starts_with('/') {
        format!("file://{encoded}?mode=ro")
    } else {
        format!("file:///{encoded}?mode=ro")
    }
}

fn value_to_string(val: ValueRef<'_>) -> String {
    match val {
        ValueRef::Text(bytes) => String::from_utf8_lossy(bytes).trim().to_owned(),
        ValueRef::Integer(n) => n.to_string(),
        ValueRef::Real(f) => f.to_string(),
        ValueRef::Blob(_) | ValueRef::Null => String::new(),
    }
}

fn value_to_timestamp_ms(val: ValueRef<'_>) -> Option<u64> {
    match val {
        ValueRef::Integer(n) => u64::try_from(n).ok(),
        ValueRef::Text(bytes) => {
            let s = std::str::from_utf8(bytes).ok()?.trim();
            s.parse::<u64>().ok().or_else(|| parse_iso8601_ms(s))
        }
        ValueRef::Real(_) | ValueRef::Blob(_) | ValueRef::Null => None,
    }
}

fn map_sqlite_error(err: rusqlite::Error) -> ProbeError {
    match &err {
        rusqlite::Error::SqliteFailure(ffi_err, _) => match ffi_err.code {
            ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked => ProbeError::SqliteBusy,
            ErrorCode::CannotOpen => ProbeError::Io(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                err.to_string(),
            )),
            ErrorCode::NotADatabase
            | ErrorCode::DatabaseCorrupt
            | ErrorCode::FileLockingProtocolFailed => ProbeError::SqliteCorrupt(err.to_string()),
            _ => ProbeError::SqliteCorrupt(err.to_string()),
        },
        _ => ProbeError::SqliteCorrupt(err.to_string()),
    }
}
