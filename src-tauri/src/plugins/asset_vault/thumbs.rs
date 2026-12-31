//! Dual-pool SIMD WebP thumbnail generator with sharded disk cache (`.thumbs/aa/bb/<hash>.webp`)
//! and single-pass OKLab dominant color extraction.

use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use fast_image_resize as fir;
use image::{ImageEncoder, ImageFormat, codecs::webp::WebPEncoder};
use sha2::{Digest, Sha256};

use crate::core::services::{AssetMediaRegistry, ThumbCostTier};
use crate::shared::domain::{AssetThumbState, PublicArchiveEntry};

use super::color::{compute_dhash_from_rgba, extract_dominant_colors_from_rgba, format_phash};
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

    pub fn cache_key(
        entry_id: &str,
        mtime_ms: u64,
        size: u64,
        width: u32,
        provider_sig: &str,
    ) -> String {
        Self::versioned_key(entry_id, mtime_ms, Some(size), width, provider_sig)
    }

    fn versioned_key(
        entry_id: &str,
        mtime_ms: u64,
        size: Option<u64>,
        width: u32,
        provider_sig: &str,
    ) -> String {
        let mut hasher = Sha256::new();
        hasher.update(entry_id.as_bytes());
        hasher.update(b"|");
        hasher.update(mtime_ms.to_le_bytes());
        if let Some(size) = size {
            hasher.update(size.to_le_bytes());
        }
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

    fn read_cache(db: &VaultDb, key: &str) -> Option<Vec<u8>> {
        // Stored keys can come from imported metadata. Only accept generated file names.
        if key.len() != 32 || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        let bytes = std::fs::read(Self::cache_path(&db.vault_dir, key)).ok()?;
        if bytes.len() < 20
            || &bytes[..4] != b"RIFF"
            || &bytes[8..12] != b"WEBP"
            || u32::from_le_bytes(bytes[4..8].try_into().ok()?) as usize + 8 != bytes.len()
        {
            return None;
        }
        Some(bytes)
    }

    fn cached(db: &VaultDb, entry: &PublicArchiveEntry, key: &str, sig: &str) -> Option<Vec<u8>> {
        let bytes = Self::read_cache(db, key)?;
        if entry.file_meta.as_ref()?.thumb_state != Some(AssetThumbState::Ready) || entry.file_meta.as_ref()?.thumb_provider_ver.as_deref()!=Some(sig) {
            let _ = db.update_thumb_and_colors(
                entry,
                AssetThumbState::Ready,
                Some(key),
                Some(sig),
                None,
                None,
                None,
                None,
            );
        }
        Some(bytes)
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
        let meta = entry.file_meta.as_ref().ok_or("该条目没有文件信息")?;
        let mtime_ms = meta.mtime_ms.unwrap_or(0);
        let size = meta.size_bytes.unwrap_or(0);
        let provider = self.media.resolve_thumb_provider(&meta.ext);
        let sig = provider
            .as_ref()
            .map(|p| format!("{}@{}", p.id(), p.version()))
            .or_else(|| meta.thumb_provider_ver.clone().filter(|sig|!sig.starts_with("extension:")))
            .ok_or("无可用缩略图提供器")?;
        let sig_current=|| !sig.starts_with("extension:") || self.media.provider_signature_for_ext(&meta.ext).as_deref()==Some(sig.as_str());
        if !sig_current(){ return Err("扩展已禁用或改变".into()) }
        let key = Self::cache_key(entry_id, mtime_ms, size, width, &sig);
        let cache_file = Self::cache_path(&db.vault_dir, &key);
        if let Some(bytes) = Self::cached(&db, &entry, &key, &sig) {
            if !sig_current(){return Err("扩展已禁用或改变".into())}
            return Ok(bytes);
        }

        // Pre-size keys are safe only when this revision still references them.
        let stored = meta.thumb_key.as_deref();
        let legacy = Self::versioned_key(entry_id, mtime_ms, None, width, &sig);
        if stored == Some(legacy.as_str())
            && let Some(bytes) = Self::cached(&db, &entry, &legacy, &sig)
        {
            return Ok(bytes);
        }

        // Another size may still exist when the original is offline or a decoder fails.
        let fallback = || {
            if !sig_current(){return None}
            let saved_sig = meta.thumb_provider_ver.as_deref().unwrap_or(&sig);
            if saved_sig == sig && let Some(bytes) = stored.and_then(|k| Self::cached(&db, &entry, k, saved_sig)) {
                return Some(bytes);
            }
            [512, 320, 1024]
                .into_iter()
                .filter(|w| *w != width)
                .find_map(|w| {
                    let other = Self::cache_key(entry_id, mtime_ms, size, w, &sig);
                    Self::cached(&db, &entry, &other, &sig)
                })
        };
        let Some(provider) = provider else {
            return fallback().ok_or_else(|| "无可用缩略图提供器".into());
        };
        let Some(source_path) = entry.source_path.as_deref().filter(|s| !s.is_empty()) else {
            return fallback().ok_or_else(|| "该条目没有本地文件".into());
        };
        let _permit = match provider.cost_tier() {
            ThumbCostTier::Fast => self.fast_pool.acquire().await.map_err(|e| e.to_string())?,
            ThumbCostTier::Heavy => self.heavy_pool.acquire().await.map_err(|e| e.to_string())?,
        };
        if let Some(bytes) = Self::cached(&db, &entry, &key, &sig) {
            if !sig_current(){return Err("扩展已禁用或改变".into())}
            return Ok(bytes);
        }

        let path_owned = PathBuf::from(source_path);
        let snapshot = entry.clone();
        let needs_colors = entry.dominant_colors.as_ref().is_none_or(|c| c.is_empty());
        let needs_phash = entry.phash.as_deref().is_none_or(str::is_empty);
        let cache_file_clone = cache_file.clone();
        let db_clone = Arc::clone(&db);
        let sig_clone = sig.clone();
        let active_media=self.media.clone();
        let ext=meta.ext.clone();

        let result = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
            let raw = provider.generate(&path_owned, width.max(256))?;
            if raw.width == 0 || raw.height == 0 {
                return Err("缩略图尺寸无效".into());
            }

            let (tw, th) = fit_dimensions(raw.width, raw.height, width);
            let resized_rgba = resize_rgba_simd(&raw.rgba, raw.width, raw.height, tw, th)?;
            let webp_bytes = encode_webp(&resized_rgba, tw, th)?;
            if provider.is_external() && !active_media.resolve_thumb_provider(&ext).is_some_and(|p|p.id()==provider.id()&&p.version()==provider.version()){
                return Err("扩展已禁用或改变".into())
            }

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

            let (colors, phash) = if needs_colors || needs_phash {
                let (cw, ch) = fit_dimensions(tw, th, 64);
                let small = if tw <= 64 && th <= 64 {
                    resized_rgba.clone()
                } else {
                    resize_rgba_simd(&resized_rgba, tw, th, cw, ch).unwrap_or_else(|_| resized_rgba.clone())
                };
                let c = if needs_colors {
                    let extracted = extract_dominant_colors_from_rgba(&small, cw, ch, 5);
                    if extracted.is_empty() { None } else { Some(extracted) }
                } else {
                    None
                };
                let h = if needs_phash {
                    compute_dhash_from_rgba(&small, cw, ch).map(format_phash)
                } else {
                    None
                };
                (c, h)
            } else {
                (None, None)
            };

            let _ = db_clone.update_thumb_and_colors(
                &snapshot,
                AssetThumbState::Ready,
                Some(&key),
                Some(&sig_clone),
                raw.source_width,
                raw.source_height,
                colors.as_deref(),
                phash.as_deref(),
            );

            Ok(webp_bytes)
        })
        .await
        .map_err(|e| e.to_string())?;

        if !sig_current(){return Err("扩展已禁用或改变".into())}
        if result.is_err() {
            if let Some(bytes) = fallback() {
                return Ok(bytes);
            }
            let _ = db.update_thumb_and_colors(
                &entry,
                AssetThumbState::Failed,
                None,
                Some(&sig),
                None,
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
