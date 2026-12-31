//! Dual-pool SIMD WebP thumbnail generator with sharded disk cache (`.thumbs/aa/bb/<hash>.webp`)
//! and single-pass OKLab dominant color extraction.

use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use fast_image_resize as fir;
use image::{ImageEncoder, ImageFormat, codecs::webp::WebPEncoder};
use sha2::{Digest, Sha256};

use crate::core::services::{AssetMediaRegistry, ThumbCostTier};
use crate::shared::domain::AssetThumbState;

use super::color::extract_dominant_colors_from_rgba;
use super::db::VaultDb;

pub struct ThumbEngine {
    media: Arc<AssetMediaRegistry>,
    fast_pool: tokio::sync::Semaphore,
    heavy_pool: tokio::sync::Semaphore,
}

impl ThumbEngine {
    pub fn new(media: Arc<AssetMediaRegistry>) -> Self {
        Self {
            media,
            fast_pool: tokio::sync::Semaphore::new(4),
            heavy_pool: tokio::sync::Semaphore::new(2),
        }
    }

    pub fn cache_key(entry_id: &str, mtime_ms: u64, size: u64, width: u32, provider_sig: &str) -> String {
        let mut hasher = Sha256::new();
        hasher.update(entry_id.as_bytes());
        hasher.update(b"|");
        hasher.update(mtime_ms.to_le_bytes());
        hasher.update(size.to_le_bytes());
        hasher.update(b"|");
        hasher.update(width.to_le_bytes());
        hasher.update(b"|");
        hasher.update(provider_sig.as_bytes());
        let hex = format!("{:x}", hasher.finalize());
        hex[..32].to_string()
    }

    pub fn cache_path(vault_dir: &Path, key: &str) -> PathBuf {
        let safe = if key.len() >= 4 { key } else { "0000" };
        vault_dir
            .join(".thumbs")
            .join(&safe[0..2])
            .join(&safe[2..4])
            .join(format!("{safe}.webp"))
    }

    /// Serve a cached WebP thumbnail immediately, or generate it on the appropriate
    /// Fast/Heavy worker pool and extract OKLab dominant colors in the same pass.
    pub async fn get_or_generate(
        &self,
        db: Arc<VaultDb>,
        entry_id: &str,
        width: u32,
    ) -> Result<Vec<u8>, String> {
        let entry = db
            .get_entry(entry_id)?
            .ok_or_else(|| "资产条目不存在".to_string())?;
        let source_path = entry
            .source_path
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "该条目没有本地文件".to_string())?;
        let ext = entry
            .file_meta
            .as_ref()
            .map(|m| m.ext.as_str())
            .unwrap_or("");
        let mtime_ms = entry
            .file_meta
            .as_ref()
            .and_then(|m| m.mtime_ms)
            .unwrap_or(0);

        let provider = self
            .media
            .resolve_thumb_provider(ext)
            .ok_or_else(|| "无可用缩略图提供器".to_string())?;
        let sig = format!("{}@{}", provider.id(), provider.version());
        let size = entry.file_meta.as_ref().and_then(|m| m.size_bytes).unwrap_or(0);
        let key = Self::cache_key(entry_id, mtime_ms, size, width, &sig);
        let cache_file = Self::cache_path(&db.vault_dir, &key);

        if cache_file.exists()
            && let Ok(bytes) = std::fs::read(&cache_file)
            && !bytes.is_empty()
        {
            return Ok(bytes);
        }

        let _permit = match provider.cost_tier() {
            ThumbCostTier::Fast => self.fast_pool.acquire().await.map_err(|e| e.to_string())?,
            ThumbCostTier::Heavy => self.heavy_pool.acquire().await.map_err(|e| e.to_string())?,
        };

        // Re-check disk cache after acquiring permit (coalesces duplicate requests)
        if cache_file.exists()
            && let Ok(bytes) = std::fs::read(&cache_file)
            && !bytes.is_empty()
        {
            return Ok(bytes);
        }

        let path_owned = PathBuf::from(source_path);
        let entry_id_owned = entry_id.to_string();
        let needs_colors = entry.dominant_colors.as_ref().is_none_or(|c| c.is_empty());
        let cache_file_clone = cache_file.clone();
        let db_clone = Arc::clone(&db);
        let sig_clone = sig.clone();

        let result = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
            let raw = provider.generate(&path_owned, width.max(256))?;
            if raw.width == 0 || raw.height == 0 {
                return Err("缩略图尺寸无效".into());
            }

            let (tw, th) = fit_dimensions(raw.width, raw.height, width);
            let resized_rgba = resize_rgba_simd(&raw.rgba, raw.width, raw.height, tw, th)?;
            let webp_bytes = encode_webp(&resized_rgba, tw, th)?;

            if let Some(parent) = cache_file_clone.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            if let Ok(mut tmp) = tempfile::NamedTempFile::new_in(
                cache_file_clone.parent().unwrap_or_else(|| Path::new(".")),
            ) {
                use std::io::Write;
                if tmp.write_all(&webp_bytes).is_ok() {
                    let _ = tmp.persist(&cache_file_clone);
                }
            }

            let colors = if needs_colors {
                let (cw, ch) = fit_dimensions(tw, th, 64);
                let small = if tw <= 64 && th <= 64 {
                    resized_rgba.clone()
                } else {
                    resize_rgba_simd(&resized_rgba, tw, th, cw, ch).unwrap_or_else(|_| resized_rgba.clone())
                };
                let extracted = extract_dominant_colors_from_rgba(&small, cw, ch, 5);
                if extracted.is_empty() {
                    None
                } else {
                    Some(extracted)
                }
            } else {
                None
            };

            let _ = db_clone.update_thumb_and_colors(
                &entry_id_owned,
                AssetThumbState::Ready,
                Some(&key),
                Some(&sig_clone),
                raw.source_width,
                raw.source_height,
                colors.as_deref(),
            );

            Ok(webp_bytes)
        })
        .await
        .map_err(|e| e.to_string())?;

        if result.is_err() {
            let _ = db.update_thumb_and_colors(
                entry_id,
                AssetThumbState::Failed,
                None,
                Some(&sig),
                None,
                None,
                None,
            );
        }
        result
    }
}

fn fit_dimensions(src_w: u32, src_h: u32, max_dim: u32) -> (u32, u32) {
    let max_d = max_dim.max(16);
    if src_w <= max_d && src_h <= max_d {
        return (src_w.max(1), src_h.max(1));
    }
    if src_w >= src_h {
        let h = ((src_h as f64 * max_d as f64) / src_w as f64).round() as u32;
        (max_d, h.max(1))
    } else {
        let w = ((src_w as f64 * max_d as f64) / src_h as f64).round() as u32;
        (w.max(1), max_d)
    }
}

fn resize_rgba_simd(src: &[u8], src_w: u32, src_h: u32, dst_w: u32, dst_h: u32) -> Result<Vec<u8>, String> {
    if src_w == dst_w && src_h == dst_h {
        return Ok(src.to_vec());
    }
    let src_img = fir::images::Image::from_vec_u8(
        src_w,
        src_h,
        src.to_vec(),
        fir::PixelType::U8x4,
    )
    .map_err(|e| format!("fast_image_resize source error: {e}"))?;
    let mut dst_img = fir::images::Image::new(dst_w, dst_h, fir::PixelType::U8x4);
    let mut resizer = fir::Resizer::new();
    resizer
        .resize(&src_img, &mut dst_img, None)
        .map_err(|e| format!("fast_image_resize resize error: {e}"))?;
    Ok(dst_img.into_vec())
}

fn encode_webp(rgba: &[u8], width: u32, height: u32) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity((width * height) as usize / 2);
    let encoder = WebPEncoder::new_lossless(Cursor::new(&mut out));
    if encoder
        .write_image(rgba, width, height, image::ExtendedColorType::Rgba8)
        .is_ok()
    {
        return Ok(out);
    }
    // Fallback via DynamicImage WebP writer
    out.clear();
    let img = image::RgbaImage::from_raw(width, height, rgba.to_vec())
        .ok_or_else(|| "构造 RGBA 图像失败".to_string())?;
    image::DynamicImage::ImageRgba8(img)
        .write_to(&mut Cursor::new(&mut out), ImageFormat::WebP)
        .map_err(|e| format!("WebP 编码失败：{e}"))?;
    Ok(out)
}
