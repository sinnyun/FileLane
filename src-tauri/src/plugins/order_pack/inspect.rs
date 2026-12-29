//! Lightweight file dimension & DPI inspector for PNG, JPEG, BMP/WEBP/GIF,
//! PSD (`8BPS` header + `8BIM` 0x03ED resolution block), and optional `.cdr`
//! inspection via `TraceDrawService`.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::Arc;

use serde::Serialize;
use serde_json::{Value, json};

use crate::core::services::TraceDrawService;

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct OrderInspectResult {
    pub path: String,
    pub ext: String,
    pub exists: bool,
    pub width_px: Option<u32>,
    pub height_px: Option<u32>,
    pub dpi_x: Option<f64>,
    pub dpi_y: Option<f64>,
    pub width_mm: Option<f64>,
    pub height_mm: Option<f64>,
    pub page_count: Option<u32>,
    pub warning: Option<String>,
}

fn px_to_mm(px: u32, dpi: f64) -> f64 {
    let safe_dpi = if dpi.is_finite() && dpi > 1.0 { dpi } else { 72.0 };
    ((f64::from(px) / safe_dpi) * 25.4 * 10.0).round() / 10.0
}

fn read_psd_dimensions_and_dpi(path: &Path) -> Option<(u32, u32, f64, f64)> {
    let mut file = File::open(path).ok()?;
    let mut header = [0u8; 26];
    file.read_exact(&mut header).ok()?;
    if &header[0..4] != b"8BPS" {
        return None;
    }
    let height_px = u32::from_be_bytes([header[14], header[15], header[16], header[17]]);
    let width_px = u32::from_be_bytes([header[18], header[19], header[20], header[21]]);

    let mut dpi_x = 72.0;
    let mut dpi_y = 72.0;

    // Skip color mode data section.
    let mut len_buf = [0u8; 4];
    if file.read_exact(&mut len_buf).is_ok() {
        let color_len = u32::from_be_bytes(len_buf);
        if file.seek(SeekFrom::Current(i64::from(color_len))).is_ok()
            && file.read_exact(&mut len_buf).is_ok()
        {
            let res_len = u32::from_be_bytes(len_buf).min(1024 * 1024) as usize;
            let mut res_data = vec![0u8; res_len];
            if file.read_exact(&mut res_data).is_ok() {
                let mut pos = 0usize;
                while pos + 12 <= res_data.len() {
                    if &res_data[pos..pos + 4] != b"8BIM" {
                        break;
                    }
                    let res_id = u16::from_be_bytes([res_data[pos + 4], res_data[pos + 5]]);
                    let name_len = res_data[pos + 6] as usize;
                    let name_padded = ((name_len + 2) / 2) * 2;
                    let size_off = pos + 6 + name_padded;
                    if size_off + 4 > res_data.len() {
                        break;
                    }
                    let block_size = u32::from_be_bytes([
                        res_data[size_off],
                        res_data[size_off + 1],
                        res_data[size_off + 2],
                        res_data[size_off + 3],
                    ]) as usize;
                    let data_off = size_off + 4;
                    if res_id == 0x03ED && block_size >= 16 && data_off + 16 <= res_data.len() {
                        let h_res = u32::from_be_bytes([
                            res_data[data_off],
                            res_data[data_off + 1],
                            res_data[data_off + 2],
                            res_data[data_off + 3],
                        ]);
                        let v_res = u32::from_be_bytes([
                            res_data[data_off + 8],
                            res_data[data_off + 9],
                            res_data[data_off + 10],
                            res_data[data_off + 11],
                        ]);
                        let hx = f64::from(h_res) / 65536.0;
                        let vy = f64::from(v_res) / 65536.0;
                        if hx > 1.0 {
                            dpi_x = hx;
                        }
                        if vy > 1.0 {
                            dpi_y = vy;
                        }
                        break;
                    }
                    let padded_size = (block_size + 1) & !1;
                    pos = data_off + padded_size;
                }
            }
        }
    }

    Some((width_px, height_px, dpi_x, dpi_y))
}

fn read_png_dpi(path: &Path) -> Option<(f64, f64)> {
    let mut file = File::open(path).ok()?;
    let mut sig = [0u8; 8];
    file.read_exact(&mut sig).ok()?;
    if &sig != b"\x89PNG\r\n\x1a\n" {
        return None;
    }
    let mut chunk_hdr = [0u8; 8];
    while file.read_exact(&mut chunk_hdr).is_ok() {
        let len = u32::from_be_bytes([chunk_hdr[0], chunk_hdr[1], chunk_hdr[2], chunk_hdr[3]]);
        let kind = &chunk_hdr[4..8];
        if kind == b"pHYs" && len == 9 {
            let mut data = [0u8; 9];
            file.read_exact(&mut data).ok()?;
            let ppm_x = u32::from_be_bytes([data[0], data[1], data[2], data[3]]);
            let ppm_y = u32::from_be_bytes([data[4], data[5], data[6], data[7]]);
            if data[8] == 1 && ppm_x > 0 && ppm_y > 0 {
                return Some((f64::from(ppm_x) * 0.0254, f64::from(ppm_y) * 0.0254));
            }
            return None;
        }
        if kind == b"IDAT" || kind == b"IEND" {
            break;
        }
        file.seek(SeekFrom::Current(i64::from(len) + 4)).ok()?;
    }
    None
}

fn extract_json_payload(raw: &Value) -> Value {
    if let Some(text) = raw
        .get("content")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .and_then(|item| item.get("text"))
        .and_then(Value::as_str)
    {
        serde_json::from_str::<Value>(text).unwrap_or_else(|_| raw.clone())
    } else if let Some(text) = raw.as_str() {
        serde_json::from_str::<Value>(text).unwrap_or_else(|_| raw.clone())
    } else {
        raw.clone()
    }
}

pub async fn inspect_order_file(
    raw_path: &str,
    tracedraw: Option<Arc<TraceDrawService>>,
) -> OrderInspectResult {
    let path = Path::new(raw_path.trim());
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();

    if !path.is_file() {
        return OrderInspectResult {
            path: raw_path.to_string(),
            ext,
            exists: false,
            warning: Some("文件不存在".to_string()),
            ..Default::default()
        };
    }

    if ext == "psd" || ext == "psb" {
        if let Some((w, h, dx, dy)) = read_psd_dimensions_and_dpi(path) {
            return OrderInspectResult {
                path: raw_path.to_string(),
                ext,
                exists: true,
                width_px: Some(w),
                height_px: Some(h),
                dpi_x: Some(dx),
                dpi_y: Some(dy),
                width_mm: Some(px_to_mm(w, dx)),
                height_mm: Some(px_to_mm(h, dy)),
                ..Default::default()
            };
        }
    }

    if ext == "cdr" {
        let Some(td) = tracedraw else {
            return OrderInspectResult {
                path: raw_path.to_string(),
                ext,
                exists: true,
                warning: Some("未启用或未安装 TraceDraw，暂无法读取 .cdr 物理尺寸".to_string()),
                ..Default::default()
            };
        };
        if let Err(err) = td.0.call_tool("open", json!({ "path": raw_path })).await {
            return OrderInspectResult {
                path: raw_path.to_string(),
                ext,
                exists: true,
                warning: Some(format!("打开 .cdr 失败：{err}")),
                ..Default::default()
            };
        }
        match td.0.call_tool("document_info", json!({})).await {
            Ok(raw) => {
                let doc = extract_json_payload(&raw);
                let pages = doc.get("pages").and_then(Value::as_array);
                let page_count = pages.map(|p| p.len() as u32);
                let size_mm = pages
                    .and_then(|p| p.first())
                    .and_then(|p| p.get("size_mm"));
                let w = size_mm.and_then(|s| s.get("width")).and_then(Value::as_f64);
                let h = size_mm.and_then(|s| s.get("height")).and_then(Value::as_f64);
                return OrderInspectResult {
                    path: raw_path.to_string(),
                    ext,
                    exists: true,
                    width_mm: w,
                    height_mm: h,
                    page_count,
                    ..Default::default()
                };
            }
            Err(err) => {
                return OrderInspectResult {
                    path: raw_path.to_string(),
                    ext,
                    exists: true,
                    warning: Some(format!("读取 .cdr 尺寸失败：{err}")),
                    ..Default::default()
                };
            }
        }
    }

    if let Ok((w, h)) = image::image_dimensions(path) {
        let (dx, dy) = if ext == "png" {
            read_png_dpi(path).unwrap_or((72.0, 72.0))
        } else {
            (72.0, 72.0)
        };
        return OrderInspectResult {
            path: raw_path.to_string(),
            ext,
            exists: true,
            width_px: Some(w),
            height_px: Some(h),
            dpi_x: Some(dx),
            dpi_y: Some(dy),
            width_mm: Some(px_to_mm(w, dx)),
            height_mm: Some(px_to_mm(h, dy)),
            ..Default::default()
        };
    }

    OrderInspectResult {
        path: raw_path.to_string(),
        ext,
        exists: true,
        warning: Some("暂不支持自动读取此格式尺寸".to_string()),
        ..Default::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageBuffer, Rgb};
    use std::io::Write;

    #[tokio::test]
    async fn inspects_png_pixel_dimensions() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("sample.png");
        let img: ImageBuffer<Rgb<u8>, Vec<u8>> = ImageBuffer::new(300, 150);
        img.save(&p).unwrap();

        let res = inspect_order_file(&p.to_string_lossy(), None).await;
        assert!(res.exists);
        assert_eq!(res.width_px, Some(300));
        assert_eq!(res.height_px, Some(150));
        assert!(res.width_mm.unwrap() > 100.0);
    }

    #[tokio::test]
    async fn inspects_psd_header_and_embedded_dpi() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("board.psd");
        let mut f = File::create(&p).unwrap();
        f.write_all(b"8BPS").unwrap();
        f.write_all(&1u16.to_be_bytes()).unwrap();
        f.write_all(&[0u8; 6]).unwrap();
        f.write_all(&3u16.to_be_bytes()).unwrap();
        f.write_all(&300u32.to_be_bytes()).unwrap(); // height
        f.write_all(&600u32.to_be_bytes()).unwrap(); // width
        f.write_all(&8u16.to_be_bytes()).unwrap();
        f.write_all(&3u16.to_be_bytes()).unwrap();
        f.write_all(&0u32.to_be_bytes()).unwrap(); // color mode data
        let mut res_block = Vec::new();
        res_block.extend_from_slice(b"8BIM");
        res_block.extend_from_slice(&0x03EDu16.to_be_bytes());
        res_block.extend_from_slice(&0u16.to_be_bytes());
        res_block.extend_from_slice(&16u32.to_be_bytes());
        res_block.extend_from_slice(&(150u32 << 16).to_be_bytes());
        res_block.extend_from_slice(&1u16.to_be_bytes());
        res_block.extend_from_slice(&2u16.to_be_bytes());
        res_block.extend_from_slice(&(150u32 << 16).to_be_bytes());
        res_block.extend_from_slice(&1u16.to_be_bytes());
        res_block.extend_from_slice(&2u16.to_be_bytes());
        f.write_all(&(res_block.len() as u32).to_be_bytes()).unwrap();
        f.write_all(&res_block).unwrap();

        let res = inspect_order_file(&p.to_string_lossy(), None).await;
        assert!(res.exists);
        assert_eq!(res.width_px, Some(600));
        assert_eq!(res.height_px, Some(300));
        assert_eq!(res.dpi_x, Some(150.0));
        // 600 px at 150 dpi = 4 inches = 101.6 mm
        assert_eq!(res.width_mm, Some(101.6));
        assert_eq!(res.height_mm, Some(50.8));
    }
}
