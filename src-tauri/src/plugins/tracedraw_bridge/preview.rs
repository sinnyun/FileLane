//! Render an actual TraceDraw proof without going through batch/file publication.
//! In particular we ignore projectRoot, createDirs, output paths and window mode.
use super::super::{
    mcp_client::{McpSessionManager, ProofSource, proof_dpi},
    tool,
};
use super::{
    BatchGenerateRequest, batch_grid, builtin_layout_script, draft_args, sanitize_file_stem,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use std::{
    io::Read,
    path::{Path, PathBuf},
    time::Duration,
};

use super::MAX_ROSTER_ROWS;
const MAX_BYTES: usize = 16 * 1024 * 1024;
static RENDER_SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);

fn png_data_url(path: &Path) -> Result<String, String> {
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .map_err(|e| format!("校样 PNG 未生成：{e}"))?
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() > MAX_BYTES
        || bytes.len() < 33
        || !bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        || &bytes[12..16] != b"IHDR"
    {
        return Err("TraceDraw 返回的文件不是有效大小的 PNG 校样".into());
    }
    let width = u32::from_be_bytes(bytes[16..20].try_into().unwrap());
    let height = u32::from_be_bytes(bytes[20..24].try_into().unwrap());
    if width == 0 || height == 0 || width > 2000 || height > 2000 {
        return Err(format!(
            "TraceDraw 返回的校样分辨率异常：{width} × {height}"
        ));
    }
    Ok(format!("data:image/png;base64,{}", STANDARD.encode(bytes)))
}

pub async fn preview_layout(req: BatchGenerateRequest) -> Result<String, String> {
    let rows = if req.grid.is_some() {
        req.rows.iter().filter(|r| r.enabled).collect::<Vec<_>>()
    } else {
        req.rows.iter().collect::<Vec<_>>()
    };
    if rows.is_empty() || rows.len() > MAX_ROSTER_ROWS || (req.grid.is_none() && rows.len() != 1) {
        return Err(format!("校样支持单件或最多 {MAX_ROSTER_ROWS} 项已启用的拼版物料"));
    }
    if rows.iter().any(|r| r.output_format != "tracedraw") {
        return Err("仅支持 TraceDraw 校样".into());
    }
    let grid = batch_grid(req.grid, &rows)?;
    let row = rows[0];
    let args = draft_args(row)?;
    if row.template_path.is_none() && row.layout.as_deref() == Some("archive") {
        return Err("缺少 TraceDraw 母版".into());
    }
    let _slot = tokio::time::timeout(Duration::from_secs(15), RENDER_SLOTS.acquire())
        .await
        .map_err(|_| "校样任务繁忙，请稍后重试")?
        .map_err(|_| "校样服务已停止")?;
    let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
    let png = dir.path().join("proof.png");
    let copy_path = dir.path().join("document.tdraw");
    let source = if let Some(template) = &row.template_path {
        let template = PathBuf::from(template);
        let copy = copy_path.clone();
        let values = row.values.clone();
        let group = row.group_name.clone().unwrap_or_default();
        let name = sanitize_file_stem(&row.output_name, "tdraw");
        tokio::task::spawn_blocking(move || {
            crate::core::tdraw::generate(
                &template,
                &group,
                &name,
                &values,
                &copy,
                grid.as_ref().map(|(g, v)| (g, v.as_slice())),
            )
        })
        .await
        .map_err(|e| e.to_string())??;
        ProofSource::TemporaryDocument(&copy_path)
    } else {
        proof_dpi(row.width_mm.unwrap_or(420.), row.height_mm.unwrap_or(297.))?;
        let script = builtin_layout_script(row, &args)?;
        ProofSource::Builtin { args, script }
    };
    let (exe, _) = tool::resolve_tracedraw()?;
    McpSessionManager::default()
        .export_proof(&exe, source, &png)
        .await?;
    png_data_url(&png)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugins::tracedraw_bridge::batch::BatchGenerateRow;
    use serde_json::json;

    #[test]
    fn bounded_proof_resolution_verifies_both_axes_and_png_result() {
        assert_eq!(proof_dpi(420., 297.).unwrap(), 90);
        assert_eq!(proof_dpi(84., 40.).unwrap(), 300);
        assert!(proof_dpi(10., -1.).is_err());
        assert!(proof_dpi(f64::NAN, 10.).is_err());
        assert_eq!(proof_dpi(50_000., 20_000.).unwrap(), 1);
        assert!(proof_dpi(50_001., 10.).is_err());
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("corrupt.png");
        std::fs::write(&p, b"not a proof").unwrap();
        assert!(png_data_url(&p).is_err());
    }

    #[tokio::test]
    async fn rejects_unsupported_proofs_without_touching_project() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("must-not-exist");
        let row = BatchGenerateRow {
            output_name: "probe".into(),
            output_format: "tracedraw".into(),
            ..Default::default()
        };
        let request = |rows| BatchGenerateRequest {
            project_root: project.to_string_lossy().into(),
            create_dirs: vec!["never".into()],
            rows,
            ..Default::default()
        };
        assert!(
            preview_layout(request(vec![row.clone(); 65]))
                .await
                .is_err()
        );
        assert!(preview_layout(request(vec![row.clone(); 2])).await.is_err());
        assert!(
            preview_layout(request(vec![BatchGenerateRow {
                layout: Some("archive".into()),
                ..row
            }]))
            .await
            .unwrap_err()
            .contains("缺少")
        );
        assert!(!project.exists());
    }

    #[tokio::test]
    #[ignore = "requires the installed headless TraceDraw executable"]
    async fn headless_proof_renders_motif_without_writing_project() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("never-created");
        let row = BatchGenerateRow {
            output_name: "FileLane synthetic proof".into(),
            output_format: "tracedraw".into(),
            enabled: true,
            width_mm: Some(200.),
            height_mm: Some(100.),
            layout: Some("poster".into()),
            values: std::collections::BTreeMap::from([
                ("主题色".into(), json!("#e94329")),
                ("几何配图".into(), json!(true)),
            ]),
            ..Default::default()
        };
        let proof = preview_layout(BatchGenerateRequest {
            rows: vec![row],
            project_root: project.to_string_lossy().into(),
            create_dirs: vec!["no-output".into()],
            ..Default::default()
        })
        .await
        .unwrap();
        let bytes = STANDARD
            .decode(proof.strip_prefix("data:image/png;base64,").unwrap())
            .unwrap();
        let pixels = image::load_from_memory(&bytes).unwrap().to_rgb8();
        assert!(pixels.width() > 300 && pixels.width().abs_diff(pixels.height() * 2) <= 2);
        let right = pixels
            .enumerate_pixels()
            .filter(|(x, y, c)| {
                *x > pixels.width() / 2
                    && *y > pixels.height() / 8
                    && *y < pixels.height() * 7 / 8
                    && c[0] > 200
                    && c[1] < 110
                    && c[2] < 90
            })
            .count();
        assert!(right > 1000, "expected real native motif pixels: {right}");
        // A real cover image must win over the optional decorative geometry.
        let image_path = dir.path().join("green.png");
        image::RgbImage::from_pixel(64, 64, image::Rgb([0, 190, 0]))
            .save(&image_path)
            .unwrap();
        let values = std::collections::BTreeMap::from([
            ("主题色".into(), json!("#e94329")),
            ("几何配图".into(), json!(true)),
            ("主图".into(), json!(image_path)),
        ]);
        let proof = preview_layout(BatchGenerateRequest {
            rows: vec![BatchGenerateRow {
                output_name: "image wins".into(),
                output_format: "tracedraw".into(),
                enabled: true,
                layout: Some("poster".into()),
                width_mm: Some(200.),
                height_mm: Some(100.),
                values,
                ..Default::default()
            }],
            project_root: project.to_string_lossy().into(),
            ..Default::default()
        })
        .await
        .unwrap();
        let picture =
            image::load_from_memory(&STANDARD.decode(proof.split_once(',').unwrap().1).unwrap())
                .unwrap()
                .to_rgb8();
        let mut green = 0;
        let mut red = 0;
        for (x, y, c) in picture.enumerate_pixels() {
            if x <= picture.width() / 2
                || y <= picture.height() / 8
                || y >= picture.height() * 7 / 8
            {
                continue;
            }
            if c[1] > 160 && c[0] < 20 && c[2] < 20 {
                green += 1;
            }
            if c[0] > 200 && c[1] < 110 && c[2] < 90 {
                red += 1;
            }
        }
        assert!(
            green > 1000 && red < 100,
            "actual image must replace motif: green={green}, red={red}"
        );
        assert!(!project.exists());
    }

    #[tokio::test]
    #[ignore = "requires the installed headless TraceDraw executable"]
    async fn headless_master_grid_is_read_only_and_uses_enabled_rows() {
        use crate::core::tdraw::Grid;
        let dir = tempfile::tempdir().unwrap();
        let row = BatchGenerateRow {
            output_name: "fixture".into(),
            output_format: "tracedraw".into(),
            enabled: true,
            save_to_project: true,
            layout: Some("poster".into()),
            width_mm: Some(100.),
            height_mm: Some(100.),
            values: std::collections::BTreeMap::from([("主标题".into(), json!("SOURCE"))]),
            ..Default::default()
        };
        let (master, _) = super::super::generate_single_row(
            &McpSessionManager::default(),
            dir.path(),
            &row,
            None,
            None,
        )
        .await
        .unwrap();
        let master = master.unwrap();
        let original = std::fs::read(&master).unwrap();
        let plan = dir.path().join("plan.json");
        std::fs::write(&plan, b"unchanged").unwrap();
        let item = |title: &str, enabled| BatchGenerateRow {
            layout: Some("archive".into()),
            template_path: Some(master.clone()),
            group_name: Some("TPL_POSTER_FileLane".into()),
            values: std::collections::BTreeMap::from([("主标题".into(), json!(title))]),
            enabled,
            ..row.clone()
        };
        let grid = || Grid {
            columns: 2,
            gap_x: 2.,
            gap_y: 2.,
            margin: 2.,
        };
        let req = |rows, grid| BatchGenerateRequest {
            rows,
            grid,
            project_root: dir.path().to_string_lossy().into(),
            create_dirs: vec!["must-not-exist".into()],
            ..Default::default()
        };
        let two = || {
            vec![
                item("ONE", true),
                item("DISABLED", false),
                item("TWO", true),
            ]
        };
        let one = preview_layout(req(vec![item("ONE", true)], None))
            .await
            .unwrap();
        let two_img = preview_layout(req(two(), Some(grid()))).await.unwrap();
        let reordered = preview_layout(req(
            vec![item("TWO", true), item("ONE", true)],
            Some(grid()),
        ))
        .await
        .unwrap();
        let decode = |img: &str| {
            image::load_from_memory(&STANDARD.decode(img.split_once(',').unwrap().1).unwrap())
                .unwrap()
                .to_rgb8()
        };
        let one = decode(&one);
        let two = decode(&two_img);
        let flipped = decode(&reordered);
        assert!(one.width().abs_diff(one.height()) < 3);
        assert!(
            two.width() > two.height() * 18 / 10,
            "not a two-up proof: {:?}",
            two.dimensions()
        );
        assert_eq!(two.dimensions(), flipped.dimensions());
        assert_ne!(
            two.as_raw(),
            flipped.as_raw(),
            "record-specific edits must change native pixels"
        );
        assert_eq!(std::fs::read(&master).unwrap(), original);
        assert_eq!(std::fs::read(&plan).unwrap(), b"unchanged");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2);
    }
}
