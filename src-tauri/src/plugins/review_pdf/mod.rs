//! Backend `cordis-rs` plugin merging review images (and optional `.cdr` pages
//! auto-exported via `TraceDrawService`) into size-bounded A3 PDF decks.

pub mod pdf_writer;

use std::borrow::Cow;
use std::convert::Infallible;
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Arc;

use cordis::{Context, FiberHandle, InjectSpec, Plugin, PreparedPlugin, Service};
use serde::Deserialize;
use serde_json::json;

use crate::core::bridge::{BoxFuture, BridgeRegistry, EventBus};
use crate::core::services::TraceDrawService;
use crate::shared::protocol::{commands, events};

use pdf_writer::{PdfOrientation, encode_images_to_a3_pdf, next_versioned_pdf_path};

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct ReviewPdfPageInput {
    pub path: String,
    pub title: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct ReviewExportPdfRequest {
    pub output_dir: String,
    pub base_name: String,
    pub pages: Vec<ReviewPdfPageInput>,
    pub orientation: PdfOrientation,
    pub max_size_mb: Option<f64>,
    pub auto_version: Option<bool>,
}

pub struct ReviewPdfPlugin;

impl Plugin for ReviewPdfPlugin {
    type Config = ();
    type Input = ();
    type PrepareError = Infallible;
    type ApplyError = std::io::Error;

    fn name(&self) -> Cow<'_, str> {
        Cow::Borrowed("review_pdf")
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

        let dispose = bridge.register_typed(commands::REVIEW_EXPORT_PDF, {
            let ctx = ctx.clone();
            let events = Arc::clone(&events);
            move |req: ReviewExportPdfRequest| {
                let ctx = ctx.clone();
                let events = Arc::clone(&events);
                async move {
                    if req.output_dir.trim().is_empty() {
                        return Err("缺少输出目录 outputDir".to_string());
                    }
                    if req.pages.is_empty() {
                        return Err("请至少选择一页导图".to_string());
                    }

                    let out_dir = PathBuf::from(req.output_dir.trim());
                    fs::create_dir_all(&out_dir)
                        .map_err(|e| format!("无法创建输出目录 ({}): {e}", out_dir.display()))?;

                    let temp_dir = tempfile::tempdir()
                        .map_err(|e| format!("创建临时导图目录失败：{e}"))?;
                    let tracedraw = ctx.try_service::<TraceDrawService>().ok();

                    let mut resolved_images = Vec::new();
                    let mut warnings = Vec::new();

                    for (idx, page) in req.pages.iter().enumerate() {
                        let p = PathBuf::from(page.path.trim());
                        let ext = p
                            .extension()
                            .and_then(|s| s.to_str())
                            .unwrap_or_default()
                            .to_ascii_lowercase();
                        if !p.is_file() {
                            warnings.push(format!("跳过不存在的文件：{}", page.path));
                            continue;
                        }
                        if ext == "cdr" {
                            let Some(td) = tracedraw.as_ref() else {
                                warnings.push(format!(
                                    "跳过 .cdr 文件（未启用 TraceDraw 桥接）：{}",
                                    page.path
                                ));
                                continue;
                            };
                            events.emit(
                                events::REVIEW_PROGRESS,
                                &json!({
                                    "message": format!("正在自动导图 ({}/{})…", idx + 1, req.pages.len())
                                }),
                            );
                            let temp_png = temp_dir.path().join(format!("page_{idx}.png"));
                            let temp_png_str = temp_png.to_string_lossy().to_string();
                            if let Err(err) = td
                                .0
                                .call_tool("open", json!({ "path": page.path }))
                                .await
                            {
                                warnings.push(format!("打开 .cdr 失败 ({}): {err}", page.path));
                                continue;
                            }
                            if let Err(err) = td
                                .0
                                .call_tool(
                                    "export",
                                    json!({
                                        "path": temp_png_str,
                                        "page_index": 0,
                                        "dpi": 150
                                    }),
                                )
                                .await
                            {
                                warnings.push(format!("导出 .cdr 预览失败 ({}): {err}", page.path));
                                continue;
                            }
                            if temp_png.is_file() {
                                resolved_images.push(temp_png);
                            }
                        } else {
                            resolved_images.push(p);
                        }
                    }

                    if resolved_images.is_empty() {
                        return Err("没有可用于合成 PDF 的有效页面图片".to_string());
                    }

                    let max_mb = req.max_size_mb.unwrap_or(19.0).clamp(0.5, 200.0);
                    let max_bytes = (max_mb * 1024.0 * 1024.0).round() as u64;
                    let orientation = req.orientation;
                    let progress_events = Arc::clone(&events);

                    let (pdf_bytes, used_dpi, used_quality) = tokio::task::spawn_blocking(move || {
                        encode_images_to_a3_pdf(&resolved_images, orientation, max_bytes, |msg| {
                            progress_events.emit(events::REVIEW_PROGRESS, &json!({ "message": msg }));
                        })
                    })
                    .await
                    .map_err(|e| e.to_string())??;

                    let base_name = if req.base_name.trim().is_empty() {
                        "方案审阅"
                    } else {
                        req.base_name.trim()
                    };
                    let (output_path, version) = next_versioned_pdf_path(
                        &out_dir,
                        base_name,
                        req.auto_version.unwrap_or(true),
                    );

                    let mut tmp = tempfile::NamedTempFile::new_in(&out_dir)
                        .map_err(|e| format!("创建临时 PDF 失败：{e}"))?;
                    tmp.write_all(&pdf_bytes)
                        .map_err(|e| format!("写入 PDF 失败：{e}"))?;
                    tmp.flush()
                        .map_err(|e| format!("刷新 PDF 失败：{e}"))?;
                    tmp.as_file()
                        .sync_all()
                        .map_err(|e| format!("同步 PDF 失败：{e}"))?;
                    tmp.persist(&output_path)
                        .map_err(|e| format!("落盘 PDF 失败 ({}): {}", output_path.display(), e.error))?;

                    events.emit(
                        events::REVIEW_PROGRESS,
                        &json!({ "message": format!("审阅 PDF 已生成：{}", output_path.display()) }),
                    );

                    Ok::<serde_json::Value, String>(json!({
                        "outputPath": output_path,
                        "pageCount": req.pages.len(),
                        "sizeBytes": pdf_bytes.len(),
                        "usedDpi": used_dpi,
                        "usedQuality": used_quality,
                        "version": version,
                        "warnings": warnings,
                    }))
                }
            }
        });

        let _ = ctx
            .effect_sync(move || dispose())
            .map_err(|err| {
                std::io::Error::other(format!("Failed to register review_pdf cleanup: {err}"))
            })?;
        Ok(())
    }
}

pub fn spawn(ctx: &Context) -> BoxFuture<Result<FiberHandle, String>> {
    let ctx = ctx.clone();
    Box::pin(async move {
        let prepared = PreparedPlugin::from_input(ReviewPdfPlugin, ());
        ctx.spawn(prepared)
            .await
            .map_err(|err| format!("Failed to spawn review_pdf plugin: {err}"))
    })
}
