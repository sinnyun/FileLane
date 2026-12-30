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

const MAX_ROSTER_ROWS: usize = 200;
const MAX_PSD_DIM: u32 = 16_384;
const MAX_PSD_PIXELS: u64 = 64_000_000;

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct BatchGenerateRow {
    pub id: String,
    pub enabled: bool,
    pub output_format: String,
    pub layout: Option<String>,
    pub save_to_project: bool,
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
    pub standalone_output_dir: Option<String>,
    /// Explicit output filename for one combined grid; omitted = legacy row name.
    pub batch_file_name: Option<String>,
    pub create_dirs: Vec<String>,
    pub rows: Vec<BatchGenerateRow>,
    pub grid: Option<crate::core::tdraw::Grid>,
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

/// A batch name is an actual filename, not a path or a material's row label.
fn batch_file_stem(input: &str) -> Result<&str, String> {
    let name = input.trim();
    let suffix = ".tdraw";
    let stem = if name.to_ascii_lowercase().ends_with(suffix) {
        &name[..name.len() - suffix.len()]
    } else {
        name
    };
    // Leave room for the extension and the suffix used to avoid collisions.
    if stem.is_empty() || stem.encode_utf16().count() > 240
        || stem.ends_with([' ', '.'])
        || stem.chars().any(|c| c.is_control() || r#"<>:"/\|?*"#.contains(c))
    {
        return Err("批次文件名无效：请输入不含路径和特殊字符的文件名（最多240字符）".into());
    }
    let base = stem.split('.').next().unwrap_or_default().trim_end().to_ascii_uppercase();
    if matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$")
        || base.strip_prefix("COM").or_else(|| base.strip_prefix("LPT"))
            .is_some_and(|n| n.chars().count() == 1 && "0123456789¹²³".contains(n))
    {
        return Err("批次文件名不能使用系统保留名称".into());
    }
    Ok(stem)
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

type GridRecords = (crate::core::tdraw::Grid, Vec<BTreeMap<String, Value>>);

fn batch_grid(
    options: Option<crate::core::tdraw::Grid>, enabled_rows: &[&BatchGenerateRow],
) -> Result<Option<GridRecords>, String> {
    Ok(if let Some(options) = options {
        let first = enabled_rows.first().ok_or("缺少拼版行")?;
        if first.template_path.is_none() || first.group_name.as_deref().unwrap_or("").is_empty()
            || enabled_rows.iter().any(|r| r.output_format != "tracedraw" || r.template_path != first.template_path
                || r.group_name != first.group_name || r.target_subdir != first.target_subdir) {
            return Err("拼版需使用相同的 TraceDraw 母版、样式组和目标目录".into());
        }
        Some((options, enabled_rows.iter().map(|r| r.values.clone()).collect::<Vec<_>>()))
    } else { None })
}

fn batch_output_root(req: &BatchGenerateRequest, rows: &[&BatchGenerateRow]) -> Result<PathBuf, String> {
    if let Some(selected) = &req.standalone_output_dir {
        if !req.project_root.trim().is_empty() || !req.create_dirs.is_empty() {
            return Err("独立输出不能同时指定项目或创建项目目录".into());
        }
        if req.grid.is_none() || rows.is_empty() || rows.len() > MAX_ROSTER_ROWS || rows.iter().any(|r| {
            !r.save_to_project || !r.target_subdir.is_empty() || r.output_format != "tracedraw"
                || r.template_path.as_deref().is_none_or(str::is_empty)
                || r.group_name.as_deref().is_none_or(str::is_empty)
        }) {
            return Err(format!("独立输出仅支持 1 至 {MAX_ROSTER_ROWS} 项 TraceDraw 母版单页拼版，直接保存到所选目录"));
        }
        let path = Path::new(selected);
        crate::core::fs_walk::check_library_ancestors(path)
            .map_err(|e| format!("请选择已存在且非链接的输出目录：{e}"))?;
        if !path.is_dir() { return Err("所选输出位置不是目录".into()); }
        return Ok(path.to_path_buf());
    }
    let path = Path::new(req.project_root.trim());
    if path.as_os_str().is_empty() {
        return Err("缺少项目根目录或独立输出目录".into());
    }
    fs::create_dir_all(path).map_err(|e| format!("无法访问项目根目录 ({}): {e}", path.display()))?;
    Ok(path.to_path_buf())
}

pub async fn execute_batch_generate(
    events: &EventBus,
    manager: &McpSessionManager,
    req: BatchGenerateRequest,
) -> Result<BatchGenerateResponse, String> {
    let enabled_rows: Vec<_> = req.rows.iter().filter(|r| r.enabled).collect();
    if req.batch_file_name.is_some() && req.grid.is_none() {
        return Err("批次文件名只用于单页合并拼版".into());
    }
    // Validate a supplied filename before creating any output directories.
    let stem = req.batch_file_name.as_deref().map(batch_file_stem).transpose()?;
    let root = batch_output_root(&req, &enabled_rows)?;
    let mut grid = batch_grid(req.grid, &enabled_rows)?;

    let mut created_dirs = Vec::new();
    for raw_dir in &req.create_dirs {
        let rel = sanitize_relative_subdir(raw_dir)?;
        if rel.as_os_str().is_empty() {
            continue;
        }
        let full = root.join(rel);
        if full.is_dir() { continue; }
        fs::create_dir_all(&full)
            .map_err(|e| format!("创建目录失败 ({}): {e}", full.display()))?;
        created_dirs.push(full.to_string_lossy().to_string());
    }

    let total = enabled_rows.len();
    let mut results = Vec::with_capacity(total);
    let mut succeeded = 0usize;
    let mut failed = 0usize;

    let mut combined = None;
    for (idx, row) in enabled_rows.iter().enumerate() {
        emit_progress(
            events,
            format!("正在生成 ({}/{total})：{}", idx + 1, row.output_name),
        );
        let outcome = if let Some(ref result) = combined {
            Result::clone(result)
        } else {
            let combine = grid.is_some();
            let result = generate_single_row(manager, &root, row, grid.take(), stem).await;
            if combine {combined = Some(result.clone());}
            result
        };
        match outcome {
            Ok((output_path, preview_path)) => {
                succeeded += 1;
                results.push(BatchGenerateRowResult {
                    row_id: row.id.clone(),
                    ok: true,
                    output_path,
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

#[path = "preview.rs"]
mod preview;
pub use preview::preview_layout;

fn draft_args(row: &BatchGenerateRow) -> Result<Value, String> {
    draft_args_with_title(row, row.output_name.trim())
}
fn draft_args_with_title(row: &BatchGenerateRow, title: &str) -> Result<Value, String> {
    let width = row.width_mm.unwrap_or(420.0);
    let height = row.height_mm.unwrap_or(297.0);
    if title.is_empty() || !width.is_finite() || !height.is_finite() || width <= 0.0 || height <= 0.0 {
        return Err("请填写 TraceDraw 画稿名称和正数尺寸".into());
    }
    Ok(json!({ "title": title, "width_mm": width, "height_mm": height }))
}

fn builtin_layout_script(row: &BatchGenerateRow, args: &Value) -> Result<Option<String>, String> {
    Ok(match row.layout.as_deref().unwrap_or("blank") {
        "blank" => None,
        layout @ ("material" | "poster" | "text") => {
            let mut params = args.clone();
            params["layout"] = json!(layout);
            params["values"] = json!(row.values);
            Some(scripts::build_script_with_params(include_str!("layout.js"), &params)?)
        }
        _ => return Err("未知 TraceDraw 版式".into()),
    })
}

async fn generate_single_row(
    manager: &McpSessionManager,
    project_root: &Path,
    row: &BatchGenerateRow,
    grid: Option<GridRecords>,
    combined_stem: Option<&str>,
) -> Result<(Option<String>, Option<String>), String> {
    if row.output_format == "tracedraw" {
        let args = match combined_stem {
            Some(name) => draft_args_with_title(row, name)?,
            None => draft_args(row)?,
        };
        if row.layout.as_deref() == Some("archive") && row.template_path.is_none() {
            return Err("缺少 TraceDraw 母版".into());
        }
        let output = || -> Result<(String, PathBuf), String> {
            let target = project_root.join(sanitize_relative_subdir(&row.target_subdir)?);
            fs::create_dir_all(&target).map_err(|e| e.to_string())?;
            if !target.canonicalize().map_err(|e| e.to_string())?.starts_with(project_root.canonicalize().map_err(|e| e.to_string())?) {
                return Err("模板输出目录超出项目范围".into());
            }
            let stem = match combined_stem {
                Some(name) => name.to_owned(),
                None => {
                    let mut legacy = sanitize_file_stem(&row.output_name, "tdraw");
                    if grid.is_some() { legacy.push_str("_拼版"); }
                    legacy
                }
            };
            let out = unique_output_path(&target, &stem, "tdraw");
            Ok((stem, out))
        };
        if let Some(template) = row.template_path.as_deref() {
            let (stem, out) = output()?;
            let path = out.to_string_lossy().to_string();
            let template = PathBuf::from(template);
            let group = row.group_name.clone().unwrap_or_default();
            let values = row.values.clone();
            tokio::task::spawn_blocking(move || {
                crate::core::tdraw::generate(&template, &group, &stem, &values, &out, grid.as_ref().map(|(g,v)| (g,v.as_slice())))
            }).await.map_err(|e| e.to_string())??;
            if !row.save_to_project {
                let (exe, _) = tool::resolve_tracedraw()?;
                manager.window_document(&exe, "open", json!({"path": path}), None).await
                    .map_err(|e| format!("已生成 {path}，但打开失败：{e}"))?;
            }
            return Ok((Some(path), None));
        }
        let (exe, _) = tool::resolve_tracedraw()?;
        let script = builtin_layout_script(row, &args)?;
        if row.save_to_project {
            let (_, path) = output()?;
            manager.save_project_document(&exe, args, script, &path).await?;
            return Ok((Some(path.to_string_lossy().into_owned()), None));
        }
        manager.window_document(&exe, "new_document", args, script).await.map_err(|e| {
            format!("TraceDraw 创建失败：{e}")
        })?;
        return Ok((None, None));
    }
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
        return Ok((Some(out_path.to_string_lossy().to_string()), None));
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

    Ok((Some(out_str), preview_path))
}

#[cfg(test)]
#[path = "roster_tests.rs"]
mod roster_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_drafts_use_exact_dimensions_and_ignore_file_options() {
        let mut row = BatchGenerateRow {
            output_name: " 门头 ".into(),
            width_mm: Some(3000.0),
            height_mm: Some(900.0),
            template_path: Some("master.cdr".into()),
            fit_to_a3: Some(true),
            ..Default::default()
        };
        assert_eq!(draft_args(&row).unwrap(), json!({
            "title": "门头", "width_mm": 3000.0, "height_mm": 900.0
        }));
        row.width_mm = Some(0.0);
        assert!(draft_args(&row).is_err());
        row.width_mm = None;
        row.output_name.clear();
        assert!(draft_args(&row).is_err());
    }

    #[test]
    fn native_template_preserves_styles_and_source() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("master.tdraw");
        let out = dir.path().join("copy.tdraw");
        let data = json!({"pages":[{"layers":[{"shapes":[
            {"name":"TPL_TEXT_A","kind":{"type":"group","children":[
                {"name":"$标题","kind":{"type":"text","spans":[{"text":"原文","bold":true}]}}
            ]}}, {"name":"other"}
        ]}]}]});
        fs::write(&src, data.to_string()).unwrap();
        let slots = crate::core::tdraw::scan(&src).unwrap();
        assert_eq!(slots[1].key, "主标题");
        let values = BTreeMap::from([("主标题".into(), json!("新标题"))]);
        crate::core::tdraw::generate(&src, "TPL_TEXT_A", "输出", &values, &out, None).unwrap();
        let copy: Value = serde_json::from_reader(flate2::read::GzDecoder::new(File::open(&out).unwrap())).unwrap();
        let shapes = &copy["pages"][0]["layers"][0]["shapes"];
        assert_eq!(shapes.as_array().unwrap().len(), 1);
        assert_eq!(shapes[0]["kind"]["children"][0]["kind"]["spans"][0], json!({"text":"新标题","bold":true}));
        assert_eq!(fs::read_to_string(&src).unwrap(), data.to_string());
        assert!(crate::core::tdraw::generate(&src, "TPL_TEXT_A", "输出", &values, &src, None).is_err());
    }

    #[tokio::test]
    #[ignore = "requires a running TraceDraw window and FILELANE_TEST_TEMPLATE"]
    async fn live_window_layouts() {
        let template = std::env::var("FILELANE_TEST_TEMPLATE").unwrap();
        let root = Path::new(&template).parent().unwrap();
        let manager = McpSessionManager::default();
        let mut row = BatchGenerateRow {
            output_format: "tracedraw".into(),
            width_mm: Some(420.0), height_mm: Some(297.0),
            values: BTreeMap::from([
                ("主标题".into(),json!("春季设计展")),
                ("副标题".into(),json!("城市与自然")),
                ("主图".into(),json!(Path::new(env!("CARGO_MANIFEST_DIR")).join("icons/StoreLogo.png"))),
                ("项目名称".into(),json!("FileLane 联调")),
                ("规格".into(),json!("420 × 297 mm · 铜版纸 · 10 张")),
                ("序号".into(),json!("01")),
            ]),
            ..Default::default()
        };
        for layout in ["text","material","poster"] {
            row.layout = Some(layout.into());
            row.output_name = format!("FileLane 联调 {layout}");
            generate_single_row(&manager, root, &row, None, None).await.unwrap();
        }
        row.template_path = Some(template.clone());
        row.output_name = "FileLane 母版副本".into();
        row.group_name = Some("TPL_POSTER_FileLane".into());
        let (output, _) = generate_single_row(&manager, root, &row, None, None).await.unwrap();
        assert!(Path::new(&output.unwrap()).exists());
    }

    #[tokio::test]
    #[ignore = "opens a temporary grid in TraceDraw"]
    async fn live_window_grid() {
        let template = std::env::var("FILELANE_TEST_TEMPLATE").unwrap();
        let root = Path::new(&template).parent().unwrap();
        let manager = McpSessionManager::default();
        let row = BatchGenerateRow {
            output_format: "tracedraw".into(),
            template_path: Some(template.clone()),
            output_name: "FileLane 展览海报".into(),
            group_name: Some("TPL_POSTER_FileLane".into()),
            ..Default::default()
        };
        let records = ["春季设计展","夏季音乐节","秋季摄影展","冬季艺术节"].map(|title|
            BTreeMap::from([("主标题".into(),json!(title))])).to_vec();
        let grid = crate::core::tdraw::Grid { columns: 2, gap_x: 8., gap_y: 8., margin: 10. };
        generate_single_row(&manager, root, &row, Some((grid, records)), None).await.unwrap();
    }

    #[tokio::test]
    #[ignore = "requires installed TraceDraw, headless only"]
    async fn project_poster_can_be_scanned_and_reused() {
        let dir = tempfile::tempdir().unwrap();
        let manager = McpSessionManager::default();
        let mut row = BatchGenerateRow {
            output_format: "tracedraw".into(),
            save_to_project: true, layout: Some("poster".into()),
            output_name: "展览".into(),
            values: BTreeMap::from([("主标题".into(),json!("春季展览"))]),
            ..Default::default()
        };
        let (output, _) = generate_single_row(&manager, dir.path(), &row, None, None).await.unwrap();
        let slots = crate::core::tdraw::scan(Path::new(output.as_ref().unwrap())).unwrap();
        assert!(slots.iter().any(|s| s.key == "主标题" && s.default_value == "春季展览"));
        row.template_path = output.clone();
        row.group_name = Some("TPL_POSTER_FileLane".into());
        row.values.insert("主标题".into(), json!("秋季展览"));
        let (copy, _) = generate_single_row(&manager, dir.path(), &row, None, None).await.unwrap();
        assert_ne!(copy, output);
        let proof = preview_layout(BatchGenerateRequest {
            rows: vec![row], ..Default::default()
        }).await.unwrap();
        assert!(proof.starts_with("data:image/png;base64,iVBOR"));
        let slots = crate::core::tdraw::scan(Path::new(copy.as_ref().unwrap())).unwrap();
        assert!(slots.iter().any(|s| s.default_value == "秋季展览"));
    }

    // The browser acceptance adapter is compiled only into libtest and only accepts a
    // freshly named OS-temporary fixture. Never use the user's configured project/archive.
    #[tokio::test]
    #[ignore = "fixture adapter for scripts/test-tracedraw-studio-visual.py"]
    async fn temporary_browser_bridge() {
        let root = PathBuf::from(std::env::var_os("FL_BROWSER_TMP").expect("isolated fixture path"));
        let canonical = root.canonicalize().unwrap();
        assert_eq!(canonical.parent(), Some(std::env::temp_dir().canonicalize().unwrap().as_path()));
        assert!(canonical.file_name().unwrap().to_string_lossy().starts_with("FileLane-studio-proof-"));
        let inside = |p: &Path| assert!(p.canonicalize().unwrap().starts_with(&canonical), "path outside synthetic fixture");
        let input_file = root.join("input.json");
        inside(&input_file);
        let input: Value = serde_json::from_reader(File::open(input_file).unwrap()).unwrap();
        let config = root.join("config");
        let archive = root.join("archive");
        for dir in [&config, &archive] {
            if !dir.exists() { fs::create_dir(dir).unwrap(); }
            inside(dir);
        }
        let locator = config.join("public-archive-location.json");
        if locator.exists() {
            inside(&locator);
            let stored: String = serde_json::from_reader(File::open(locator).unwrap()).unwrap();
            assert_eq!(Path::new(&stored).canonicalize().unwrap(), archive.canonicalize().unwrap());
        }
        let op = input["op"].as_str().unwrap_or(if input["path"].is_string() { "inspect" } else { "batch" });
        let result = match op {
            "proof" | "batch" => {
                let proof = op == "proof";
                let req: BatchGenerateRequest = serde_json::from_value(input).unwrap();
                for row in &req.rows {
                    if let Some(path) = row.template_path.as_deref() { inside(Path::new(path)); }
                    for value in row.values.values().filter_map(Value::as_str) {
                        if Path::new(value).is_absolute() { inside(Path::new(value)); }
                    }
                }
                if proof {
                    json!(preview_layout(req).await.unwrap())
                } else {
                    let (target, name) = match &req.standalone_output_dir {
                        Some(path) => { assert!(req.project_root.is_empty()); (path, "output") }
                        None => (&req.project_root, "project"),
                    };
                    inside(Path::new(target));
                    assert_eq!(Path::new(target).canonicalize().unwrap(), root.join(name).canonicalize().unwrap());
                    assert!(req.rows.iter().filter(|r| r.enabled).all(|r| r.save_to_project && r.output_format == "tracedraw"));
                    json!(execute_batch_generate(&EventBus::new(), &McpSessionManager::default(), req).await.unwrap())
                }
            }
            "init" => {
                let (path, store) = crate::core::public_archive::set_directory(&config, archive.to_str().unwrap()).unwrap();
                json!({"store":store,"filePath":path})
            }
            "save" => {
                assert_eq!(Path::new(input["store"]["storageDir"].as_str().unwrap()).canonicalize().unwrap(),archive.canonicalize().unwrap());
                let store = serde_json::from_value(input["store"].clone()).unwrap();
                let (path, store) = crate::core::public_archive::save_store_checked(&config, &store, input["expectedUpdatedAt"].as_str()).unwrap();
                json!({"saved":true,"store":store,"filePath":path})
            }
            "inspect" => {
                let path = input["path"].as_str().unwrap();
                inside(Path::new(path));
                crate::core::public_archive::inspect_file(path, input["scanTemplate"] == true, None).await
            }
            _ => panic!("unsupported fixture operation"),
        };
        let mut tmp = tempfile::NamedTempFile::new_in(root.as_path()).unwrap();
        serde_json::to_writer(&mut tmp, &result).unwrap();
        tmp.persist(root.join("result.json")).unwrap();
    }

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
            standalone_output_dir: None,
            batch_file_name: None,
            create_dirs: vec!["01_资料".into(), "02_平面设计文件".into()],
            grid: None,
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
