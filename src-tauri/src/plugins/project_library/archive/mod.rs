//! Project Library Archive module:
//! Explicit workflows, readable folder-structured thumbnails, persistent SHA-256 catalog,
//! per-project concurrency locks, and zero-silent-deletion safety guarantees.

pub mod catalog;
mod conflicts;
#[cfg(test)]
mod conflict_tests;
mod sync_mode;
mod automatic;
pub mod engine;
pub mod lock;
pub(crate) mod lock_paths;
pub mod planner;
pub mod thumbs;
pub mod tx;

use catalog::{
    check_volumes, copy_new, ensure_safe_dir, listed, migrate_folio_meta, now_ms, read_catalog,
    reconcile_from_archive, store_annotations, store_catalog, volumes,
};
use engine::Result;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub use catalog::{catalog, safe};
pub(super) use conflicts::names as conflict_names;
pub use engine::{active_mounts, shutdown_all_mounts as shutdown};
pub use thumbs::{
    legacy_flat_thumb_name as thumb_name, make_live_thumb, make_thumb_for_entry,
    scan_filelane_thumb_index,
};

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Request {
    pub action: String,
    pub path: PathBuf,
    pub rel: String,
    pub destination: PathBuf,
    pub chunk: f64,
    pub method: String,
    pub sequential: bool,
    pub limit: u64,
    pub drive: String,
    pub all_versions: bool,
    pub annotations: Value,
    pub auto_unmount: bool,
    pub auto_lock: bool,
    pub permanent: bool,
    pub confirmed_permanent: bool,
    pub reclaim_after: bool,
    pub unpack_mode: String,
    pub remove_paths: Vec<String>,
    pub plan_action: String,
    pub selection: Vec<conflicts::Selection>,
    pub sync_mode: sync_mode::Mode,
}

pub(super) fn check_thumbnail_write(config: &Path, root: &Path) -> Result<()> {
    let mut req = Request { path: root.into(), action: "thumb".into(), ..Default::default() };
    sync_mode::enforce(config, &mut req)?;
    conflicts::require_clear(root, &lock_paths::catalog_for_lock(root)?)
}

fn preview_path(cache: &Path, target: &Path, rel: &str, entry: &Value) -> Result<PathBuf> {
    if !safe(rel) {
        return Err("文件路径无效".into());
    }
    let key = format!(
        "{:x}",
        Sha256::digest(format!(
            "{}|{}|{}|{}|{}",
            target.display(),
            rel,
            entry["size"],
            entry["mtimeMs"],
            entry["sha256"]
        ))
    );
    let dir = cache.join(&key);
    ensure_safe_dir(&dir)?;
    let out = dir.join(Path::new(rel).file_name().ok_or("无文件名")?);
    if out.is_symlink() {
        return Err("预览缓存路径无效".into());
    }
    Ok(out)
}

fn cached_preview(cache: &Path, target: &Path, rel: &str, entry: &Value) -> Result<PathBuf> {
    let out = preview_path(cache, target, rel, entry)?;
    let dir = out.parent().ok_or("无缓存目录")?;
    if out.is_file() && Some(out.metadata()?.len()) == entry["size"].as_u64() {
        return Ok(out);
    }
    let stage = tempfile::tempdir_in(dir)?;
    let tmp = stage.path().join("item");
    engine::extract_single_file(target, rel, stage.path(), &tmp)?;
    if !tmp.is_file() || tmp.is_symlink() || Some(tmp.metadata()?.len()) != entry["size"].as_u64() {
        return Err("提取文件大小与清单不符".into());
    }
    fs::rename(tmp, &out)?;
    Ok(out)
}

/// Extract an archived file to an isolated temp directory for Eagle thumbnail generation.
/// Returns `(temp_dir_guard, extracted_file_path, size, mtime_ms)`.
pub fn extract_to_temp_for_eagle(
    root: &Path,
    rel: &str,
) -> Result<(tempfile::TempDir, PathBuf, u64, u64)> {
    if !safe(rel) {
        return Err("文件路径无效".into());
    }
    let lock = tx::project_lock(root);
    let _read = lock.read().map_err(|_| "项目锁异常")?;
    let meta = read_catalog(root)?;
    if meta["archive"]["mode"] != "archived" {
        return Err("项目未处于归档状态".into());
    }
    let name = meta["archive"]["archiveFileName"]
        .as_str()
        .ok_or("归档缺少文件名")?;
    let records = listed(&meta);
    let rec = records.get(rel).ok_or("归档清单中没有此文件")?;
    let (target, artifacts) = volumes(root, name)?;
    check_volumes(
        &artifacts,
        meta["archive"]["volumeCount"].as_u64().unwrap_or(1).max(1),
        name,
    )?;

    let temp_dir = tempfile::Builder::new().prefix("fl-eagle-src-").tempdir()?;
    let file_name = Path::new(rel).file_name().ok_or("无文件名")?;
    let extracted = temp_dir.path().join(file_name);
    engine::extract_single_file(&target, rel, temp_dir.path(), &extracted)?;
    let size = rec["size"].as_u64().unwrap_or(0);
    let mtime_ms = planner::entry_mtime_ms(rec);
    Ok((temp_dir, extracted, size, mtime_ms))
}

fn cache_stats(cache: &Path, limit: u64, keep: Option<&Path>) -> Result<Value> {
    let mut entries: Vec<(PathBuf, u64, std::time::SystemTime)> = vec![];
    let mut bytes = 0u64;
    for e in fs::read_dir(cache)? {
        let dir = e?;
        let name = dir.file_name();
        let name = name.to_string_lossy();
        if name.len() != 64
            || !name.bytes().all(|c| c.is_ascii_hexdigit())
            || !dir.file_type()?.is_dir()
        {
            continue;
        }
        ensure_safe_dir(&dir.path())?;
        for item in fs::read_dir(dir.path())? {
            let f = item?;
            if f.file_type()?.is_file() {
                let m = f.metadata()?;
                bytes += m.len();
                entries.push((f.path(), m.len(), m.modified()?));
            }
        }
    }
    let mut count = entries.len();
    let victims = crate::core::disk_cache::select_eviction_victims(&entries, limit);
    let size_by_path: std::collections::HashMap<PathBuf, u64> =
        entries.into_iter().map(|(p, len, _)| (p, len)).collect();
    for path in victims {
        if keep != Some(path.as_path()) && !drag::protected(&path) && fs::remove_file(&path).is_ok() {
            if let Some(len) = size_by_path.get(&path) {
                bytes = bytes.saturating_sub(*len);
            }
            count = count.saturating_sub(1);
        }
    }
    Ok(json!({
        "bytes": bytes,
        "count": count,
        "engine": engine::engine().ok(),
        "cache": cache,
    }))
}

fn copy_metadata(src: &Path, dst: &Path) -> Result<()> {
    if !src.exists() {
        return Ok(());
    }
    let m = src.symlink_metadata()?;
    #[cfg(windows)]
    if std::os::windows::fs::MetadataExt::file_attributes(&m) & 0x400 != 0 {
        return Ok(());
    }
    if m.is_dir() {
        fs::create_dir(dst)?;
        for e in fs::read_dir(src)? {
            let e = e?;
            copy_metadata(&e.path(), &dst.join(e.file_name()))?;
        }
    } else if m.is_file() {
        copy_new(src, dst)?;
    }
    Ok(())
}

fn export_bundle(req: &Request, root: &Path, artifacts: &[PathBuf]) -> Result<Value> {
    if !req.destination.is_absolute() || !req.destination.is_dir() || artifacts.is_empty() {
        return Err("导出目录无效或归档缺失".into());
    }
    ensure_safe_dir(&req.destination)?;
    if req
        .destination
        .canonicalize()?
        .starts_with(root.canonicalize()?)
    {
        return Err("请选择项目外的导出目录".into());
    }
    let prefix = format!(
        "{}-",
        root.file_name().ok_or("无项目名称")?.to_string_lossy()
    );
    let bundle = tempfile::Builder::new()
        .prefix(&prefix)
        .tempdir_in(&req.destination)?;
    let out = bundle.path();
    copy_metadata(&root.join(".folio-meta"), &out.join(".folio-meta"))?;
    let local = out.join(".filelane");
    fs::create_dir(&local)?;
    if root.join(".filelane").exists() {
        ensure_safe_dir(&root.join(".filelane"))?;
        for name in ["archive.json", "meta.json", "project.json", "thumbs"] {
            copy_metadata(&root.join(".filelane").join(name), &local.join(name))?;
        }
    }
    if req.annotations.is_object() {
        let target_notes = local.join("meta.json");
        if target_notes.exists() {
            let _ = fs::remove_file(&target_notes);
        }
        serde_json::to_writer_pretty(fs::File::create_new(&target_notes)?, &req.annotations)?;
    }
    for file in artifacts {
        copy_new(file, &out.join(file.file_name().unwrap()))?;
    }
    let path = bundle.keep();
    Ok(json!({
        "message": format!("已导出 {} 个归档文件和项目元数据 · {}", artifacts.len(), path.display()),
        "path": path,
    }))
}

fn execute(mut req: Request, cache: &Path, config: &Path) -> Result<Value> {
    fs::create_dir_all(cache)?;
    ensure_safe_dir(cache)?;

    // A scoped status query reads only this library's device-local policy.
    if (req.action == "status" && !req.path.as_os_str().is_empty()) || req.action == "setSyncMode" {
        return sync_mode::settings(config, &req.path, &req);
    }
    if req.action == "status" || req.action == "clear" {
        let mut stats = cache_stats(
            cache,
            if req.action == "clear" { 0 } else { u64::MAX },
            None,
        )?;
        stats["version"] = json!(engine::version());
        stats["mounts"] = json!(engine::active_mounts());
        stats["mountInfos"] = json!(engine::active_mount_infos());
        stats["winfsp"] = super::tools::detect_winfsp_status();
        return Ok(stats);
    }

    let root = &req.path;
    if !root.is_absolute() || !root.is_dir() {
        return Err("请选择有效的项目目录".into());
    }
    #[cfg(windows)]
    if matches!(
        req.action.as_str(),
        "lock" | "unlock" | "lockLibrary" | "unlockLibrary" | "lockStatus"
            | "scanConflicts" | "compareConflicts" | "isolateConflicts"
            | "preview" | "verify" | "mount" | "unmount" | "save" | "export"
            | "autoEdit" | "autoPreview" | "autoTick" | "autoReview" | "autoAdopt"
    ) {
        lock_paths::check_root(root)?;
    } else {
        ensure_safe_dir(root)?;
    }
    #[cfg(not(windows))]
    ensure_safe_dir(root)?;

    if matches!(req.action.as_str(), "scanConflicts" | "compareConflicts") {
        return conflicts::scan(root, req.action == "compareConflicts");
    }
    let policy = sync_mode::guard(config, &req)?;
    let _settings = policy.try_read().map_err(|_| "正在切换同步盘设置，请重试")?;
    if req.action == "isolateConflicts" {
        if matches!(sync_mode::read(config, root)?, sync_mode::Mode::Replica | sync_mode::Mode::Auto) {
            return Err("请在同步主机上隔离副本".into());
        }
        return conflicts::isolate(root, &req.destination, &req.selection);
    }
    let mode = sync_mode::enforce(config, &mut req)?;
    let root = &req.path;
    if mode == sync_mode::Mode::Auto && matches!(req.action.as_str(), "autoTick" | "autoAdopt" | "autoReview" | "autoEdit" | "autoPreview") {
        let library=if req.action=="autoTick" {root.as_path()} else {root.parent().ok_or("缺少项目库目录")?};
        let _process = automatic::process_lease(config, library)?;
        if sync_mode::read(config,library)? != sync_mode::Mode::Auto {return Err("归档自动更新模式已变更".into());}
        match req.action.as_str() {
            "autoTick" => return automatic::tick(config, root),
            "autoReview" => return automatic::review(config,root),
            "autoAdopt" => return automatic::adopt(config,root,&req.rel,&req.annotations),
            "autoEdit" | "autoPreview" => return automatic::edit(config, root, &req.rel, req.action == "autoPreview"),
            _ => {}
        }
    }

    let is_write_action = matches!(
        req.action.as_str(),
        "pack"
            | "append"
            | "reclaim"
            | "dispose"
            | "cleanup"
            | "extract"
            | "extractFolder"
            | "restore"
            | "recover"
            | "discardLocal"
            | "unpack"
            | "leftover"
            | "reconcile"
            | "migrateFolio"
            | "thumb"
            | "saveAnnotations"
            | "pruneOrphanThumbs"
            | "lock"
            | "unlock"
            | "lockLibrary"
            | "unlockLibrary"
    );

    let lock = tx::project_lock(root);
    let _write_guard;
    let _read_guard;
    if is_write_action {
        _write_guard = lock
            .try_write()
            .map_err(|_| "该项目正在执行其他归档或文件操作，请等待当前步骤完成")?;
    } else {
        _read_guard = lock
            .try_read()
            .map_err(|_| "该项目正在写入归档，请稍后再试")?;
    }

    if is_write_action && !matches!(req.action.as_str(), "unlock" | "unlockLibrary" | "lockLibrary") {
        conflicts::require_clear(root, &lock_paths::catalog_for_lock(root)?)?;
    }



    if req.action == "snippet" {
        use std::io::Read;
        let path = root.join(&req.rel);
        if !safe(&req.rel)
            || !path.is_file()
            || !path.canonicalize()?.starts_with(root.canonicalize()?)
        {
            return Err("路径无效".into());
        }
        let mut data = vec![];
        fs::File::open(path)?.take(8192).read_to_end(&mut data)?;
        return Ok(json!(if data.contains(&0) {
            String::new()
        } else {
            String::from_utf8_lossy(&data).into_owned()
        }));
    }

    if req.action == "inspectThumbs" {
        return Ok(json!({ "paths": thumbs::collect_all_thumb_paths(root)? }));
    }

    if req.action == "inspectOrphanThumbs" {
        return tx::execute_orphan_thumbs(root, false);
    }

    if req.action == "pruneOrphanThumbs" {
        return tx::execute_orphan_thumbs(root, true);
    }

    if req.action == "saveAnnotations" {
        store_annotations(root, &req.annotations)?;
        return Ok(json!({ "message": "已保存项目标注到 .filelane/meta.json" }));
    }

    if req.action == "migrateFolio" {
        return migrate_folio_meta(root);
    }

    if req.action == "lock" {
        return lock::execute_project_lock(root, true, true);
    }

    if req.action == "unlock" {
        return lock::execute_project_lock(root, false, mode == sync_mode::Mode::Local
            && conflicts::names(root, &lock_paths::catalog_for_lock(root)?)?.is_empty());
    }

    if req.action == "lockLibrary" {
        return lock::execute_library_batch_lock(root, true, true);
    }

    if req.action == "unlockLibrary" {
        return lock::execute_library_batch_lock(root, false, mode == sync_mode::Mode::Local);
    }

    if req.action == "exportUnlockScript" {
        return lock::export_unlock_script(root, &req.destination);
    }

    if req.action == "lockStatus" {
        let meta = lock_paths::catalog_for_lock(root)?;
        let default_name = format!(
            "{}.zpaq",
            root.file_name().ok_or("项目没有名称")?.to_string_lossy()
        );
        let name = meta["archive"]["archiveFileName"]
            .as_str()
            .or_else(|| meta["restoredArchive"]["archiveFileName"].as_str())
            .unwrap_or(&default_name);
        let (_, artifacts) = volumes(root, name)?;
        let status = lock::inspect_project_lock(root, &artifacts);
        return Ok(json!({ "lockStatus": status }));
    }

    if req.action == "unmount" {
        let removed = engine::unmount_archive(root);
        return Ok(json!({
            "message": if removed { "已优雅卸载只读虚拟盘" } else { "当前未挂载虚拟盘" },
            "unmounted": removed,
        }));
    }

    if req.action == "thumb" && safe(&req.rel) {
        let source = root.join(&req.rel);
        if source.is_file() && source.canonicalize()?.starts_with(root.canonicalize()?) {
            return make_live_thumb(root, &req.rel, &source);
        }
    }

    let meta = read_catalog(root)?;

    if req.action == "plan" {
        let target_action = if req.plan_action.is_empty() {
            "append"
        } else {
            req.plan_action.as_str()
        };
        return planner::build_plan(root, target_action, &meta);
    }

    let default_name = format!(
        "{}.zpaq",
        root.file_name().ok_or("项目没有名称")?.to_string_lossy()
    );
    let name = meta["archive"]["archiveFileName"]
        .as_str()
        .or_else(|| meta["restoredArchive"]["archiveFileName"].as_str())
        .unwrap_or(&default_name)
        .to_owned();

    if req.action == "reconcile" {
        return reconcile_from_archive(root, &name, &meta);
    }

    if req.action == "pack" {
        return tx::execute_pack_or_append(
            root,
            &name,
            tx::PackOptions {
                append: false,
                sync_primary: mode == sync_mode::Mode::Primary,
                chunk: req.chunk,
                method: &req.method,
                auto_unmount: req.auto_unmount,
                auto_lock: req.auto_lock,
                remove_paths: &[],
                reclaim_after: req.reclaim_after,
                permanent: req.permanent,
                confirmed_permanent: req.confirmed_permanent,
            },
        );
    }

    if req.action == "append" {
        return tx::execute_pack_or_append(
            root,
            &name,
            tx::PackOptions {
                append: true,
                sync_primary: mode == sync_mode::Mode::Primary,
                chunk: req.chunk,
                method: &req.method,
                auto_unmount: req.auto_unmount,
                auto_lock: req.auto_lock,
                remove_paths: &req.remove_paths,
                reclaim_after: req.reclaim_after,
                permanent: req.permanent,
                confirmed_permanent: req.confirmed_permanent,
            },
        );
    }

    if matches!(req.action.as_str(), "reclaim" | "dispose" | "cleanup") {
        return tx::execute_reclaim(
            root,
            &name,
            req.permanent,
            req.confirmed_permanent,
            req.auto_unmount,
        );
    }

    if matches!(
        req.action.as_str(),
        "extract" | "extractFolder" | "restore" | "recover"
    ) {
        return tx::execute_checkout(root, &name, &req.action, &req.rel, req.sequential);
    }

    if req.action == "discardLocal" {
        return tx::execute_discard_local(root, &name, &req.rel);
    }

    if req.action == "unpack" {
        let mode = if req.unpack_mode.is_empty() {
            if req.permanent { "permanent" } else { "recycle" }
        } else {
            req.unpack_mode.as_str()
        };
        return tx::execute_unpack(
            root,
            &name,
            mode,
            &req.destination,
            req.sequential,
            req.auto_unmount,
            req.confirmed_permanent,
        );
    }

    if req.action == "leftover" {
        return tx::execute_leftover(
            root,
            req.permanent,
            req.confirmed_permanent,
            req.auto_unmount,
        );
    }

    // Remaining read-only actions on archived projects: mount, verify, export, preview, save, thumb
    if meta["archive"]["mode"] != "archived" {
        return Err("未找到有效的归档清单".into());
    }
    let (target, artifacts) = volumes(root, &name)?;
    if !matches!(req.action.as_str(), "preview" | "save" | "thumb") {
        check_volumes(
            &artifacts,
            meta["archive"]["volumeCount"].as_u64().unwrap_or(1).max(1),
            &name,
        )?;
    }

    match req.action.as_str() {
        "mount" => {
            let info = engine::mount_archive(root, &target, &req.drive, req.all_versions)?;
            Ok(json!({
                "message": format!(
                    "已启动只读挂载{}（只读浏览与复制，不会修改或删除原文件）",
                    info.drive
                        .as_deref()
                        .map(|d| format!(" · {d}"))
                        .unwrap_or_default()
                ),
                "mountInfo": info,
            }))
        }
        "verify" => {
            let project_name = root
                .file_name()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default();
            super::progress::begin_workflow(
                "verify",
                "校验归档完整性",
                &project_name,
                &root.to_string_lossy(),
                &[
                    ("volumes", "检查分卷数量与连续性"),
                    ("verify", "运行 zpaqfranz t 逐块完整性校验"),
                ],
            );
            super::progress::activate_step(1, "正在执行逐块校验…");
            match engine::verify(root, &target) {
                Ok(()) => {
                    let ts = now_ms();
                    let snap = super::progress::finish_workflow(
                        "succeeded",
                        "归档完整性校验 100% 通过",
                        None,
                    );
                    Ok(json!({
                        "message": "归档完整性校验通过",
                        "verifiedAt": ts,
                        "snapshot": snap,
                    }))
                }
                Err(e) => {
                    super::progress::finish_workflow("failed", e.to_string(), None);
                    Err(e)
                }
            }
        }
        "export" => {
            engine::verify(root, &target)?;
            export_bundle(&req, root, &artifacts)
        }
        "preview" | "save" | "thumb" => {
            let mut records = listed(&meta);
            let f = records.get_mut(&req.rel).ok_or("清单中没有此文件")?;
            let src = cached_preview(cache, &target, &req.rel, f)?;
            cache_stats(cache, req.limit.clamp(64, 16384) * 1024 * 1024, Some(&src))?;
            if req.action == "preview" {
                return Ok(json!({ "path": src }));
            }
            if req.action == "save" {
                if !req.destination.is_absolute() || !req.destination.is_dir() {
                    return Err("提取目录无效".into());
                }
                copy_new(&src, &req.destination.join(src.file_name().unwrap()))?;
                return Ok(json!({ "message": "已提取到指定目录" }));
            }
            // action == "thumb"
            thumbs::generate_readable_thumb(root, &src, f)?;
            let mut data = json!({
                "archive": meta["archive"].clone(),
                "groups": [{ "files": records.into_values().collect::<Vec<_>>() }],
            });
            let removed = catalog::removed_path_set(&meta);
            if !removed.is_empty() {
                data["removedPaths"] = json!(removed.into_iter().collect::<Vec<_>>());
            }
            store_catalog(root, &data)?;
            Ok(json!({ "message": "已按原始目录结构补齐缩略图" }))
        }
        _ => Err(format!("未知归档操作：{}", req.action).into()),
    }
}

pub async fn handle_archive(
    cache_dir: PathBuf,
    config_dir: PathBuf,
    request: Request,
) -> std::result::Result<Value, String> {
    let cache = cache_dir.join("library-extract");
    tokio::task::spawn_blocking(move || execute(request, &cache, &config_dir).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}

pub(super) mod drag;

#[cfg(test)]
mod tests {
    use super::*;
    use catalog::check_volumes;
    use engine::supports_chunks;

    #[test]
    fn missing_volume_blocks_writes() {
        let first = PathBuf::from("A_00000001.zpaq");
        let last = PathBuf::from("A_00000003.zpaq");
        assert!(check_volumes(&[last.clone()], 3, "A.zpaq").is_err());
        assert!(check_volumes(&[first, last], 2, "A.zpaq").is_err());
        assert!(check_volumes(&[PathBuf::from("A_2023.zpaq")], 1, "A_2023.zpaq").is_ok());
    }

    #[test]
    fn checks_engine_versions() {
        assert!(!supports_chunks("65.10"));
        assert!(supports_chunks("65.11a"));
        assert!(supports_chunks("66"));
    }

    #[test]
    fn permanent_delete_requires_explicit_confirmation() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("important.txt");
        fs::write(&file, b"keep me").unwrap();
        assert!(tx::delete_paths_safely(&[file.clone()], true, false).is_err());
        assert!(file.is_file());
    }

    #[test]
    #[ignore = "requires installed zpaqfranz"]
    fn archive_roundtrip() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let cache = dir.path().join("cache");
        let root = dir.path().join("测试项目");
        fs::create_dir_all(root.join("海报/定稿"))?;
        fs::create_dir_all(root.join("-素材"))?;
        fs::write(root.join("海报/定稿/样本.txt"), "abc")?;
        fs::write(root.join("-素材/说明.txt"), "dash-folder")?;
        image::RgbImage::new(16, 16).save(root.join("海报/定稿/封面.png"))?;
        fs::create_dir(root.join(".folio-meta"))?;
        fs::write(root.join(".folio-meta/canvas.json"), "{}")?;

        let run_req = |req: Request| execute(req, &cache, &dir.path().join("config"));

        // 1. Pack with auto_lock enabled (keeps originals by default, builds readable folder thumbs + sha256 + NTFS lock)
        run_req(Request {
            action: "pack".into(),
            path: root.clone(),
            chunk: 0.25,
            sequential: true,
            auto_lock: true,
            ..Default::default()
        })?;
        let cat = read_catalog(&root)?;
        assert_eq!(cat["archive"]["versions"], 1);
        assert!(cat["archive"]["volumesDigest"].is_string());
        if lock::is_ntfs_lock_supported(&root).0 {
            assert_eq!(cat["archive"]["protectedLock"], true);
            let (_, arts) = volumes(&root, "测试项目.zpaq")?;
            // Locked archive volumes CANNOT be externally deleted, while zpaqfranz verify STILL works!
            for art in &arts {
                assert!(fs::remove_file(art).is_err());
            }
            run_req(Request {
                action: "verify".into(),
                path: root.clone(),
                ..Default::default()
            })?;
        }
        // Readable folder-structured thumbnail exists under `.filelane/thumbs/海报/定稿/封面.png__*.jpg`
        let thumbs = run_req(Request {
            action: "inspectThumbs".into(),
            path: root.clone(),
            ..Default::default()
        })?;
        let thumb_paths = thumbs["paths"].as_array().unwrap();
        assert!(thumb_paths
            .iter()
            .any(|p| p.as_str().unwrap().starts_with(".filelane/thumbs/海报/定稿/封面.png__")));

        // 2. Reclaim (permanent with confirmation in tempdir) -> removes synced copies & empty dirs!
        let rec = run_req(Request {
            action: "reclaim".into(),
            path: root.clone(),
            permanent: true,
            confirmed_permanent: true,
            ..Default::default()
        })?;
        assert_eq!(rec["reclaimedCount"], 3);
        assert!(!root.join("海报/定稿/样本.txt").exists());
        assert!(!root.join("海报").exists()); // empty parent dir pruned!

        // 3. Checkout two files: modify one, leave the other untouched -> append!
        run_req(Request {
            action: "extract".into(),
            path: root.clone(),
            rel: "海报/定稿/样本.txt".into(),
            ..Default::default()
        })?;
        run_req(Request {
            action: "extract".into(),
            path: root.clone(),
            rel: "-素材/说明.txt".into(),
            ..Default::default()
        })?;
        // Modify 样本.txt, leave -素材/说明.txt untouched (even touch its mtime!)
        fs::write(root.join("海报/定稿/样本.txt"), "updated v2 content")?;
        fs::write(root.join("海报/定稿/新增.txt"), "brand new")?;

        let plan = run_req(Request {
            action: "plan".into(),
            plan_action: "append".into(),
            path: root.clone(),
            ..Default::default()
        })?;
        assert_eq!(plan["added"].as_array().unwrap().len(), 1);
        assert_eq!(plan["modified"].as_array().unwrap().len(), 1);
        assert_eq!(plan["synced"].as_array().unwrap().len(), 1);

        // Append (keeping local copies) -> untouched -素材/说明.txt MUST STAY synced!
        run_req(Request {
            action: "append".into(),
            path: root.clone(),
            chunk: 0.25,
            ..Default::default()
        })?;
        let plan_after = run_req(Request {
            action: "plan".into(),
            plan_action: "reclaim".into(),
            path: root.clone(),
            ..Default::default()
        })?;
        assert!(plan_after["added"].as_array().unwrap().is_empty());
        assert!(plan_after["modified"].as_array().unwrap().is_empty());
        assert_eq!(plan_after["synced"].as_array().unwrap().len(), 3);

        // 4. Modify 样本.txt again -> full restore MUST refuse with ZERO files overwritten!
        fs::write(root.join("海报/定稿/样本.txt"), "local unsaved edit")?;
        let conflict_res = run_req(Request {
            action: "restore".into(),
            path: root.clone(),
            sequential: true,
            ..Default::default()
        });
        assert!(conflict_res.is_err());
        assert_eq!(
            fs::read_to_string(root.join("海报/定稿/样本.txt"))?,
            "local unsaved edit"
        );
        // Zero pollution: 封面.png was NOT written because preflight caught the conflict first!
        assert!(!root.join("海报/定稿/封面.png").exists());

        // Reclaim MUST protect the modified file while releasing the 2 untouched synced files!
        let rec2 = run_req(Request {
            action: "reclaim".into(),
            path: root.clone(),
            permanent: true,
            confirmed_permanent: true,
            ..Default::default()
        })?;
        assert_eq!(rec2["reclaimedCount"], 2);
        assert_eq!(rec2["protectedCount"], 1);
        assert_eq!(
            fs::read_to_string(root.join("海报/定稿/样本.txt"))?,
            "local unsaved edit"
        );

        // 5. Append v3 with logical removal of -素材/说明.txt, then unpack with external backup dir!
        run_req(Request {
            action: "append".into(),
            path: root.clone(),
            remove_paths: vec!["-素材/说明.txt".into()],
            ..Default::default()
        })?;
        let backup_dir = dir.path().join("archive-backups");
        fs::create_dir(&backup_dir)?;
        let unpacked = run_req(Request {
            action: "unpack".into(),
            path: root.clone(),
            unpack_mode: "backup".into(),
            destination: backup_dir.clone(),
            sequential: true,
            ..Default::default()
        })?;
        assert_eq!(unpacked["count"], 3);
        assert!(root.join("海报/定稿/封面.png").is_file());
        assert!(!root.join("-素材/说明.txt").exists()); // logically removed!
        assert!(read_catalog(&root)?["archive"].is_null());
        assert!(Path::new(unpacked["backupPath"].as_str().unwrap()).is_dir());

        Ok(())
    }
}
