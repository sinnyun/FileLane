//! Order package builder: copies production files and verification screenshots
//! into a clean dated batch directory, renames them consistently, optionally
//! invokes TraceDraw on `.cdr` COPIES for outline/annotation, writes
//! `下单清单.txt` (UTF-8 BOM), and optionally archives the batch as `.zip`.

use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::core::services::TraceDrawService;
use crate::core::{EventBus, managed_tools};
use crate::shared::protocol::events;

const SCRIPT_PREPARE_ORDER_COPY: &str = r#"
(function() {
  const params = typeof __FILELANE_PARAMS__ !== 'undefined' ? __FILELANE_PARAMS__ : {};
  const convertToCurves = Boolean(params.convertToCurves);
  const autoAnnotate = Boolean(params.autoAnnotate);
  const label = String(params.label || '');
  const doc = typeof ActiveDocument !== 'undefined' ? ActiveDocument : null;
  if (!doc) return JSON.stringify({ ok: false, error: 'No active document' });
  let curvedCount = 0;
  if (convertToCurves) {
    const pageCount = doc.Pages && doc.Pages.Count ? doc.Pages.Count : 0;
    for (let i = 1; i <= pageCount; i++) {
      const p = doc.Pages.Item(i);
      const layerCount = p.Layers && p.Layers.Count ? p.Layers.Count : 0;
      for (let j = 1; j <= layerCount; j++) {
        const l = p.Layers.Item(j);
        const shapeCount = l.Shapes && l.Shapes.Count ? l.Shapes.Count : 0;
        for (let k = shapeCount; k >= 1; k--) {
          const s = l.Shapes.Item(k);
          if (s && s.Text && typeof s.ConvertToCurves === 'function') {
            try { s.ConvertToCurves(); curvedCount++; } catch (_) {}
          }
        }
      }
    }
  }
  if (autoAnnotate && label && doc.ActiveLayer && typeof doc.ActiveLayer.CreateArtisticText === 'function') {
    try {
      const txt = doc.ActiveLayer.CreateArtisticText(0, -10, label);
      if (txt) txt.Name = '@order:下单标注';
    } catch (_) {}
  }
  return JSON.stringify({ ok: true, curvedCount: curvedCount });
})();
"#;

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct OrderPackRow {
    pub id: String,
    pub enabled: bool,
    pub name: String,
    pub width_mm: Option<f64>,
    pub height_mm: Option<f64>,
    pub quantity: u32,
    pub unit: String,
    pub material: String,
    pub note: String,
    pub production_files: Vec<String>,
    pub preview_screenshots: Vec<String>,
    pub convert_to_curves: bool,
    pub auto_annotate: bool,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct OrderPackRequest {
    pub project_root: String,
    pub output_subdir: String,
    pub batch_name: String,
    pub recipient: String,
    pub create_zip: bool,
    pub rows: Vec<OrderPackRow>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderPackResponse {
    pub batch_dir: String,
    pub manifest_path: String,
    pub zip_path: Option<String>,
    pub copied_files: usize,
    pub warnings: Vec<String>,
}

fn sanitize_name(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            _ => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_end_matches('.');
    if trimmed.is_empty() {
        "未命名".to_string()
    } else {
        trimmed.to_string()
    }
}

fn sanitize_relative_subdir(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim().replace('\\', "/");
    if trimmed.is_empty() {
        return Ok(PathBuf::new());
    }
    let mut clean = PathBuf::new();
    for component in Path::new(&trimmed).components() {
        match component {
            Component::Normal(part) => clean.push(part),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(format!("不允许越界下单目录：{raw}"));
            }
        }
    }
    Ok(clean)
}

fn format_size_label(row: &OrderPackRow) -> String {
    match (row.width_mm, row.height_mm) {
        (Some(w), Some(h)) if w > 0.0 && h > 0.0 => format!("{}x{}mm", w, h),
        _ => String::new(),
    }
}

pub async fn execute_order_pack(
    events: &EventBus,
    tracedraw: Option<Arc<TraceDrawService>>,
    req: OrderPackRequest,
) -> Result<OrderPackResponse, String> {
    if req.project_root.trim().is_empty() {
        return Err("缺少项目根目录 projectRoot".to_string());
    }
    let enabled_rows: Vec<&OrderPackRow> = req.rows.iter().filter(|r| r.enabled).collect();
    if enabled_rows.is_empty() {
        return Err("请至少勾选一项要下单的物料".to_string());
    }

    let root = PathBuf::from(req.project_root.trim());
    let rel_sub = sanitize_relative_subdir(&req.output_subdir)?;
    let batch_folder = sanitize_name(if req.batch_name.trim().is_empty() {
        "下单包"
    } else {
        &req.batch_name
    });
    let batch_dir = root.join(rel_sub).join(&batch_folder);
    fs::create_dir_all(&batch_dir)
        .map_err(|e| format!("无法创建下单目录 ({}): {e}", batch_dir.display()))?;

    let mut copied_files = 0usize;
    let mut warnings = Vec::new();
    let mut lines = vec![
        format!("下单批次：{batch_folder}"),
        format!("收件方/工厂：{}", if req.recipient.trim().is_empty() { "未填写" } else { req.recipient.trim() }),
        format!("物料项数：{}", enabled_rows.len()),
        "--------------------------------------------------".to_string(),
    ];

    for (idx, row) in enabled_rows.iter().enumerate() {
        let seq = format!("{:02}", idx + 1);
        let safe_title = sanitize_name(&row.name);
        let size_label = format_size_label(row);
        let unit = if row.unit.trim().is_empty() { "套" } else { row.unit.trim() };
        let qty = row.quantity.max(1);

        events.emit(
            events::ORDER_PROGRESS,
            &json!({ "message": format!("正在整理 ({}/{}): {}", idx + 1, enabled_rows.len(), row.name) }),
        );

        let mut stem_parts = vec![seq.clone(), safe_title.clone()];
        if !size_label.is_empty() {
            stem_parts.push(size_label.clone());
        }
        stem_parts.push(format!("{qty}{unit}"));
        let base_stem = stem_parts.join("_");

        let mut copied_prod_names = Vec::new();
        for (fi, src_raw) in row.production_files.iter().enumerate() {
            let src = Path::new(src_raw.trim());
            if !src.is_file() {
                warnings.push(format!("制作文件不存在，已跳过：{src_raw}"));
                continue;
            }
            let ext = src
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or_default()
                .to_ascii_lowercase();
            let suffix = if row.production_files.len() > 1 {
                format!("_{}", fi + 1)
            } else {
                String::new()
            };
            let dest_name = if ext.is_empty() {
                format!("{base_stem}{suffix}")
            } else {
                format!("{base_stem}{suffix}.{ext}")
            };
            let dest = batch_dir.join(&dest_name);
            fs::copy(src, &dest)
                .map_err(|e| format!("复制制作文件失败 ({src_raw}): {e}"))?;
            copied_files += 1;
            copied_prod_names.push(dest_name.clone());

            // Post-process only the COPIED .cdr file, never the source file.
            if ext == "cdr" && (row.convert_to_curves || row.auto_annotate) {
                if let Some(td) = tracedraw.as_ref() {
                    let annotate_label = format!(
                        "{} | {} | {}{} | {}",
                        row.name,
                        if size_label.is_empty() { "未标尺寸" } else { &size_label },
                        qty,
                        unit,
                        row.material
                    );
                    let dest_str = dest.to_string_lossy().to_string();
                    let run_res = td
                        .0
                        .run_script(
                            Some(&dest_str),
                            SCRIPT_PREPARE_ORDER_COPY,
                            json!({
                                "convertToCurves": row.convert_to_curves,
                                "autoAnnotate": row.auto_annotate,
                                "label": annotate_label,
                            }),
                        )
                        .await;
                    if let Err(err) = run_res {
                        warnings.push(format!("CDR 副本预处理失败 ({dest_name}): {err}"));
                    } else if let Err(err) = td.0.call_tool("save", json!({ "path": dest_str })).await {
                        warnings.push(format!("保存 CDR 副本失败 ({dest_name}): {err}"));
                    }
                } else {
                    warnings.push(format!(
                        "未启用 TraceDraw，已跳过 CDR 副本转曲/标注：{dest_name}"
                    ));
                }
            }
        }

        let mut copied_preview_names = Vec::new();
        for (pi, src_raw) in row.preview_screenshots.iter().enumerate() {
            let src = Path::new(src_raw.trim());
            if !src.is_file() {
                warnings.push(format!("核对截图不存在，已跳过：{src_raw}"));
                continue;
            }
            let ext = src
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("png")
                .to_ascii_lowercase();
            let dest_name = format!("{seq}_{safe_title}_核对图_{}.{ext}", pi + 1);
            let dest = batch_dir.join(&dest_name);
            fs::copy(src, &dest)
                .map_err(|e| format!("复制核对截图失败 ({src_raw}): {e}"))?;
            copied_files += 1;
            copied_preview_names.push(dest_name);
        }

        lines.push(format!(
            "{seq}. {} | 尺寸: {} | 数量: {}{} | 材质工艺: {}",
            row.name,
            if size_label.is_empty() { "—" } else { &size_label },
            qty,
            unit,
            if row.material.trim().is_empty() { "—" } else { row.material.trim() }
        ));
        if !copied_prod_names.is_empty() {
            lines.push(format!("   制作文件：{}", copied_prod_names.join(", ")));
        }
        if !copied_preview_names.is_empty() {
            lines.push(format!("   核对截图：{}", copied_preview_names.join(", ")));
        }
        if !row.note.trim().is_empty() {
            lines.push(format!("   备注：{}", row.note.trim()));
        }
    }

    let manifest_path = batch_dir.join("下单清单.txt");
    // Prepend UTF-8 BOM so Windows Notepad renders Chinese cleanly.
    let mut manifest_bytes = vec![0xEF, 0xBB, 0xBF];
    manifest_bytes.extend_from_slice(lines.join("\r\n").as_bytes());
    fs::write(&manifest_path, manifest_bytes)
        .map_err(|e| format!("写入下单清单失败：{e}"))?;

    let zip_path = if req.create_zip {
        let zip = batch_dir.with_extension("zip");
        let mut cmd = Command::new("tar.exe");
        cmd.args(["-a", "-c", "-f"])
            .arg(&zip)
            .args(["-C"])
            .arg(&batch_dir)
            .arg(".");
        managed_tools::hide_window(&mut cmd);
        match cmd.output() {
            Ok(out) if out.status.success() => Some(zip.to_string_lossy().to_string()),
            Ok(out) => {
                warnings.push(format!(
                    "ZIP 打包失败：{}",
                    String::from_utf8_lossy(&out.stderr).trim()
                ));
                None
            }
            Err(err) => {
                warnings.push(format!("调用 tar.exe 打包失败：{err}"));
                None
            }
        }
    } else {
        None
    };

    events.emit(
        events::ORDER_PROGRESS,
        &json!({ "message": format!("下单整理完成：共复制 {copied_files} 个文件") }),
    );

    Ok(OrderPackResponse {
        batch_dir: batch_dir.to_string_lossy().to_string(),
        manifest_path: manifest_path.to_string_lossy().to_string(),
        zip_path,
        copied_files,
        warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn packs_renamed_copies_and_manifest_without_modifying_sources() {
        let dir = tempfile::tempdir().unwrap();
        let src_dir = dir.path().join("04_制作文件");
        fs::create_dir_all(&src_dir).unwrap();
        let prod = src_dir.join("raw_arch.png");
        let shot = src_dir.join("shot.png");
        fs::write(&prod, b"PROD-CONTENT").unwrap();
        fs::write(&shot, b"SHOT-CONTENT").unwrap();

        let events = EventBus::new();
        let req = OrderPackRequest {
            project_root: dir.path().to_string_lossy().to_string(),
            output_subdir: "05_下单文件".into(),
            batch_name: "第一批下单".into(),
            recipient: "恒通喷绘".into(),
            create_zip: false,
            rows: vec![OrderPackRow {
                id: "r1".into(),
                enabled: true,
                name: "门头拱门".into(),
                width_mm: Some(3000.0),
                height_mm: Some(1200.0),
                quantity: 2,
                unit: "套".into(),
                material: "户外黑底布".into(),
                note: "四周打扣".into(),
                production_files: vec![prod.to_string_lossy().to_string()],
                preview_screenshots: vec![shot.to_string_lossy().to_string()],
                convert_to_curves: false,
                auto_annotate: false,
            }],
        };

        let res = execute_order_pack(&events, None, req).await.unwrap();
        assert_eq!(res.copied_files, 2);
        assert!(Path::new(&res.batch_dir).join("01_门头拱门_3000x1200mm_2套.png").exists());
        assert!(Path::new(&res.batch_dir).join("01_门头拱门_核对图_1.png").exists());
        let manifest = fs::read_to_string(&res.manifest_path).unwrap();
        assert!(manifest.contains("恒通喷绘"));
        assert!(manifest.contains("门头拱门"));
        assert!(manifest.contains("户外黑底布"));
        assert_eq!(fs::read(&prod).unwrap(), b"PROD-CONTENT");
    }
}
