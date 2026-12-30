//! Archive catalog persistence, volume validation, volumesDigest drift detection,
//! non-destructive `.folio-meta` migration, and `zpaqfranz l` reconciliation.

use super::engine::{self, Result};
use super::thumbs::{build_readable_thumb_rel_path, compute_thumb_key, scan_filelane_thumb_index};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

#[path = "catalog_integrity.rs"]
mod integrity;
pub(crate) use integrity::{is_ignored_archive_cache, stamp_verified};

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

/// Validates a relative path inside a project archive.
/// Allows leading `-` or `@` (common in design folders like `-参考/` or `@2x.png`)
/// while strictly rejecting traversal, absolute paths, invalid Windows characters,
/// and reserved metadata directories.
pub fn safe(rel: &str) -> bool {
    !rel.is_empty()
        && !rel.contains(['\\', ':', '*', '?', '\0'])
        && rel.split('/').all(|s| {
            !s.is_empty()
                && s != "."
                && s != ".."
                && !s.ends_with(['.', ' '])
                && !matches!(s.to_ascii_lowercase().as_str(), ".filelane" | ".folio-meta")
        })
}

pub fn ensure_safe_dir(path: &Path) -> Result<()> {
    if !path.exists() {
        fs::create_dir(path)?;
    }
    if !path.is_dir() || path.is_symlink() {
        return Err("目录无效或为链接".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if path.symlink_metadata()?.file_attributes() & 0x400 != 0 {
            return Err("不允许写入重解析点".into());
        }
    }
    Ok(())
}

pub fn copy_new(src: &Path, dst: &Path) -> Result<()> {
    let mut input = fs::File::open(src)?;
    let mut out = tempfile::NamedTempFile::new_in(dst.parent().ok_or("无目标目录")?)?;
    io::copy(&mut input, &mut out)?;
    out.as_file().sync_all()?;
    out.persist_noclobber(dst)?;
    Ok(())
}

pub fn copy_new_with_mtime(src: &Path, dst: &Path, mtime_ms: Option<u64>) -> Result<()> {
    let mut input = fs::File::open(src)?;
    let mut out = tempfile::NamedTempFile::new_in(dst.parent().ok_or("无目标目录")?)?;
    io::copy(&mut input, &mut out)?;
    out.as_file().sync_all()?;
    if let Some(ms) = mtime_ms
        && ms > 0
    {
        let _ = out
            .as_file()
            .set_modified(UNIX_EPOCH + std::time::Duration::from_millis(ms));
    }
    out.persist_noclobber(dst)?;
    Ok(())
}

pub fn sha256_file_hex(path: &Path) -> Result<String> {
    let mut hash = Sha256::new();
    io::copy(&mut fs::File::open(path)?, &mut hash)?;
    Ok(format!("{:x}", hash.finalize()))
}

pub fn sha256_file_bytes(path: &Path) -> Result<Vec<u8>> {
    let mut hash = Sha256::new();
    io::copy(&mut fs::File::open(path)?, &mut hash)?;
    Ok(hash.finalize().to_vec())
}

pub fn store_catalog(root: &Path, data: &Value) -> Result<()> {
    let dir = root.join(".filelane");
    ensure_safe_dir(&dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(&dir)?;
    serde_json::to_writer_pretty(&mut tmp, data)?;
    tmp.flush()?;
    tmp.as_file().sync_all()?;
    tmp.persist(dir.join("archive.json"))?;
    Ok(())
}

/// Persist only an independently confirmed lock bit. Do not serialize transient
/// diagnostics, stale derived fields, or change other overlay fields. A missing
/// overlay inherits the original archive section because read_catalog replaces
/// that section as a unit. Other archive write policies are intentionally unchanged.
pub(crate) fn store_lock_flag(root: &Path, locked: bool) -> Result<()> {
    use crate::core::fs_walk::{check_library_ancestors, existing_library_path};
    use super::lock_paths::{catalog_for_lock, read_optional_manifest};
    let current = catalog_for_lock(root)?;
    if current["archive"]["mode"] != "archived" { return Ok(()); }
    let dir = root.join(".filelane");
    if !existing_library_path(&dir)? { fs::create_dir(&dir)?; }
    let target = dir.join("archive.json");
    let mut overlay = read_optional_manifest(&target)?.unwrap_or_else(|| json!({}));
    if !overlay["archive"].is_object() { overlay["archive"] = current["archive"].clone(); }
    overlay["archive"]["protectedLock"] = json!(locked);
    let mut tmp = tempfile::NamedTempFile::new_in(&dir)?;
    serde_json::to_writer_pretty(&mut tmp, &overlay)?;
    tmp.flush()?;
    tmp.as_file().sync_all()?;
    check_library_ancestors(&dir)?;
    existing_library_path(&target)?; // absent is fine; redirected/inaccessible is not
    tmp.persist(&target)?;
    Ok(())
}

pub fn store_annotations(root: &Path, annotations: &Value) -> Result<()> {
    if !annotations.is_object() {
        return Err("标注数据格式无效".into());
    }
    let dir = root.join(".filelane");
    ensure_safe_dir(&dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(&dir)?;
    serde_json::to_writer_pretty(&mut tmp, annotations)?;
    tmp.flush()?;
    tmp.as_file().sync_all()?;
    tmp.persist(dir.join("meta.json"))?;
    Ok(())
}

// Return numeric-width information only for actual artifacts understood by
// the bundled archive engine. Do not admit near-matching arbitrary files.
fn artifact_width(name_lower: &str, prefix: &str, file: &str) -> Option<usize> {
    if file == name_lower { return Some(0); }
    let suffix = file.strip_prefix(prefix)?;
    if let Some(num) = suffix.strip_suffix(".zpaq") {
        return if num == "index" { Some(0) }
            else if !num.is_empty() && num.bytes().all(|b| b.is_ascii_digit()) { Some(num.len()) }
            else { None };
    }
    let kind = suffix.strip_suffix("backup.txt").or_else(||suffix.strip_suffix("backup.index"))?;
    (kind.is_empty() || kind == "index_" || kind.strip_suffix('_')
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))).then_some(0)
}

pub fn volumes(root: &Path, name: &str) -> Result<(PathBuf, Vec<PathBuf>)> {
    use crate::core::fs_walk::{check_library_ancestors, check_library_path};
    if name.len() <= 5 || !safe(name) || name.contains('/') || !name.to_lowercase().ends_with(".zpaq") {
        return Err("无效的归档名".into());
    }
    check_library_ancestors(root)?;
    let stem = &name[..name.len() - 5];
    let name_lower = name.to_lowercase();
    let prefix = stem.to_lowercase() + "_";
    let mut width = 0;
    let mut paths = vec![];
    for entry in fs::read_dir(root)? {
        let e = entry?;
        let name_on_disk = e.file_name();
        let Some(file) = name_on_disk.to_str() else { continue; };
        if let Some(w) = artifact_width(&name_lower, &prefix, &file.to_lowercase()) {
            let path = e.path();
            check_library_path(&path)?;
            if !e.file_type()?.is_file() {
                return Err(format!("归档分卷不是常规文件：{}",path.display()).into());
            }
            width = width.max(w);
            paths.push(path);
        }
    }
    paths.sort();
    let target = if width == 0 {
        root.join(name)
    } else {
        root.join(format!("{stem}_{}.zpaq", "?".repeat(width)))
    };
    Ok((target, paths))
}

pub fn check_volumes(files: &[PathBuf], expected: u64, name: &str) -> Result<()> {
    let mut single = false;
    let mut indices = Vec::new();
    for file in files {
        if !file
            .extension()
            .is_some_and(|v| v.eq_ignore_ascii_case("zpaq"))
        {
            continue;
        }
        if file
            .file_name()
            .is_some_and(|v| v.eq_ignore_ascii_case(name))
        {
            single = true;
            continue;
        }
        let stem = file
            .file_stem()
            .and_then(|s| s.to_str())
            .ok_or("分卷名称无效")?;
        if let Some(index) = stem
            .rsplit_once('_')
            .and_then(|(_, v)| v.parse::<u64>().ok())
        {
            indices.push(index);
        }
    }
    if single {
        if !indices.is_empty() || expected > 1 {
            return Err("单卷归档与分卷记录冲突，已停止操作".into());
        }
        return Ok(());
    }
    indices.sort_unstable();
    if (indices.len() as u64) < expected
        || indices.first().is_none_or(|i| *i > 1)
        || indices.windows(2).any(|pair| pair[1] - pair[0] != 1)
    {
        return Err(format!(
            "归档分卷缺失或编号不连续，清单记录 {expected} 卷，检测到 {} 卷，已停止操作",
            indices.len()
        )
        .into());
    }
    Ok(())
}

/// Deterministic fingerprint of all `.zpaq` archive artifacts on disk (names, sizes, mtimes).
/// Used to detect external modifications to the archive volumes.
pub fn compute_volumes_digest(artifacts: &[PathBuf]) -> String {
    let mut rows = Vec::new();
    for path in artifacts {
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let (size, mtime_ms) = path
            .metadata()
            .map(|m| {
                let ms = m
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);
                (m.len(), ms)
            })
            .unwrap_or((0, 0));
        rows.push(format!("{}|{}|{}", name.to_ascii_lowercase(), size, mtime_ms));
    }
    rows.sort();
    format!("{:x}", Sha256::digest(rows.join("\n")))
}

pub fn read_catalog(root: &Path) -> Result<Value> {
    // Never follow a metadata directory or manifest link before calculating
    // the project's state (a missing optional file remains a normal case).
    for rel in [".filelane/archive.json", ".folio-meta/manifest.json", ".filelane/meta.json",
                ".filelane/library.json", ".filelane/.migrated-from-folio"] {
        crate::core::fs_walk::existing_library_path(&root.join(rel))?;
    }
    let overlay = root.join(".filelane/archive.json");
    let original = root.join(".folio-meta/manifest.json");
    let has_folio_meta = root.join(".folio-meta").is_dir();

    let original_mtime = original
        .metadata()
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let overlay_mtime = overlay
        .metadata()
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    let mut data = if original.is_file() {
        serde_json::from_slice(&fs::read(&original)?)?
    } else {
        json!({})
    };
    if !data.is_object() || data["version"].as_u64().is_some_and(|v| v != 1) {
        return Err("无法识别的清单版本，已保留原文件".into());
    }

    let mut drift_reason: Option<String> = None;
    if overlay.is_file() {
        let patch: Value = serde_json::from_slice(&fs::read(&overlay)?)?;
        for k in [
            "archive",
            "groups",
            "restoredArchive",
            "restoredFiles",
            "removedPaths",
        ] {
            if !patch[k].is_null() || k == "archive" {
                data[k] = patch[k].clone();
            }
        }
        if original.is_file() && original_mtime > overlay_mtime + 2000 {
            drift_reason = Some(
                "检测到旧版 .folio-meta/manifest.json 更新时间晚于 FileLane 清单，请先执行「从归档重建清单」以防数据错位".to_owned(),
            );
        }
    }

    if data["archive"]["mode"] == "archived" && !data["archive"]["archiveFileName"].is_string() {
        return Err("归档缺少文件名，已保留清单".into());
    }

    // Audit before sanitation: rejected or duplicate rows must not count as a complete catalog.
    data.as_object_mut().unwrap().remove("catalogIntegrity");
    if let Some(reason) = integrity::assess(&mut data) {
        drift_reason = Some(match drift_reason { Some(prior) => format!("{reason} {prior}"), None => reason });
    }
    if let Some(groups) = data["groups"].as_array_mut() {
        groups.retain(|group| group["files"].is_array());
        for group in groups {
            group["files"].as_array_mut().unwrap().retain(|file| {
                file["relPath"].as_str().is_some_and(safe)
                    && file["size"].is_number()
                    && file["mtimeMs"].is_number()
            });
        }
    } else {
        data["groups"] = json!([]);
    }

    if data["archive"].is_object() && !data["archive"]["extractedFiles"].is_array() {
        data["archive"]["extractedFiles"] = json!([]);
    }
    if let Some(entries) = data
        .pointer_mut("/archive/extractedFiles")
        .and_then(Value::as_array_mut)
    {
        entries.retain(|v| v["relPath"].is_string() && v["fingerprint"].is_string());
    }

    // Check volumesDigest drift and reconcile actual local NTFS lock status.
    if data["archive"]["mode"] == "archived"
        && let Some(name) = data["archive"]["archiveFileName"].as_str()
    {
        let (_, artifacts) = volumes(root, name)?;
        let current_digest = compute_volumes_digest(&artifacts);
        if let Some(saved_digest) = data["archive"]["volumesDigest"].as_str()
            && !saved_digest.is_empty()
            && saved_digest != current_digest
            && drift_reason.is_none()
        {
            drift_reason = Some(
                "检测到磁盘 .zpaq 分卷已被外部修改，与当前清单不一致，请先「从归档重建清单」后再操作".to_owned(),
            );
        }
        #[cfg(windows)]
        {
            let lock_status = super::lock::inspect_project_lock(root, &artifacts);
            if lock_status.supported && !lock_status.partial && !lock_status.unknown && !artifacts.is_empty() {
                data["archive"]["protectedLock"] = json!(lock_status.locked);
            } else if let Some(archive) = data["archive"].as_object_mut() {
                archive.remove("protectedLock");
            }
            data["archive"]["lockStatus"] = json!(lock_status);
        }
    }

    // Load persistent annotations from `.filelane/meta.json` (fallback `.filelane/library.json`).
    let meta_notes = root.join(".filelane/meta.json");
    let export_notes = root.join(".filelane/library.json");
    if meta_notes.is_file() {
        if let Ok(parsed) = serde_json::from_slice::<Value>(&fs::read(&meta_notes)?) {
            data["annotations"] = parsed;
        }
    } else if export_notes.is_file()
        && let Ok(parsed) = serde_json::from_slice::<Value>(&fs::read(&export_notes)?)
    {
        data["annotations"] = parsed;
    }

    data["hasFolioMeta"] = json!(has_folio_meta);
    data["folioMigrated"] = json!(root.join(".filelane/.migrated-from-folio").is_file());
    if let Some(reason) = drift_reason {
        data["catalogOutOfSync"] = json!(true);
        data["driftReason"] = json!(reason);
    } else {
        data["catalogOutOfSync"] = json!(false);
    }
    Ok(data)
}

pub fn catalog(root: &Path) -> io::Result<Value> {
    read_catalog(root).map_err(io::Error::other)
}

pub fn listed(meta: &Value) -> BTreeMap<String, Value> {
    meta["groups"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|g| g["files"].as_array().into_iter().flatten())
        .filter_map(|f| {
            let rel = f["relPath"].as_str()?;
            safe(rel).then(|| (rel.to_owned(), f.clone()))
        })
        .collect()
}

pub fn removed_path_set(meta: &Value) -> HashSet<String> {
    meta["removedPaths"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str().map(str::to_owned))
        .collect()
}

/// Non-destructively migrate legacy `.folio-meta/` thumbs (preserving original folder structure),
/// cover image, and project annotations into `.filelane/`. Never deletes `.folio-meta/`.
pub fn migrate_folio_meta(root: &Path) -> Result<Value> {
    let folio_dir = root.join(".folio-meta");
    if !folio_dir.is_dir() {
        return Err("该项目不存在旧版 .folio-meta 目录，无需迁移".into());
    }
    let fl_dir = root.join(".filelane");
    ensure_safe_dir(&fl_dir)?;

    // 1. Copy `.folio-meta/thumbs/` preserving folder hierarchy into `.filelane/thumbs/`.
    let mut thumbs_copied = 0usize;
    let mut thumbs_skipped = 0usize;
    let src_thumbs = folio_dir.join("thumbs");
    let dst_thumbs = fl_dir.join("thumbs");
    if src_thumbs.is_dir() && !src_thumbs.is_symlink() {
        ensure_safe_dir(&dst_thumbs)?;
        let mut stack = vec![(src_thumbs.clone(), dst_thumbs.clone())];
        while let Some((src, dst)) = stack.pop() {
            for entry in fs::read_dir(&src)? {
                let e = entry?;
                let ft = e.file_type()?;
                if ft.is_symlink() {
                    continue;
                }
                let target = dst.join(e.file_name());
                if ft.is_dir() {
                    ensure_safe_dir(&target)?;
                    stack.push((e.path(), target));
                } else if ft.is_file() {
                    if target.exists() {
                        thumbs_skipped += 1;
                    } else {
                        copy_new(&e.path(), &target)?;
                        thumbs_copied += 1;
                    }
                }
            }
        }
    }

    // 2. Copy manifest annotations + cover image into `.filelane/meta.json` and `.filelane/`.
    let mut annotations_migrated = false;
    let mut cover_copied = false;
    let manifest_path = folio_dir.join("manifest.json");
    if manifest_path.is_file() {
        let raw: Value = serde_json::from_slice(&fs::read(&manifest_path)?)?;
        let manual = &raw["layers"]["manual"];
        let summary = manual["summary"]
            .as_str()
            .or_else(|| raw["summary"].as_str())
            .unwrap_or("");
        let project_type = manual["projectType"]
            .as_str()
            .or_else(|| raw["projectType"].as_str())
            .unwrap_or("");
        let tags = manual["tags"]
            .as_array()
            .or_else(|| raw["tags"].as_array())
            .cloned()
            .unwrap_or_default();
        let cover = raw["coverRelPath"].as_str().unwrap_or("");
        let ai = raw["layers"]["ai"].clone();

        if !fl_dir.join("meta.json").is_file() {
            let mut notes = json!({
                "summary": summary,
                "projectType": project_type,
                "tags": tags,
                "cover": cover,
                "migratedAt": now_ms(),
            });
            if ai.is_object() {
                notes["ai"] = ai;
            }
            store_annotations(root, &notes)?;
            annotations_migrated = true;
        }

        if let Some(cover_file) = raw["coverThumbFile"].as_str()
            && !cover_file.contains(['/', '\\', ':'])
        {
            let src_cover = folio_dir.join(cover_file);
            let dst_cover = fl_dir.join(cover_file);
            if src_cover.is_file() && !dst_cover.exists() {
                copy_new(&src_cover, &dst_cover)?;
                cover_copied = true;
            }
        }

        // Never mark an archived migration complete with a partial FileLane inventory.
        if raw["archive"]["mode"] == "archived" {
            let target = fl_dir.join("archive.json");
            let revision = super::tx::catalog_revision(root)?;
            let mut data: Value = if target.is_file() { serde_json::from_slice(&fs::read(&target)?)? }
                                 else { json!({"archive": raw["archive"], "groups": raw["groups"],
                                              "removedPaths":raw["removedPaths"]}) };
            if data["archive"]["mode"] == "archived" {
                if data["groups"].is_null() { data["groups"] = raw["groups"].clone(); }
                if let Some(reason) = integrity::assess(&mut data) { return Err(reason.into()); }
                let name = data["archive"]["archiveFileName"].as_str().ok_or("归档名缺失")?;
                let (archive, parts) = volumes(root, name)?;
                check_volumes(&parts, data["archive"]["volumeCount"].as_u64().unwrap_or(1), name)?;
                let fingerprint = compute_volumes_digest(&parts);
                engine::verify(root, &archive)?;
                stamp_verified(&mut data, &engine::list_archive_entries(root, &archive)?)?;
                if revision != super::tx::catalog_revision(root)? ||
                    compute_volumes_digest(&volumes(root, data["archive"]["archiveFileName"].as_str().unwrap())?.1) != fingerprint {
                    return Err("核验期间归档发生变化，未完成迁移".into());
                }
                data["archive"]["volumesDigest"] = json!(fingerprint);
                store_catalog(root, &data)?;
            }
        }
    }

    fs::write(
        fl_dir.join(".migrated-from-folio"),
        format!("migratedAt={}\n", now_ms()),
    )?;

    Ok(json!({
        "message": format!(
            "已无损迁移旧数据到 .filelane（缩略图复制 {thumbs_copied} 张、已有跳过 {thumbs_skipped} 张{}），原 .folio-meta 目录已完整保留",
            if annotations_migrated { "、已迁入标注" } else { "" }
        ),
        "thumbsCopied": thumbs_copied,
        "thumbsSkipped": thumbs_skipped,
        "annotationsMigrated": annotations_migrated,
        "coverCopied": cover_copied,
    }))
}

/// Rebuild `.filelane/archive.json` directly from the authoritative `zpaqfranz l` listing.
/// Preserves existing `sha256` and thumbnail metadata whenever `(size, mtime)` still match.
pub fn reconcile_from_archive(root: &Path, name: &str, current_meta: &Value) -> Result<Value> {
    let (target, artifacts) = volumes(root, name)?;
    if artifacts.is_empty() {
        return Err("未在项目目录中找到对应的 .zpaq 分卷文件".into());
    }
    let expected = current_meta["archive"]["volumeCount"]
        .as_u64()
        .unwrap_or(1)
        .max(1);
    // Count detected .zpaq data volumes and verify sequential numbering without trusting stale count.
    let actual_vol_count = artifacts
        .iter()
        .filter(|p| {
            p.extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("zpaq"))
                && !p
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.to_ascii_lowercase().ends_with("_index.zpaq"))
        })
        .count() as u64;
    check_volumes(&artifacts, expected, name)?;
    let fingerprint = compute_volumes_digest(&artifacts);
    let revision = super::tx::catalog_revision(root)?;

    engine::verify(root, &target)?;
    let real_entries = engine::list_archive_entries(root, &target)?;
    let prev_records = listed(current_meta);
    let existing_thumbs = scan_filelane_thumb_index(root);
    let removed_set = removed_path_set(current_meta);

    let mut rebuilt = Vec::with_capacity(real_entries.len());
    let mut preserved_hashes = 0usize;
    let mut added_count = 0usize;
    let mut ignored_cache_count = 0usize;
    for (rel, entry) in &real_entries {
        if !safe(rel) { return Err("归档包含不安全或不支持的成员路径，原清单未改动".into()); }
        if removed_set.contains(rel) {
            continue;
        }
        if !prev_records.contains_key(rel) && integrity::is_ignored_archive_cache(rel) {
            ignored_cache_count += 1;
            continue;
        }
        let mut record = if let Some(prev) = prev_records.get(rel)
            && prev["size"].as_u64() == Some(entry.size)
        {
            let mut cloned = prev.clone();
            if prev["sha256"].is_string() {
                preserved_hashes += 1;
            }
            if cloned["mtimeMs"].as_u64().unwrap_or(0) == 0 && entry.mtime_ms > 0 {
                cloned["mtimeMs"] = json!(entry.mtime_ms);
            }
            cloned
        } else {
            added_count += 1;
            json!({
                "relPath": rel,
                "size": entry.size,
                "mtimeMs": entry.mtime_ms,
            })
        };

        let mtime_ms = record["mtimeMs"]
            .as_u64()
            .or_else(|| record["mtimeMs"].as_f64().map(|v| v as u64))
            .unwrap_or(entry.mtime_ms);
        let key = compute_thumb_key(rel, entry.size, mtime_ms);
        record["thumbKey"] = json!(key);
        let readable = build_readable_thumb_rel_path(rel, &key, "jpg", Some(root));
        if existing_thumbs.contains(&readable) {
            record["cachedThumb"] = json!(readable);
        }
        rebuilt.push(record);
    }

    integrity::check_rebuild(current_meta, &rebuilt)?;
    let active_count = rebuilt.len();
    let bytes = artifacts
        .iter()
        .map(|p| p.metadata().map(|m| m.len()))
        .collect::<io::Result<Vec<_>>>()?
        .into_iter()
        .sum::<u64>();
    let single = target == root.join(name);
    let mut archive = if current_meta["archive"].is_object() {
        current_meta["archive"].clone()
    } else {
        json!({})
    };
    archive["mode"] = json!("archived");
    archive["archiveFileName"] = json!(name);
    archive["archiveLayout"] = json!(if single { "single" } else { "backup-chunk" });
    archive["volumeCount"] = json!(actual_vol_count.max(1));
    archive["archiveBytes"] = json!(bytes);
    archive["verifiedAt"] = json!(now_ms());
    archive["volumesDigest"] = json!(&fingerprint);
    if !archive["versions"].is_number() {
        archive["versions"] = json!(1);
    }

    let mut data = json!({
        "archive": archive,
        "groups": [{ "files": rebuilt }],
    });
    if !removed_set.is_empty() {
        data["removedPaths"] = json!(removed_set.into_iter().collect::<Vec<_>>());
    }
    stamp_verified(&mut data, &real_entries)?;
    if revision != super::tx::catalog_revision(root)? ||
        compute_volumes_digest(&volumes(root, name)?.1) != fingerprint {
        return Err("核验期间清单或分卷已变更，未覆写清单".into());
    }
    store_catalog(root, &data)?;

    let cache_note = if ignored_cache_count > 0 {
        format!("、忽略 {ignored_cache_count} 个缓存/系统文件")
    } else {
        String::new()
    };
    Ok(json!({
        "message": format!(
            "已从真实归档重建清单：共 {} 个活跃文件（保留校验哈希 {} 个、补充 {} 个{cache_note}），分卷校验通过",
            active_count,
            preserved_hashes,
            added_count
        ),
        "fileCount": active_count,
        "preservedHashes": preserved_hashes,
        "ignoredCacheCount": ignored_cache_count,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn safe_allows_design_dash_and_at_names_while_blocking_traversal() {
        assert!(safe("-素材/主视觉.psd"));
        assert!(safe("@2x/icon.png"));
        assert!(safe("海报/-草稿.cdr"));
        for bad in [
            "../a",
            "D:/x",
            "/foo",
            "test/*",
            ".filelane/config",
            ".folio-meta/manifest.json",
            "a/../../b",
            "trailing./a.txt",
        ] {
            assert!(!safe(bad), "should reject {bad}");
        }
    }

    #[test]
    fn migrates_folio_meta_preserving_thumb_folder_hierarchy() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join(".folio-meta/thumbs/海报/终稿")).unwrap();
        fs::write(
            root.join(".folio-meta/thumbs/海报/终稿/KV.psd__12345678.jpg"),
            b"fakejpg",
        )
        .unwrap();
        fs::write(
            root.join(".folio-meta/manifest.json"),
            serde_json::to_vec(&json!({
                "version": 1,
                "summary": "品牌提案",
                "projectType": "品牌设计",
                "tags": ["主视觉"],
                "coverRelPath": "海报/终稿/KV.psd"
            }))
            .unwrap(),
        )
        .unwrap();

        let res = migrate_folio_meta(root).unwrap();
        assert_eq!(res["thumbsCopied"], 1);
        assert!(
            root.join(".filelane/thumbs/海报/终稿/KV.psd__12345678.jpg")
                .is_file()
        );
        // Original `.folio-meta` is untouched!
        assert!(
            root.join(".folio-meta/thumbs/海报/终稿/KV.psd__12345678.jpg")
                .is_file()
        );
        let cat = read_catalog(root).unwrap();
        assert_eq!(cat["annotations"]["summary"], "品牌提案");
        assert_eq!(cat["folioMigrated"], true);
    }
}
