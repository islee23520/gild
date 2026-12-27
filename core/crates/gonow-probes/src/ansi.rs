/// Strips ANSI CSI, OSC, and lone two-byte escape sequences cleanly.
#[must_use]
pub fn strip_ansi(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let Some(&b) = bytes.get(i) else { break };
        if b == 0x1b {
            match bytes.get(i.saturating_add(1)) {
                Some(b'[') => {
                    i = i.saturating_add(2);
                    while let Some(&c) = bytes.get(i) {
                        i = i.saturating_add(1);
                        if (0x40..=0x7e).contains(&c) {
                            break;
                        }
                    }
                    continue;
                }
                Some(b']') => {
                    i = i.saturating_add(2);
                    while let Some(&c) = bytes.get(i) {
                        if c == 0x07 {
                            i = i.saturating_add(1);
                            break;
                        }
                        if c == 0x1b && bytes.get(i.saturating_add(1)) == Some(&b'\\') {
                            i = i.saturating_add(2);
                            break;
                        }
                        i = i.saturating_add(1);
                    }
                    continue;
                }
                Some(_) => {
                    i = i.saturating_add(2);
                    continue;
                }
                None => break,
            }
        }
        out.push(b);
        i = i.saturating_add(1);
    }
    String::from_utf8_lossy(&out).into_owned()
}
