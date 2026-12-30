//! Backend `cordis-rs` plugin bridging FileLane to a managed TraceDraw instance
//! via Model Context Protocol (`tracedraw --mcp`).

pub mod batch;
pub mod mcp_client;
pub mod scripts;
pub mod tool;

use std::borrow::Cow;
use std::convert::Infallible;
use std::sync::Arc;

use cordis::{Context, FiberHandle, InjectSpec, Plugin, PreparedPlugin, Service};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::core::bridge::{BoxFuture, BridgeRegistry, EventBus};
use crate::core::services::{TraceDrawProvider, TraceDrawService};
use crate::shared::protocol::commands;

use mcp_client::McpSessionManager;
use tool::TraceDrawToolsRequest;

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct InspectRequest {
    path: String,
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct RunScriptRequest {
    path: Option<String>,
    script: Option<String>,
    template_id: Option<String>,
    #[serde(default)]
    params: Value,
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct ExportRequest {
    path: String,
    output_path: String,
    format: Option<String>,
    page_index: Option<u32>,
    dpi: Option<u32>,
}

struct LiveTraceDrawProvider {
    manager: Arc<McpSessionManager>,
}

impl TraceDrawProvider for LiveTraceDrawProvider {
    fn status(&self) -> Value {
        tool::detect_status()
    }

    fn call_tool<'a>(
        &'a self,
        tool_name: &'a str,
        arguments: Value,
    ) -> BoxFuture<Result<Value, String>> {
        let manager = Arc::clone(&self.manager);
        let name = tool_name.to_string();
        Box::pin(async move {
            let (exe_path, _) = tool::resolve_tracedraw()?;
            manager.call_tool(&exe_path, &name, arguments).await
        })
    }

    fn run_script<'a>(
        &'a self,
        file_path: Option<&'a str>,
        script: &'a str,
        params: Value,
    ) -> BoxFuture<Result<Value, String>> {
        let manager = Arc::clone(&self.manager);
        let path_owned = file_path.map(ToOwned::to_owned);
        let script_owned = script.to_string();
        Box::pin(async move {
            let (exe_path, _) = tool::resolve_tracedraw()?;
            if let Some(p) = path_owned.as_deref().filter(|s| !s.trim().is_empty()) {
                manager
                    .call_tool(&exe_path, "open", json!({ "path": p }))
                    .await?;
            }
            let injected = scripts::build_script_with_params(&script_owned, &params)?;
            manager
                .call_tool(&exe_path, "run_script", json!({ "source": injected }))
                .await
        })
    }
}

pub struct TraceDrawBridgePlugin;

impl Plugin for TraceDrawBridgePlugin {
    type Config = ();
    type Input = ();
    type PrepareError = Infallible;
    type ApplyError = std::io::Error;

    fn name(&self) -> Cow<'_, str> {
        Cow::Borrowed("tracedraw_bridge")
    }

    fn inject(&self) -> InjectSpec {
        InjectSpec::none()
            .require(BridgeRegistry::NAME)
            .require(EventBus::NAME)
    }

    fn prepare(&self, _config: Self::Config) -> Result<Self::Input, Self::PrepareError> {
        Ok(())
    }

    async fn apply(&self, ctx: Context, _input: &Self::Input) -> Result<(), Self::ApplyError> {
        let bridge = ctx
            .try_service::<BridgeRegistry>()
            .map_err(|err| std::io::Error::other(format!("BridgeRegistry unavailable: {err}")))?;
        let events = ctx
            .try_service::<EventBus>()
            .map_err(|err| std::io::Error::other(format!("EventBus unavailable: {err}")))?;

        let manager = Arc::new(McpSessionManager::default());
        let provider: Arc<dyn TraceDrawProvider> = Arc::new(LiveTraceDrawProvider {
            manager: Arc::clone(&manager),
        });
        let _ = ctx
            .provide(Arc::new(TraceDrawService(Arc::clone(&provider))))
            .map_err(|err| {
                std::io::Error::other(format!("Failed to provide TraceDrawService: {err}"))
            })?;

        let dispose_tools = bridge.register_typed(commands::TRACEDRAW_TOOLS, {
            let events = Arc::clone(&events);
            let manager = Arc::clone(&manager);
            move |payload: Value| {
                let events = Arc::clone(&events);
                let manager = Arc::clone(&manager);
                async move {
                    let req: TraceDrawToolsRequest = if payload.is_null() {
                        TraceDrawToolsRequest {
                            action: "status".to_string(),
                            ..Default::default()
                        }
                    } else {
                        serde_json::from_value(payload)
                            .map_err(|e| format!("Invalid tracedraw:tools request: {e}"))?
                    };
                    if matches!(
                        req.action.as_str(),
                        "install" | "setCustomPath" | "clearCustomPath" | "pickCustomPath"
                    ) {
                        manager.shutdown().await;
                    }
                    tool::handle_tools(&events, req).await
                }
            }
        });

        let dispose_ping = bridge.register_typed(commands::TRACEDRAW_PING, {
            let manager = Arc::clone(&manager);
            move |_payload: Value| {
                let manager = Arc::clone(&manager);
                async move {
                    let (exe_path, _) = tool::resolve_tracedraw()?;
                    let (protocol_version, server_version, raw_tools) = manager.ping(&exe_path).await?;
                    let version = server_version.or_else(|| tool::probe_version(&exe_path));
                    let tools = raw_tools
                        .get("tools")
                        .and_then(Value::as_array)
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|t| {
                                    let name = t.get("name")?.as_str()?.to_string();
                                    let description = t
                                        .get("description")
                                        .and_then(Value::as_str)
                                        .map(ToOwned::to_owned);
                                    Some(json!({ "name": name, "description": description }))
                                })
                                .collect::<Vec<_>>()
                        })
                        .unwrap_or_default();
                    Ok::<Value, String>(json!({
                        "ok": true,
                        "path": exe_path,
                        "version": version,
                        "protocolVersion": protocol_version,
                        "tools": tools,
                    }))
                }
            }
        });

        let dispose_inspect = bridge.register_typed(commands::TRACEDRAW_INSPECT, {
            let manager = Arc::clone(&manager);
            move |req: InspectRequest| {
                let manager = Arc::clone(&manager);
                async move {
                    if req.path.trim().is_empty() {
                        return Err("缺少文件路径".to_string());
                    }
                    let (exe_path, _) = tool::resolve_tracedraw()?;
                    manager
                        .call_tool(&exe_path, "open", json!({ "path": req.path }))
                        .await?;
                    let info = manager
                        .call_tool(&exe_path, "document_info", json!({}))
                        .await?;
                    Ok::<Value, String>(json!({
                        "path": req.path,
                        "raw": info,
                    }))
                }
            }
        });

        let dispose_run = bridge.register_typed(commands::TRACEDRAW_RUN_SCRIPT, {
            let provider = Arc::clone(&provider);
            move |req: RunScriptRequest| {
                let provider = Arc::clone(&provider);
                async move {
                    let script = if let Some(tpl) = req.template_id.as_deref() {
                        scripts::resolve_builtin_script(tpl)
                            .ok_or_else(|| format!("未知内置脚本模板：{tpl}"))?
                            .to_string()
                    } else if let Some(code) = req.script {
                        code
                    } else {
                        return Err("必须提供 templateId 或 script".to_string());
                    };
                    provider
                        .run_script(req.path.as_deref(), &script, req.params)
                        .await
                }
            }
        });

        let dispose_export = bridge.register_typed(commands::TRACEDRAW_EXPORT, {
            let manager = Arc::clone(&manager);
            move |req: ExportRequest| {
                let manager = Arc::clone(&manager);
                async move {
                    if req.path.trim().is_empty() || req.output_path.trim().is_empty() {
                        return Err("缺少源文件或输出路径".to_string());
                    }
                    let (exe_path, _) = tool::resolve_tracedraw()?;
                    manager
                        .call_tool(&exe_path, "open", json!({ "path": req.path }))
                        .await?;
                    let mut args = serde_json::Map::new();
                    args.insert("path".into(), Value::String(req.output_path));
                    if let Some(page) = req.page_index {
                        args.insert("page_index".into(), json!(page));
                    }
                    if let Some(dpi) = req.dpi {
                        args.insert("dpi".into(), json!(dpi));
                    }
                    manager
                        .call_tool(&exe_path, "export", Value::Object(args))
                        .await
                }
            }
        });

        let dispose_preview = bridge.register_typed(commands::TRACEDRAW_PREVIEW_LAYOUT, {
            move |req: batch::BatchGenerateRequest| async move { batch::preview_layout(req).await }
        });

        let dispose_batch = bridge.register_typed(commands::TRACEDRAW_BATCH_GENERATE, {
            let events = Arc::clone(&events);
            let manager = Arc::clone(&manager);
            move |req: batch::BatchGenerateRequest| {
                let events = Arc::clone(&events);
                let manager = Arc::clone(&manager);
                async move { batch::execute_batch_generate(&events, &manager, req).await }
            }
        });

        let dispose_manager = Arc::clone(&manager);
        let _ = ctx
            .effect_sync(move || {
                dispose_tools();
                dispose_ping();
                dispose_inspect();
                dispose_run();
                dispose_export();
                dispose_preview();
                dispose_batch();
                if let Ok(handle) = tokio::runtime::Handle::try_current() {
                    handle.spawn(async move {
                        dispose_manager.shutdown().await;
                    });
                }
            })
            .map_err(|err| {
                std::io::Error::other(format!(
                    "Failed to register tracedraw_bridge cleanup: {err}"
                ))
            })?;

        Ok(())
    }
}

pub fn spawn(ctx: &Context) -> BoxFuture<Result<FiberHandle, String>> {
    let ctx = ctx.clone();
    Box::pin(async move {
        let prepared = PreparedPlugin::from_input(TraceDrawBridgePlugin, ());
        ctx.spawn(prepared)
            .await
            .map_err(|err| format!("Failed to spawn tracedraw_bridge plugin: {err}"))
    })
}
