//! Typed `terminal.*`, `file.*`, and `machine.*` OpenRPC helpers on `HcClient`.

use serde_json::{json, Value};

use crate::rpc_types::{FileReadRequest, FileWriteRequest, ReadResult, TerminalRunRequest};
use crate::types::HcError;
use crate::HcClient;

impl HcClient {
    /// Reads visible terminal screen output via `terminal.read`.
    pub async fn terminal_read(&self, address: &str) -> Result<String, HcError> {
        let result = self.terminal_read_with_history(address, 0).await?;
        Ok(result.text)
    }

    /// Reads terminal screen plus `lines` of scrollback via `terminal.read`.
    pub async fn terminal_read_with_history(
        &self,
        address: &str,
        lines: usize,
    ) -> Result<ReadResult, HcError> {
        let value = self
            .rpc_idempotent("terminal.read", json!({ "terminal": address, "lines": lines }))
            .await?;
        serde_json::from_value(value)
            .map_err(|err| HcError::Protocol(format!("terminal.read result: {err}")))
    }

    /// Lists live (or all) terminals via `terminal.list`.
    pub async fn terminal_list(&self, all: bool) -> Result<Value, HcError> {
        self.rpc_idempotent("terminal.list", json!({ "all": all }))
            .await
    }

    /// Fetches one terminal's facts via `terminal.get`.
    pub async fn terminal_get(&self, address: &str) -> Result<Value, HcError> {
        self.rpc_idempotent("terminal.get", json!({ "terminal": address }))
            .await
    }

    /// Starts a program in a new terminal via `terminal.run`.
    pub async fn terminal_run(&self, req: TerminalRunRequest) -> Result<Value, HcError> {
        let params = serde_json::to_value(req)
            .map_err(|err| HcError::Protocol(format!("serialize terminal.run: {err}")))?;
        self.current_conn().rpc_call("terminal.run", params).await
    }

    /// Pastes text and submits it to a terminal via `terminal.send`.
    pub async fn terminal_send(&self, address: &str, text: &str) -> Result<Value, HcError> {
        self.current_conn()
            .rpc_call("terminal.send", json!({ "terminal": address, "text": text }))
            .await
    }

    /// Presses keys on a terminal via `terminal.keys`.
    pub async fn terminal_keys(&self, address: &str, keys: &[&str]) -> Result<Value, HcError> {
        self.current_conn()
            .rpc_call("terminal.keys", json!({ "terminal": address, "keys": keys }))
            .await
    }

    /// Terminates a running terminal via `terminal.kill`.
    pub async fn terminal_kill(&self, address: &str) -> Result<Value, HcError> {
        self.current_conn()
            .rpc_call("terminal.kill", json!({ "terminal": address }))
            .await
    }

    /// Removes a finished terminal via `terminal.rm`.
    pub async fn terminal_rm(&self, address: &str) -> Result<Value, HcError> {
        self.current_conn()
            .rpc_call("terminal.rm", json!({ "terminal": address }))
            .await
    }

    /// Reads a text file locally or on a remote machine via `file.read`.
    pub async fn file_read(&self, req: FileReadRequest) -> Result<Value, HcError> {
        let params = serde_json::to_value(req)
            .map_err(|err| HcError::Protocol(format!("serialize file.read: {err}")))?;
        self.rpc_idempotent("file.read", params).await
    }

    /// Writes a file atomically via `file.write`.
    pub async fn file_write(&self, req: FileWriteRequest) -> Result<Value, HcError> {
        let params = serde_json::to_value(req)
            .map_err(|err| HcError::Protocol(format!("serialize file.write: {err}")))?;
        self.current_conn().rpc_call("file.write", params).await
    }

    /// Applies exact non-overlapping edits via `file.edit`.
    pub async fn file_edit(
        &self,
        path: &str,
        edits: Value,
        on: Option<&str>,
    ) -> Result<Value, HcError> {
        let mut params = json!({ "path": path, "edits": edits });
        if let Some(machine) = on {
            params["on"] = json!(machine);
        }
        self.current_conn().rpc_call("file.edit", params).await
    }

    /// Lists configured remote machines via `machine.list`.
    pub async fn machine_list(&self) -> Result<Value, HcError> {
        self.rpc_idempotent("machine.list", json!({})).await
    }

    /// Triggers an immediate dial to a configured machine via `machine.connect`.
    pub async fn machine_connect(&self, machine: &str) -> Result<Value, HcError> {
        self.current_conn()
            .rpc_call("machine.connect", json!({ "machine": machine }))
            .await
    }

    /// Executes a non-interactive RPC call on the current connection.
    pub async fn rpc_raw(&self, method: &str, params: Value) -> Result<Value, HcError> {
        self.current_conn().rpc_call(method, params).await
    }
}
