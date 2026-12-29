//! Backend `cordis-rs` plugin for production order packing, dimension/DPI
//! inspection, safe copy-only CDR outline/annotation via `TraceDrawService`,
//! and exporting MCP client config JSON for AI auto-annotation.

pub mod inspect;
pub mod packer;

use std::borrow::Cow;
use std::convert::Infallible;
use std::sync::Arc;

use cordis::{Context, FiberHandle, InjectSpec, Plugin, PreparedPlugin, Service};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::core::bridge::{BoxFuture, BridgeRegistry, EventBus};
use crate::core::services::TraceDrawService;
use crate::shared::protocol::commands;

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct InspectOrderRequest {
    path: String,
}

pub struct OrderPackPlugin;

impl Plugin for OrderPackPlugin {
    type Config = ();
    type Input = ();
    type PrepareError = Infallible;
    type ApplyError = std::io::Error;

    fn name(&self) -> Cow<'_, str> {
        Cow::Borrowed("order_pack")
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

        let dispose_inspect = bridge.register_typed(commands::ORDER_INSPECT_FILE, {
            let ctx = ctx.clone();
            move |req: InspectOrderRequest| {
                let ctx = ctx.clone();
                async move {
                    if req.path.trim().is_empty() {
                        return Err("缺少文件路径".to_string());
                    }
                    let td = ctx.try_service::<TraceDrawService>().ok();
                    let res = inspect::inspect_order_file(&req.path, td).await;
                    serde_json::to_value(res).map_err(|e| e.to_string())
                }
            }
        });

        let dispose_pack = bridge.register_typed(commands::ORDER_EXECUTE_PACK, {
            let ctx = ctx.clone();
            let events = Arc::clone(&events);
            move |req: packer::OrderPackRequest| {
                let ctx = ctx.clone();
                let events = Arc::clone(&events);
                async move {
                    let td = ctx.try_service::<TraceDrawService>().ok();
                    let res = packer::execute_order_pack(&events, td, req).await?;
                    serde_json::to_value(res).map_err(|e| e.to_string())
                }
            }
        });

        let dispose_mcp = bridge.register_typed(commands::ORDER_MCP_CONFIG, {
            let ctx = ctx.clone();
            move |_payload: Value| {
                let ctx = ctx.clone();
                async move {
                    let td = ctx.try_service::<TraceDrawService>().ok();
                    let exe_path = td
                        .as_ref()
                        .and_then(|s| {
                            s.0.status()
                                .get("tracedraw")
                                .and_then(|v| v.get("path"))
                                .and_then(Value::as_str)
                                .map(ToOwned::to_owned)
                        })
                        .unwrap_or_else(|| "tracedraw.exe".to_string());

                    let config = json!({
                        "mcpServers": {
                            "tracedraw": {
                                "command": exe_path,
                                "args": ["--mcp"]
                            }
                        }
                    });
                    Ok::<Value, String>(json!({
                        "executablePath": exe_path,
                        "headlessConfigJson": serde_json::to_string_pretty(&config).unwrap_or_default(),
                        "windowBridgeHint": "如需边看边改，可在 TraceDraw 中开启「Options > Global > General > Let AI agents on this computer edit the open drawing (MCP)」，并使用 --mcp-window 桥接。",
                    }))
                }
            }
        });

        let _ = ctx
            .effect_sync(move || {
                dispose_inspect();
                dispose_pack();
                dispose_mcp();
            })
            .map_err(|err| {
                std::io::Error::other(format!("Failed to register order_pack cleanup: {err}"))
            })?;
        Ok(())
    }
}

pub fn spawn(ctx: &Context) -> BoxFuture<Result<FiberHandle, String>> {
    let ctx = ctx.clone();
    Box::pin(async move {
        let prepared = PreparedPlugin::from_input(OrderPackPlugin, ());
        ctx.spawn(prepared)
            .await
            .map_err(|err| format!("Failed to spawn order_pack plugin: {err}"))
    })
}
