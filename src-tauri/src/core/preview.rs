use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use super::{disk_cache, win_path};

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

#[cfg(windows)]
fn from_bgra(mut pixels: rf_win::thumbs::Bgra) -> Option<image::DynamicImage> {
    for pixel in pixels.data.chunks_exact_mut(4) {
        pixel.swap(0, 2);
    }
    image::RgbaImage::from_raw(pixels.width, pixels.height, pixels.data)
        .map(image::DynamicImage::ImageRgba8)
}

#[cfg(any(windows, test))]
fn select_preview(
    max_dim: u32,
    source_edge: impl FnOnce() -> Option<u32>,
    candidates: impl Iterator<Item = image::DynamicImage>,
    decode: impl FnOnce() -> Result<image::DynamicImage, String>,
) -> Result<image::DynamicImage, String> {
    let mut required = max_dim;
    let mut best = None;
    let mut best_edge = 0;
    let mut read_header = Some(source_edge);
    for candidate in candidates {
        let edge = candidate.width().max(candidate.height());
        // A small original cannot benefit from requesting a bigger thumbnail.
        if edge < required
            && let Some(read) = read_header.take()
        {
            required = required.min(read().unwrap_or(max_dim));
        }
        if edge >= required {
            return Ok(candidate);
        }
        if edge > best_edge {
            best = Some(candidate);
            best_edge = edge;
        }
    }
    decode().or_else(|err| best.ok_or(err))
}

fn decode_raster(path: &Path) -> Result<image::DynamicImage, String> {
    image::ImageReader::open(path)
        .and_then(|reader| reader.with_guessed_format())
        .map_err(|err| format!("Failed to read '{}': {err}", path.display()))?
        .decode()
        .map_err(|err| err.to_string())
}

/// Local FileLane caches are checked by the worker before this decoder runs.
pub fn decode_path_preview(path: &Path, max_dim: u32) -> Result<image::DynamicImage, String> {
    #[cfg(not(windows))]
    {
        let _ = max_dim;
        decode_raster(path)
    }
    #[cfg(windows)]
    {
        use rf_win::{dc_thumb, design, embedded_thumb, psd_thumb, thumbs};
        // Windows Shell COM APIs (SHCreateItemFromParsingName / IShellItemImageFactory)
        // reject forward-slash paths with E_INVALIDARG, whereas fs_indexer normalizes
        // paths to '/'. Canonicalize via `win_path::to_os_path` before any Shell/WIC call.
        let win_path = win_path::to_os_path(path);
        let path = win_path.as_path();
        // The cloud path in get_image can fall back to a file icon for other kinds.
        if thumbs::is_online_only_path(path) {
            return thumbs::get_image(path, max_dim, thumbs::Kind::ThumbnailOnly)
                .ok()
                .and_then(from_bgra)
                .ok_or_else(|| "No cloud preview available".into());
        }
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let design_file = design::is_design_ext(&ext);
        let photoshop = psd_thumb::handles(path);
        let native_only = design_file
            || photoshop
            || matches!(
                ext.as_str(),
                "arw"
                    | "cr2"
                    | "cr3"
                    | "nef"
                    | "dng"
                    | "avif"
                    | "pdf"
                    | "mp4"
                    | "mov"
                    | "indd"
                    | "blend"
                    | "max"
                    | "eps"
                    | "cdr"
                    | "ai"
            );
        // Lazy iteration is important: a sufficient cache hit must not launch a provider.
        let cached = std::iter::once_with(|| {
            thumbs::get_image(path, max_dim, thumbs::Kind::CachedThumbnail)
                .ok()
                .and_then(from_bgra)
        });
        let embedded = std::iter::once_with(|| {
            if photoshop {
                psd_thumb::thumbnail(path, max_dim).and_then(from_bgra)
            } else if embedded_thumb::handles(path) {
                embedded_thumb::thumbnail(path, max_dim).and_then(from_bgra)
            } else {
                None
            }
        });
        let dc = std::iter::once_with(|| dc_thumb::thumbnail(path, max_dim).and_then(from_bgra));
        let design = std::iter::once_with(|| {
            if design_file {
                design::preview(path).map(image::DynamicImage::ImageRgba8)
            } else {
                None
            }
        });
        let shell =
            std::iter::once_with(|| thumbs::picture_only(path, max_dim).and_then(from_bgra));
        select_preview(
            max_dim,
            || image::image_dimensions(path).ok().map(|(w, h)| w.max(h)),
            cached
                .chain(embedded)
                .chain(dc)
                .chain(design)
                .chain(shell)
                .flatten(),
            || {
                if native_only {
                    Err("No native preview available".into())
                } else {
                    decode_raster(path)
                }
            },
        )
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
    let normalized_source = source_path
        .to_string_lossy()
        .replace('\\', "/")
        .to_lowercase();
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

#[cfg(test)]
mod preview_tests {
    use super::*;
    use image::DynamicImage;

    #[test]
    fn sufficient_windows_hit_skips_source_and_later_providers() {
        let candidates = std::iter::once(DynamicImage::new_rgb8(90, 256))
            .chain(std::iter::once_with(|| panic!("provider invoked")));
        let img = select_preview(
            256,
            || panic!("source opened"),
            candidates,
            || panic!("decoded"),
        )
        .unwrap();
        assert_eq!(img.height(), 256);
    }

    #[test]
    fn small_original_needs_no_upscale_or_decode() {
        let img = select_preview(
            1024,
            || Some(160),
            std::iter::once(DynamicImage::new_rgb8(160, 80)),
            || panic!("decoded"),
        )
        .unwrap();
        assert_eq!(img.width(), 160);
    }

    #[test]
    fn insufficient_candidates_advance_and_keep_best_on_failure() {
        let candidates = || {
            [128, 512, 256]
                .into_iter()
                .map(|w| DynamicImage::new_rgb8(w, 32))
        };
        let img = select_preview(
            1024,
            || Some(8000),
            candidates(),
            || Ok(DynamicImage::new_rgb8(1024, 128)),
        )
        .unwrap();
        assert_eq!(img.width(), 1024);
        let fallback =
            select_preview(1024, || None, candidates(), || Err("unsupported".into())).unwrap();
        assert_eq!(fallback.width(), 512);
    }

    #[cfg(windows)]
    #[test]
    fn normalizes_forward_slashes_for_windows_shell_apis() {
        let p = win_path::to_os_path(Path::new("D:/桌面文件夹/套图0306/整体/蜀都EC12.jpg"));
        assert_eq!(
            p.to_string_lossy(),
            r"D:\桌面文件夹\套图0306\整体\蜀都EC12.jpg"
        );
    }
}
