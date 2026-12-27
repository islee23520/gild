//! Async stdio reader, writer, and stderr drain loops for `Connection`.

use std::sync::Arc;

use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{ChildStdin, ChildStdout, ChildStderr};
use tokio::sync::mpsc;

use crate::frame::{read_frame, write_frame, FrameKind, RPC_CHANNEL};
use crate::transport::{Connection, OutgoingFrame};

pub(crate) async fn run_writer(
    conn: Arc<Connection>,
    mut stdin: ChildStdin,
    mut rx: mpsc::Receiver<OutgoingFrame>,
) {
    while let Some(frame) = rx.recv().await {
        if let Err(err) = write_frame(&mut stdin, frame.channel, frame.kind, &frame.payload).await {
            tracing::debug!(%err, "hc connect writer terminated");
            break;
        }
    }
    conn.shutdown();
}

pub(crate) async fn run_reader(conn: Arc<Connection>, mut stdout: BufReader<ChildStdout>) {
    loop {
        match read_frame(&mut stdout).await {
            Ok(Some(frame)) if frame.channel == RPC_CHANNEL => match frame.kind {
                FrameKind::Data => {
                    if let Err(err) = conn.handle_rpc_frame(&frame.payload) {
                        tracing::warn!(%err, "malformed rpc frame from hc connect");
                        break;
                    }
                }
                FrameKind::Close => break,
                FrameKind::Credit
                | FrameKind::Resize
                | FrameKind::Focus
                | FrameKind::Facts
                | FrameKind::AutomaticInput
                | FrameKind::SizeControl => {}
            },
            Ok(Some(frame)) => conn.handle_stream_frame(frame),
            Ok(None) => break,
            Err(err) => {
                tracing::debug!(%err, "hc connect reader terminated");
                break;
            }
        }
    }
    conn.shutdown();
}

pub(crate) async fn drain_stderr(stderr: ChildStderr) {
    let mut lines = BufReader::new(stderr).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        if !line.is_empty() {
            tracing::debug!(target: "gonow_hc::stderr", "{line}");
        }
    }
}
