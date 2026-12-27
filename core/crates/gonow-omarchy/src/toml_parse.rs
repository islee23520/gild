//! Lenient `colors.toml` (quoted, bare, trailing-comment) and `shell.toml` parsing.

use std::collections::BTreeMap;

use crate::color::Rgb;
use crate::{OmarchyError, ThemeMode};

pub(crate) const MIN_FONT_BASE_SIZE: f64 = 8.0;
pub(crate) const MAX_FONT_BASE_SIZE: f64 = 32.0;

pub(crate) fn parse_colors_kv(src: &str) -> Result<BTreeMap<String, String>, OmarchyError> {
    let mut map = BTreeMap::new();
    for (idx, raw_line) in src.lines().enumerate() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') || (line.starts_with('[') && line.ends_with(']'))
        {
            continue;
        }
        let Some((raw_key, raw_val)) = line.split_once('=') else {
            return Err(OmarchyError::ParseToml(format!("line {}: missing '='", idx + 1)));
        };
        let key = raw_key
            .trim()
            .trim_matches('"')
            .trim_matches('\'')
            .to_ascii_lowercase();
        if key.is_empty() {
            return Err(OmarchyError::ParseToml(format!("line {}: empty key", idx + 1)));
        }
        map.insert(key, parse_value_token(raw_val.trim(), idx + 1)?);
    }
    Ok(map)
}

pub(crate) fn resolve_opt_color(
    kv: &BTreeMap<String, String>,
    keys: &[&str],
) -> Result<Option<Rgb>, OmarchyError> {
    for key in keys {
        if let Some(raw) = kv.get(*key) {
            let trimmed = raw.trim();
            let parsed = if trimmed.len() == 9 && trimmed.starts_with('#') {
                Rgb::from_hex(&trimmed[..7])?
            } else {
                Rgb::from_hex(trimmed)?
            };
            return Ok(Some(parsed));
        }
    }
    Ok(None)
}

pub(crate) fn resolve_mode(
    kv: &BTreeMap<String, String>,
    bg: Option<Rgb>,
) -> Result<ThemeMode, OmarchyError> {
    if let Some(raw) = kv.get("mode") {
        return match raw.to_ascii_lowercase().as_str() {
            "dark" => Ok(ThemeMode::Dark),
            "light" => Ok(ThemeMode::Light),
            other => Err(OmarchyError::ParseToml(format!("unsupported theme mode: {other}"))),
        };
    }
    Ok(if bg.is_some_and(|c| c.relative_luminance() >= 0.18) {
        ThemeMode::Light
    } else {
        ThemeMode::Dark
    })
}

pub(crate) fn parse_shell_font_base_size(shell_toml: &str) -> Result<Option<f64>, OmarchyError> {
    let table: toml::Table = toml::from_str(shell_toml)
        .map_err(|e| OmarchyError::ParseToml(format!("shell.toml: {e}")))?;
    let Some(font_table) = table.get("font").and_then(toml::Value::as_table) else {
        return Ok(None);
    };
    let Some(raw) = font_table
        .get("base-size")
        .or_else(|| font_table.get("base_size"))
    else {
        return Ok(None);
    };
    let parsed = match raw {
        toml::Value::Float(v) => Some(*v),
        toml::Value::Integer(v) => i32::try_from(*v).ok().map(f64::from),
        _ => None,
    };
    Ok(parsed.map(|v| v.clamp(MIN_FONT_BASE_SIZE, MAX_FONT_BASE_SIZE)))
}

fn parse_value_token(val: &str, line_no: usize) -> Result<String, OmarchyError> {
    if let Some(rest) = val.strip_prefix('"') {
        return parse_quoted_token(rest, '"', line_no);
    }
    if let Some(rest) = val.strip_prefix('\'') {
        return parse_quoted_token(rest, '\'', line_no);
    }
    if let Some(hex_body) = val.strip_prefix('#') {
        let hex_len = hex_body.bytes().take_while(u8::is_ascii_hexdigit).count();
        let trailing = val[hex_len + 1..].trim();
        if !trailing.is_empty() && !trailing.starts_with('#') {
            return Err(OmarchyError::ParseToml(format!(
                "line {line_no}: unexpected `{trailing}`"
            )));
        }
        return Ok(val[..=hex_len].to_owned());
    }
    let bare = val.split('#').next().unwrap_or("").trim();
    if bare.is_empty() {
        return Err(OmarchyError::ParseToml(format!("line {line_no}: empty value")));
    }
    Ok(bare.to_owned())
}

fn parse_quoted_token(rest: &str, quote: char, line_no: usize) -> Result<String, OmarchyError> {
    let Some(end) = rest.find(quote) else {
        return Err(OmarchyError::ParseToml(format!("line {line_no}: unterminated string")));
    };
    let trailing = rest[end + 1..].trim();
    if !trailing.is_empty() && !trailing.starts_with('#') {
        return Err(OmarchyError::ParseToml(format!(
            "line {line_no}: unexpected `{trailing}`"
        )));
    }
    Ok(rest[..end].trim().to_owned())
}
