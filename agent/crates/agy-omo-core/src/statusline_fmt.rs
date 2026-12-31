//! Formatting, width measurement, prefs/cache path resolution, and detached probe spawning.

use serde_json::Value;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
#[cfg(not(windows))]
use std::process::{Command, Stdio};

pub const RESET: &str = "\x1b[0m";
pub const DIM: &str = "\x1b[2m";
pub const GREEN: &str = "\x1b[32m";
pub const YELLOW: &str = "\x1b[33m";
pub const RED: &str = "\x1b[31m";
pub const CYAN: &str = "\x1b[36m";
pub const MAGENTA: &str = "\x1b[35m";
pub const PIPE_SEP: &str = " \x1b[2m│\x1b[0m ";
pub const DOT_SEP: &str = " \x1b[2m·\x1b[0m ";

pub fn home_dir() -> PathBuf {
    for key in ["HOME", "USERPROFILE"] {
        if let Ok(v) = std::env::var(key) {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed);
            }
        }
    }
    PathBuf::from(".")
}

pub fn prefs_path() -> PathBuf {
    if let Ok(v) = std::env::var("OMO_STATUSLINE_PREFS_PATH") {
        let t = v.trim();
        if !t.is_empty() {
            return PathBuf::from(t);
        }
    }
    home_dir()
        .join(".gemini")
        .join("antigravity-cli")
        .join("statusline-prefs.json")
}

pub fn cli_dir() -> PathBuf {
    prefs_path().parent().map_or_else(
        || home_dir().join(".gemini").join("antigravity-cli"),
        Path::to_path_buf,
    )
}

pub fn snapshot_path() -> PathBuf {
    if let Ok(v) = std::env::var("OMO_STATUSLINE_SNAPSHOT_PATH") {
        let t = v.trim();
        if !t.is_empty() {
            return PathBuf::from(t);
        }
    }
    cli_dir().join("statusline-last.json")
}

pub fn settings_path() -> PathBuf {
    if let Ok(v) = std::env::var("OMO_AGY_SETTINGS_PATH") {
        let t = v.trim();
        if !t.is_empty() {
            return PathBuf::from(t);
        }
    }
    cli_dir().join("settings.json")
}

pub fn cache_path(env_key: &str, filename: &str) -> PathBuf {
    if let Ok(v) = std::env::var(env_key) {
        let t = v.trim();
        if !t.is_empty() {
            return PathBuf::from(t);
        }
    }
    cli_dir().join("cache").join(filename)
}

pub fn no_color() -> bool {
    if let Ok(v) = std::env::var("NO_COLOR")
        && !v.trim().is_empty()
    {
        return true;
    }
    std::env::var("TERM").is_ok_and(|t| t == "dumb")
}

pub fn read_json_file(path: &Path) -> Option<Value> {
    let raw = fs::read_to_string(path).ok()?;
    let trimmed = raw.strip_prefix('\u{feff}').unwrap_or(&raw);
    if trimmed.trim().is_empty() {
        return None;
    }
    serde_json::from_str(trimmed).ok()
}

pub fn strip_jsonc_comments(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut i = 0usize;
    let mut in_str = false;
    let mut esc = false;
    while i < bytes.len() {
        let b = bytes[i];
        if in_str {
            out.push(char::from(b));
            if esc {
                esc = false;
            } else if b == b'\\' {
                esc = true;
            } else if b == b'"' {
                in_str = false;
            }
            i += 1;
            continue;
        }
        if b == b'"' {
            in_str = true;
            out.push('"');
            i += 1;
        } else if b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'/' {
            i += 2;
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
        } else if b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(bytes.len());
        } else {
            out.push(char::from(b));
            i += 1;
        }
    }
    out
}

pub fn disabled_harnesses() -> HashSet<String> {
    let mut out = HashSet::new();
    let cfg_path = std::env::var("OMO_AGY_CONFIG_PATH")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map_or_else(
            || home_dir().join(".omo").join("agy-omo.jsonc"),
            PathBuf::from,
        );
    let Ok(raw) = fs::read_to_string(cfg_path) else {
        return out;
    };
    let clean = strip_jsonc_comments(raw.strip_prefix('\u{feff}').unwrap_or(&raw));
    let Ok(val) = serde_json::from_str::<Value>(&clean) else {
        return out;
    };
    let arr = val
        .get("cross_harness")
        .and_then(|c| c.get("disabled_harnesses"))
        .and_then(Value::as_array);
    if let Some(items) = arr {
        for item in items {
            if let Some(s) = item.as_str() {
                let low = s.trim().to_ascii_lowercase();
                if !low.is_empty() {
                    out.insert(low);
                }
            }
        }
    }
    out
}

pub fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\x1b' && chars.peek() == Some(&'[') {
            let _ = chars.next();
            for c in chars.by_ref() {
                if c == 'm' || c.is_ascii_alphabetic() {
                    break;
                }
            }
            continue;
        }
        out.push(ch);
    }
    out
}

// Unicode 16.0 zero-width ranges (combining != 0 or category in Mn/Me/Cf) for cp >= 0x80,
// matching Python statusline_prefs._char_width. Checked before WIDE_RANGES.
const ZERO_WIDTH_RANGES: &[(u32, u32)] = &[
    (0x00AD, 0x00AD),
    (0x0300, 0x036F),
    (0x0483, 0x0489),
    (0x0591, 0x05BD),
    (0x05BF, 0x05BF),
    (0x05C1, 0x05C2),
    (0x05C4, 0x05C5),
    (0x05C7, 0x05C7),
    (0x0600, 0x0605),
    (0x0610, 0x061A),
    (0x061C, 0x061C),
    (0x064B, 0x065F),
    (0x0670, 0x0670),
    (0x06D6, 0x06DD),
    (0x06DF, 0x06E4),
    (0x06E7, 0x06E8),
    (0x06EA, 0x06ED),
    (0x070F, 0x070F),
    (0x0711, 0x0711),
    (0x0730, 0x074A),
    (0x07A6, 0x07B0),
    (0x07EB, 0x07F3),
    (0x07FD, 0x07FD),
    (0x0816, 0x0819),
    (0x081B, 0x0823),
    (0x0825, 0x0827),
    (0x0829, 0x082D),
    (0x0859, 0x085B),
    (0x0890, 0x0891),
    (0x0897, 0x089F),
    (0x08CA, 0x0902),
    (0x093A, 0x093A),
    (0x093C, 0x093C),
    (0x0941, 0x0948),
    (0x094D, 0x094D),
    (0x0951, 0x0957),
    (0x0962, 0x0963),
    (0x0981, 0x0981),
    (0x09BC, 0x09BC),
    (0x09C1, 0x09C4),
    (0x09CD, 0x09CD),
    (0x09E2, 0x09E3),
    (0x09FE, 0x09FE),
    (0x0A01, 0x0A02),
    (0x0A3C, 0x0A3C),
    (0x0A41, 0x0A42),
    (0x0A47, 0x0A48),
    (0x0A4B, 0x0A4D),
    (0x0A51, 0x0A51),
    (0x0A70, 0x0A71),
    (0x0A75, 0x0A75),
    (0x0A81, 0x0A82),
    (0x0ABC, 0x0ABC),
    (0x0AC1, 0x0AC5),
    (0x0AC7, 0x0AC8),
    (0x0ACD, 0x0ACD),
    (0x0AE2, 0x0AE3),
    (0x0AFA, 0x0AFF),
    (0x0B01, 0x0B01),
    (0x0B3C, 0x0B3C),
    (0x0B3F, 0x0B3F),
    (0x0B41, 0x0B44),
    (0x0B4D, 0x0B4D),
    (0x0B55, 0x0B56),
    (0x0B62, 0x0B63),
    (0x0B82, 0x0B82),
    (0x0BC0, 0x0BC0),
    (0x0BCD, 0x0BCD),
    (0x0C00, 0x0C00),
    (0x0C04, 0x0C04),
    (0x0C3C, 0x0C3C),
    (0x0C3E, 0x0C40),
    (0x0C46, 0x0C48),
    (0x0C4A, 0x0C4D),
    (0x0C55, 0x0C56),
    (0x0C62, 0x0C63),
    (0x0C81, 0x0C81),
    (0x0CBC, 0x0CBC),
    (0x0CBF, 0x0CBF),
    (0x0CC6, 0x0CC6),
    (0x0CCC, 0x0CCD),
    (0x0CE2, 0x0CE3),
    (0x0D00, 0x0D01),
    (0x0D3B, 0x0D3C),
    (0x0D41, 0x0D44),
    (0x0D4D, 0x0D4D),
    (0x0D62, 0x0D63),
    (0x0D81, 0x0D81),
    (0x0DCA, 0x0DCA),
    (0x0DD2, 0x0DD4),
    (0x0DD6, 0x0DD6),
    (0x0E31, 0x0E31),
    (0x0E34, 0x0E3A),
    (0x0E47, 0x0E4E),
    (0x0EB1, 0x0EB1),
    (0x0EB4, 0x0EBC),
    (0x0EC8, 0x0ECE),
    (0x0F18, 0x0F19),
    (0x0F35, 0x0F35),
    (0x0F37, 0x0F37),
    (0x0F39, 0x0F39),
    (0x0F71, 0x0F7E),
    (0x0F80, 0x0F84),
    (0x0F86, 0x0F87),
    (0x0F8D, 0x0F97),
    (0x0F99, 0x0FBC),
    (0x0FC6, 0x0FC6),
    (0x102D, 0x1030),
    (0x1032, 0x1037),
    (0x1039, 0x103A),
    (0x103D, 0x103E),
    (0x1058, 0x1059),
    (0x105E, 0x1060),
    (0x1071, 0x1074),
    (0x1082, 0x1082),
    (0x1085, 0x1086),
    (0x108D, 0x108D),
    (0x109D, 0x109D),
    (0x135D, 0x135F),
    (0x1712, 0x1715),
    (0x1732, 0x1734),
    (0x1752, 0x1753),
    (0x1772, 0x1773),
    (0x17B4, 0x17B5),
    (0x17B7, 0x17BD),
    (0x17C6, 0x17C6),
    (0x17C9, 0x17D3),
    (0x17DD, 0x17DD),
    (0x180B, 0x180F),
    (0x1885, 0x1886),
    (0x18A9, 0x18A9),
    (0x1920, 0x1922),
    (0x1927, 0x1928),
    (0x1932, 0x1932),
    (0x1939, 0x193B),
    (0x1A17, 0x1A18),
    (0x1A1B, 0x1A1B),
    (0x1A56, 0x1A56),
    (0x1A58, 0x1A5E),
    (0x1A60, 0x1A60),
    (0x1A62, 0x1A62),
    (0x1A65, 0x1A6C),
    (0x1A73, 0x1A7C),
    (0x1A7F, 0x1A7F),
    (0x1AB0, 0x1ACE),
    (0x1B00, 0x1B03),
    (0x1B34, 0x1B34),
    (0x1B36, 0x1B3A),
    (0x1B3C, 0x1B3C),
    (0x1B42, 0x1B42),
    (0x1B44, 0x1B44),
    (0x1B6B, 0x1B73),
    (0x1B80, 0x1B81),
    (0x1BA2, 0x1BA5),
    (0x1BA8, 0x1BAD),
    (0x1BE6, 0x1BE6),
    (0x1BE8, 0x1BE9),
    (0x1BED, 0x1BED),
    (0x1BEF, 0x1BF3),
    (0x1C2C, 0x1C33),
    (0x1C36, 0x1C37),
    (0x1CD0, 0x1CD2),
    (0x1CD4, 0x1CE0),
    (0x1CE2, 0x1CE8),
    (0x1CED, 0x1CED),
    (0x1CF4, 0x1CF4),
    (0x1CF8, 0x1CF9),
    (0x1DC0, 0x1DFF),
    (0x200B, 0x200F),
    (0x202A, 0x202E),
    (0x2060, 0x2064),
    (0x2066, 0x206F),
    (0x20D0, 0x20F0),
    (0x2CEF, 0x2CF1),
    (0x2D7F, 0x2D7F),
    (0x2DE0, 0x2DFF),
    (0x302A, 0x302F),
    (0x3099, 0x309A),
    (0xA66F, 0xA672),
    (0xA674, 0xA67D),
    (0xA69E, 0xA69F),
    (0xA6F0, 0xA6F1),
    (0xA802, 0xA802),
    (0xA806, 0xA806),
    (0xA80B, 0xA80B),
    (0xA825, 0xA826),
    (0xA82C, 0xA82C),
    (0xA8C4, 0xA8C5),
    (0xA8E0, 0xA8F1),
    (0xA8FF, 0xA8FF),
    (0xA926, 0xA92D),
    (0xA947, 0xA951),
    (0xA953, 0xA953),
    (0xA980, 0xA982),
    (0xA9B3, 0xA9B3),
    (0xA9B6, 0xA9B9),
    (0xA9BC, 0xA9BD),
    (0xA9C0, 0xA9C0),
    (0xA9E5, 0xA9E5),
    (0xAA29, 0xAA2E),
    (0xAA31, 0xAA32),
    (0xAA35, 0xAA36),
    (0xAA43, 0xAA43),
    (0xAA4C, 0xAA4C),
    (0xAA7C, 0xAA7C),
    (0xAAB0, 0xAAB0),
    (0xAAB2, 0xAAB4),
    (0xAAB7, 0xAAB8),
    (0xAABE, 0xAABF),
    (0xAAC1, 0xAAC1),
    (0xAAEC, 0xAAED),
    (0xAAF6, 0xAAF6),
    (0xABE5, 0xABE5),
    (0xABE8, 0xABE8),
    (0xABED, 0xABED),
    (0xFB1E, 0xFB1E),
    (0xFE00, 0xFE0F),
    (0xFE20, 0xFE2F),
    (0xFEFF, 0xFEFF),
    (0xFFF9, 0xFFFB),
    (0x101FD, 0x101FD),
    (0x102E0, 0x102E0),
    (0x10376, 0x1037A),
    (0x10A01, 0x10A03),
    (0x10A05, 0x10A06),
    (0x10A0C, 0x10A0F),
    (0x10A38, 0x10A3A),
    (0x10A3F, 0x10A3F),
    (0x10AE5, 0x10AE6),
    (0x10D24, 0x10D27),
    (0x10D69, 0x10D6D),
    (0x10EAB, 0x10EAC),
    (0x10EFC, 0x10EFF),
    (0x10F46, 0x10F50),
    (0x10F82, 0x10F85),
    (0x11001, 0x11001),
    (0x11038, 0x11046),
    (0x11070, 0x11070),
    (0x11073, 0x11074),
    (0x1107F, 0x11081),
    (0x110B3, 0x110B6),
    (0x110B9, 0x110BA),
    (0x110BD, 0x110BD),
    (0x110C2, 0x110C2),
    (0x110CD, 0x110CD),
    (0x11100, 0x11102),
    (0x11127, 0x1112B),
    (0x1112D, 0x11134),
    (0x11173, 0x11173),
    (0x11180, 0x11181),
    (0x111B6, 0x111BE),
    (0x111C0, 0x111C0),
    (0x111C9, 0x111CC),
    (0x111CF, 0x111CF),
    (0x1122F, 0x11231),
    (0x11234, 0x11237),
    (0x1123E, 0x1123E),
    (0x11241, 0x11241),
    (0x112DF, 0x112DF),
    (0x112E3, 0x112EA),
    (0x11300, 0x11301),
    (0x1133B, 0x1133C),
    (0x11340, 0x11340),
    (0x1134D, 0x1134D),
    (0x11366, 0x1136C),
    (0x11370, 0x11374),
    (0x113BB, 0x113C0),
    (0x113CE, 0x113D0),
    (0x113D2, 0x113D2),
    (0x113E1, 0x113E2),
    (0x11438, 0x1143F),
    (0x11442, 0x11444),
    (0x11446, 0x11446),
    (0x1145E, 0x1145E),
    (0x114B3, 0x114B8),
    (0x114BA, 0x114BA),
    (0x114BF, 0x114C0),
    (0x114C2, 0x114C3),
    (0x115B2, 0x115B5),
    (0x115BC, 0x115BD),
    (0x115BF, 0x115C0),
    (0x115DC, 0x115DD),
    (0x11633, 0x1163A),
    (0x1163D, 0x1163D),
    (0x1163F, 0x11640),
    (0x116AB, 0x116AB),
    (0x116AD, 0x116AD),
    (0x116B0, 0x116B7),
    (0x1171D, 0x1171D),
    (0x1171F, 0x1171F),
    (0x11722, 0x11725),
    (0x11727, 0x1172B),
    (0x1182F, 0x11837),
    (0x11839, 0x1183A),
    (0x1193B, 0x1193E),
    (0x11943, 0x11943),
    (0x119D4, 0x119D7),
    (0x119DA, 0x119DB),
    (0x119E0, 0x119E0),
    (0x11A01, 0x11A0A),
    (0x11A33, 0x11A38),
    (0x11A3B, 0x11A3E),
    (0x11A47, 0x11A47),
    (0x11A51, 0x11A56),
    (0x11A59, 0x11A5B),
    (0x11A8A, 0x11A96),
    (0x11A98, 0x11A99),
    (0x11C30, 0x11C36),
    (0x11C38, 0x11C3D),
    (0x11C3F, 0x11C3F),
    (0x11C92, 0x11CA7),
    (0x11CAA, 0x11CB0),
    (0x11CB2, 0x11CB3),
    (0x11CB5, 0x11CB6),
    (0x11D31, 0x11D36),
    (0x11D3A, 0x11D3A),
    (0x11D3C, 0x11D3D),
    (0x11D3F, 0x11D45),
    (0x11D47, 0x11D47),
    (0x11D90, 0x11D91),
    (0x11D95, 0x11D95),
    (0x11D97, 0x11D97),
    (0x11EF3, 0x11EF4),
    (0x11F00, 0x11F01),
    (0x11F36, 0x11F3A),
    (0x11F40, 0x11F42),
    (0x11F5A, 0x11F5A),
    (0x13430, 0x13440),
    (0x13447, 0x13455),
    (0x1611E, 0x16129),
    (0x1612D, 0x1612F),
    (0x16AF0, 0x16AF4),
    (0x16B30, 0x16B36),
    (0x16F4F, 0x16F4F),
    (0x16F8F, 0x16F92),
    (0x16FE4, 0x16FE4),
    (0x16FF0, 0x16FF1),
    (0x1BC9D, 0x1BC9E),
    (0x1BCA0, 0x1BCA3),
    (0x1CF00, 0x1CF2D),
    (0x1CF30, 0x1CF46),
    (0x1D165, 0x1D169),
    (0x1D16D, 0x1D182),
    (0x1D185, 0x1D18B),
    (0x1D1AA, 0x1D1AD),
    (0x1D242, 0x1D244),
    (0x1DA00, 0x1DA36),
    (0x1DA3B, 0x1DA6C),
    (0x1DA75, 0x1DA75),
    (0x1DA84, 0x1DA84),
    (0x1DA9B, 0x1DA9F),
    (0x1DAA1, 0x1DAAF),
    (0x1E000, 0x1E006),
    (0x1E008, 0x1E018),
    (0x1E01B, 0x1E021),
    (0x1E023, 0x1E024),
    (0x1E026, 0x1E02A),
    (0x1E08F, 0x1E08F),
    (0x1E130, 0x1E136),
    (0x1E2AE, 0x1E2AE),
    (0x1E2EC, 0x1E2EF),
    (0x1E4EC, 0x1E4EF),
    (0x1E5EE, 0x1E5EF),
    (0x1E8D0, 0x1E8D6),
    (0x1E944, 0x1E94A),
    (0xE0001, 0xE0001),
    (0xE0020, 0xE007F),
    (0xE0100, 0xE01EF),
];

// Unicode 16.0 East Asian Width W/F ranges for cp >= 0x80 (includes U+2600..=U+27BF W symbols).
const WIDE_RANGES: &[(u32, u32)] = &[
    (0x1100, 0x115F),
    (0x231A, 0x231B),
    (0x2329, 0x232A),
    (0x23E9, 0x23EC),
    (0x23F0, 0x23F0),
    (0x23F3, 0x23F3),
    (0x25FD, 0x25FE),
    (0x2614, 0x2615),
    (0x2630, 0x2637),
    (0x2648, 0x2653),
    (0x267F, 0x267F),
    (0x268A, 0x268F),
    (0x2693, 0x2693),
    (0x26A1, 0x26A1),
    (0x26AA, 0x26AB),
    (0x26BD, 0x26BE),
    (0x26C4, 0x26C5),
    (0x26CE, 0x26CE),
    (0x26D4, 0x26D4),
    (0x26EA, 0x26EA),
    (0x26F2, 0x26F3),
    (0x26F5, 0x26F5),
    (0x26FA, 0x26FA),
    (0x26FD, 0x26FD),
    (0x2705, 0x2705),
    (0x270A, 0x270B),
    (0x2728, 0x2728),
    (0x274C, 0x274C),
    (0x274E, 0x274E),
    (0x2753, 0x2755),
    (0x2757, 0x2757),
    (0x2795, 0x2797),
    (0x27B0, 0x27B0),
    (0x27BF, 0x27BF),
    (0x2B1B, 0x2B1C),
    (0x2B50, 0x2B50),
    (0x2B55, 0x2B55),
    (0x2E80, 0x2E99),
    (0x2E9B, 0x2EF3),
    (0x2F00, 0x2FD5),
    (0x2FF0, 0x3029),
    (0x3030, 0x303E),
    (0x3041, 0x3096),
    (0x309B, 0x30FF),
    (0x3105, 0x312F),
    (0x3131, 0x318E),
    (0x3190, 0x31E5),
    (0x31EF, 0x321E),
    (0x3220, 0x3247),
    (0x3250, 0xA48C),
    (0xA490, 0xA4C6),
    (0xA960, 0xA97C),
    (0xAC00, 0xD7A3),
    (0xF900, 0xFAFF),
    (0xFE10, 0xFE19),
    (0xFE30, 0xFE52),
    (0xFE54, 0xFE66),
    (0xFE68, 0xFE6B),
    (0xFF01, 0xFF60),
    (0xFFE0, 0xFFE6),
    (0x16FE0, 0x16FE3),
    (0x17000, 0x187F7),
    (0x18800, 0x18CD5),
    (0x18CFF, 0x18D08),
    (0x1AFF0, 0x1AFF3),
    (0x1AFF5, 0x1AFFB),
    (0x1AFFD, 0x1AFFE),
    (0x1B000, 0x1B122),
    (0x1B132, 0x1B132),
    (0x1B150, 0x1B152),
    (0x1B155, 0x1B155),
    (0x1B164, 0x1B167),
    (0x1B170, 0x1B2FB),
    (0x1D300, 0x1D356),
    (0x1D360, 0x1D376),
    (0x1F004, 0x1F004),
    (0x1F0CF, 0x1F0CF),
    (0x1F18E, 0x1F18E),
    (0x1F191, 0x1F19A),
    (0x1F200, 0x1F202),
    (0x1F210, 0x1F23B),
    (0x1F240, 0x1F248),
    (0x1F250, 0x1F251),
    (0x1F260, 0x1F265),
    (0x1F300, 0x1F320),
    (0x1F32D, 0x1F335),
    (0x1F337, 0x1F37C),
    (0x1F37E, 0x1F393),
    (0x1F3A0, 0x1F3CA),
    (0x1F3CF, 0x1F3D3),
    (0x1F3E0, 0x1F3F0),
    (0x1F3F4, 0x1F3F4),
    (0x1F3F8, 0x1F43E),
    (0x1F440, 0x1F440),
    (0x1F442, 0x1F4FC),
    (0x1F4FF, 0x1F53D),
    (0x1F54B, 0x1F54E),
    (0x1F550, 0x1F567),
    (0x1F57A, 0x1F57A),
    (0x1F595, 0x1F596),
    (0x1F5A4, 0x1F5A4),
    (0x1F5FB, 0x1F64F),
    (0x1F680, 0x1F6C5),
    (0x1F6CC, 0x1F6CC),
    (0x1F6D0, 0x1F6D2),
    (0x1F6D5, 0x1F6D7),
    (0x1F6DC, 0x1F6DF),
    (0x1F6EB, 0x1F6EC),
    (0x1F6F4, 0x1F6FC),
    (0x1F7E0, 0x1F7EB),
    (0x1F7F0, 0x1F7F0),
    (0x1F90C, 0x1F93A),
    (0x1F93C, 0x1F945),
    (0x1F947, 0x1F9FF),
    (0x1FA70, 0x1FA7C),
    (0x1FA80, 0x1FA89),
    (0x1FA8F, 0x1FAC6),
    (0x1FACE, 0x1FADC),
    (0x1FADF, 0x1FAE9),
    (0x1FAF0, 0x1FAF8),
    (0x20000, 0x2FFFD),
    (0x30000, 0x3FFFD),
];

fn in_ranges(cp: u32, ranges: &[(u32, u32)]) -> bool {
    ranges
        .binary_search_by(|&(lo, hi)| {
            if hi < cp {
                std::cmp::Ordering::Less
            } else if lo > cp {
                std::cmp::Ordering::Greater
            } else {
                std::cmp::Ordering::Equal
            }
        })
        .is_ok()
}

fn char_width(ch: char) -> usize {
    let cp = u32::from(ch);
    if cp < 0x20 || cp == 0x7f {
        return 0;
    }
    if cp < 0x7f {
        return 1;
    }
    if in_ranges(cp, ZERO_WIDTH_RANGES) {
        0
    } else if in_ranges(cp, WIDE_RANGES) {
        2
    } else {
        1
    }
}

pub fn vis_width(text: &str) -> usize {
    strip_ansi(text).chars().map(char_width).sum()
}

pub fn vis_trunc(text: &str, max_cols: usize) -> String {
    let limit = max_cols.max(1);
    if vis_width(text) <= limit {
        return text.to_owned();
    }
    let mut out = String::new();
    let mut vis = 0usize;
    let mut has_ansi = false;
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\x1b' && chars.peek() == Some(&'[') {
            has_ansi = true;
            out.push(ch);
            if let Some(br) = chars.next() {
                out.push(br);
            }
            for c in chars.by_ref() {
                out.push(c);
                if c == 'm' || c.is_ascii_alphabetic() {
                    break;
                }
            }
            continue;
        }
        let cw = char_width(ch);
        if vis + cw > limit.saturating_sub(1) {
            break;
        }
        out.push(ch);
        vis += cw;
    }
    out.push('…');
    if has_ansi {
        out.push_str(RESET);
    }
    out
}

pub fn jround(val: f64) -> i64 {
    if !val.is_finite() {
        return 0;
    }
    let rounded = if val >= 0.0 {
        (val + 0.5).floor()
    } else {
        -((-val) + 0.5).floor()
    };
    #[allow(clippy::cast_possible_truncation)]
    let out = rounded as i64;
    out
}

pub fn fmt_tok(val: f64) -> String {
    if val >= 1_000_000.0 {
        let tenths = jround(val / 100_000.0);
        if tenths % 10 == 0 {
            format!("{}M", tenths / 10)
        } else {
            format!("{}.{}M", tenths / 10, (tenths % 10).abs())
        }
    } else if val >= 1_000.0 {
        format!("{}k", jround(val / 1_000.0))
    } else {
        format!("{}", jround(val))
    }
}

pub fn fmt_usd(val: f64) -> String {
    let cents = jround(val * 100.0).max(0);
    format!("{}.{:02}", cents / 100, cents % 100)
}

pub fn fmt_dur(sec: f64) -> String {
    let s = if sec.is_finite() && sec > 0.0 {
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        {
            sec.floor() as u64
        }
    } else {
        0
    };
    if s >= 86_400 {
        format!("{}d{}h", s / 86_400, (s % 86_400) / 3_600)
    } else if s >= 3_600 {
        format!("{}h{}m", s / 3_600, (s % 3_600) / 60)
    } else {
        let mins = if sec.is_finite() && sec > 0.0 {
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            {
                (sec / 60.0).ceil().max(1.0) as u64
            }
        } else {
            1
        };
        format!("{mins}m")
    }
}

pub fn pct_rem_color(p: i64) -> &'static str {
    if p < 20 {
        RED
    } else if p < 50 {
        YELLOW
    } else {
        GREEN
    }
}

pub fn pct_used_color(p: f64) -> &'static str {
    if p >= 85.0 {
        RED
    } else if p >= 60.0 {
        YELLOW
    } else {
        GREEN
    }
}

pub fn bar_width_for(mode: &str, avail: usize, override_w: usize) -> usize {
    if matches!(mode, "bars" | "detail") && override_w > 0 {
        return override_w.clamp(1, 12);
    }
    if mode == "bars" {
        if avail >= 92 {
            5
        } else if avail >= 74 {
            4
        } else if avail >= 52 {
            3
        } else {
            0
        }
    } else if mode == "detail" {
        if avail >= 92 {
            8
        } else if avail >= 68 {
            6
        } else if avail >= 48 {
            4
        } else {
            3
        }
    } else {
        0
    }
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = y - i64::from(m <= 2);
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn max_days_in_month(y: i64, m: i64) -> i64 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            let leap = (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0);
            if leap { 29 } else { 28 }
        }
        _ => 0,
    }
}

fn parse_iso_timestamp(text: &str) -> Option<f64> {
    if !text.is_ascii() || text.len() < 19 {
        return None;
    }
    let b = text.as_bytes();
    if b[4] != b'-'
        || b[7] != b'-'
        || !matches!(b[10], b'T' | b't' | b' ')
        || b[13] != b':'
        || b[16] != b':'
    {
        return None;
    }
    let year: i64 = text.get(0..4)?.parse().ok()?;
    let month: i64 = text.get(5..7)?.parse().ok()?;
    let day: i64 = text.get(8..10)?.parse().ok()?;
    let hour: i64 = text.get(11..13)?.parse().ok()?;
    let min: i64 = text.get(14..16)?.parse().ok()?;
    let sec: i64 = text.get(17..19)?.parse().ok()?;
    if !(1970..=9999).contains(&year)
        || !(1..=12).contains(&month)
        || day < 1
        || day > max_days_in_month(year, month)
        || !(0..=23).contains(&hour)
        || !(0..=59).contains(&min)
        || !(0..=59).contains(&sec)
    {
        return None;
    }
    let mut idx = 19usize;
    let mut frac = 0.0_f64;
    if b.get(idx) == Some(&b'.') {
        idx += 1;
        let start = idx;
        while idx < b.len() && b[idx].is_ascii_digit() {
            idx += 1;
        }
        if idx == start {
            return None;
        }
        let frac_str = format!("0.{}", text.get(start..idx)?);
        frac = frac_str.parse::<f64>().ok().filter(|v| v.is_finite())?;
    }
    let tz_offset: i64 = if idx == b.len() || (matches!(b[idx], b'Z' | b'z') && idx + 1 == b.len())
    {
        0
    } else if matches!(b[idx], b'+' | b'-') {
        let sign: i64 = if b[idx] == b'+' { 1 } else { -1 };
        let tz = text.get(idx + 1..)?;
        let (tz_hour_str, tz_min_str) = if tz.len() == 5 && tz.as_bytes()[2] == b':' {
            (tz.get(0..2)?, tz.get(3..5)?)
        } else if tz.len() == 4 {
            (tz.get(0..2)?, tz.get(2..4)?)
        } else if tz.len() == 2 {
            (tz.get(0..2)?, "00")
        } else {
            return None;
        };
        let th: i64 = tz_hour_str.parse().ok()?;
        let tm: i64 = tz_min_str.parse().ok()?;
        if !(0..=23).contains(&th) || !(0..=59).contains(&tm) {
            return None;
        }
        sign * (th * 3_600 + tm * 60)
    } else {
        return None;
    };
    let days = days_from_civil(year, month, day);
    #[allow(clippy::cast_precision_loss)]
    let epoch = (days * 86_400 + hour * 3_600 + min * 60 + sec - tz_offset) as f64 + frac;
    (epoch.is_finite() && epoch > 0.0).then_some(epoch)
}

pub fn parse_epoch_secs(val: &Value) -> Option<f64> {
    let norm = |num: f64| -> Option<f64> {
        if !num.is_finite() {
            return None;
        }
        if num > 1e12 {
            Some(num / 1000.0)
        } else if num > 0.0 {
            Some(num)
        } else {
            None
        }
    };
    match val {
        Value::Number(n) => n.as_f64().and_then(norm),
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return None;
            }
            if let Ok(num) = trimmed.parse::<f64>() {
                return norm(num);
            }
            parse_iso_timestamp(trimmed)
        }
        _ => None,
    }
}

pub fn window_seconds_for(label: &str, window_minutes: Option<f64>) -> f64 {
    if let Some(wm) = window_minutes
        && wm.is_finite()
        && wm > 0.0
    {
        return wm * 60.0;
    }
    let k = label.trim().to_ascii_lowercase();
    if k == "5h" || k == "five_hour" || k.ends_with("-5h") || k.ends_with("_5h") {
        18_000.0
    } else if k == "7d"
        || k == "weekly"
        || k == "seven_day"
        || k.ends_with("-weekly")
        || k.ends_with("-7d")
        || k.ends_with("_weekly")
        || k.ends_with("_7d")
    {
        604_800.0
    } else {
        0.0
    }
}

#[allow(
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss
)]
pub fn render_bar_with_pace(
    rem_pct: i64,
    width: usize,
    color: &str,
    reset_in_sec: f64,
    window_sec: f64,
    show_pace: bool,
    pace_unicode: bool,
) -> String {
    if width == 0 {
        return String::new();
    }
    let clamped = rem_pct.clamp(0, 100);
    let filled = ((clamped as f64) * (width as f64) / 100.0).round() as usize;
    let f = filled.min(width);
    let e = width.saturating_sub(f);

    let mut tick_idx: Option<usize> = None;
    let mut ideal_rem = 0.0_f64;
    if show_pace
        && width >= 4
        && window_sec.is_finite()
        && window_sec > 0.0
        && reset_in_sec.is_finite()
        && reset_in_sec > 0.0
        && reset_in_sec < window_sec
    {
        ideal_rem = (reset_in_sec / window_sec).clamp(0.0, 1.0);
        let idx = (ideal_rem * (width as f64)) as usize;
        if idx > 0 && idx < width - 1 {
            tick_idx = Some(idx);
        }
    }

    let glyph = if pace_unicode { '┊' } else { '|' };
    if no_color() {
        let mut out = String::with_capacity(width * 3);
        for i in 0..width {
            if tick_idx == Some(i) {
                out.push(glyph);
            } else if i < f {
                out.push('█');
            } else {
                out.push('░');
            }
        }
        return out;
    }

    let bar_col = if color.is_empty() {
        pct_rem_color(clamped)
    } else {
        color
    };
    let Some(idx) = tick_idx else {
        let mut out = String::new();
        if f > 0 {
            out.push_str(bar_col);
            out.push_str(&"█".repeat(f));
            out.push_str(RESET);
        }
        if e > 0 {
            out.push_str(DIM);
            out.push_str(&"░".repeat(e));
            out.push_str(RESET);
        }
        return out;
    };

    let rem_frac = (clamped as f64) / 100.0;
    let pace_col = if rem_frac < ideal_rem - 0.25 {
        RED
    } else if rem_frac < ideal_rem - 0.10 {
        YELLOW
    } else {
        DIM
    };

    let mut out = String::new();
    let f_before = f.min(idx);
    let e_before = idx.saturating_sub(f);
    if f_before > 0 {
        out.push_str(bar_col);
        out.push_str(&"█".repeat(f_before));
        out.push_str(RESET);
    }
    if e_before > 0 {
        out.push_str(DIM);
        out.push_str(&"░".repeat(e_before));
        out.push_str(RESET);
    }
    out.push_str(pace_col);
    out.push(glyph);
    out.push_str(RESET);
    let f_after = f.saturating_sub(idx + 1);
    let e_after = (width - idx - 1).saturating_sub(f_after);
    if f_after > 0 {
        out.push_str(bar_col);
        out.push_str(&"█".repeat(f_after));
        out.push_str(RESET);
    }
    if e_after > 0 {
        out.push_str(DIM);
        out.push_str(&"░".repeat(e_after));
        out.push_str(RESET);
    }
    out
}

#[cfg(test)]
pub fn render_bar(pct: i64, width: usize) -> String {
    let clamped = pct.clamp(0, 100);
    render_bar_with_pace(
        clamped,
        width,
        pct_rem_color(clamped),
        0.0,
        0.0,
        false,
        false,
    )
}

pub fn render_fine_bar(pct: f64, width: usize) -> String {
    if width == 0 {
        return String::new();
    }
    let clamped = pct.clamp(0.0, 100.0);
    #[allow(
        clippy::cast_precision_loss,
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss
    )]
    let filled = (clamped * (width as f64) / 100.0).round() as usize;
    let f = filled.min(width);
    let e = width.saturating_sub(f);
    format!(
        "{}{}{}{}{}",
        pct_used_color(clamped),
        "█".repeat(f),
        DIM,
        "░".repeat(e),
        RESET
    )
}

pub fn pack_sections(sections: &[(Vec<String>, &str)], avail: usize) -> Vec<String> {
    let lim = avail.max(24);
    let mut lines: Vec<String> = Vec::new();
    let mut cur = String::new();
    let mut cur_w = 0usize;
    for (items, sep) in sections {
        let sep_w = vis_width(sep);
        let pipe_w = vis_width(PIPE_SEP);
        let mut first_in_sec = true;
        for item in items {
            if item.is_empty() {
                continue;
            }
            let iw = vis_width(item);
            if cur.is_empty() {
                cur = if iw > lim {
                    vis_trunc(item, lim)
                } else {
                    item.clone()
                };
                cur_w = vis_width(&cur);
            } else {
                let joiner = if first_in_sec { PIPE_SEP } else { sep };
                let jw = if first_in_sec { pipe_w } else { sep_w };
                if cur_w + jw + iw <= lim {
                    cur.push_str(joiner);
                    cur.push_str(item);
                    cur_w += jw + iw;
                } else {
                    lines.push(cur);
                    cur = if iw > lim {
                        vis_trunc(item, lim)
                    } else {
                        item.clone()
                    };
                    cur_w = vis_width(&cur);
                }
            }
            first_in_sec = false;
        }
    }
    if !cur.is_empty() {
        lines.push(cur);
    }
    lines
}

pub fn pack_priority_sections(
    sections: &[(Vec<String>, &str)],
    avail: usize,
    priority_items: &[String],
) -> Vec<String> {
    if priority_items.is_empty() {
        return pack_sections(sections, avail);
    }
    let lim = avail.max(20);
    let mut lines: Vec<String> = Vec::new();
    let mut cur = String::new();
    let mut cur_w = 0usize;
    let mut seen_plain: HashSet<String> = HashSet::new();
    let dot_w = vis_width(DOT_SEP);
    for item in priority_items {
        if item.is_empty() {
            continue;
        }
        seen_plain.insert(strip_ansi(item).trim().to_owned());
        let iw = vis_width(item);
        if cur.is_empty() {
            cur = if iw > lim {
                vis_trunc(item, lim)
            } else {
                item.clone()
            };
            cur_w = vis_width(&cur);
        } else if cur_w + dot_w + iw <= lim {
            cur.push_str(DOT_SEP);
            cur.push_str(item);
            cur_w += dot_w + iw;
        } else {
            lines.push(cur);
            cur = if iw > lim {
                vis_trunc(item, lim)
            } else {
                item.clone()
            };
            cur_w = vis_width(&cur);
        }
    }
    let narrow = lim <= 62;
    let pipe_w = vis_width(PIPE_SEP);
    let mut prev_sec: Option<usize> = None;
    for (sec_idx, (items, sep)) in sections.iter().enumerate() {
        let sep_w = vis_width(sep);
        for item in items {
            if item.is_empty() || seen_plain.contains(strip_ansi(item).trim()) {
                continue;
            }
            let iw = vis_width(item);
            if cur.is_empty() {
                cur = if iw > lim {
                    vis_trunc(item, lim)
                } else {
                    item.clone()
                };
                cur_w = vis_width(&cur);
                prev_sec = Some(sec_idx);
                continue;
            }
            let same_sec = prev_sec == Some(sec_idx);
            let joiner = if same_sec { *sep } else { PIPE_SEP };
            let jw = if same_sec { sep_w } else { pipe_w };
            if cur_w + jw + iw <= lim {
                cur.push_str(joiner);
                cur.push_str(item);
                cur_w += jw + iw;
                prev_sec = Some(sec_idx);
            } else if !narrow {
                lines.push(cur);
                cur = if iw > lim {
                    vis_trunc(item, lim)
                } else {
                    item.clone()
                };
                cur_w = vis_width(&cur);
                prev_sec = Some(sec_idx);
            }
        }
    }
    if !cur.is_empty() {
        lines.push(cur);
    }
    lines
}

#[cfg(windows)]
pub fn spawn_probe_detached(_flag: &str, _lock_name: &str, _cooldown_secs: f64, _now: f64) -> bool {
    false
}

#[cfg(not(windows))]
pub fn spawn_probe_detached(flag: &str, lock_name: &str, cooldown_secs: f64, now: f64) -> bool {
    if std::env::var("PYTEST_CURRENT_TEST").is_ok_and(|v| !v.trim().is_empty()) {
        return false;
    }
    let lock = cli_dir().join("cache").join(lock_name);
    if let Ok(meta) = fs::metadata(&lock)
        && let Ok(mt) = meta.modified()
        && let Ok(dur) = mt.duration_since(std::time::UNIX_EPOCH)
        && (now - dur.as_secs_f64()) < cooldown_secs
    {
        return false;
    }
    let probe = cli_dir().join("statusline_quota_probes.py");
    if !probe.is_file() {
        return false;
    }
    if let Some(parent) = lock.parent() {
        let _ok = fs::create_dir_all(parent).is_ok();
    }
    let _ok = fs::write(&lock, format!("{now:.0}\n")).is_ok();
    let mut cmd = Command::new("python3");
    cmd.args(["-X", "utf8", "-I"])
        .arg(&probe)
        .arg(flag)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    cmd.spawn().is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bar_width_for_matches_python_breakpoints() {
        assert_eq!(bar_width_for("bars", 92, 0), 5);
        assert_eq!(bar_width_for("bars", 91, 0), 4);
        assert_eq!(bar_width_for("bars", 74, 0), 4);
        assert_eq!(bar_width_for("bars", 73, 0), 3);
        assert_eq!(bar_width_for("bars", 52, 0), 3);
        assert_eq!(bar_width_for("bars", 51, 0), 0);

        assert_eq!(bar_width_for("detail", 92, 0), 8);
        assert_eq!(bar_width_for("detail", 91, 0), 6);
        assert_eq!(bar_width_for("detail", 68, 0), 6);
        assert_eq!(bar_width_for("detail", 67, 0), 4);
        assert_eq!(bar_width_for("detail", 48, 0), 4);
        assert_eq!(bar_width_for("detail", 47, 0), 3);

        assert_eq!(bar_width_for("compact", 120, 8), 0);
        assert_eq!(bar_width_for("off", 120, 8), 0);
        assert_eq!(bar_width_for("bars", 40, 15), 12);
    }

    #[test]
    fn char_width_ignores_combining_and_variation_selectors() {
        assert_eq!(vis_width("e\u{0301}"), 1);
        assert_eq!(vis_width("a\u{1AB0}\u{1DC0}\u{20D0}\u{FE20}"), 1);
        assert_eq!(vis_width("ab\u{200B}\u{200D}\u{FE0F}"), 2);
        assert_eq!(vis_width("x\u{E0100}y"), 2);
        assert_eq!(vis_width("한글"), 4);
        assert_eq!(vis_width("か\u{3099}"), 2);
        assert_eq!(vis_width("ก\u{0E34}\u{0E48}"), 1);
        assert_eq!(vis_width("क\u{093C}\u{0941}\u{094D}\u{0951}\u{0962}"), 1);
        assert_eq!(vis_width("中\u{302A}\u{302D}"), 2);
        assert_eq!(vis_width("а\u{A66F}\u{A674}\u{A69E}"), 1);
        assert_eq!(vis_width("⚡"), 2);
        assert_eq!(vis_width("⚡ ULW"), 6);
        assert_eq!(
            vis_width("☕♈♿⚓⚪⚽⛄⛎⛔⛪⛲⛵⛺⛽✅✊✨❌❎❓❗➕➰➿"),
            48
        );
    }

    #[test]
    fn parse_epoch_secs_parses_rfc3339_and_numeric() {
        let ep_z = parse_epoch_secs(&Value::String("2026-12-31T00:00:00Z".to_owned()));
        let ep_off = parse_epoch_secs(&Value::String("2026-12-31T09:00:00+09:00".to_owned()));
        assert_eq!(ep_z, ep_off);
        assert!(ep_z.is_some_and(|v| (v - 1_798_675_200.0).abs() < 1.0));
        assert!(parse_epoch_secs(&Value::String("1970-01-01T00:00:00Z".to_owned())).is_none());
        let ms = parse_epoch_secs(&Value::from(1_800_000_000_000.0));
        assert_eq!(ms, Some(1_800_000_000.0));
    }

    #[test]
    fn render_bar_with_pace_respects_width_glyph_and_tint() {
        let bar_ascii = render_bar_with_pace(50, 5, GREEN, 302_400.0, 604_800.0, true, false);
        assert_eq!(vis_width(&bar_ascii), 5);
        assert_eq!(strip_ansi(&bar_ascii), "██|░░");

        let bar_uni = render_bar_with_pace(50, 5, GREEN, 302_400.0, 604_800.0, true, true);
        assert_eq!(vis_width(&bar_uni), 5);
        assert_eq!(strip_ansi(&bar_uni), "██┊░░");

        let bar_narrow = render_bar_with_pace(50, 3, GREEN, 302_400.0, 604_800.0, true, false);
        assert_eq!(strip_ansi(&bar_narrow), "██░");

        // Behind pace: rem_pct=20 (0.20) vs ideal_rem=0.60 -> tinted RED
        let bar_behind = render_bar_with_pace(20, 5, RED, 362_880.0, 604_800.0, true, false);
        assert_eq!(vis_width(&bar_behind), 5);
        if !no_color() {
            assert!(bar_behind.contains(&format!("{RED}|{RESET}")));
        }

        // Slightly behind pace: rem_pct=45 (0.45) vs ideal_rem=0.60 -> tinted YELLOW
        let bar_warn = render_bar_with_pace(45, 5, YELLOW, 362_880.0, 604_800.0, true, false);
        assert_eq!(vis_width(&bar_warn), 5);
        if !no_color() {
            assert!(bar_warn.contains(&format!("{YELLOW}|{RESET}")));
        }

        assert_eq!(strip_ansi(&render_bar(50, 5)), "███░░");
    }
}
