use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use super::disk_cache;

/// Returns `true` when `path` can be decoded by either native design/shell previewers
/// or the raster `image` crate.
pub fn is_decodable_raster_path(path: &str) -> bool {
    let Some(ext) = Path::new(path).extension().and_then(|e| e.to_str()) else {
        return true;
    };
    #[cfg(windows)]
    if rf_win::design::is_design_ext(&ext.to_ascii_lowercase()) {
        return true;
    }
    !matches!(
        ext.to_ascii_lowercase().as_str(),
        "svg" | "ai" | "cdr" | "pdf" | "eps" | "blend" | "blend1"
    )
}

/// Decode raw image bytes (e.g. from an archive entry) via the `image` crate.
pub fn decode_bytes(bytes: &[u8]) -> Result<image::DynamicImage, String> {
    image::load_from_memory(bytes).map_err(|err| err.to_string())
}

/// Unified preview/thumbnail decoder shared by `thumb_generator` and `project_library`.
///
/// On Windows, leverages `rf_win` native previewers (`design`, `psd_thumb`, `embedded_thumb`,
/// and Windows Shell `thumbs::picture_only`) before falling back to full raster decode, with a
/// final Shell fallback if full decode hits memory/format limits.
pub fn decode_path_preview(path: &Path, max_dim: u32) -> Result<image::DynamicImage, String> {
    #[cfg(windows)]
    {
        use rf_win::{design, embedded_thumb, psd_thumb, thumbs};
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let design_file = design::is_design_ext(&ext);
        if design_file
            && let Some(img) = design::preview(path)
        {
            return Ok(image::DynamicImage::ImageRgba8(img));
        }
        let photoshop = psd_thumb::handles(path);
        let embedded = embedded_thumb::handles(path);
        let preview = if photoshop {
            psd_thumb::thumbnail(path, max_dim)
        } else if embedded {
            embedded_thumb::thumbnail(path, max_dim)
        } else {
            None
        };
        let native_only = design_file
            || photoshop
            || matches!(
                ext.as_str(),
                "arw" | "cr2" | "cr3" | "nef" | "dng" | "avif" | "pdf" | "mp4" | "mov" | "indd"
                    | "blend" | "max" | "eps" | "cdr" | "ai"
            );
        let preview = preview.or_else(|| {
            (native_only || max_dim <= 256)
                .then(|| thumbs::picture_only(path, max_dim))
                .flatten()
        });
        if let Some(mut bgra) = preview {
            for pixel in bgra.data.chunks_exact_mut(4) {
                pixel.swap(0, 2);
            }
            return image::RgbaImage::from_raw(bgra.width, bgra.height, bgra.data)
                .map(image::DynamicImage::ImageRgba8)
                .ok_or_else(|| "Invalid native thumbnail".into());
        }
        if native_only {
            return Err("No native preview available".into());
        }
    }

    let bytes = std::fs::read(path).map_err(|err| format!("Failed to read '{}': {err}", path.display()))?;
    match image::load_from_memory(&bytes) {
        Ok(img) => Ok(img),
        Err(err) => {
            #[cfg(windows)]
            if let Some(mut bgra) = rf_win::thumbs::picture_only(path, max_dim) {
                for pixel in bgra.data.chunks_exact_mut(4) {
                    pixel.swap(0, 2);
                }
                if let Some(rgba) = image::RgbaImage::from_raw(bgra.width, bgra.height, bgra.data) {
                    return Ok(image::DynamicImage::ImageRgba8(rgba));
                }
            }
            Err(err.to_string())
        }
    }
}

/// Strip `project_root` from `source_path` (case-insensitive on Windows) and
/// normalize separators into relative components. Returns `None` if `source_path`
/// is outside `project_root` or inside `.filelane/`.
pub fn relative_path_in_project(project_root: &Path, source_path: &Path) -> Option<PathBuf> {
    if let Ok(rel) = source_path.strip_prefix(project_root) {
        if rel.as_os_str().is_empty() {
            return None;
        }
        if rel
            .components()
            .any(|c| c.as_os_str().eq_ignore_ascii_case(".filelane"))
        {
            return None;
        }
        return Some(rel.to_path_buf());
    }

    #[cfg(windows)]
    {
        let root_norm = project_root
            .to_string_lossy()
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_lowercase();
        let src_str = source_path.to_string_lossy().replace('/', "\\");
        let src_lower = src_str.to_lowercase();
        if let Some(rest) = src_lower.strip_prefix(&root_norm)
            && let Some(stripped) = rest.strip_prefix('\\')
            && !stripped.is_empty()
        {
            let original_rel = &src_str[root_norm.len() + 1..];
            let rel = PathBuf::from(original_rel);
            if rel
                .components()
                .any(|c| c.as_os_str().eq_ignore_ascii_case(".filelane"))
            {
                return None;
            }
            return Some(rel);
        }
    }

    None
}

/// Compute the mirrored ephemeral thumbnail root directory inside a project folder
/// (`<project_root>/.filelane/thumbnails`).
pub fn project_thumb_root(project_root: &Path) -> PathBuf {
    project_root.join(".filelane").join("thumbnails")
}

/// Short deterministic 8-char hex ID from a source path or identifier.
pub fn short_id_for_source(source_id: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(source_id.as_bytes());
    let digest = hasher.finalize();

    let mut hex = String::with_capacity(8);
    for byte in &digest[..4] {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

/// Look up an already-fresh ephemeral PNG thumbnail produced by `thumb_generator`
/// under `<project_root>/.filelane/thumbnails/` so archive thumbnailing can transcode
/// it instantly instead of re-decoding heavy design files (PSD/CDR/RAW).
pub fn find_fresh_project_thumbnail(
    project_root: &Path,
    source_path: &Path,
    source_mtime_ms: u64,
) -> Option<PathBuf> {
    let rel = relative_path_in_project(project_root, source_path)?;
    let normalized_source = source_path.to_string_lossy().replace('\\', "/").to_lowercase();
    let id = short_id_for_source(&normalized_source);
    let base_mirrored = project_thumb_root(project_root).join(rel);
    let orig_name = base_mirrored.file_name()?.to_string_lossy().into_owned();

    for lod in ["lod2", "original", "lod1"] {
        let mut candidate = base_mirrored.clone();
        candidate.set_file_name(format!("{orig_name}.{id}.{lod}.png"));
        if disk_cache::is_fresh(&candidate, source_mtime_ms) {
            return Some(candidate);
        }
    }
    None
}
