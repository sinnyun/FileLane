//! Lightweight JSON-RPC 2.0 over stdio MCP client for `tracedraw --mcp`.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::Mutex;

pub const MCP_PROTOCOL_VERSION: &str = "2024-11-05";
pub const DEFAULT_CALL_TIMEOUT: Duration = Duration::from_secs(30);

/// Generic line-delimited JSON-RPC 2.0 MCP transport, decoupled from OS processes
/// so unit tests can drive it over `tokio::io::duplex`.
pub struct McpTransport<R, W> {
    reader: BufReader<R>,
    writer: W,
    next_id: u64,
    server_protocol_version: Option<String>,
    server_version: Option<String>,
}

impl<R, W> McpTransport<R, W>
where
    R: AsyncBufRead + Unpin,
    W: AsyncWrite + Unpin,
{
    pub fn from_buf_reader(reader: R, writer: W) -> Self {
        Self {
            reader: BufReader::new(reader),
            writer,
            next_id: 1,
            server_protocol_version: None,
            server_version: None,
        }
    }
}

impl<R, W> McpTransport<R, W>
where
    R: tokio::io::AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    pub fn new(reader: R, writer: W) -> Self {
        Self {
            reader: BufReader::new(reader),
            writer,
            next_id: 1,
            server_protocol_version: None,
            server_version: None,
        }
    }

    pub fn protocol_version(&self) -> Option<&str> {
        self.server_protocol_version.as_deref()
    }

    pub fn server_version(&self) -> Option<&str> {
        self.server_version.as_deref()
    }

    async fn write_message(&mut self, msg: &Value) -> Result<(), String> {
        let mut line = serde_json::to_string(msg)
            .map_err(|err| format!("MCP serialize error: {err}"))?;
        line.push('\n');
        self.writer
            .write_all(line.as_bytes())
            .await
            .map_err(|err| format!("MCP write error: {err}"))?;
        self.writer
            .flush()
            .await
            .map_err(|err| format!("MCP flush error: {err}"))?;
        Ok(())
    }

    async fn read_response_for_id(&mut self, expected_id: u64) -> Result<Value, String> {
        let mut line = String::new();
        loop {
            line.clear();
            let bytes = self
                .reader
                .read_line(&mut line)
                .await
                .map_err(|err| format!("MCP read error: {err}"))?;
            if bytes == 0 {
                return Err("TraceDraw MCP server closed stdout unexpectedly".to_string());
            }
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let msg: Value = serde_json::from_str(trimmed)
                .map_err(|err| format!("Invalid JSON from TraceDraw MCP: {err} ({trimmed})"))?;

            // Ignore notifications without an `id`.
            let Some(msg_id) = msg.get("id").and_then(Value::as_u64) else {
                continue;
            };
            if msg_id != expected_id {
                continue;
            }
            if let Some(error) = msg.get("error") {
                let code = error.get("code").and_then(Value::as_i64).unwrap_or(-1);
                let message = error
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("Unknown MCP error");
                return Err(format!("TraceDraw MCP error ({code}): {message}"));
            }
            return Ok(msg.get("result").cloned().unwrap_or(Value::Null));
        }
    }

    pub async fn request(
        &mut self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, String> {
        let id = self.next_id;
        self.next_id += 1;
        let payload = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        tokio::time::timeout(timeout, async {
            self.write_message(&payload).await?;
            self.read_response_for_id(id).await
        })
        .await
        .map_err(|_| format!("TraceDraw MCP request '{method}' timed out after {timeout:?}"))?
    }

    pub async fn notify(&mut self, method: &str, params: Value) -> Result<(), String> {
        let payload = json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        });
        self.write_message(&payload).await
    }

    pub async fn initialize(&mut self, timeout: Duration) -> Result<Value, String> {
        let result = self
            .request(
                "initialize",
                json!({
                    "protocolVersion": MCP_PROTOCOL_VERSION,
                    "capabilities": {},
                    "clientInfo": {
                        "name": "FileLane",
                        "version": env!("CARGO_PKG_VERSION"),
                    }
                }),
                timeout,
            )
            .await?;
        self.server_protocol_version = result
            .get("protocolVersion")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        self.server_version = result
            .get("serverInfo")
            .and_then(|s| s.get("version"))
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        self.notify("notifications/initialized", json!({})).await?;
        Ok(result)
    }

    pub async fn list_tools(&mut self, timeout: Duration) -> Result<Value, String> {
        self.request("tools/list", json!({}), timeout).await
    }

    pub async fn call_tool(
        &mut self,
        name: &str,
        arguments: Value,
        timeout: Duration,
    ) -> Result<Value, String> {
        self.request(
            "tools/call",
            json!({
                "name": name,
                "arguments": arguments,
            }),
            timeout,
        )
        .await
    }
}

fn check_window_reply(reply: &Value) -> Result<(), String> {
    if reply["isError"] == true {
        return Err(reply["content"][0]["text"].as_str().unwrap_or("TraceDraw 调用失败").to_owned());
    }
    Ok(())
}

struct LiveMcpSession {
    exe_path: PathBuf,
    child: Child,
    transport: McpTransport<ChildStdout, ChildStdin>,
}

impl LiveMcpSession {
    async fn spawn(exe_path: &Path, timeout: Duration, mode: &str) -> Result<Self, String> {
        let mut cmd = Command::new(exe_path);
        cmd.arg(mode)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(windows)]
        {
            cmd.creation_flags(0x08000000);
        }
        if let Some(parent) = exe_path.parent() {
            cmd.current_dir(parent);
        }

        let mut child = cmd
            .spawn()
            .map_err(|err| format!("启动 TraceDraw MCP 进程失败 ({}): {err}", exe_path.display()))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "无法打开 TraceDraw MCP stdin".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "无法打开 TraceDraw MCP stdout".to_string())?;

        let mut transport = McpTransport::new(stdout, stdin);
        transport.initialize(timeout).await?;

        Ok(Self {
            exe_path: exe_path.to_path_buf(),
            child,
            transport,
        })
    }

    fn is_usable_for(&mut self, exe_path: &Path) -> bool {
        if self.exe_path != exe_path {
            return false;
        }
        matches!(self.child.try_wait(), Ok(None))
    }

    async fn shutdown(mut self) {
        let _ = self.child.start_kill();
        let _ = tokio::time::timeout(Duration::from_secs(2), self.child.wait()).await;
    }
}

/// Proofs run only in their own headless process. A built-in proof stays in memory;
/// an archive proof opens only a derived temporary document, never the source template.
pub(super) enum ProofSource<'a> {
    Builtin { args: Value, script: Option<String> },
    TemporaryDocument(&'a Path),
}

pub(super) fn proof_dpi(width: f64, height: f64) -> Result<u32, String> {
    if [width, height].iter().any(|edge| !edge.is_finite() || !(0.01..=50_000.0).contains(edge)) {
        return Err("页面尺寸超出校样范围（单边 0.01 至 50000 mm）；不会更改原稿".into());
    }
    Ok((1500.0 * 25.4 / width.max(height)).floor().clamp(1., 300.) as u32)
}

/// Manages a lazily-spawned, reusable `tracedraw --mcp` child process.
pub struct McpSessionManager {
    session: Mutex<Option<LiveMcpSession>>,
    timeout: Duration,
}

impl Default for McpSessionManager {
    fn default() -> Self {
        Self::new(DEFAULT_CALL_TIMEOUT)
    }
}

impl McpSessionManager {
    pub fn new(timeout: Duration) -> Self {
        Self {
            session: Mutex::new(None),
            timeout,
        }
    }

    async fn ensure_session<'a>(
        guard: &'a mut Option<LiveMcpSession>,
        exe_path: &Path,
        timeout: Duration,
    ) -> Result<&'a mut LiveMcpSession, String> {
        let need_restart = match guard.as_mut() {
            Some(existing) => !existing.is_usable_for(exe_path),
            None => true,
        };
        if need_restart {
            if let Some(old) = guard.take() {
                old.shutdown().await;
            }
            let spawned = LiveMcpSession::spawn(exe_path, timeout, "--mcp").await?;
            *guard = Some(spawned);
        }
        Ok(guard.as_mut().expect("session just initialized"))
    }

    pub(super) async fn export_proof(&self, exe: &Path, source: ProofSource<'_>, png: &Path) -> Result<(), String> {
        let mut adapter = LiveMcpSession::spawn(exe, self.timeout, "--mcp").await?;
        let result = async {
            let client = &mut adapter.transport;
            match source {
                ProofSource::TemporaryDocument(path) => {
                    check_window_reply(&client.call_tool("open", json!({"path":path}), self.timeout).await?)?;
                }
                ProofSource::Builtin {args, script} => {
                    check_window_reply(&client.call_tool("new_document", args, self.timeout).await?)?;
                    if let Some(source) = script {
                        check_window_reply(&client.call_tool("run_script", json!({"source":source}), self.timeout).await?)?;
                    }
                }
            }
            let info = client.call_tool("document_info", json!({}), self.timeout).await?;
            check_window_reply(&info)?;
            let doc: Value = serde_json::from_str(info["content"][0]["text"].as_str().unwrap_or(""))
                .map_err(|_| "无法读取校样页面")?;
            let size = &doc["pages"][0]["size_mm"];
            let dpi = proof_dpi(size["width"].as_f64().ok_or("缺少页面宽度")?,
                size["height"].as_f64().ok_or("缺少页面高度")?)?;
            let export = client.call_tool("export", json!({"path":png, "dpi":dpi, "page_index":0}), self.timeout).await?;
            check_window_reply(&export)
        }.await;
        adapter.shutdown().await;
        result
    }

    // Use an isolated process so concurrent file operations cannot replace the active document.
    pub async fn save_project_document(
        &self, exe_path: &Path, args: Value, script: Option<String>, output: &Path,
    ) -> Result<(), String> {
        let dir = output.parent().ok_or("缺少输出目录")?;
        let staging = tempfile::tempdir_in(dir).map_err(|e| e.to_string())?;
        let temp = staging.path().join("draft.tdraw");
        let mut adapter = LiveMcpSession::spawn(exe_path, self.timeout, "--mcp").await?;
        let result = async {
            let client = &mut adapter.transport;
            check_window_reply(&client.call_tool("new_document", args, self.timeout).await?)?;
            if let Some(source) = script {
                check_window_reply(&client.call_tool("run_script", json!({"source": source}), self.timeout).await?)?;
            }
            check_window_reply(&client.call_tool("save", json!({"path": temp}), self.timeout).await?)
        }.await;
        adapter.shutdown().await;
        result?;
        let mut file = std::fs::File::open(temp).map_err(|e| e.to_string())?;
        let mut copy = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
        std::io::copy(&mut file, &mut copy).map_err(|e| e.to_string())?;
        copy.persist_noclobber(output).map_err(|e| e.to_string())?;
        Ok(())
    }

    // Keep the desktop adapter separate from the reusable file-editing session.
    pub async fn window_document(
        &self, exe_path: &Path, action: &str, args: Value, script: Option<String>,
    ) -> Result<(), String> {
        let mut adapter = LiveMcpSession::spawn(exe_path, self.timeout, "--mcp-window").await?;
        let result = async {
            let reply = adapter.transport.call_tool(action, args, self.timeout).await?;
            check_window_reply(&reply)?;
            if let Some(source) = script {
                let info = adapter.transport.call_tool("document_info", json!({}), self.timeout).await?;
                check_window_reply(&info)?;
                let doc: Value = serde_json::from_str(info["content"][0]["text"].as_str().unwrap_or(""))
                    .map_err(|_| "无法确认活动图稿")?;
                if doc.get("file") != Some(&Value::Null) || doc["modified"] != false {
                    return Err("活动图稿已改变，已停止排版".to_string());
                }
                let reply = adapter.transport.call_tool("run_script", json!({ "source": source }), self.timeout).await?;
                check_window_reply(&reply)?;
            }
            Ok(())
        }.await;
        adapter.shutdown().await;
        result
    }

    pub async fn ping(&self, exe_path: &Path) -> Result<(Option<String>, Option<String>, Value), String> {
        let mut guard = self.session.lock().await;
        let session = Self::ensure_session(&mut guard, exe_path, self.timeout).await?;
        let protocol_version = session.transport.protocol_version().map(ToOwned::to_owned);
        let server_version = session.transport.server_version().map(ToOwned::to_owned);
        match session.transport.list_tools(self.timeout).await {
            Ok(tools) => Ok((protocol_version, server_version, tools)),
            Err(err) => {
                if let Some(dead) = guard.take() {
                    dead.shutdown().await;
                }
                Err(err)
            }
        }
    }

    pub async fn call_tool(
        &self,
        exe_path: &Path,
        name: &str,
        arguments: Value,
    ) -> Result<Value, String> {
        let mut guard = self.session.lock().await;
        let session = Self::ensure_session(&mut guard, exe_path, self.timeout).await?;
        match session
            .transport
            .call_tool(name, arguments, self.timeout)
            .await
        {
            Ok(result) => Ok(result),
            Err(err) => {
                if let Some(dead) = guard.take() {
                    dead.shutdown().await;
                }
                Err(err)
            }
        }
    }

    pub async fn shutdown(&self) {
        let taken = self.session.lock().await.take();
        if let Some(session) = taken {
            session.shutdown().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::duplex;

    #[tokio::test]
    async fn mcp_transport_handshake_list_and_call() {
        let (client_read, server_write) = duplex(8192);
        let (server_read, client_write) = duplex(8192);

        let server = tokio::spawn(async move {
            let mut reader = BufReader::new(server_read);
            let mut writer = server_write;
            let mut line = String::new();

            // 1. initialize
            reader.read_line(&mut line).await.unwrap();
            let req: Value = serde_json::from_str(&line).unwrap();
            assert_eq!(req["method"], "initialize");
            let id = req["id"].as_u64().unwrap();
            let resp = json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": { "protocolVersion": "2024-11-05", "capabilities": { "tools": {} } }
            });
            writer
                .write_all(format!("{resp}\n").as_bytes())
                .await
                .unwrap();

            // 2. notifications/initialized
            line.clear();
            reader.read_line(&mut line).await.unwrap();
            let notif: Value = serde_json::from_str(&line).unwrap();
            assert_eq!(notif["method"], "notifications/initialized");

            // 3. tools/list (emit a stray notification first to verify skipping)
            line.clear();
            reader.read_line(&mut line).await.unwrap();
            let req: Value = serde_json::from_str(&line).unwrap();
            assert_eq!(req["method"], "tools/list");
            let id = req["id"].as_u64().unwrap();
            writer
                .write_all(b"{\"jsonrpc\":\"2.0\",\"method\":\"notifications/log\",\"params\":{}}\n")
                .await
                .unwrap();
            let resp = json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": { "tools": [{ "name": "run_script", "description": "Run JS" }] }
            });
            writer
                .write_all(format!("{resp}\n").as_bytes())
                .await
                .unwrap();

            // 4. tools/call returning error
            line.clear();
            reader.read_line(&mut line).await.unwrap();
            let req: Value = serde_json::from_str(&line).unwrap();
            assert_eq!(req["method"], "tools/call");
            let id = req["id"].as_u64().unwrap();
            let resp = json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32000, "message": "boom" }
            });
            writer
                .write_all(format!("{resp}\n").as_bytes())
                .await
                .unwrap();
        });

        let mut transport = McpTransport::new(client_read, client_write);
        let init = transport.initialize(Duration::from_secs(2)).await.unwrap();
        assert_eq!(init["protocolVersion"], "2024-11-05");
        assert_eq!(transport.protocol_version(), Some("2024-11-05"));

        let tools = transport.list_tools(Duration::from_secs(2)).await.unwrap();
        assert_eq!(tools["tools"][0]["name"], "run_script");

        let err = transport
            .call_tool("run_script", json!({ "code": "1+1" }), Duration::from_secs(2))
            .await
            .unwrap_err();
        assert!(err.contains("boom"));

        server.await.unwrap();
    }

    #[tokio::test]
    async fn mcp_transport_times_out_when_server_is_silent() {
        let (client_read, _server_write) = duplex(1024);
        let (_server_read, client_write) = duplex(1024);

        let mut transport = McpTransport::new(client_read, client_write);
        let err = transport
            .initialize(Duration::from_millis(80))
            .await
            .unwrap_err();
        assert!(err.contains("timed out"));
    }
}
