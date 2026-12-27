use serde_json::Value;

pub(crate) fn parse_timestamp_ms(val: &Value) -> Option<u64> {
    match val {
        Value::Number(n) => n.as_u64(),
        Value::String(s) => parse_iso8601_ms(s.trim()),
        _ => None,
    }
}

pub(crate) fn parse_iso8601_ms(s: &str) -> Option<u64> {
    let b = s.as_bytes();
    if b.len() < 19 || b.get(4) != Some(&b'-') || b.get(7) != Some(&b'-') {
        return None;
    }
    if !matches!(b.get(10), Some(b'T' | b't' | b' ')) {
        return None;
    }
    let year: i64 = s.get(0..4)?.parse().ok()?;
    let month: u32 = s.get(5..7)?.parse().ok()?;
    let day: u32 = s.get(8..10)?.parse().ok()?;
    let hour: u64 = s.get(11..13)?.parse().ok()?;
    let min: u64 = s.get(14..16)?.parse().ok()?;
    let sec: u64 = s.get(17..19)?.parse().ok()?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || min > 59 || sec > 60 {
        return None;
    }
    let mut rest = &s[19..];
    let mut millis: u64 = 0;
    if let Some(after_dot) = rest.strip_prefix('.') {
        let digits_len = after_dot.bytes().take_while(u8::is_ascii_digit).count();
        let mut scale = 100u64;
        for ch in after_dot[..digits_len].bytes().take(3) {
            millis = millis.saturating_add(u64::from(ch.saturating_sub(b'0')).saturating_mul(scale));
            scale /= 10;
        }
        rest = &after_dot[digits_len..];
    }
    let offset_sec: i64 = if rest.is_empty() || rest == "Z" || rest == "z" {
        0
    } else if rest.len() >= 6 && (rest.starts_with('+') || rest.starts_with('-')) {
        let sign = if rest.starts_with('-') { -1i64 } else { 1i64 };
        let oh: i64 = rest.get(1..3)?.parse().ok()?;
        let om: i64 = rest.get(4..6)?.parse().ok()?;
        sign.checked_mul(oh.checked_mul(3600)?.checked_add(om.checked_mul(60)?)?)?
    } else {
        return None;
    };

    let day_secs = hour
        .saturating_mul(3600)
        .saturating_add(min.saturating_mul(60))
        .saturating_add(sec);
    let secs = days_from_civil(year, month, day)
        .checked_mul(86_400)?
        .checked_add(i64::try_from(day_secs).ok()?)?
        .checked_sub(offset_sec)?;
    u64::try_from(secs).ok()?.checked_mul(1000)?.checked_add(millis)
}

fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let y = year - i64::from(month <= 2);
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let m = i64::from(month);
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + i64::from(day) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}
