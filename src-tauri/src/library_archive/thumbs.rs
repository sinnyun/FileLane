//! Readable folder-structured thumbnails under `.filelane/thumbs/`,
//! compatible with legacy `.folio-meta/thumbs/` and flat hashes.

use super::catalog::{copy_new, ensure_safe_dir};
use super::engine::Result;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

pub fn sanitize_file_name_segment(name: &str) -> String {
    let mut cleaned = String::with_capacity(name.len());
    for c in name.chars() {
        if (c as u32) < 32 || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
            cleaned.push('_');
        } else {
            cleaned.push(c);
        }
    }
    let trimmed = cleaned.trim_end_matches(['.', ' ']).trim();
    if trimmed.is_empty() {
        "item".to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn shorten_file_name_middle(file_name: &str, max_chars: usize) -> String {
    let chars: Vec<char> = file_name.chars().collect();
    if chars.len() <= max_chars {
        return file_name.to_owned();
    }
    if max_chars <= 12 {
        return chars[..max_chars].iter().collect();
    }
    let head_len = (((max_chars - 1) as f64 * 0.68).floor() as usize).max(8);
    let tail_len = (max_chars - head_len - 1).max(3);
    let head: String = chars[..head_len.min(chars.len())].iter().collect();
    let tail: String = chars[chars.len().saturating_sub(tail_len)..]
        .iter()
        .collect();
    format!("{head}~{tail}")
}

/// Exact same thumb key formula as frontend / LocalFolio:
/// first 24 hex chars of sha256(`<relPath.toLowerCase()>|<size>:<mtimeMs>`).
pub fn compute_thumb_key(rel_path: &str, size: u64, mtime_ms: u64) -> String {
    let normalized = rel_path.replace('\\', "/").to_lowercase();
    let hex = format!(
        "{:x}",
        Sha256::digest(format!("{normalized}|{size}:{mtime_ms}"))
    );
    hex[..24].to_owned()
}

/// Legacy flat hash thumbnail filename (read-only compatibility).
pub fn legacy_flat_thumb_name(f: &Value) -> String {
    format!(
        "{:x}.jpg",
        Sha256::digest(format!("{}|{}|{}", f["relPath"], f["size"], f["mtimeMs"]))
    )
}

/// Readable folder-structured relative path inside `.filelane/thumbs/`,
/// matching `buildReadableThumbRelPath` in `src/plugins/workspace-library/logic/archive.ts`.
pub fn build_readable_thumb_rel_path(
    rel_path: &str,
    thumb_key: &str,
    ext: &str,
    project_path: Option<&Path>,
) -> String {
    let posix_rel = rel_path.replace('\\', "/");
    let (folder_rel, raw_base_name) = match posix_rel.rfind('/') {
        Some(idx) if idx > 0 => (&posix_rel[..idx], &posix_rel[idx + 1..]),
        Some(idx) => ("", &posix_rel[idx + 1..]),
        None => ("", posix_rel.as_str()),
    };
    let clean_base = sanitize_file_name_segment(raw_base_name);
    let short_key: String = thumb_key.chars().take(8).collect();
    let suffix = format!("__{short_key}.{ext}");
    let thumb_file = format!("{clean_base}{suffix}");
    let candidate = if folder_rel.is_empty() {
        thumb_file.clone()
    } else {
        format!("{folder_rel}/{thumb_file}")
    };

    let win_prefix_len = project_path
        .map(|p| p.to_string_lossy().chars().count() + "/.filelane/thumbs/".len())
        .unwrap_or(0);
    let max_rel_len = if win_prefix_len > 0 {
        235usize.saturating_sub(win_prefix_len).max(48)
    } else {
        160
    };

    if candidate.chars().count() <= max_rel_len && thumb_file.chars().count() <= 120 {
        return candidate;
    }

    let folder_overhead = if folder_rel.is_empty() {
        0
    } else {
        folder_rel.chars().count() + 1
    };
    let max_name_chars = max_rel_len
        .saturating_sub(folder_overhead + suffix.chars().count())
        .clamp(16, 80);
    let shortened = format!(
        "{}{suffix}",
        shorten_file_name_middle(&clean_base, max_name_chars)
    );
    let in_folder = if folder_rel.is_empty() {
        shortened.clone()
    } else {
        format!("{folder_rel}/{shortened}")
    };
    if in_folder.chars().count() <= max_rel_len {
        return in_folder;
    }

    let flat_max = max_rel_len
        .saturating_sub(suffix.chars().count())
        .clamp(16, 80);
    format!(
        "{}{suffix}",
        shorten_file_name_middle(&clean_base, flat_max)
    )
}

pub fn is_thumb_candidate_ext(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|v| v.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str(),
        "png"
            | "jpg"
            | "jpeg"
            | "webp"
            | "bmp"
            | "gif"
            | "ico"
            | "psd"
            | "psb"
            | "pdf"
            | "ai"
            | "tif"
            | "tiff"
            | "mp4"
            | "mov"
            | "cdr"
            | "eps"
            | "indd"
            | "blend"
            | "max"
    )
}

pub fn decode_thumbnail(source: &Path) -> Result<image::DynamicImage> {
    #[cfg(windows)]
    {
        use rf_win::{design, embedded_thumb, psd_thumb, thumbs};
        let ext = source
            .extension()
            .and_then(|v| v.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if design::is_design_ext(&ext)
            && let Some(img) = design::preview(source)
        {
            return Ok(image::DynamicImage::ImageRgba8(img));
        }
        let preview = if psd_thumb::handles(source) {
            psd_thumb::thumbnail(source, 480)
        } else if embedded_thumb::handles(source) {
            embedded_thumb::thumbnail(source, 480)
        } else {
            None
        };
        if let Some(mut bgra) = preview.or_else(|| thumbs::picture_only(source, 480)) {
            for px in bgra.data.chunks_exact_mut(4) {
                px.swap(0, 2);
            }
            if let Some(img) = image::RgbaImage::from_raw(bgra.width, bgra.height, bgra.data) {
                return Ok(image::DynamicImage::ImageRgba8(img));
            }
        }
    }
    Ok(image::open(source)?)
}

fn ensure_nested_dirs(base: &Path, rel_file: &str) -> Result<PathBuf> {
    let mut dir = base.to_path_buf();
    let parts: Vec<&str> = rel_file.split('/').collect();
    for part in &parts[..parts.len().saturating_sub(1)] {
        if part.is_empty() || *part == "." || *part == ".." {
            return Err("缩略图相对路径无效".into());
        }
        dir.push(part);
        ensure_safe_dir(&dir)?;
    }
    Ok(base.join(rel_file))
}

/// Generate (or reuse) a readable folder-structured thumbnail under `.filelane/thumbs/`.
/// Updates `f["thumbKey"]` and `f["cachedThumb"]` (relative to `.filelane/thumbs/`).
pub fn generate_readable_thumb(root: &Path, source: &Path, f: &mut Value) -> Result<String> {
    let rel = f["relPath"].as_str().ok_or("缺少文件路径")?;
    let size = f["size"].as_u64().unwrap_or(0);
    let mtime_ms = f["mtimeMs"]
        .as_u64()
        .or_else(|| f["mtimeMs"].as_f64().map(|v| v as u64))
        .unwrap_or(0);
    let key = compute_thumb_key(rel, size, mtime_ms);
    let readable_rel = build_readable_thumb_rel_path(rel, &key, "jpg", Some(root));

    let fl_dir = root.join(".filelane");
    ensure_safe_dir(&fl_dir)?;
    let thumbs_root = fl_dir.join("thumbs");
    ensure_safe_dir(&thumbs_root)?;
    let out = ensure_nested_dirs(&thumbs_root, &readable_rel)?;

    if !out.is_file() {
        // Reuse existing readable thumb from `.folio-meta/thumbs/` without re-decoding if present.
        let legacy_folio = root.join(".folio-meta/thumbs").join(&readable_rel);
        if legacy_folio.is_file() && !legacy_folio.is_symlink() {
            copy_new(&legacy_folio, &out)?;
        } else {
            let image = decode_thumbnail(source)?.thumbnail(480, 480).to_rgb8();
            let parent = out.parent().ok_or("缩略图目录无效")?;
            let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
            image.write_to(&mut tmp, image::ImageFormat::Jpeg)?;
            tmp.persist(&out)?;
        }
    }

    f["thumbKey"] = json!(key);
    f["cachedThumb"] = json!(readable_rel);
    Ok(readable_rel)
}

/// Generate a readable thumbnail for a live or archived entry using an already-decoded image source
/// (used by both live thumb generation and Eagle fallback).
pub fn make_thumb_for_entry(
    root: &Path,
    rel: &str,
    size: u64,
    mtime_ms: u64,
    image_source: &Path,
) -> Result<Value> {
    let mut f = json!({
        "relPath": rel,
        "size": size,
        "mtimeMs": mtime_ms,
    });
    generate_readable_thumb(root, image_source, &mut f)?;
    Ok(f)
}

pub fn make_live_thumb(root: &Path, rel: &str, source: &Path) -> Result<Value> {
    let m = root.join(rel).metadata()?;
    let mtime_ms = m.modified()?.duration_since(UNIX_EPOCH)?.as_millis() as u64;
    make_thumb_for_entry(root, rel, m.len(), mtime_ms, source)
}

/// Collect all existing thumbnail relative paths (relative to `root`, using `/`)
/// across both `.filelane/thumbs` and `.folio-meta/thumbs`.
pub fn collect_all_thumb_paths(root: &Path) -> Result<Vec<String>> {
    let mut paths = Vec::new();
    let canon_root = root.canonicalize()?;
    for base in [".folio-meta/thumbs", ".filelane/thumbs"] {
        let mut stack = vec![root.join(base)];
        while let Some(dir) = stack.pop() {
            if !dir.is_dir()
                || dir.is_symlink()
                || !dir.canonicalize().is_ok_and(|c| c.starts_with(&canon_root))
            {
                continue;
            }
            for entry in fs::read_dir(dir)? {
                let e = entry?;
                let ft = e.file_type()?;
                if ft.is_dir() {
                    stack.push(e.path());
                } else if ft.is_file() {
                    paths.push(
                        e.path()
                            .strip_prefix(root)?
                            .to_string_lossy()
                            .replace(std::path::MAIN_SEPARATOR, "/"),
                    );
                }
            }
        }
    }
    paths.sort();
    Ok(paths)
}

/// Build a lookup set of relative paths inside `.filelane/thumbs` for fast `library::scan`.
pub fn scan_filelane_thumb_index(base: &Path) -> HashSet<String> {
    let thumbs_root = base.join(".filelane/thumbs");
    let mut set = HashSet::new();
    let mut stack = vec![thumbs_root.clone()];
    while let Some(dir) = stack.pop() {
        let Ok(rd) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in rd.flatten() {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            let p = entry.path();
            if ft.is_dir() && !ft.is_symlink() {
                stack.push(p);
            } else if ft.is_file()
                && let Ok(rel) = p.strip_prefix(&thumbs_root)
            {
                set.insert(rel.to_string_lossy().replace('\\', "/"));
            }
        }
    }
    set
}

/// Find unreferenced thumbnails in `.filelane/thumbs/` (never touches `.folio-meta/thumbs/`).
pub fn find_orphan_thumbs(root: &Path, active_files: &[Value]) -> Result<Vec<(String, u64)>> {
    let thumbs_root = root.join(".filelane/thumbs");
    if !thumbs_root.is_dir() {
        return Ok(Vec::new());
    }
    let mut expected = HashSet::new();
    for f in active_files {
        if let Some(cached) = f["cachedThumb"].as_str() {
            expected.insert(cached.replace('\\', "/").to_lowercase());
        }
        if let Some(rel) = f["relPath"].as_str() {
            let size = f["size"].as_u64().unwrap_or(0);
            let mtime = f["mtimeMs"]
                .as_u64()
                .or_else(|| f["mtimeMs"].as_f64().map(|v| v as u64))
                .unwrap_or(0);
            let key = compute_thumb_key(rel, size, mtime);
            expected.insert(
                build_readable_thumb_rel_path(rel, &key, "jpg", Some(root)).to_lowercase(),
            );
            expected.insert(legacy_flat_thumb_name(f).to_lowercase());
        }
    }

    let mut orphans = Vec::new();
    let mut stack = vec![thumbs_root.clone()];
    while let Some(dir) = stack.pop() {
        for entry in fs::read_dir(&dir)? {
            let e = entry?;
            let ft = e.file_type()?;
            let p = e.path();
            if ft.is_dir() && !ft.is_symlink() {
                stack.push(p);
            } else if ft.is_file() {
                let rel = p
                    .strip_prefix(&thumbs_root)?
                    .to_string_lossy()
                    .replace('\\', "/");
                if !expected.contains(&rel.to_lowercase()) {
                    let size = e.metadata().map(|m| m.len()).unwrap_or(0);
                    orphans.push((rel, size));
                }
            }
        }
    }
    orphans.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(orphans)
}

/// Remove empty subdirectories inside `base_dir` (never removing `base_dir` itself).
pub fn prune_empty_subdirs(base_dir: &Path) {
    let mut dirs = Vec::new();
    let mut stack = vec![base_dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        let Ok(rd) = fs::read_dir(&d) else {
            continue;
        };
        for e in rd.flatten() {
            if e.file_type().is_ok_and(|ft| ft.is_dir() && !ft.is_symlink()) {
                let sub = e.path();
                dirs.push(sub.clone());
                stack.push(sub);
            }
        }
    }
    // Remove deepest directories first.
    dirs.sort_by_key(|p| std::cmp::Reverse(p.components().count()));
    for d in dirs {
        if fs::read_dir(&d)
            .ok()
            .is_some_and(|mut it| it.next().is_none())
        {
            let _ = fs::remove_dir(&d);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_readable_folder_structured_thumb_path() {
        let key = compute_thumb_key("海报/主视觉/KV.psd", 1024, 1700000000000);
        let rel = build_readable_thumb_rel_path("海报/主视觉/KV.psd", &key, "jpg", None);
        assert!(rel.starts_with("海报/主视觉/KV.psd__"));
        assert!(rel.ends_with(".jpg"));
        assert_eq!(rel, format!("海报/主视觉/KV.psd__{}.jpg", &key[..8]));
    }

    #[test]
    fn preserves_folder_structure_when_generating_and_finding_orphans() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("海报/定稿")).unwrap();
        image::RgbImage::new(16, 16)
            .save(root.join("海报/定稿/主图.png"))
            .unwrap();
        let entry = make_live_thumb(root, "海报/定稿/主图.png", &root.join("海报/定稿/主图.png"))
            .unwrap();
        let cached = entry["cachedThumb"].as_str().unwrap();
        assert!(cached.starts_with("海报/定稿/主图.png__"));
        assert!(root.join(".filelane/thumbs").join(cached).is_file());

        // Add an orphan thumbnail inside .filelane/thumbs/
        fs::create_dir_all(root.join(".filelane/thumbs/旧目录")).unwrap();
        fs::write(root.join(".filelane/thumbs/旧目录/废弃.png__deadbeef.jpg"), b"x").unwrap();
        let orphans = find_orphan_thumbs(root, &[entry]).unwrap();
        assert_eq!(orphans.len(), 1);
        assert_eq!(orphans[0].0, "旧目录/废弃.png__deadbeef.jpg");
    }
}
