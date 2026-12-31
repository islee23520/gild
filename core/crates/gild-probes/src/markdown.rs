//! Pure-Rust Markdown, structure-diagram, and table block parser matching desktop `markdown-blocks.js`.

use serde::{Deserialize, Serialize};

pub const MAX_TABLE_ROWS: usize = 16;
pub const MAX_CODE_LINES: usize = 60;
pub const MAX_TABLE_CELLS_PER_MSG: usize = 120;
const MAX_TABLES_BEFORE_DEGRADE: usize = 6;
const WIDE_CHAR_FACTOR: f64 = 1.85;
const BOX_STRUCT: &str = "┌┐└┘├┤┬┴┼╭╮╰╯╔╗╚╝╠╣╦╩╬┏┓┗┛┣┫┳┻╋│┃║";
const BOX_TEES: &str = "┬┳╦┯╤┼╋╬┿╪╂╫┴┻╩┷╧";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InlineToken {
    pub kind: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum RenderedBlock {
    Markdown { wrapped: String },
    Code { lang: String, code: String, #[serde(rename = "codeW")] code_w: u32, shown: Vec<String>, #[serde(rename = "omittedLines")] omitted_lines: usize },
    Structure { lang: String, code: String, #[serde(rename = "codeW")] code_w: u32, shown: Vec<String>, #[serde(rename = "omittedLines")] omitted_lines: usize },
    Table {
        aligns: Vec<String>,
        widths: Vec<u32>,
        #[serde(rename = "totalW")] total_w: u32,
        #[serde(rename = "headerCells")] header_cells: Vec<String>,
        #[serde(rename = "bodyRows")] body_rows: Vec<Vec<String>>,
        #[serde(rename = "headerTokens")] header_tokens: Vec<Vec<Vec<InlineToken>>>,
        #[serde(rename = "bodyTokens")] body_tokens: Vec<Vec<Vec<Vec<InlineToken>>>>,
        #[serde(rename = "omittedRows")] omitted_rows: usize,
        #[serde(rename = "rawMarkdown")] raw_markdown: String,
    },
}

#[must_use]
pub fn parse_rendered_blocks(text: &str) -> Vec<RenderedBlock> {
    parse_rendered_blocks_with_max_tables(text, None)
}

#[must_use]
pub fn parse_rendered_blocks_with_max_tables(text: &str, max_tables: Option<usize>) -> Vec<RenderedBlock> {
    if text.is_empty() { return Vec::new(); }
    if !has_special_block(text) { return vec![RenderedBlock::Markdown { wrapped: wrap_markdown_prose(text, 32) }]; }
    let norm = text.replace("\r\n", "\n");
    let lines: Vec<&str> = norm.split('\n').collect();
    let (mut out, mut md, mut code) = (Vec::new(), Vec::<&str>::new(), Vec::<&str>::new());
    let (mut in_fence, mut fch, mut flen, mut flang) = (false, '`', 0usize, String::new());
    let (mut rem_cells, mut table_count, mut i) = (MAX_TABLE_CELLS_PER_MSG, 0usize, 0usize);
    let flush_md = |buf: &mut Vec<&str>, out: &mut Vec<RenderedBlock>| {
        let joined = buf.join("\n");
        let t = joined.trim();
        if !t.is_empty() { out.push(RenderedBlock::Markdown { wrapped: wrap_markdown_prose(t, 32) }); }
        buf.clear();
    };
    while i < lines.len() {
        let ln = lines[i];
        if in_fence {
            let t = ln.trim();
            if t.len() >= flen && t.chars().all(|c| c == fch) {
                out.push(make_code_block(false, std::mem::take(&mut flang), code.join("\n")));
                code.clear();
                in_fence = false;
            } else { code.push(ln); }
            i += 1;
            continue;
        }
        if let Some((ch, len, lang)) = parse_fence_open(ln) {
            flush_md(&mut md, &mut out);
            (in_fence, fch, flen, flang) = (true, ch, len, lang);
        } else if let Some((hdr, aligns, rows, end)) = parse_gfm_table(&lines, i).or_else(|| parse_box_table(&lines, i)) {
            flush_md(&mut md, &mut out);
            out.push(build_table_block(hdr, aligns, rows, &mut rem_cells, &mut table_count, max_tables));
            i = end;
        } else if let Some((lang, mut body, end)) = parse_structure(&lines, i) {
            if lang == "tree" && md.last().is_some_and(|p| is_tree_root(p)) {
                if let Some(root) = md.pop() { body = format!("{root}\n{body}"); }
            }
            flush_md(&mut md, &mut out);
            out.push(make_code_block(true, lang.to_owned(), body));
            i = end;
        } else { md.push(ln); }
        i += 1;
    }
    if in_fence { out.push(make_code_block(false, flang, code.join("\n"))); }
    flush_md(&mut md, &mut out);
    out
}

fn build_table_block(headers: Vec<String>, aligns: Vec<String>, rows: Vec<Vec<String>>, rem: &mut usize, count: &mut usize, max_tables: Option<usize>) -> RenderedBlock {
    let raw_markdown = format_gfm_table(&headers, &aligns, &rows);
    let cap_exceeded = match max_tables {
        Some(cap) => *count >= cap,
        None => *count >= MAX_TABLES_BEFORE_DEGRADE && *rem == 0,
    };
    if cap_exceeded {
        return make_code_block(false, "table".to_owned(), raw_markdown);
    }
    *count += 1;
    let cols = headers.len().max(1);
    let shown = &rows[..rows.len().min(MAX_TABLE_ROWS.min((*rem / cols).max(2)))];
    *rem = rem.saturating_sub(cols.saturating_mul(shown.len() + 1));
    let widths: Vec<u32> = (0..headers.len()).map(|c| {
        let best = std::iter::once(headers[c].as_str()).chain(shown.iter().map(|r| r.get(c).map_or("", String::as_str)))
            .flat_map(split_br).map(|p| line_width(&strip_inline(p))).fold(0.0_f64, f64::max);
        round_u32((best * 7.2 + 20.0).clamp(72.0, 240.0))
    }).collect();
    let total_w = widths.iter().copied().sum();
    let fmt_cell = |v: &str| wrap_long(strip_inline(&split_br(v).join(" ")).trim(), 24);
    RenderedBlock::Table {
        aligns, widths, total_w,
        header_cells: headers.iter().map(|h| fmt_cell(h)).collect(),
        body_rows: shown.iter().map(|r| r.iter().map(|v| fmt_cell(v)).collect()).collect(),
        header_tokens: headers.iter().map(|h| split_br(h).into_iter().map(|p| tokenize_inline(p.trim(), true, true)).collect()).collect(),
        body_tokens: shown.iter().map(|r| r.iter().map(|v| split_br(v).into_iter().map(|p| tokenize_inline(p.trim(), true, true)).collect()).collect()).collect(),
        omitted_rows: rows.len().saturating_sub(shown.len()),
        raw_markdown,
    }
}

fn make_code_block(is_struct: bool, lang: String, code: String) -> RenderedBlock {
    let lines: Vec<&str> = code.split('\n').collect();
    let shown: Vec<String> = lines.iter().take(MAX_CODE_LINES).map(|s| (*s).to_owned()).collect();
    let omitted_lines = lines.len().saturating_sub(shown.len());
    let code_w = round_u32((shown.iter().map(|l| line_width(l)).fold(0.0_f64, f64::max) * 7.6 + 24.0).clamp(240.0, 2400.0));
    let lang = if lang.is_empty() { if is_struct { "diagram" } else { "code" }.to_owned() } else { lang };
    if is_struct { RenderedBlock::Structure { lang, code, code_w, shown, omitted_lines } }
    else { RenderedBlock::Code { lang, code, code_w, shown, omitted_lines } }
}

fn has_special_block(s: &str) -> bool {
    s.contains("```") || s.contains("~~~") || s.contains("+--")
        || s.chars().any(|c| matches!(c, '|' | '┌' | '│' | '├' | '└' | '╭' | '╰' | '═' | '─' | '╔' | '║' | '╠' | '╚' | '┏' | '┃' | '┣' | '┗'))
}

fn parse_fence_open(line: &str) -> Option<(char, usize, String)> {
    let s = line.trim_start();
    let ch = s.chars().next().filter(|&c| c == '`' || c == '~')?;
    let len = s.bytes().take_while(|&b| b == ch as u8).count();
    let info = s.get(len..)?;
    if len < 3 || (ch == '`' && info.contains('`')) { return None; }
    Some((ch, len, info.split_whitespace().next().unwrap_or("").to_owned()))
}

fn is_escaped(bytes: &[u8], idx: usize) -> bool { bytes[..idx].iter().rev().take_while(|&&b| b == b'\\').count() % 2 == 1 }
fn has_closing_ticks(mut b: &[u8], want: usize) -> bool {
    while let Some(pos) = b.iter().position(|&x| x == b'`') {
        let run = b[pos..].iter().take_while(|&&x| x == b'`').count();
        if run == want { return true; }
        b = &b[pos + run..];
    }
    false
}

fn split_delimited_cells(inner: &str, is_sep: fn(char) -> bool, unesc_pipe: bool) -> Vec<String> {
    let (mut cells, mut cur, mut ticks, mut it) = (Vec::new(), String::new(), 0usize, inner.char_indices().peekable());
    while let Some((i, ch)) = it.next() {
        if ch == '`' {
            let mut run = 1usize;
            while it.peek().is_some_and(|&(_, c)| c == '`') { it.next(); run += 1; }
            if ticks == 0 && has_closing_ticks(inner.as_bytes().get(i + run..).unwrap_or(&[]), run) { ticks = run; }
            else if ticks == run { ticks = 0; }
            cur.push_str(inner.get(i..i + run).unwrap_or(""));
        } else if unesc_pipe && ch == '\\' && it.peek().is_some_and(|&(_, c)| c == '|') {
            it.next(); cur.push('|');
        } else if ticks == 0 && is_sep(ch) { cells.push(cur.trim().to_owned()); cur.clear(); }
        else { cur.push(ch); }
    }
    cells.push(cur.trim().to_owned());
    cells
}

fn split_table_cells(line: &str) -> Vec<String> {
    let mut s = line.trim();
    if !s.contains('|') { return Vec::new(); }
    while s.ends_with("||") && !is_escaped(s.as_bytes(), s.len().saturating_sub(2)) { s = &s[..s.len() - 1]; }
    let mut inner = s.strip_prefix('|').unwrap_or(s);
    if inner.ends_with('|') && !is_escaped(inner.as_bytes(), inner.len().saturating_sub(1)) { inner = &inner[..inner.len() - 1]; }
    split_delimited_cells(inner, |c| c == '|', true)
}

fn table_aligns(line: &str) -> Option<Vec<String>> {
    let cells = split_table_cells(line);
    if cells.len() < 2 { return None; }
    cells.into_iter().map(|c| {
        let b = c.strip_prefix(':').unwrap_or(&c);
        let b = b.strip_suffix(':').unwrap_or(b);
        (!b.is_empty() && b.bytes().all(|x| x == b'-')).then(|| {
            if c.starts_with(':') && c.ends_with(':') { "center" } else if c.ends_with(':') { "right" } else { "left" }.to_owned()
        })
    }).collect()
}

type TableParts = (Vec<String>, Vec<String>, Vec<Vec<String>>, usize);

fn parse_gfm_table(lines: &[&str], idx: usize) -> Option<TableParts> {
    let mut aligns = table_aligns(lines.get(idx + 1)?)?;
    let mut hdr = split_table_cells(lines[idx]);
    if hdr.len() < 2 { return None; }
    if hdr.len() == aligns.len() + 1 && hdr.last().is_some_and(String::is_empty) { hdr.pop(); }
    else if hdr.len().abs_diff(aligns.len()) == 1 {
        let cols = hdr.len().max(aligns.len());
        hdr.resize(cols, String::new()); aligns.resize(cols, "left".to_owned());
    } else if hdr.len() != aligns.len() { return None; }
    let (cols, mut rows, mut j) = (hdr.len(), Vec::new(), idx + 2);
    while let Some(&ln) = lines.get(j) {
        if ln.trim().is_empty() || !ln.contains('|') || parse_fence_open(ln).is_some() { break; }
        let mut cells = split_table_cells(ln);
        cells.resize(cols, String::new());
        rows.push(cells); j += 1;
    }
    Some((hdr, aligns, rows, j - 1))
}

fn is_box_border(ln: &str, l: &str, r: &str, fill: &str) -> bool {
    let t = ln.trim();
    let (Some(f), Some(e)) = (t.chars().next(), t.chars().next_back()) else { return false };
    let mid = t.get(f.len_utf8()..t.len().saturating_sub(e.len_utf8())).unwrap_or("");
    !mid.is_empty() && l.contains(f) && r.contains(e) && mid.chars().all(|c| fill.contains(c)) && mid.chars().any(|c| BOX_TEES.contains(c))
}
fn is_box_row(ln: &str) -> bool {
    let t = ln.trim();
    t.chars().count() >= 3 && t.starts_with(['│', '┃', '║']) && t.ends_with(['│', '┃', '║'])
}
fn is_box_top(s: &str) -> bool { is_box_border(s, "┌╭┏╔", "┐╮┓╗", "─━═┬┳╦┯╤") }
fn is_box_mid(s: &str) -> bool { is_box_border(s, "├┣╠┠╞", "┤┫╣┨╡", "─━═┼╋╬┿╪╂╫") }
fn is_box_bot(s: &str) -> bool { is_box_border(s, "└╰┗╚", "┘╯┛╝", "─━═┴┻╩┷╧") }

fn parse_box_table(lines: &[&str], idx: usize) -> Option<TableParts> {
    let has_top = is_box_top(lines[idx]);
    if !(has_top || is_box_row(lines[idx]) && lines.get(idx + 1).is_some_and(|&s| is_box_mid(s))) { return None; }
    let (mut hdr, mut rows, mut saw_mid, mut saw_bot, mut j) = (None::<Vec<String>>, Vec::<Vec<String>>::new(), false, false, if has_top { idx + 1 } else { idx });
    while let Some(&ln) = lines.get(j) {
        if is_box_bot(ln) { saw_bot = true; j += 1; break; }
        if is_box_mid(ln) { saw_mid = true; j += 1; continue; }
        if !is_box_row(ln) { break; }
        let t = ln.trim();
        let (fc, lc) = (t.chars().next().map_or(0, char::len_utf8), t.chars().next_back().map_or(0, char::len_utf8));
        let mut cells = split_delimited_cells(&t[fc..t.len().saturating_sub(lc)], |c| "│┃║".contains(c), false);
        if cells.len() < 2 { break; }
        match &mut hdr {
            None => hdr = Some(cells),
            Some(h) if !saw_mid && has_top && rows.is_empty() && lines.get(j + 1).is_some_and(|&s| is_box_mid(s)) => {
                for (k, v) in h.iter_mut().enumerate() { *v = format!("{v} {}", cells.get(k).map_or("", String::as_str)).trim().to_owned(); }
            }
            Some(h) => { cells.resize(h.len(), String::new()); rows.push(cells); }
        }
        j += 1;
    }
    let h = hdr.filter(|h| h.len() >= 2 && (saw_bot || saw_mid || !rows.is_empty()))?;
    Some((h.clone(), vec!["left".to_owned(); h.len()], rows, j - 1))
}

fn is_tree_line(s: &str) -> bool {
    let mut t = s.trim_start();
    while let Some(r) = t.strip_prefix(['│', '┃']) { t = r.trim_start(); }
    t.strip_prefix(['├', '└', '┣', '┗']).is_some_and(|r| r.starts_with(['─', '━']))
}
fn has_box_struct(s: &str) -> bool { s.chars().any(|c| BOX_STRUCT.contains(c)) || s.contains("──") || s.contains("━━") || s.contains("══") }
fn is_ascii_edge(s: &str) -> bool { let t = s.trim(); t.len() >= 3 && t.starts_with('+') && t.ends_with('+') && t.bytes().all(|b| matches!(b, b'+' | b'-' | b'=')) }
fn is_tree_root(s: &str) -> bool { let t = s.trim(); t == "." || (!t.is_empty() && t.contains('/') && t.chars().all(|c| c.is_alphanumeric() || "_.@~-/".contains(c))) }
fn is_flow_conn(s: &str) -> bool { let t = s.trim(); !t.is_empty() && t.chars().all(|c| c.is_whitespace() || "│┃║▼▲↓↑→←▶◀v^|+\\/-".contains(c)) }
fn is_struct_line(s: &str) -> bool { is_tree_line(s) || has_box_struct(s) || is_ascii_edge(s) }
fn starts_table_at(lines: &[&str], j: usize) -> bool {
    let ln = lines[j];
    (ln.contains('|') && lines.get(j + 1).is_some_and(|&n| table_aligns(n).is_some()))
        || is_box_top(ln) || (is_box_row(ln) && lines.get(j + 1).is_some_and(|&n| is_box_mid(n)))
}
fn parse_structure(lines: &[&str], idx: usize) -> Option<(&'static str, String, usize)> {
    let first = lines[idx];
    if !is_struct_line(first) { return None; }
    let (ascii, mut col, mut j) = (is_ascii_edge(first) && !has_box_struct(first), vec![first], idx + 1);
    while let Some(&ln) = lines.get(j) {
        if ln.trim().is_empty() || parse_fence_open(ln).is_some() || starts_table_at(lines, j) { break; }
        let ok = if ascii {
            let t = ln.trim();
            is_ascii_edge(ln) || (t.len() >= 2 && t.starts_with('|') && t.ends_with('|'))
                || (is_flow_conn(ln) && lines.get(j + 1).is_some_and(|&n| is_ascii_edge(n) || (n.trim().starts_with('|') && n.trim().ends_with('|'))))
        } else {
            let stem = !ln.trim().is_empty() && ln.chars().all(|c| c.is_whitespace() || c == '│' || c == '┃');
            is_tree_line(ln) || stem || has_box_struct(ln) || (is_flow_conn(ln) && lines.get(j + 1).is_some_and(|&n| is_struct_line(n)))
        };
        if !ok { break; }
        col.push(ln); j += 1;
    }
    if col.len() < 2 { return None; }
    let lang = if col.iter().any(|l| is_tree_line(l)) && !col.iter().any(|l| l.contains(['┌', '╭', '╔', '┏'])) { "tree" } else { "diagram" };
    Some((lang, col.join("\n"), j - 1))
}

fn line_width(s: &str) -> f64 {
    s.chars().map(|c| {
        let cp = c as u32;
        if matches!(cp, 0x1100..=0x11ff | 0x2e80..=0xa4cf | 0xac00..=0xd7a3 | 0xf900..=0xfaff | 0xfe10..=0xfe6f | 0xff00..=0xff60 | 0x1f300..=0x1faff) { WIDE_CHAR_FACTOR } else { 1.0 }
    }).sum()
}

fn strip_inline(raw: &str) -> String { tokenize_inline(raw, false, false).into_iter().map(|t| t.text).collect::<String>().trim().to_owned() }

fn split_br(raw: &str) -> Vec<&str> {
    let (low, mut out, mut st, mut i) = (raw.to_ascii_lowercase(), Vec::new(), 0usize, 0usize);
    while let Some(rel) = low[i..].find("<br") {
        let p = i + rel;
        let tail = &low.as_bytes()[p + 3..];
        let ws = tail.iter().take_while(|b| b.is_ascii_whitespace()).count();
        let sl = usize::from(tail.get(ws) == Some(&b'/'));
        if tail.get(ws + sl) == Some(&b'>') { out.push(&raw[st..p]); st = p + 3 + ws + sl + 1; i = st; } else { i = p + 3; }
    }
    out.push(&raw[st..]);
    out
}

fn wrap_long(text: &str, max_len: usize) -> String {
    if text.chars().count() <= max_len || !text.split_whitespace().any(|w| w.chars().count() > max_len) { return text.to_owned(); }
    let (mut out, mut it) = (String::with_capacity(text.len() + 8), text.char_indices().peekable());
    while let Some((st, ch)) = it.next() {
        if ch.is_whitespace() { out.push(ch); continue; }
        let mut en = st + ch.len_utf8();
        while let Some(&(ni, nc)) = it.peek() { if nc.is_whitespace() { break; } it.next(); en = ni + nc.len_utf8(); }
        let tok = &text[st..en];
        if tok.chars().count() <= max_len { out.push_str(tok); continue; }
        let (mut brk, mut cs) = (String::new(), tok.chars().peekable());
        while let Some(c) = cs.next() {
            brk.push(c);
            if "/_.-:?&=".contains(c) && cs.peek().is_some_and(|n| !n.is_whitespace()) { brk.push('\u{200B}'); }
        }
        for (si, seg) in brk.split('\u{200B}').enumerate() {
            if si > 0 { out.push('\u{200B}'); }
            for (ci, c) in seg.chars().enumerate() { if ci > 0 && ci % max_len == 0 { out.push('\u{200B}'); } out.push(c); }
        }
    }
    out
}

fn wrap_markdown_prose(md: &str, max_len: usize) -> String {
    if md.chars().count() <= max_len || !md.split_whitespace().any(|w| w.chars().count() > max_len) { return md.to_owned(); }
    let (mut out, mut last, mut i) = (String::with_capacity(md.len()), 0usize, 0usize);
    while i < md.len() {
        let rest = &md[i..];
        let hit = match_code_tok(rest).or_else(|| match_link_tok(rest, true)).or_else(|| match_url_tok(rest));
        if let Some(len) = hit {
            if i > last { out.push_str(&wrap_long(&md[last..i], max_len)); }
            let tok = &md[i..i + len];
            if let Some(inner) = tok.strip_prefix('`').and_then(|s| s.strip_suffix('`')) { out.push('`'); out.push_str(&wrap_long(inner, max_len)); out.push('`'); }
            else if tok.starts_with("http://") || tok.starts_with("https://") {
                if tok.chars().count() > max_len { out.push('['); out.push_str(&wrap_long(tok, max_len)); out.push_str("]("); out.push_str(tok); out.push(')'); } else { out.push_str(tok); }
            } else if let Some(sp) = tok.find("](") {
                let bang = usize::from(tok.starts_with('!'));
                out.push_str(&tok[..bang + 1]); out.push_str(&wrap_long(&tok[bang + 1..sp], max_len)); out.push_str(&tok[sp..]);
            }
            i += len; last = i;
        } else { i += rest.chars().next().map_or(1, char::len_utf8); }
    }
    if last < md.len() { out.push_str(&wrap_long(&md[last..], max_len)); }
    out
}

fn match_code_tok(s: &str) -> Option<usize> { let e = s.strip_prefix('`')?.find(['`', '\n'])?; (e > 0 && s.as_bytes().get(1 + e) == Some(&b'`')).then_some(e + 2) }
fn match_link_tok(s: &str, bang_ok: bool) -> Option<usize> {
    let bang = usize::from(bang_ok && s.starts_with('!'));
    let after = s.get(bang..)?.strip_prefix('[')?;
    let mid = after.find("](")?;
    if !bang_ok && (mid == 0 || after[..mid].contains('\n')) { return None; }
    let url = &after[mid + 2..];
    let rb = url.find(')')?;
    (rb > 0 && !url[..rb].chars().any(char::is_whitespace)).then_some(bang + 1 + mid + 2 + rb + 1)
}
fn match_url_tok(s: &str) -> Option<usize> {
    (s.starts_with("http://") || s.starts_with("https://")).then(|| s.find(|c: char| c.is_whitespace() || ")<>".contains(c)).unwrap_or(s.len())).filter(|&l| l > 8)
}

fn tok(kind: &str, text: String, url: Option<String>) -> InlineToken { InlineToken { kind: kind.to_owned(), text, url } }
fn tokenize_inline(line: &str, wrap: bool, allow_under: bool) -> Vec<InlineToken> {
    let xf = |s: &str| if wrap { wrap_long(s, 24) } else { s.to_owned() };
    if line.is_empty() { return vec![tok("text", String::new(), None)]; }
    if !line.contains(['`', '[', '*', '~', '_']) { return vec![tok("text", xf(line), None)]; }
    let (mut out, mut plain, mut i) = (Vec::new(), 0usize, 0usize);
    let push_p = |out: &mut Vec<InlineToken>, st: usize, en: usize| if en > st { out.push(tok("text", xf(&line[st..en]), None)); };
    while i < line.len() {
        let rest = &line[i..];
        if let Some(len) = match_code_tok(rest) { push_p(&mut out, plain, i); out.push(tok("code", xf(&rest[1..len - 1]), None)); i += len; plain = i; }
        else if let Some(len) = match_link_tok(rest, false) {
            push_p(&mut out, plain, i);
            if let Some(sp) = rest[..len].find("](") { out.push(tok("link", xf(&rest[1..sp]), Some(rest[sp + 2..len - 1].to_owned()))); }
            i += len; plain = i;
        } else if let Some(e) = rest.strip_prefix("**").and_then(|r| r.find("**")).filter(|&e| e > 0 && !rest[2..2 + e].contains(['*', '\n'])) {
            push_p(&mut out, plain, i); out.push(tok("bold", xf(&rest[2..2 + e]), None)); i += e + 4; plain = i;
        } else if let Some(e) = rest.strip_prefix("~~").and_then(|r| r.find("~~")).filter(|&e| e > 0 && !rest[2..2 + e].contains(['~', '\n'])) {
            push_p(&mut out, plain, i); out.push(tok("strike", xf(&rest[2..2 + e]), None)); i += e + 4; plain = i;
        } else if let Some(e) = rest.strip_prefix('*').and_then(|r| r.find('*')).filter(|&e| e > 0 && !rest[1..1 + e].contains('\n')) {
            push_p(&mut out, plain, i); out.push(tok("italic", xf(&rest[1..1 + e]), None)); i += e + 2; plain = i;
        } else if allow_under && rest.starts_with('_') && (i == 0 || line[..i].chars().next_back().is_some_and(char::is_whitespace)) {
            if let Some(e) = rest.get(1..).and_then(|r| r.find('_')).filter(|&e| e > 0 && !rest[1..1 + e].contains('\n') && rest.get(e + 2..).is_none_or(|a| a.chars().next().is_none_or(|c| c.is_whitespace() || ".,;:!?".contains(c)))) {
                push_p(&mut out, plain, i); out.push(tok("italic", xf(&rest[1..1 + e]), None)); i += e + 2; plain = i;
            } else { i += 1; }
        } else { i += rest.chars().next().map_or(1, char::len_utf8); }
    }
    push_p(&mut out, plain, line.len());
    if out.is_empty() { vec![tok("text", String::new(), None)] } else { out }
}

fn format_gfm_table(headers: &[String], aligns: &[String], rows: &[Vec<String>]) -> String {
    let esc = |v: &str| v.replace('|', "\\|");
    let row = |cells: Vec<String>| format!("| {} |", cells.join(" | "));
    let mut lines = Vec::with_capacity(rows.len() + 2);
    lines.push(row(headers.iter().map(|h| esc(h)).collect()));
    lines.push(row((0..headers.len()).map(|i| match aligns.get(i).map(String::as_str) { Some("center") => ":---:", Some("right") => "---:", _ => "---" }.to_owned()).collect()));
    for r in rows { lines.push(row((0..headers.len()).map(|i| esc(r.get(i).map_or("", String::as_str))).collect())); }
    lines.join("\n")
}

#[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "inputs are clamped to non-negative u32 pixel range")]
fn round_u32(v: f64) -> u32 { v.round() as u32 }

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_table_code_structure_and_budget() {
        let md = "intro\n\n| A | B |\n| :--- | ---: |\n| **hi** `x` | [ok](https://example.com) \\| y |\n\n```rust\nlet x = 1;\n```\n\nsrc/\n├── a.rs\n└── b.rs";
        let blocks = parse_rendered_blocks(md);
        assert_eq!(blocks.len(), 4);
        assert!(matches!(&blocks[0], RenderedBlock::Markdown { wrapped } if wrapped == "intro"));
        assert!(matches!(&blocks[1], RenderedBlock::Table { aligns, body_tokens, body_rows, .. }
            if aligns == &["left", "right"] && body_rows[0][1] == "ok | y"
                && body_tokens[0][0][0].iter().any(|t| t.kind == "bold")
                && body_tokens[0][1][0].iter().any(|t| t.kind == "link")));
        let table_json = serde_json::to_value(&blocks[1]).unwrap_or_default();
        assert_eq!(table_json["type"], "table");
        assert!(table_json["totalW"].is_u64() && table_json["headerCells"].is_array() && table_json["rawMarkdown"].is_string());
        assert!(table_json["bodyTokens"][0][0][0][0].get("url").is_none());
        assert!(matches!(&blocks[2], RenderedBlock::Code { lang, omitted_lines: 0, .. } if lang == "rust"));
        assert!(matches!(&blocks[3], RenderedBlock::Structure { lang, code, .. } if lang == "tree" && code.starts_with("src/")));
        let many: String = (0..8).map(|i| format!("| H{i} | A | B | C |\n| --- | --- | --- | --- |\n| r1 | 1 | 2 | 3 |\n| r2 | 1 | 2 | 3 |\n| r3 | 1 | 2 | 3 |\n| r4 | 1 | 2 | 3 |\n| r5 | 1 | 2 | 3 |\n| r6 | 1 | 2 | 3 |\n")).collect::<Vec<_>>().join("\n");
        let many_blocks = parse_rendered_blocks(&many);
        assert!(many_blocks.iter().filter(|b| matches!(b, RenderedBlock::Code { lang, .. } if lang == "table")).count() == 2);
    }

    #[test]
    fn handles_cjk_widths_truncation_br_and_box_tables() {
        assert!(matches!(&parse_rendered_blocks("```txt\n한글테스트가나다라마바사아자차카타파하123456\n```")[0], RenderedBlock::Code { code_w: 337, .. }));
        let long_code = format!("```sh\n{}\n```", (0..75).map(|i| format!("echo {i}")).collect::<Vec<_>>().join("\n"));
        assert!(matches!(&parse_rendered_blocks(&long_code)[0], RenderedBlock::Code { shown, omitted_lines: 15, .. } if shown.len() == 60));
        assert!(matches!(&parse_rendered_blocks("┌───┬───┐\n│ A │ B │\n├───┼───┤\n│ 1 │ 2 │\n└───┴───┘")[0], RenderedBlock::Table { header_cells, body_rows, .. } if header_cells == &["A", "B"] && body_rows == &[vec!["1", "2"]]));
        let br_tbl = "| K | V |\n| --- | --- |\n| `a \\| b` | x<br/>*y* |\n";
        assert!(matches!(&parse_rendered_blocks(br_tbl)[0], RenderedBlock::Table { body_tokens, .. } if body_tokens[0][1].len() == 2 && body_tokens[0][1][1][0].kind == "italic"));
        let wrapped = parse_rendered_blocks("https://example.com/some/very/long/path/that/must/wrap/cleanly");
        assert!(matches!(&wrapped[0], RenderedBlock::Markdown { wrapped } if wrapped.contains('\u{200B}') && wrapped.starts_with('[')));
    }
}
