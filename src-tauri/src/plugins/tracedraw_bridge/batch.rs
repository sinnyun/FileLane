//! Batch project scaffolding and template-driven CDR/PSD generation.
//!
//! Never modifies source template files in the Public Archive: every CDR row is
//! copied to the target project directory before TraceDraw executes
//! `apply-template-row`. Blank PSD creation uses a minimal pure-Rust PSD v1
//! RGB writer with zero external dependencies.

use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::core::EventBus;
use crate::shared::protocol::events;

use super::mcp_client::McpSessionManager;
use super::scripts::{self, SCRIPT_APPLY_TEMPLATE_ROW, SCRIPT_SCAFFOLD_BLANK_CDR};
use super::tool;

const MAX_PSD_DIM: u32 = 16_384;
const MAX_PSD_PIXELS: u64 = 64_000_000;

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct BatchGenerateRow {
    pub id: String,
    pub enabled: bool,
    pub output_format: String,
    pub template_path: Option<String>,
    pub output_name: String,
    pub target_subdir: String,
    pub values: BTreeMap<String, Value>,
    pub width_mm: Option<f64>,
    pub height_mm: Option<f64>,
    pub dpi: Option<u16>,
    pub fit_to_a3: Option<bool>,
    pub group_name: Option<String>,
    pub palette_colors: Option<Vec<String>>,
    pub export_preview: Option<bool>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct BatchGenerateRequest {
    pub project_root: String,
    pub create_dirs: Vec<String>,
    pub rows: Vec<BatchGenerateRow>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchGenerateRowResult {
    pub row_id: String,
    pub ok: bool,
    pub output_path: Option<String>,
    pub preview_path: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchGenerateResponse {
    pub created_dirs: Vec<String>,
    pub results: Vec<BatchGenerateRowResult>,
    pub succeeded: usize,
    pub failed: usize,
}

fn sanitize_relative_subdir(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim().replace('\\', "/");
    if trimmed.is_empty() {
        return Ok(PathBuf::new());
    }
    let path = Path::new(&trimmed);
    let mut clean = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Normal(part) => clean.push(part),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(format!("不允许越界目录路径：{raw}"));
            }
        }
    }
    Ok(clean)
}

fn sanitize_file_stem(raw: &str, ext: &str) -> String {
    let trimmed = raw.trim();
    let suffix = format!(".{ext}");
    let without_ext = if trimmed.to_ascii_lowercase().ends_with(&suffix) {
        &trimmed[..trimmed.len() - suffix.len()]
    } else {
        trimmed
    };
    let cleaned: String = without_ext
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            _ => c,
        })
        .collect();
    let final_stem = cleaned.trim().trim_end_matches('.');
    if final_stem.is_empty() {
        "untitled".to_string()
    } else {
        final_stem.to_string()
    }
}

fn unique_output_path(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let candidate = dir.join(format!("{stem}.{ext}"));
    if !candidate.exists() {
        return candidate;
    }
    for idx in 1..10_000 {
        let next = dir.join(format!("{stem}_{idx}.{ext}"));
        if !next.exists() {
            return next;
        }
    }
    dir.join(format!("{stem}_{}.{ext}", std::process::id()))
}

pub fn mm_to_px(mm: f64, dpi: u16) -> u32 {
    let safe_mm = if mm.is_finite() && mm > 0.0 { mm } else { 210.0 };
    let safe_dpi = f64::from(dpi.clamp(36, 1200));
    ((safe_mm / 25.4) * safe_dpi).round().clamp(1.0, MAX_PSD_DIM as f64) as u32
}

/// Write a minimal valid Adobe Photoshop PSD v1 file (RGB, 8-bit, white canvas)
/// with an embedded `8BIM` 0x03ED resolution header.
pub fn write_blank_psd(path: &Path, width_px: u32, height_px: u32, dpi: u16) -> Result<(), String> {
    if width_px == 0 || height_px == 0 || width_px > MAX_PSD_DIM || height_px > MAX_PSD_DIM {
        return Err(format!("PSD 尺寸超出允许范围：{width_px}x{height_px}"));
    }
    let pixels = u64::from(width_px) * u64::from(height_px);
    if pixels > MAX_PSD_PIXELS {
        return Err(format!("PSD 像素总量过高 ({pixels})，请适当降低 DPI"));
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建 PSD 输出目录失败：{e}"))?;
    }

    let mut file = File::create(path).map_err(|e| format!("创建 PSD 文件失败：{e}"))?;

    // 1. File Header (26 bytes)
    file.write_all(b"8BPS").map_err(|e| e.to_string())?;
    file.write_all(&1u16.to_be_bytes()).map_err(|e| e.to_string())?; // version 1
    file.write_all(&[0u8; 6]).map_err(|e| e.to_string())?; // reserved
    file.write_all(&3u16.to_be_bytes()).map_err(|e| e.to_string())?; // RGB 3 channels
    file.write_all(&height_px.to_be_bytes()).map_err(|e| e.to_string())?;
    file.write_all(&width_px.to_be_bytes()).map_err(|e| e.to_string())?;
    file.write_all(&8u16.to_be_bytes()).map_err(|e| e.to_string())?; // 8-bit depth
    file.write_all(&3u16.to_be_bytes()).map_err(|e| e.to_string())?; // RGB color mode

    // 2. Color Mode Data Section (empty)
    file.write_all(&0u32.to_be_bytes()).map_err(|e| e.to_string())?;

    // 3. Image Resources Section: ResolutionInfo (0x03ED)
    let dpi_fixed = (u32::from(dpi.clamp(36, 1200))) << 16;
    let mut res_block = Vec::with_capacity(28);
    res_block.extend_from_slice(b"8BIM");
    res_block.extend_from_slice(&0x03EDu16.to_be_bytes());
    res_block.extend_from_slice(&0u16.to_be_bytes()); // empty Pascal name (padded to even)
    res_block.extend_from_slice(&16u32.to_be_bytes()); // resource data length
    res_block.extend_from_slice(&dpi_fixed.to_be_bytes()); // hRes
    res_block.extend_from_slice(&1u16.to_be_bytes()); // hResUnit: pixels/inch
    res_block.extend_from_slice(&2u16.to_be_bytes()); // widthUnit: cm
    res_block.extend_from_slice(&dpi_fixed.to_be_bytes()); // vRes
    res_block.extend_from_slice(&1u16.to_be_bytes()); // vResUnit: pixels/inch
    res_block.extend_from_slice(&2u16.to_be_bytes()); // heightUnit: cm

    file.write_all(&(res_block.len() as u32).to_be_bytes())
        .map_err(|e| e.to_string())?;
    file.write_all(&res_block).map_err(|e| e.to_string())?;

    // 4. Layer and Mask Information Section (empty)
    file.write_all(&0u32.to_be_bytes()).map_err(|e| e.to_string())?;

    // 5. Image Data Section: compression=0 (raw), planar R then G then B filled with 0xFF (white)
    file.write_all(&0u16.to_be_bytes()).map_err(|e| e.to_string())?;
    let total_bytes = (pixels * 3) as usize;
    let chunk = vec![0xFFu8; 64 * 1024];
    let mut remaining = total_bytes;
    while remaining > 0 {
        let take = remaining.min(chunk.len());
        file.write_all(&chunk[..take]).map_err(|e| e.to_string())?;
        remaining -= take;
    }
    file.flush().map_err(|e| e.to_string())?;
    Ok(())
}

fn emit_progress(events: &EventBus, message: impl Into<String>) {
    events.emit(
        events::TRACEDRAW_PROGRESS,
        &json!({ "message": message.into() }),
    );
}

pub async fn execute_batch_generate(
    events: &EventBus,
    manager: &McpSessionManager,
    req: BatchGenerateRequest,
) -> Result<BatchGenerateResponse, String> {
    let root = PathBuf::from(req.project_root.trim());
    if req.project_root.trim().is_empty() {
        return Err("缺少项目根目录 projectRoot".to_string());
    }
    fs::create_dir_all(&root).map_err(|e| format!("无法访问项目根目录 ({}): {e}", root.display()))?;

    let mut created_dirs = Vec::new();
    for raw_dir in &req.create_dirs {
        let rel = sanitize_relative_subdir(raw_dir)?;
        if rel.as_os_str().is_empty() {
            continue;
        }
        let full = root.join(rel);
        fs::create_dir_all(&full)
            .map_err(|e| format!("创建目录失败 ({}): {e}", full.display()))?;
        created_dirs.push(full.to_string_lossy().to_string());
    }

    let enabled_rows: Vec<&BatchGenerateRow> = req.rows.iter().filter(|r| r.enabled).collect();
    let total = enabled_rows.len();
    let mut results = Vec::with_capacity(total);
    let mut succeeded = 0usize;
    let mut failed = 0usize;

    for (idx, row) in enabled_rows.iter().enumerate() {
        emit_progress(
            events,
            format!("正在生成 ({}/{total})：{}", idx + 1, row.output_name),
        );
        let outcome = generate_single_row(manager, &root, row).await;
        match outcome {
            Ok((output_path, preview_path)) => {
                succeeded += 1;
                results.push(BatchGenerateRowResult {
                    row_id: row.id.clone(),
                    ok: true,
                    output_path: Some(output_path),
                    preview_path,
                    error: None,
                });
            }
            Err(err) => {
                failed += 1;
                results.push(BatchGenerateRowResult {
                    row_id: row.id.clone(),
                    ok: false,
                    output_path: None,
                    preview_path: None,
                    error: Some(err),
                });
            }
        }
    }

    emit_progress(events, format!("批量生成完成：成功 {succeeded}，失败 {failed}"));
    Ok(BatchGenerateResponse {
        created_dirs,
        results,
        succeeded,
        failed,
    })
}

async fn generate_single_row(
    manager: &McpSessionManager,
    project_root: &Path,
    row: &BatchGenerateRow,
) -> Result<(String, Option<String>), String> {
    let ext = if row.output_format.eq_ignore_ascii_case("psd") {
        "psd"
    } else {
        "cdr"
    };
    let rel_dir = sanitize_relative_subdir(&row.target_subdir)?;
    let target_dir = project_root.join(rel_dir);
    fs::create_dir_all(&target_dir).map_err(|e| format!("创建目标目录失败：{e}"))?;

    let stem = sanitize_file_stem(&row.output_name, ext);
    let out_path = unique_output_path(&target_dir, &stem, ext);

    if ext == "psd" {
        let dpi = row.dpi.unwrap_or(150);
        let w_px = mm_to_px(row.width_mm.unwrap_or(210.0), dpi);
        let h_px = mm_to_px(row.height_mm.unwrap_or(297.0), dpi);
        let out_clone = out_path.clone();
        tokio::task::spawn_blocking(move || write_blank_psd(&out_clone, w_px, h_px, dpi))
            .await
            .map_err(|e| e.to_string())??;
        return Ok((out_path.to_string_lossy().to_string(), None));
    }

    let (exe_path, _) = tool::resolve_tracedraw()?;
    let out_str = out_path.to_string_lossy().to_string();

    if let Some(tpl) = row
        .template_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let tpl_path = Path::new(tpl);
        if !tpl_path.is_file() {
            return Err(format!("模板文件不存在：{tpl}"));
        }
        // Always copy the template first; never mutate the Public Archive master.
        fs::copy(tpl_path, &out_path).map_err(|e| format!("复制模板副本失败：{e}"))?;
        let params = json!({
            "values": row.values,
            "widthMm": row.width_mm,
            "heightMm": row.height_mm,
            "fitToA3": row.fit_to_a3.unwrap_or(true),
        });
        let code = scripts::build_script_with_params(SCRIPT_APPLY_TEMPLATE_ROW, &params)?;
        manager
            .call_tool(&exe_path, "open", json!({ "path": out_str }))
            .await?;
        manager
            .call_tool(&exe_path, "run_script", json!({ "source": code }))
            .await?;
        manager
            .call_tool(&exe_path, "save", json!({ "path": out_str }))
            .await?;
    } else {
        let params = json!({
            "title": stem,
            "groupName": row.group_name.as_deref().unwrap_or("默认分组"),
            "widthMm": row.width_mm.unwrap_or(210.0),
            "heightMm": row.height_mm.unwrap_or(297.0),
            "fitToA3": row.fit_to_a3.unwrap_or(true),
            "paletteColors": row.palette_colors,
        });
        let code = scripts::build_script_with_params(SCRIPT_SCAFFOLD_BLANK_CDR, &params)?;
        manager
            .call_tool(
                &exe_path,
                "new_document",
                json!({
                    "title": stem,
                    "width_mm": row.width_mm.unwrap_or(210.0),
                    "height_mm": row.height_mm.unwrap_or(297.0),
                }),
            )
            .await?;
        manager
            .call_tool(&exe_path, "run_script", json!({ "source": code }))
            .await?;
        manager
            .call_tool(&exe_path, "save", json!({ "path": out_str }))
            .await?;
    }

    let preview_path = if row.export_preview.unwrap_or(false) {
        let preview = out_path.with_extension("png");
        let preview_str = preview.to_string_lossy().to_string();
        manager
            .call_tool(
                &exe_path,
                "export",
                json!({ "path": preview_str, "page_index": 0, "dpi": 150 }),
            )
            .await?;
        Some(preview_str)
    } else {
        None
    };

    Ok((out_str, preview_path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_subdir_blocks_parent_traversal() {
        assert!(sanitize_relative_subdir("../outside").is_err());
        assert!(sanitize_relative_subdir("02_设计/子目录").is_ok());
    }

    #[test]
    fn writes_valid_psd_v1_header_and_dimensions() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("poster.psd");
        write_blank_psd(&path, 64, 48, 150).unwrap();

        let bytes = fs::read(&path).unwrap();
        assert_eq!(&bytes[0..4], b"8BPS");
        assert_eq!(u16::from_be_bytes([bytes[4], bytes[5]]), 1);
        assert_eq!(u32::from_be_bytes([bytes[14], bytes[15], bytes[16], bytes[17]]), 48);
        assert_eq!(u32::from_be_bytes([bytes[18], bytes[19], bytes[20], bytes[21]]), 64);
    }

    #[tokio::test]
    async fn batch_generate_creates_dirs_and_unique_psd_files_offline() {
        let dir = tempfile::tempdir().unwrap();
        let events = EventBus::new();
        let manager = McpSessionManager::default();
        let req = BatchGenerateRequest {
            project_root: dir.path().to_string_lossy().to_string(),
            create_dirs: vec!["01_资料".into(), "02_平面设计文件".into()],
            rows: vec![
                BatchGenerateRow {
                    id: "r1".into(),
                    enabled: true,
                    output_format: "psd".into(),
                    output_name: "海报A".into(),
                    target_subdir: "02_平面设计文件".into(),
                    width_mm: Some(20.0),
                    height_mm: Some(15.0),
                    dpi: Some(72),
                    ..Default::default()
                },
                BatchGenerateRow {
                    id: "r2".into(),
                    enabled: true,
                    output_format: "psd".into(),
                    output_name: "海报A".into(),
                    target_subdir: "02_平面设计文件".into(),
                    width_mm: Some(20.0),
                    height_mm: Some(15.0),
                    dpi: Some(72),
                    ..Default::default()
                },
            ],
        };

        let res = execute_batch_generate(&events, &manager, req).await.unwrap();
        assert_eq!(res.created_dirs.len(), 2);
        assert_eq!(res.succeeded, 2);
        assert_eq!(res.failed, 0);
        assert_ne!(res.results[0].output_path, res.results[1].output_path);
        assert!(Path::new(res.results[0].output_path.as_ref().unwrap()).exists());
        assert!(Path::new(res.results[1].output_path.as_ref().unwrap()).exists());
    }
}
