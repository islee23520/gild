use std::fs::{File, Metadata};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use crate::ProbeError;

const MAX_INITIAL_TAIL_BYTES: u64 = 4 * 1024 * 1024;
const MAX_POLL_BYTES: u64 = 4 * 1024 * 1024;

/// `(inode, offset)` bookmark for incremental JSONL tailing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileCursor {
    pub inode: u64,
    pub offset: u64,
}

/// Incremental JSONL tailer resilient to appends, truncation, and atomic `rename()`.
#[derive(Debug)]
pub struct JsonlTailer {
    path: PathBuf,
    cursor: Option<FileCursor>,
}

impl JsonlTailer {
    #[must_use]
    pub fn new(path: PathBuf) -> Self {
        Self { path, cursor: None }
    }

    #[must_use]
    pub fn path(&self) -> &Path {
        &self.path
    }

    #[must_use]
    pub fn cursor(&self) -> Option<FileCursor> {
        self.cursor
    }

    pub fn reset(&mut self) {
        self.cursor = None;
    }

    /// Reads only newly appended newline-terminated lines.
    ///
    /// Resets cleanly to the start of the file if the inode changed (e.g., atomic
    /// `rename()`) or the file was truncated below the previous offset. Trailing
    /// bytes without `\n` stay buffered on disk until the writer terminates the line.
    ///
    /// # Errors
    /// Returns [`ProbeError::Io`] if opening or reading the file fails, or
    /// [`ProbeError::MalformedTranscript`] if a complete line contains invalid UTF-8
    /// (advancing the cursor past that corrupt line so subsequent polls keep progressing)
    /// or exceeds the single-chunk read limit.
    pub fn poll_new_lines(&mut self) -> Result<Vec<String>, ProbeError> {
        let mut file = File::open(&self.path)?;
        let meta = file.metadata()?;
        let inode = metadata_inode(&meta);
        let len = meta.len();

        let (mut start_offset, skip_partial_head) = match self.cursor {
            Some(prev) if prev.inode == inode && len == prev.offset => return Ok(Vec::new()),
            Some(prev) if prev.inode == inode && len > prev.offset => (prev.offset, false),
            Some(_) | None => {
                if len > MAX_INITIAL_TAIL_BYTES {
                    (len.saturating_sub(MAX_INITIAL_TAIL_BYTES), true)
                } else {
                    (0, false)
                }
            }
        };

        if start_offset > 0 {
            file.seek(SeekFrom::Start(start_offset))?;
        }

        let to_read = len.saturating_sub(start_offset).min(MAX_POLL_BYTES);
        let capacity = usize::try_from(to_read).map_err(|_| {
            ProbeError::MalformedTranscript("read chunk size exceeds platform address space".into())
        })?;
        let mut buf = Vec::with_capacity(capacity);
        file.take(to_read).read_to_end(&mut buf)?;

        let mut slice = buf.as_slice();
        if skip_partial_head {
            if let Some(nl) = slice.iter().position(|&b| b == b'\n') {
                let consumed = u64::try_from(nl.saturating_add(1)).unwrap_or(0);
                start_offset = start_offset.saturating_add(consumed);
                slice = &slice[nl.saturating_add(1)..];
            } else {
                let consumed = u64::try_from(buf.len()).unwrap_or(0);
                self.cursor = Some(FileCursor {
                    inode,
                    offset: start_offset.saturating_add(consumed),
                });
                return Ok(Vec::new());
            }
        }

        let Some(last_nl) = slice.iter().rposition(|&b| b == b'\n') else {
            if u64::try_from(slice.len()).unwrap_or(0) >= MAX_POLL_BYTES {
                let consumed = u64::try_from(slice.len()).unwrap_or(0);
                self.cursor = Some(FileCursor {
                    inode,
                    offset: start_offset.saturating_add(consumed),
                });
                return Err(ProbeError::MalformedTranscript(
                    "jsonl line exceeds maximum poll chunk size".into(),
                ));
            }
            self.cursor = Some(FileCursor {
                inode,
                offset: start_offset,
            });
            return Ok(Vec::new());
        };

        let complete_len = last_nl.saturating_add(1);
        let complete = &slice[..complete_len];
        let consumed_bytes = u64::try_from(complete_len).unwrap_or(0);
        self.cursor = Some(FileCursor {
            inode,
            offset: start_offset.saturating_add(consumed_bytes),
        });

        let mut lines = Vec::new();
        for raw_line in complete.split(|&b| b == b'\n') {
            if raw_line.is_empty() {
                continue;
            }
            let trimmed = raw_line.strip_suffix(b"\r").unwrap_or(raw_line);
            if trimmed.iter().all(u8::is_ascii_whitespace) {
                continue;
            }
            let text = std::str::from_utf8(trimmed)
                .map_err(|err| ProbeError::MalformedTranscript(format!("invalid utf-8: {err}")))?;
            lines.push(text.to_owned());
        }

        Ok(lines)
    }
}

#[cfg(unix)]
fn metadata_inode(meta: &Metadata) -> u64 {
    std::os::unix::fs::MetadataExt::ino(meta)
}

#[cfg(not(unix))]
fn metadata_inode(_meta: &Metadata) -> u64 {
    0
}
