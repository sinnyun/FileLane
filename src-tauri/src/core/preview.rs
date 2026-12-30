use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::shared::domain::CanvasItemKind;

use super::{disk_cache, thumb_revision::SourceRevision, win_path};

/// Classify a filesystem path into a [`CanvasItemKind`] and optional MIME type.
///
/// Shared between `fs_indexer` and `fs_watcher` so live watcher updates never
/// downgrade design/PSD/RAW entries from `CanvasItemKind::Image` to `File`.
pub fn classify_entry(path: &Path, is_dir: bool) -> (CanvasItemKind, Option<String>) {
    if is_dir {
        return (CanvasItemKind::Folder, None);
    }

    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase());

    match ext.as_deref() {
        #[cfg(windows)]
        Some(ext) if rf_win::design::is_design_ext(ext) => (
            CanvasItemKind::Image,
            Some("application/x-filelane-design".into()),
        ),
        #[cfg(windows)]
        Some("psd" | "psb" | "pdd") => (
            CanvasItemKind::Image,
            Some("image/vnd.adobe.photoshop".into()),
        ),
        #[cfg(windows)]
        Some(ext) if rf_win::look::decode::is_raw(ext) => (CanvasItemKind::Image, None),
        Some("jpg" | "jpeg") => (CanvasItemKind::Image, Some("image/jpeg".to_string())),
        Some("png") => (CanvasItemKind::Image, Some("image/png".to_string())),
        Some("webp") => (CanvasItemKind::Image, Some("image/webp".to_string())),
        Some("gif") => (CanvasItemKind::Image, Some("image/gif".to_string())),
        Some("bmp") => (CanvasItemKind::Image, Some("image/bmp".to_string())),
        Some("ico") => (CanvasItemKind::Image, Some("image/x-icon".to_string())),
        Some("svg") => (CanvasItemKind::Image, Some("image/svg+xml".to_string())),
        Some("avif") => (CanvasItemKind::Image, Some("image/avif".to_string())),
        Some("tif" | "tiff") => (CanvasItemKind::Image, Some("image/tiff".to_string())),
        Some("zip") => (CanvasItemKind::Archive, Some("application/zip".to_string())),
        Some("7z") => (
            CanvasItemKind::Archive,
            Some("application/x-7z-compressed".to_string()),
        ),
        Some("rar") => (
            CanvasItemKind::Archive,
            Some("application/vnd.rar".to_string()),
        ),
        Some("pdf") => (CanvasItemKind::File, Some("application/pdf".to_string())),
        Some("json") => (CanvasItemKind::File, Some("application/json".to_string())),
        Some("md") => (CanvasItemKind::File, Some("text/markdown".to_string())),
        Some("txt" | "log" | "csv") => (CanvasItemKind::File, Some("text/plain".to_string())),
        _ => (CanvasItemKind::File, None),
    }
}

/// Returns `true` when `path` can be decoded by either native design/shell previewers
/// or the raster `image` crate.
pub fn is_decodable_raster_path(path: &str) -> bool {
    let Some(ext) = Path::new(path).extension().and_then(|e| e.to_str()) else {
        return true;
    };
    let lower = ext.to_ascii_lowercase();
    #[cfg(windows)]
    if rf_win::design::is_design_ext(&lower)
        || rf_win::look::decode::is_raw(&lower)
        || matches!(lower.as_str(), "psd" | "psb" | "pdd" | "pdf")
    {
        return true;
    }
    !matches!(
        lower.as_str(),
        "svg" | "ai" | "cdr" | "pdf" | "eps" | "blend" | "blend1"
    )
}

/// Notify Windows Shell and `rf_win::thumbs` that `path` changed on disk so
/// stale Explorer / `rf_win` cached thumbnails are invalidated immediately.
pub fn notify_shell_item_changed(path: &Path) {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use std::sync::Arc;
        use windows_sys::Win32::UI::Shell::{
            SHCNE_UPDATEITEM, SHCNF_FLUSHNOWAIT, SHCNF_PATHW, SHChangeNotify,
        };

        let os_path = win_path::to_os_path(path);
        if let (Some(parent), Some(name)) = (os_path.parent(), os_path.file_name()) {
            let name_arc: Arc<str> = Arc::from(name.to_string_lossy().as_ref());
            rf_win::thumbs::refresh_named_pictures(parent, &[name_arc]);
        }
        let wide: Vec<u16> = os_path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        // SAFETY: `wide` is NUL-terminated UTF-16 valid for the duration of the call.
        unsafe {
            SHChangeNotify(
                SHCNE_UPDATEITEM as i32,
                SHCNF_PATHW | SHCNF_FLUSHNOWAIT,
                wide.as_ptr().cast(),
                std::ptr::null(),
            );
        }
    }
    #[cfg(not(windows))]
    {
        let _ = path;
    }
}

#[cfg(windows)]
fn pdf_first_page(path: &Path, max_dim: u32) -> Option<image::DynamicImage> {
    let p = path.to_path_buf();
    // Windows.Data.Pdf wants an MTA thread (same pattern as rf-win/src/thumbs.rs).
    let bgra = std::thread::spawn(move || -> Option<rf_win::thumbs::Bgra> {
        let pdf = rf_win::look::pdf::Pdf::open(&p, None).ok()?;
        let (w, h) = pdf.page_size(0).ok()?;
        let width = if h > w {
            (max_dim as f32 * w / h.max(1.0)).round() as u32
        } else {
            max_dim
        };
        pdf.render(0, width.max(16)).ok()
    })
    .join()
    .ok()
    .flatten()?;
    from_bgra(bgra)
}

#[cfg(windows)]
fn starts_with_pdf_header(path: &Path) -> bool {
    use std::io::Read;
    let mut head = [0u8; 5];
    std::fs::File::open(path)
        .and_then(|mut f| f.read_exact(&mut head))
        .is_ok()
        && &head == b"%PDF-"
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
        use rf_win::{dc_thumb, design, embedded_thumb, look, pane_picture, psd_thumb, thumbs};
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
        let raw_file = look::decode::is_raw(&ext);
        let is_pdf = ext == "pdf";
        let wic_raster = pane_picture::handles(path);
        let native_only = design_file
            || photoshop
            || raw_file
            || is_pdf
            || matches!(
                ext.as_str(),
                "avif" | "mp4" | "mov" | "indd" | "blend" | "max" | "eps" | "cdr" | "ai"
            );

        // Decode directly from the current file on disk BEFORE ever consulting Windows
        // Shell (`thumbs::picture_only`), matching RustyFiles's own fast pipeline:
        // 1. Never returns stale Windows Explorer `thumbcache_*.db` pixels after a save.
        // 2. Runs in parallel across workers without Shell COM serialization or foreign DLL crashes.
        let design_or_pdf = std::iter::once_with(|| {
            if design_file {
                if let Some(img) = design::preview(path) {
                    return Some(image::DynamicImage::ImageRgba8(img));
                }
                if ext == "ai" && starts_with_pdf_header(path) {
                    return pdf_first_page(path, max_dim);
                }
                return None;
            }
            if is_pdf {
                return pdf_first_page(path, max_dim);
            }
            None
        });
        let photoshop_or_raw = std::iter::once_with(|| {
            if photoshop {
                return psd_thumb::thumbnail(path, max_dim).and_then(from_bgra);
            }
            if raw_file {
                if embedded_thumb::handles(path)
                    && let Some(img) = embedded_thumb::thumbnail(path, max_dim).and_then(from_bgra)
                {
                    return Some(img);
                }
                return look::decode::decode_raw_preview(path, max_dim)
                    .and_then(|d| d.frames.into_iter().next())
                    .and_then(|(bgra, _)| from_bgra(bgra));
            }
            None
        });
        let dc = std::iter::once_with(|| dc_thumb::thumbnail(path, max_dim).and_then(from_bgra));
        let wic = std::iter::once_with(|| {
            if wic_raster {
                pane_picture::decode(path, max_dim).ok().and_then(from_bgra)
            } else {
                None
            }
        });
        let shell = std::iter::once_with(|| {
            // Skip Shell for common rasters already decoded via WIC or when native formats succeeded.
            if wic_raster {
                return None;
            }
            thumbs::picture_only(path, max_dim).and_then(from_bgra)
        });
        select_preview(
            max_dim,
            || image::image_dimensions(path).ok().map(|(w, h)| w.max(h)),
            design_or_pdf
                .chain(photoshop_or_raw)
                .chain(dc)
                .chain(wic)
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

    let revision = SourceRevision::read(source_path);
    for lod in ["lod2", "original", "lod1"] {
        let mut candidate = base_mirrored.clone();
        candidate.set_file_name(format!("{orig_name}.{id}.{lod}.png"));
        if revision.map_or_else(|| disk_cache::is_fresh(&candidate, source_mtime_ms), |r| r.matches(&candidate)) {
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

    #[cfg(windows)]
    #[test]
    fn recognizes_extended_raw_and_pdf_for_native_preview() {
        for raw in ["photo.raf", "shot.orf", "frame.rw2", "pic.pef", "sony.arw"] {
            let (kind, _) = classify_entry(Path::new(raw), false);
            assert_eq!(kind, CanvasItemKind::Image, "expected {raw} to be Image");
            assert!(is_decodable_raster_path(raw));
        }
        assert!(is_decodable_raster_path("spec.pdf"));
        assert!(is_decodable_raster_path("poster.ai"));
        assert!(is_decodable_raster_path("layout.cdr"));
    }

    #[cfg(windows)]
    #[test]
    fn decode_path_preview_reads_updated_disk_pixels_immediately() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("edited.png");
        let red = image::RgbaImage::from_pixel(32, 32, image::Rgba([220, 20, 20, 255]));
        red.save(&file).unwrap();
        let first = decode_path_preview(&file, 128).unwrap().to_rgba8();
        let p1 = first.get_pixel(16, 16);
        assert!(p1[0] > 180 && p1[2] < 60, "expected red pixel, got {p1:?}");

        // Overwrite with blue and immediately decode again: must never return stale cached pixels.
        let blue = image::RgbaImage::from_pixel(32, 32, image::Rgba([20, 40, 230, 255]));
        blue.save(&file).unwrap();
        notify_shell_item_changed(&file);
        let second = decode_path_preview(&file, 128).unwrap().to_rgba8();
        let p2 = second.get_pixel(16, 16);
        assert!(p2[2] > 180 && p2[0] < 60, "expected blue pixel, got {p2:?}");
    }
}
