//! Atomic project-library transactions:
//! - Per-project RwLock concurrency (reads run concurrently, writes isolate per project)
//! - Same-drive `.filelane/.staging-*` temporary directories (no C: bloat, atomic moves)
//! - Full preflight conflict checking (zero files written on any conflict)
//! - In-Rust atomic space reclamation (SHA-256 verified + pre-delete mtime/size re-check
//!   + strict Recycle Bin default + explicitly confirmed permanent delete + empty dir pruning)

use super::catalog::{
    check_volumes, compute_volumes_digest, copy_new, copy_new_with_mtime, ensure_safe_dir, listed,
    now_ms, read_catalog, removed_path_set, safe, sha256_file_bytes, sha256_file_hex,
    store_catalog, volumes,
};
use super::engine::{self, Result};
use super::planner::{classify_worktree, entry_mtime_ms};
use super::thumbs::{
    build_readable_thumb_rel_path, compute_thumb_key, find_orphan_thumbs, generate_readable_thumb,
    is_thumb_candidate_ext, prune_empty_subdirs,
};
use super::super::progress::{
    NextActionHint, WorkflowCounts, activate_step, begin_workflow, finish_workflow,
    mark_step_status, push_issue, set_counts, update_step_progress,
};
use super::super::scan::scan;
use crate::core::transfer;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    io,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex, RwLock},
    time::UNIX_EPOCH,
};

static PROJECT_LOCKS: LazyLock<Mutex<HashMap<String, Arc<RwLock<()>>>>> =
    LazyLock::new(Default::default);

pub fn project_lock(root: &Path) -> Arc<RwLock<()>> {
    let key = engine::normalize_path_key(root);
    let mut map = PROJECT_LOCKS.lock().unwrap();
    Arc::clone(map.entry(key).or_insert_with(|| Arc::new(RwLock::new(()))))
}

/// Remove any leftover `.filelane/.staging-*` directories from interrupted runs.
pub fn cleanup_stale_staging(root: &Path) {
    let fl = root.join(".filelane");
    let Ok(rd) = fs::read_dir(&fl) else {
        return;
    };
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with(".staging-") && entry.file_type().is_ok_and(|ft| ft.is_dir()) {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

/// Create a staging tempdir on the SAME drive/filesystem as `root` (`.filelane/.staging-<rand>`).
pub fn create_same_drive_staging(root: &Path) -> Result<tempfile::TempDir> {
    let fl = root.join(".filelane");
    ensure_safe_dir(&fl)?;
    cleanup_stale_staging(root);
    Ok(tempfile::Builder::new()
        .prefix(".staging-")
        .tempdir_in(&fl)?)
}

fn file_stat_sig(path: &Path) -> Result<(u64, u64)> {
    let m = path.symlink_metadata()?;
    if !m.is_file() || m.file_type().is_symlink() {
        return Err("不是普通文件".into());
    }
    let mtime_ms = m
        .modified()?
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    Ok((m.len(), mtime_ms))
}

fn track_entry(root: &Path, rel: &str) -> Result<Value> {
    let (len, mtime_ms) = file_stat_sig(&root.join(rel))?;
    Ok(json!({
        "relPath": rel,
        "fingerprint": format!("{len}:{mtime_ms}"),
        "extractedAt": now_ms(),
    }))
}

/// Safely delete paths via `core::transfer::delete_paths_safe` and notify `IndexUpdateService`.
pub fn delete_paths_safely(
    paths: &[PathBuf],
    permanent: bool,
    confirmed_permanent: bool,
) -> Result<(Vec<PathBuf>, Vec<(PathBuf, String)>)> {
    let (deleted, failed) =
        transfer::delete_paths_safe(paths, permanent, confirmed_permanent).map_err(io::Error::other)?;
    if !deleted.is_empty()
        && let Some(ctx) = super::super::active_context()
    {
        transfer::notify_index_removed(&ctx, &deleted);
    }
    Ok((deleted, failed))
}

/// Prune empty parent directories inside `root` for a list of deleted relative file paths.
/// Never removes `root`, `.filelane`, or `.folio-meta`.
pub fn prune_empty_parents(root: &Path, deleted_rels: &[String]) -> usize {
    let canon_root = match root.canonicalize() {
        Ok(c) => c,
        Err(_) => return 0,
    };
    let mut dirs = HashSet::new();
    for rel in deleted_rels {
        let mut cur = PathBuf::from(rel);
        while cur.pop() {
            if cur.as_os_str().is_empty() {
                break;
            }
            if let Some(first) = cur.components().next() {
                let s = first.as_os_str().to_string_lossy().to_ascii_lowercase();
                if s == ".filelane" || s == ".folio-meta" {
                    break;
                }
            }
            dirs.insert(root.join(&cur));
        }
    }
    let mut ordered: Vec<PathBuf> = dirs.into_iter().collect();
    ordered.sort_by_key(|p| std::cmp::Reverse(p.components().count()));
    let mut removed = 0;
    for d in ordered {
        let Ok(canon) = d.canonicalize() else {
            continue;
        };
        if canon == canon_root || !canon.starts_with(&canon_root) {
            continue;
        }
        if fs::read_dir(&d)
            .ok()
            .is_some_and(|mut it| it.next().is_none())
            && fs::remove_dir(&d).is_ok()
        {
            removed += 1;
        }
    }
    removed
}

fn ensure_not_mounted(root: &Path, auto_unmount: bool) -> Result<()> {
    if !engine::is_mounted(root) {
        return Ok(());
    }
    if auto_unmount {
        engine::unmount_archive(root);
        std::thread::sleep(std::time::Duration::from_millis(300));
        if engine::is_mounted(root) {
            return Err("自动卸载虚拟盘超时，请关闭正在访问虚拟盘的程序后手动卸载".into());
        }
        return Ok(());
    }
    Err("该项目当前处于只读挂载状态，请先卸载虚拟盘（或在确认弹窗中勾选自动卸载）再执行写操作".into())
}

fn ensure_not_drifted(meta: &Value) -> Result<()> {
    if meta["catalogOutOfSync"].as_bool().unwrap_or(false) {
        let reason = meta["driftReason"]
            .as_str()
            .unwrap_or("检测到外部修改了归档分卷，清单已过期");
        return Err(format!("{reason}（请先在维护区点击「从归档重建清单」）").into());
    }
    Ok(())
}

fn copy_into_preserving_mtime(root: &Path, rel: &str, src: &Path, mtime_ms: Option<u64>) -> Result<()> {
    if !safe(rel) {
        return Err(format!("路径无效：{rel}").into());
    }
    let mut parent = root.to_owned();
    let parts: Vec<&str> = rel.split('/').collect();
    for part in &parts[..parts.len() - 1] {
        parent.push(part);
        ensure_safe_dir(&parent)?;
    }
    let dest = root.join(rel);
    if dest.exists() {
        if !dest.is_symlink() && sha256_file_bytes(src)? == sha256_file_bytes(&dest)? {
            return Ok(());
        }
        return Err(format!("目标已存在不同内容，未覆盖：{rel}").into());
    }
    copy_new_with_mtime(src, &dest, mtime_ms)
}

/// Preflight conflict check before writing ANY file from `stage` into `root`.
/// Returns a list of conflicting relative paths (same path with different SHA-256, or Windows case collision).
fn preflight_checkout_conflicts(root: &Path, stage: &Path, rels: &[String]) -> Result<Vec<(String, String)>> {
    let mut conflicts = Vec::new();
    // Build case-insensitive index of existing files in root for Windows collision checks.
    let scanned = scan(root, false)?;
    let mut existing_lower: HashMap<String, String> = HashMap::new();
    if let Some(arr) = scanned["files"].as_array() {
        for f in arr {
            if let Some(r) = f["relPath"].as_str() {
                existing_lower.insert(r.to_ascii_lowercase(), r.to_owned());
            }
        }
    }

    for rel in rels {
        let src = stage.join(rel);
        if !src.is_file() || src.is_symlink() {
            conflicts.push((rel.clone(), "归档提取结果中缺少此文件".to_owned()));
            continue;
        }
        let dest = root.join(rel);
        if dest.exists() {
            if dest.is_symlink() || !dest.is_file() {
                conflicts.push((rel.clone(), "目标路径已存在目录或符号链接".to_owned()));
            } else if sha256_file_bytes(&src)? != sha256_file_bytes(&dest)? {
                conflicts.push((rel.clone(), "本地已存在同名且内容不同的文件（可能已修改）".to_owned()));
            }
        } else if let Some(other) = existing_lower.get(&rel.to_ascii_lowercase())
            && other != rel
        {
            conflicts.push((
                rel.clone(),
                format!("本地存在大小写冲突文件：{other}"),
            ));
        }
    }
    Ok(conflicts)
}

pub struct PackOptions<'a> {
    pub append: bool,
    pub sync_primary: bool,
    pub chunk: f64,
    pub method: &'a str,
    pub auto_unmount: bool,
    pub auto_lock: bool,
    pub remove_paths: &'a [String],
    pub reclaim_after: bool,
    pub permanent: bool,
    pub confirmed_permanent: bool,
}

// Other processes can sync a newer catalog while hashing large working files.
pub(super) fn catalog_revision(root: &Path) -> Result<Option<String>> {
    let path = root.join(".filelane/archive.json");
    if !crate::core::fs_walk::existing_library_path(&path)? {
        return Ok(None);
    }
    super::conflicts::local_file(&path)?;
    Ok(Some(sha256_file_hex(&path)?))
}

pub fn execute_pack_or_append(root: &Path, name: &str, opts: PackOptions<'_>) -> Result<Value> {
    let project_name = root
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let wf_id = if opts.append { "append" } else { "pack" };
    let wf_title = if opts.append {
        "增量提交新版本"
    } else {
        "首次分卷归档"
    };
    begin_workflow(
        wf_id,
        wf_title,
        &project_name,
        &root.to_string_lossy(),
        &[
            ("preflight", "预检目录、分卷与挂载状态"),
            ("hash_thumbs", "计算校验哈希与生成可读缩略图"),
            ("pack", "写入 ZPAQ 归档分卷"),
            ("verify", "校验归档完整性与核对真实清单"),
            ("finalize", if opts.reclaim_after { "保存清单并释放已同步副本" } else { "保存归档清单与刷新索引" }),
        ],
    );

    let run_result = (|| -> Result<Value> {
        activate_step(0, "正在检查挂载状态、分卷与文件变更…");
        ensure_not_mounted(root, opts.auto_unmount)?;

        let revision = opts.sync_primary.then(|| catalog_revision(root)).transpose()?;
        let meta = read_catalog(root)?;
        let (target, existing) = volumes(root, name)?;
        let before = opts.sync_primary.then(|| compute_volumes_digest(&existing));
        if opts.append {
            ensure_not_drifted(&meta)?;
            check_volumes(
                &existing,
                meta["archive"]["volumeCount"].as_u64().unwrap_or(1).max(1),
                name,
            )?;
            engine::verify(root, &target)?;
        } else if !existing.is_empty() {
            return Err("检测到同名归档分卷已存在，已停止以避免覆盖".into());
        }

        let cls = classify_worktree(root, &meta, true)?;
        if !cls.case_collisions.is_empty() {
            for c in &cls.case_collisions {
                push_issue("conflict", c.clone(), "大小写冲突");
            }
            return Err(format!(
                "检测到 Windows 大小写文件名冲突，请先统一命名后再归档：{}",
                cls.case_collisions.join("、")
            )
            .into());
        }

        let mut records = if opts.append {
            listed(&meta)
        } else {
            BTreeMap::new()
        };
        let mut removed_set = if opts.append {
            removed_path_set(&meta)
        } else {
            HashSet::new()
        };

        // Files to actually pack into ZPAQ
        let to_pack: Vec<String> = if opts.append {
            cls.added
                .iter()
                .chain(cls.modified.iter())
                .map(|i| i.rel_path.clone())
                .collect()
        } else {
            cls.added.iter().map(|i| i.rel_path.clone()).collect()
        };

        // Explicit logical removals requested by user during append
        let explicit_removals: Vec<String> = if opts.append {
            opts.remove_paths
                .iter()
                .filter(|p| records.contains_key(*p) && !root.join(p).is_file())
                .cloned()
                .collect()
        } else {
            Vec::new()
        };

        if to_pack.is_empty() && explicit_removals.is_empty() {
            if !cls.synced.is_empty() {
                return Err(format!(
                    "当前没有新增或修改的文件（检测到 {} 个未修改的本地副本，无需生成新版本；如需腾出空间请直接点击「释放本地空间」）",
                    cls.synced.len()
                )
                .into());
            }
            return Err("没有可归档的新增或修改文件".into());
        }

        // Step 2: Hash every file to pack + record pre-pack (size, mtime) + generate readable thumbnails.
        activate_step(
            1,
            format!("正在计算 {} 个文件的 SHA-256 哈希并生成缩略图…", to_pack.len()),
        );
        let mut pre_pack_sigs: HashMap<String, (u64, u64)> = HashMap::new();
        let mut packed_records: HashMap<String, Value> = HashMap::new();
        let total = to_pack.len().max(1);

        for (i, rel) in to_pack.iter().enumerate() {
            let pct = (((i + 1) as f64 / total as f64) * 100.0).round() as u8;
            update_step_progress(
                Some(pct),
                format!("哈希与缩略图 ({}/{})：{}", i + 1, to_pack.len(), rel),
            );
            let src = root.join(rel);
            let (size, mtime_ms) = file_stat_sig(&src)
                .map_err(|e| format!("无法读取待归档文件 {rel}：{e}"))?;
            let sha = sha256_file_hex(&src)
                .map_err(|e| format!("计算哈希失败 {rel}：{e}"))?;
            pre_pack_sigs.insert(rel.clone(), (size, mtime_ms));

            let key = compute_thumb_key(rel, size, mtime_ms);
            let mut rec = json!({
                "relPath": rel,
                "size": size,
                "mtimeMs": mtime_ms,
                "sha256": sha,
                "thumbKey": key,
            });
            if is_thumb_candidate_ext(&src) {
                let _ = generate_readable_thumb(root, &src, &mut rec);
            }
            packed_records.insert(rel.clone(), rec);
        }

        // Step 3: Run ZPAQ pack/append (if any files to pack).
        let single = opts.append && target == root.join(name);
        let chunk = if let Some(size) = meta["archive"]["chunkSizeGb"].as_f64() {
            size.clamp(0.25, 1024.)
        } else if opts.chunk.is_finite() && opts.chunk > 0.0 {
            opts.chunk.clamp(0.25, 1024.)
        } else {
            8.
        };
        if !single && engine::version().is_some_and(|v| !engine::supports_chunks(&v)) {
            return Err("分卷备份需要 zpaqfranz 65.11 或更高版本".into());
        }

        super::conflicts::require_clear(root, &meta)?;
        if let (Some(expected), Some(before)) = (&revision, before) {
            let (_, current) = volumes(root, name)?;
            if &catalog_revision(root)? != expected || compute_volumes_digest(&current) != before {
                return Err("准备归档期间同步清单或分卷发生变化，已停止提交，请等待同步完成后重新扫描".into());
            }
        }
        // If appending to a locked archive, automatically unlock for this write transaction
        // and guarantee re-lock via RAII guard even if any step fails.
        let mut unlock_guard = if opts.append && !opts.sync_primary {
            Some(super::lock::TempUnlockGuard::acquire(root, name, false)?)
        } else {
            None
        };

        if !to_pack.is_empty() {
            activate_step(2, format!("正在将 {} 个文件写入 ZPAQ 分卷…", to_pack.len()));
            engine::run_pack_batches(root, name, single, opts.append, chunk, opts.method, &to_pack)?;

            // Detect mid-pack edits!
            let mut changed_during_pack = Vec::new();
            for (rel, expected_sig) in &pre_pack_sigs {
                match file_stat_sig(&root.join(rel)) {
                    Ok(after) if after == *expected_sig => {}
                    _ => {
                        push_issue(
                            "warning",
                            rel.clone(),
                            "归档写入期间文件发生变动，未能确认一致性",
                        );
                        changed_during_pack.push(rel.clone());
                    }
                }
            }
            if !changed_during_pack.is_empty() {
                return Err(format!(
                    "以下 {} 个文件在归档写入期间被修改，已中止保存清单（请保存稳定后重试）：{}",
                    changed_during_pack.len(),
                    changed_during_pack
                        .iter()
                        .take(8)
                        .cloned()
                        .collect::<Vec<_>>()
                        .join("、")
                )
                .into());
            }
        } else {
            mark_step_status(2, "skipped", "仅应用逻辑移除，无需写入新分卷数据");
        }

        // Step 4: Verify integrity (zpaqfranz t) + verify actual archive listing (zpaqfranz l).
        activate_step(3, "正在校验归档完整性并核对包内真实文件清单…");
        let (target_after, artifacts) = volumes(root, name)?;
        if artifacts.is_empty() {
            return Err("未检测到生成的归档分卷文件".into());
        }
        engine::verify(root, &target_after)?;
        let actual_in_archive = engine::list_archive_entries(root, &target_after)?;

        // Cross-check EVERY packed file is genuinely inside `.zpaq` with matching size!
        for (rel, rec) in &packed_records {
            let expected_size = rec["size"].as_u64().unwrap_or(0);
            match actual_in_archive.get(rel) {
                Some(entry) if entry.size == expected_size => {}
                Some(entry) => {
                    push_issue(
                        "error",
                        rel.clone(),
                        format!(
                            "包内大小 ({}) 与预期 ({expected_size}) 不符",
                            entry.size
                        ),
                    );
                    return Err(format!("核对失败：{rel} 在归档中的大小与源文件不符").into());
                }
                None => {
                    push_issue("skipped", rel.clone(), "归档真实清单中未找到该文件");
                    return Err(format!("核对失败：{rel} 未能写入归档包，已保留所有源文件").into());
                }
            }
        }

        // Listing by size cannot detect a stale equal-size version. Read back
        // ambiguous updates before publishing the new catalog or reclaiming files.
        for (rel, rec) in &packed_records {
            if let Some(old) = records.get(rel)
                && old["size"] == rec["size"]
                && entry_mtime_ms(old) / 1000 == entry_mtime_ms(rec) / 1000
            {
                let stage = tempfile::tempdir()?;
                let output = stage.path().join("verified-content");
                engine::extract_single_file(&target_after, rel, stage.path(), &output)?;
                if sha256_file_hex(&output)? != rec["sha256"].as_str().unwrap_or_default() {
                    return Err(format!("归档内 {rel} 与本次提交内容不同，已保留工作文件并停止更新清单").into());
                }
            }
        }

        // Apply updates to records (NEVER clearing untouched synced/extracted tracking!)
        for (rel, rec) in packed_records {
            removed_set.remove(&rel);
            records.insert(rel, rec);
        }
        for rel in &explicit_removals {
            records.remove(rel);
            removed_set.insert(rel.clone());
        }

        // Preserve untouched extractedFiles entries that are still on disk and not replaced/removed!
        let replaced_or_removed: HashSet<&String> =
            to_pack.iter().chain(explicit_removals.iter()).collect();
        let mut preserved_extracted: Vec<Value> = meta["archive"]["extractedFiles"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|v| {
                v["relPath"].as_str().is_some_and(|r| {
                    !replaced_or_removed.contains(&r.to_owned()) && root.join(r).is_file()
                })
            })
            .cloned()
            .collect();
        // Also ensure newly packed files that remain on disk are clean synced copies.
        for rel in &to_pack {
            if let Ok(t) = track_entry(root, rel) {
                preserved_extracted.push(t);
            }
        }

        let bytes = artifacts
            .iter()
            .map(|p| p.metadata().map(|m| m.len()))
            .collect::<io::Result<Vec<_>>>()?
            .into_iter()
            .sum::<u64>();
        let versions = meta["archive"]["versions"]
            .as_u64()
            .unwrap_or(u64::from(opts.append))
            + 1;
        let volume_count = artifacts
            .iter()
            .filter(|p| {
                p.extension()
                    .is_some_and(|s| s.eq_ignore_ascii_case("zpaq"))
                    && !p
                        .file_name()
                        .and_then(|n| n.to_str())
                        .is_some_and(|n| n.to_ascii_lowercase().ends_with("_index.zpaq"))
            })
            .count();

        // Preserve the user's existing sourceDisposal mode on append (NEVER flip via compacted!).
        let source_disposal = if opts.append {
            meta["archive"]["sourceDisposal"]
                .as_str()
                .unwrap_or("keep")
                .to_owned()
        } else {
            "keep".to_owned()
        };

        let will_lock = opts.auto_lock
            || unlock_guard.as_ref().is_some_and(|g| g.was_locked());
        if let Some(ref mut g) = unlock_guard {
            g.set_relock(false); // We will lock explicitly right after saving catalog so locked state is confirmed.
        }

        activate_step(4, "正在保存归档清单与校验摘要…");
        let mut protected_lock = false;
        if will_lock && super::lock::is_ntfs_lock_supported(root).0 {
            if let Ok(st) = super::lock::lock_project_artifacts(root, &artifacts) {
                protected_lock = st.locked;
            }
        }
        let archive = json!({
            "volumeCount": volume_count.max(1),
            "mode": "archived",
            "archiveFileName": name,
            "archiveLayout": if single { "single" } else { "backup-chunk" },
            "compressionMethod": opts.method,
            "chunkSizeGb": chunk,
            "archiveBytes": bytes,
            "versions": versions,
            "archivedAt": now_ms(),
            "verifiedAt": now_ms(),
            "volumesDigest": compute_volumes_digest(&artifacts),
            "protectedLock": protected_lock,
            "sourceDisposal": source_disposal,
            "extractedFiles": preserved_extracted,
        });
        let mut data = json!({
            "archive": archive,
            "groups": [{ "files": records.into_values().collect::<Vec<_>>() }],
        });
        if opts.sync_primary {
            super::conflicts::require_clear(root, &meta)?;
            if Some(catalog_revision(root)?) != revision {
                return Err("分卷已写入，但同步清单发生变化。已保留外部清单，请暂停同步并核验归档".into());
            }
            // Device-local status is not part of a portable version. The receiving
            // device derives the worktree from file metadata and inspects its own ACL.
            if let Some(header) = data["archive"].as_object_mut() {
                header.remove("protectedLock");
                header.remove("extractedFiles");
            }
        }
        if !removed_set.is_empty() {
            data["removedPaths"] = json!(removed_set.into_iter().collect::<Vec<_>>());
        }
        super::catalog::stamp_verified(&mut data, &actual_in_archive)?;
        store_catalog(root, &data)?;

        let mut counts = WorkflowCounts {
            total: to_pack.len() + explicit_removals.len(),
            processed: to_pack.len() + explicit_removals.len(),
            protected: cls.synced.len(),
            ..Default::default()
        };
        set_counts(counts.clone());

        if opts.reclaim_after {
            activate_step(4, "归档已通过校验，正在安全释放已同步本地副本…");
            let reclaim_res = execute_reclaim_inner(
                root,
                name,
                opts.permanent,
                opts.confirmed_permanent,
                false,
            )?;
            counts.reclaimed = reclaim_res["reclaimedCount"].as_u64().unwrap_or(0) as usize;
            counts.skipped = reclaim_res["skippedCount"].as_u64().unwrap_or(0) as usize;
            counts.protected = reclaim_res["protectedCount"].as_u64().unwrap_or(0) as usize;
            set_counts(counts.clone());
            let status = if counts.skipped > 0 {
                "warning"
            } else {
                "succeeded"
            };
            let msg = format!(
                "已提交 v{versions}（写入 {} 个文件{}），并安全释放 {} 个已同步副本{}",
                to_pack.len(),
                if !explicit_removals.is_empty() {
                    format!("、移除 {} 个旧路径", explicit_removals.len())
                } else {
                    String::new()
                },
                counts.reclaimed,
                if counts.skipped > 0 {
                    format!("，{} 个文件受保护/被占用已保留", counts.skipped)
                } else {
                    String::new()
                }
            );
            let next = Some(NextActionHint {
                message: if counts.skipped > 0 {
                    "有部分文件因受保护或被占用仍留在本地，可关闭占用后再次执行释放".to_owned()
                } else {
                    "归档已完成且本地空间已释放，可随时预览、挂载只读盘或按需检出修改".to_owned()
                },
                action: if counts.skipped > 0 {
                    "reclaim".to_owned()
                } else {
                    "mount".to_owned()
                },
                label: if counts.skipped > 0 {
                    "再次释放本地空间".to_owned()
                } else {
                    "只读挂载浏览".to_owned()
                },
            });
            let snap = finish_workflow(status, &msg, next);
            return Ok(json!({
                "message": msg,
                "versions": versions,
                "counts": counts,
                "snapshot": snap,
            }));
        }

        let msg = format!(
            "已提交 v{versions}（写入 {} 个文件{}），所有原文件已安全保留",
            to_pack.len(),
            if !explicit_removals.is_empty() {
                format!("、新版本移除 {} 个旧路径", explicit_removals.len())
            } else {
                String::new()
            }
        );
        let next = Some(NextActionHint {
            message: "归档已通过完整性校验，原文件均完整保留；如需腾出磁盘空间，可一键安全释放已同步副本".to_owned(),
            action: "reclaim".to_owned(),
            label: "释放本地空间".to_owned(),
        });
        let snap = finish_workflow("succeeded", &msg, next);
        Ok(json!({
            "message": msg,
            "versions": versions,
            "counts": counts,
            "snapshot": snap,
        }))
    })();

    if let Err(ref e) = run_result {
        finish_workflow(
            "failed",
            e.to_string(),
            Some(NextActionHint {
                message: "本次归档未写入或未完成，所有本地源文件均未受影响；处理问题后可重试".to_owned(),
                action: "retry".to_owned(),
                label: "重新尝试".to_owned(),
            }),
        );
    }
    run_result
}

/// Unified safe local space release (`reclaim`), replacing old `dispose` + `cleanup`.
/// Runs 100% atomically inside Rust:
/// 1. Verify `.zpaq` integrity (`zpaqfranz t`).
/// 2. Verify every candidate file's live SHA-256 matches archive truth
///    (using stored `sha256` directly, or batch-extracting legacy entries in one pass).
/// 3. Immediately before deleting each file, re-check `(size, mtime)` hasn't drifted!
/// 4. Move to Recycle Bin (or explicitly confirmed permanent delete), verify disk state,
///    prune empty subdirectories, and update catalog ONLY for actually deleted files.
pub fn execute_reclaim(
    root: &Path,
    name: &str,
    permanent: bool,
    confirmed_permanent: bool,
    auto_unmount: bool,
) -> Result<Value> {
    let project_name = root
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    begin_workflow(
        "reclaim",
        if permanent {
            "释放本地空间（永久删除）"
        } else {
            "释放本地空间（移入回收站）"
        },
        &project_name,
        &root.to_string_lossy(),
        &[
            ("verify", "校验归档包完整性与挂载状态"),
            ("hash", "逐文件核对 SHA-256 内容一致性"),
            ("delete", if permanent { "删前复核并执行永久删除" } else { "删前复核并移入系统回收站" }),
            ("finalize", "核实磁盘状态、清理空目录并刷新索引"),
        ],
    );

    let res = execute_reclaim_inner(root, name, permanent, confirmed_permanent, auto_unmount);
    match res {
        Ok(val) => {
            let reclaimed = val["reclaimedCount"].as_u64().unwrap_or(0) as usize;
            let skipped = val["skippedCount"].as_u64().unwrap_or(0) as usize;
            let protected = val["protectedCount"].as_u64().unwrap_or(0) as usize;
            let status = if skipped > 0 { "warning" } else { "succeeded" };
            let msg = val["message"].as_str().unwrap_or("释放完成").to_owned();
            let next = if skipped > 0 {
                Some(NextActionHint {
                    message: format!(
                        "有 {skipped} 个文件因被占用、刚修改或无回收站而安全保留，请查看明细"
                    ),
                    action: "reclaim".to_owned(),
                    label: "查看并重试释放".to_owned(),
                })
            } else if protected > 0 {
                Some(NextActionHint {
                    message: format!(
                        "已严格保护 {protected} 个本地新增/已修改文件；可点「提交增量版本」将其归档"
                    ),
                    action: "append".to_owned(),
                    label: "提交增量版本".to_owned(),
                })
            } else {
                Some(NextActionHint {
                    message: format!("已安全释放 {reclaimed} 个副本，项目现已冷存；可随时预览或只读挂载"),
                    action: "mount".to_owned(),
                    label: "只读挂载浏览".to_owned(),
                })
            };
            let snap = finish_workflow(status, &msg, next);
            let mut out = val;
            out["snapshot"] = json!(snap);
            Ok(out)
        }
        Err(e) => {
            finish_workflow(
                "failed",
                e.to_string(),
                Some(NextActionHint {
                    message: "释放已中止，未确认一致的文件均已安全保留".to_owned(),
                    action: String::new(),
                    label: String::new(),
                }),
            );
            Err(e)
        }
    }
}

fn execute_reclaim_inner(
    root: &Path,
    name: &str,
    permanent: bool,
    confirmed_permanent: bool,
    auto_unmount: bool,
) -> Result<Value> {
    if permanent && !confirmed_permanent {
        return Err("永久删除必须经过逐条清单核对与二次确认，已中止".into());
    }
    activate_step(0, "正在检查挂载状态并校验归档包完整性…");
    ensure_not_mounted(root, auto_unmount)?;

    let meta = read_catalog(root)?;
    if meta["archive"]["mode"] != "archived" {
        return Err("该项目尚未处于归档状态".into());
    }
    ensure_not_drifted(&meta)?;

    let (target, artifacts) = volumes(root, name)?;
    check_volumes(
        &artifacts,
        meta["archive"]["volumeCount"].as_u64().unwrap_or(1).max(1),
        name,
    )?;
    engine::verify(root, &target)?;

    let mut records = listed(&meta);
    let scanned = scan(root, false)?;
    let live_files = scanned["files"].as_array().ok_or("扫描项目失败")?;
    let artifact_names: HashSet<String> = artifacts
        .iter()
        .filter_map(|p| p.file_name().and_then(|n| n.to_str()).map(|s| s.to_ascii_lowercase()))
        .collect();

    let mut candidates = Vec::new();
    let mut protected_count = 0usize;

    for f in live_files {
        let Some(rel) = f["relPath"].as_str() else {
            continue;
        };
        if !rel.contains('/') && artifact_names.contains(&rel.to_ascii_lowercase()) {
            continue;
        }
        if !safe(rel) {
            continue;
        }
        if records.contains_key(rel) {
            candidates.push(rel.to_owned());
        } else {
            protected_count += 1;
            push_issue("protected", rel.to_owned(), "本地新增文件（未归档），已严格保护跳过");
        }
    }

    // Step 2: SHA-256 content verification!
    activate_step(
        1,
        format!("正在对 {} 个候选本地副本进行 SHA-256 内容比对…", candidates.len()),
    );

    // Legacy entries without stored `sha256` get verified via ONE batched extraction to same-drive staging!
    let legacy_need_extract: Vec<String> = candidates
        .iter()
        .filter(|rel| {
            records
                .get(*rel)
                .and_then(|r| r["sha256"].as_str())
                .is_none()
        })
        .cloned()
        .collect();

    let legacy_stage = if !legacy_need_extract.is_empty() {
        update_step_progress(
            Some(5),
            format!(
                "检测到 {} 个旧清单文件无预存哈希，正在批量提取到同盘暂存区进行逐字节校验…",
                legacy_need_extract.len()
            ),
        );
        let stage = create_same_drive_staging(root)?;
        engine::extract_selected_to_stage(&target, &legacy_need_extract, stage.path(), true)?;
        Some(stage)
    } else {
        None
    };

    let mut verified_for_delete: Vec<(String, PathBuf, (u64, u64))> = Vec::new();
    let mut backfilled_hashes = false;
    let total_cand = candidates.len().max(1);

    for (idx, rel) in candidates.iter().enumerate() {
        let pct = (((idx + 1) as f64 / total_cand as f64) * 100.0).round() as u8;
        update_step_progress(
            Some(pct),
            format!("内容校验 ({}/{})：{}", idx + 1, candidates.len(), rel),
        );
        let live_path = root.join(rel);
        let Ok(sig) = file_stat_sig(&live_path) else {
            continue;
        };
        let expected_sha = if let Some(sha) = records.get(rel).and_then(|r| r["sha256"].as_str()) {
            sha.to_owned()
        } else if let Some(ref stage) = legacy_stage {
            let staged_file = stage.path().join(rel);
            if !staged_file.is_file() || staged_file.is_symlink() {
                push_issue("error", rel.clone(), "归档包中未能解出此文件，已跳过保护");
                protected_count += 1;
                continue;
            }
            let sha = sha256_file_hex(&staged_file)?;
            if let Some(rec) = records.get_mut(rel) {
                rec["sha256"] = json!(sha);
                backfilled_hashes = true;
            }
            sha
        } else {
            protected_count += 1;
            continue;
        };

        let live_sha = match sha256_file_hex(&live_path) {
            Ok(h) => h,
            Err(e) => {
                push_issue("locked", rel.clone(), format!("无法读取本地文件（已保护）：{e}"));
                protected_count += 1;
                continue;
            }
        };

        if live_sha == expected_sha {
            verified_for_delete.push((rel.clone(), live_path, sig));
        } else {
            protected_count += 1;
            push_issue(
                "protected",
                rel.clone(),
                "本地内容已修改（与归档版本不一致），已严格保护跳过",
            );
        }
    }
    drop(legacy_stage);

    // Step 3: Re-check `(size, mtime)` immediately before deleting to kill TOCTOU!
    activate_step(
        2,
        format!(
            "删前复核并{} {} 个已核对一致的副本…",
            if permanent { "永久删除" } else { "移入回收站" },
            verified_for_delete.len()
        ),
    );
    let mut ready_rels = Vec::new();
    let mut ready_paths = Vec::new();
    let mut skipped_count = 0usize;

    for (rel, path, sig_before) in verified_for_delete {
        match file_stat_sig(&path) {
            Ok(sig_now) if sig_now == sig_before => {
                ready_rels.push(rel);
                ready_paths.push(path);
            }
            _ => {
                skipped_count += 1;
                protected_count += 1;
                push_issue(
                    "protected",
                    rel,
                    "校验完成后文件刚发生修改，已立即中止删除并保护最新内容",
                );
            }
        }
    }

    let (deleted_paths, failed_items) =
        delete_paths_safely(&ready_paths, permanent, confirmed_permanent)?;

    let deleted_set: HashSet<PathBuf> = deleted_paths.iter().cloned().collect();
    let deleted_rels: Vec<String> = ready_rels
        .iter()
        .zip(ready_paths.iter())
        .filter(|(_, p)| deleted_set.contains(*p))
        .map(|(r, _)| r.clone())
        .collect();

    for (p, reason) in &failed_items {
        skipped_count += 1;
        let rel = p
            .strip_prefix(root)
            .map(|r| r.to_string_lossy().replace('\\', "/"))
            .unwrap_or_else(|_| p.to_string_lossy().into_owned());
        push_issue("locked", rel, reason.clone());
    }

    // Step 4: Prune empty directories & update catalog based ONLY on actual remaining disk state!
    activate_step(3, "正在清理空子目录并更新项目清单状态…");
    let pruned_dirs = prune_empty_parents(root, &deleted_rels);

    let mut archive = meta["archive"].clone();
    let mut still_remaining_tracked = Vec::new();
    for rel in records.keys() {
        let p = root.join(rel);
        if p.is_file()
            && let Ok(t) = track_entry(root, rel)
        {
            still_remaining_tracked.push(t);
        }
    }
    archive["extractedFiles"] = json!(still_remaining_tracked);
    if !deleted_rels.is_empty() {
        archive["sourceDisposal"] = json!(if permanent { "delete" } else { "recycle" });
    }
    archive["verifiedAt"] = json!(now_ms());
    archive["volumesDigest"] = json!(compute_volumes_digest(&artifacts));

    let removed_set = removed_path_set(&meta);
    let mut data = json!({
        "archive": archive,
        "groups": [{ "files": records.into_values().collect::<Vec<_>>() }],
    });
    if !removed_set.is_empty() {
        data["removedPaths"] = json!(removed_set.into_iter().collect::<Vec<_>>());
    }
    if !deleted_rels.is_empty() || backfilled_hashes {
        store_catalog(root, &data)?;
    }

    let counts = WorkflowCounts {
        total: candidates.len(),
        processed: deleted_rels.len(),
        protected: protected_count,
        reclaimed: deleted_rels.len(),
        skipped: skipped_count,
        conflicts: 0,
    };
    set_counts(counts.clone());

    let message = format!(
        "已安全{} {} 个已同步副本{}，严格保护 {} 个新增/已修改文件{}",
        if permanent { "永久删除" } else { "回收" },
        deleted_rels.len(),
        if pruned_dirs > 0 {
            format!("（清理 {pruned_dirs} 个空文件夹）")
        } else {
            String::new()
        },
        protected_count,
        if skipped_count > 0 {
            format!("，{} 个文件因被占用或无回收站保留在原处", skipped_count)
        } else {
            String::new()
        }
    );

    Ok(json!({
        "message": message,
        "reclaimedCount": deleted_rels.len(),
        "protectedCount": protected_count,
        "skippedCount": skipped_count,
        "prunedDirs": pruned_dirs,
        "counts": counts,
    }))
}

/// Checkout single file, folder prefix, or all active files (`restore`) into `root`,
/// ALWAYS using same-drive staging + full conflict preflight BEFORE writing a single file,
/// and preserving original `mtimeMs`.
fn check_checkout_staging(stage: &Path, records: &BTreeMap<String, Value>, removed: &HashSet<String>) -> Result<()> {
    let mut pending = vec![stage.to_owned()];
    let mut seen = HashSet::new();
    while let Some(dir) = pending.pop() {
        for e in fs::read_dir(&dir)? {
            let e = e?;
            let path = e.path();
            let kind = e.file_type()?;
            if kind.is_symlink() { return Err("暂存目录中出现非普通成员，未迁入文件".into()); }
            if kind.is_dir() { pending.push(path); continue; }
            let rel = path.strip_prefix(stage)?.to_str().ok_or("无效归档路径")?.replace('\\', "/");
            if removed.contains(&rel) { continue; }
            if !records.contains_key(&rel) && super::catalog::is_ignored_archive_cache(&rel) {
                continue;
            }
            if !kind.is_file() || records.get(&rel).and_then(|v| v["size"].as_u64()) != Some(e.metadata()?.len()) {
                return Err("包内成员不符合文件清单，停止整包检出；未迁入文件".into());
            }
            seen.insert(rel);
        }
    }
    if seen.len() != records.len() { return Err("归档缺少清单成员，停止整包检出；未迁入文件".into()); }
    Ok(())
}

pub fn execute_checkout(
    root: &Path,
    name: &str,
    mode: &str, // "extract" | "extractFolder" | "restore" | "recover"
    rel_target: &str,
    sequential: bool,
) -> Result<Value> {
    let project_name = root
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let title = match mode {
        "extract" => "检出单个文件到工作区",
        "extractFolder" => "检出文件夹到工作区",
        "recover" => "坏包抢救提取",
        _ => "全部检出到工作区（保留归档）",
    };
    begin_workflow(
        mode,
        title,
        &project_name,
        &root.to_string_lossy(),
        &[
            ("check", "检查归档分卷状态"),
            ("stage", "提取文件到同盘暂存区"),
            ("preflight", "全量冲突预检（保护本地修改）"),
            ("commit", "原子迁入工作区并恢复原始时间"),
        ],
    );

    let run = (|| -> Result<Value> {
        activate_step(0, "正在检查归档分卷…");
        let meta = read_catalog(root)?;
        if meta["archive"]["mode"] != "archived" {
            return Err("未找到有效的归档清单".into());
        }
        if !meta["catalogIntegrity"].is_null() { ensure_not_drifted(&meta)?; }
        let (target, artifacts) = volumes(root, name)?;
        if mode != "recover" {
            check_volumes(
                &artifacts,
                meta["archive"]["volumeCount"].as_u64().unwrap_or(1).max(1),
                name,
            )?;
        }

        let records = listed(&meta);
        let selected_rels: Vec<String> = match mode {
            "extract" => {
                if !records.contains_key(rel_target) {
                    return Err(format!("归档清单中没有此文件：{rel_target}").into());
                }
                vec![rel_target.to_owned()]
            }
            "extractFolder" => {
                let prefix = format!("{}/", rel_target.trim_end_matches('/'));
                let matched: Vec<String> = records
                    .keys()
                    .filter(|k| k.starts_with(&prefix) || *k == rel_target)
                    .cloned()
                    .collect();
                if matched.is_empty() {
                    return Err(format!("归档目录 {rel_target} 中没有可检出的文件").into());
                }
                matched
            }
            _ => records.keys().cloned().collect(),
        };

        activate_step(
            1,
            format!("正在提取 {} 个文件到项目同盘暂存区…", selected_rels.len()),
        );
        let stage = create_same_drive_staging(root)?;
        match mode {
            "extract" | "extractFolder" => {
                engine::extract_selected_to_stage(&target, &selected_rels, stage.path(), sequential)?;
            }
            "recover" => {
                engine::extract_all_to_stage(&target, stage.path(), false, true)?;
            }
            _ => {
                engine::extract_all_to_stage(&target, stage.path(), sequential, false)?;
            }
        }

        if mode == "restore" {
            // Compare the actual staged tree before touching the worktree. A stale legacy
            // catalog without any stored totals must not turn "all" into a partial success.
            check_checkout_staging(stage.path(), &records, &removed_path_set(&meta))?;
        }
        let available_rels: Vec<String> = if mode == "recover" {
            selected_rels
                .into_iter()
                .filter(|r| stage.path().join(r).is_file())
                .collect()
        } else {
            selected_rels
        };
        if available_rels.is_empty() {
            return Err("未提取到任何文件，已保留归档".into());
        }

        // Step 3: FULL CONFLICT PREFLIGHT before touching `root`!
        activate_step(
            2,
            format!("正在预检 {} 个目标路径是否与本地修改冲突…", available_rels.len()),
        );
        let conflicts = preflight_checkout_conflicts(root, stage.path(), &available_rels)?;
        if !conflicts.is_empty() {
            for (p, reason) in &conflicts {
                push_issue("conflict", p.clone(), reason.clone());
            }
            set_counts(WorkflowCounts {
                total: available_rels.len(),
                conflicts: conflicts.len(),
                protected: conflicts.len(),
                ..Default::default()
            });
            return Err(format!(
                "预检发现 {} 个文件与本地现有内容冲突，已停止操作（未写入任何文件，本地修改 100% 受保护）：{}",
                conflicts.len(),
                conflicts
                    .iter()
                    .take(5)
                    .map(|(p, _)| p.as_str())
                    .collect::<Vec<_>>()
                    .join("、")
            )
            .into());
        }

        // Step 4: Write all files preserving original mtimeMs!
        activate_step(
            3,
            format!("无冲突，正在迁入 {} 个文件并恢复原始修改时间…", available_rels.len()),
        );
        let mut tracked_map: BTreeMap<String, Value> = meta["archive"]["extractedFiles"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| Some((v["relPath"].as_str()?.to_owned(), v.clone())))
            .collect();

        let total = available_rels.len().max(1);
        for (i, rel) in available_rels.iter().enumerate() {
            let pct = (((i + 1) as f64 / total as f64) * 100.0).round() as u8;
            update_step_progress(
                Some(pct),
                format!("迁入工作区 ({}/{})：{}", i + 1, available_rels.len(), rel),
            );
            let orig_mtime = records.get(rel).map(entry_mtime_ms);
            copy_into_preserving_mtime(root, rel, &stage.path().join(rel), orig_mtime)?;
            if let Ok(t) = track_entry(root, rel) {
                tracked_map.insert(rel.clone(), t);
            }
        }

        let mut archive = meta["archive"].clone();
        archive["extractedFiles"] = json!(tracked_map.into_values().collect::<Vec<_>>());
        let removed_set = removed_path_set(&meta);
        let mut data = json!({
            "archive": archive,
            "groups": [{ "files": records.into_values().collect::<Vec<_>>() }],
        });
        if !removed_set.is_empty() {
            data["removedPaths"] = json!(removed_set.into_iter().collect::<Vec<_>>());
        }
        store_catalog(root, &data)?;

        let counts = WorkflowCounts {
            total: available_rels.len(),
            processed: available_rels.len(),
            ..Default::default()
        };
        set_counts(counts.clone());
        let msg = format!(
            "已安全检出 {} 个文件到工作区（保留归档并已恢复原始时间）",
            available_rels.len()
        );
        let snap = finish_workflow(
            "succeeded",
            &msg,
            Some(NextActionHint {
                message: "你可以在工作区中修改这些文件；改完后点「提交增量版本」，未改文件可随时「释放本地空间」".to_owned(),
                action: "append".to_owned(),
                label: "改完后提交增量".to_owned(),
            }),
        );
        Ok(json!({
            "message": msg,
            "count": available_rels.len(),
            "counts": counts,
            "snapshot": snap,
        }))
    })();

    if let Err(ref e) = run {
        finish_workflow(
            "failed",
            e.to_string(),
            Some(NextActionHint {
                message: "未覆盖任何本地文件；你可以先提交本地修改，或选择「另存到其他目录」".to_owned(),
                action: "append".to_owned(),
                label: "先提交本地修改".to_owned(),
            }),
        );
    }
    run
}

/// Discard local edits on a single modified file safely:
/// 1. Extract archived version to same-drive staging.
/// 2. Move the user's modified local file to the Recycle Bin (NEVER silently overwrite!).
/// 3. Restore archived version with original `mtimeMs`.
pub fn execute_discard_local(root: &Path, name: &str, rel: &str) -> Result<Value> {
    let project_name = root
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    begin_workflow(
        "discardLocal",
        "放弃本地修改并恢复归档原版",
        &project_name,
        &root.to_string_lossy(),
        &[
            ("stage", "从归档提取原版到暂存区"),
            ("recycle", "将本地修改版移入回收站备份"),
            ("restore", "写回归档原版并恢复原始时间"),
        ],
    );

    let run = (|| -> Result<Value> {
        let meta = read_catalog(root)?;
        if !meta["catalogIntegrity"].is_null() { ensure_not_drifted(&meta)?; }
        if meta["archive"]["mode"] != "archived" {
            return Err("项目未归档".into());
        }
        let records = listed(&meta);
        let rec = records.get(rel).ok_or("归档清单中无此文件")?;
        let (target, artifacts) = volumes(root, name)?;
        check_volumes(
            &artifacts,
            meta["archive"]["volumeCount"].as_u64().unwrap_or(1).max(1),
            name,
        )?;

        activate_step(0, format!("正在提取归档原版：{rel}"));
        let stage = create_same_drive_staging(root)?;
        let staged_file = stage.path().join("item");
        engine::extract_single_file(&target, rel, stage.path(), &staged_file)?;
        if Some(staged_file.metadata()?.len()) != rec["size"].as_u64() {
            return Err("提取的归档原版大小与清单不符，已中止".into());
        }

        activate_step(1, format!("正在将本地修改版移入系统回收站：{rel}"));
        let live = root.join(rel);
        if live.exists() {
            let (deleted, failed) = delete_paths_safely(&[live.clone()], false, false)?;
            if deleted.is_empty() {
                let reason = failed
                    .first()
                    .map(|(_, r)| r.as_str())
                    .unwrap_or("无法将本地修改版移入回收站");
                return Err(format!("无法备份本地修改版到回收站，已中止覆盖：{reason}").into());
            }
        }

        activate_step(2, format!("正在恢复归档原版：{rel}"));
        copy_into_preserving_mtime(root, rel, &staged_file, Some(entry_mtime_ms(rec)))?;

        let mut tracked_map: BTreeMap<String, Value> = meta["archive"]["extractedFiles"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| Some((v["relPath"].as_str()?.to_owned(), v.clone())))
            .collect();
        if let Ok(t) = track_entry(root, rel) {
            tracked_map.insert(rel.to_owned(), t);
        }
        let mut archive = meta["archive"].clone();
        archive["extractedFiles"] = json!(tracked_map.into_values().collect::<Vec<_>>());
        let mut data = json!({
            "archive": archive,
            "groups": [{ "files": records.into_values().collect::<Vec<_>>() }],
        });
        let removed_set = removed_path_set(&meta);
        if !removed_set.is_empty() {
            data["removedPaths"] = json!(removed_set.into_iter().collect::<Vec<_>>());
        }
        store_catalog(root, &data)?;

        let msg = format!("已将原本地修改版移入回收站，并恢复归档原版：{rel}");
        let snap = finish_workflow("succeeded", &msg, None);
        Ok(json!({ "message": msg, "snapshot": snap }))
    })();

    if let Err(ref e) = run {
        finish_workflow("failed", e.to_string(), None);
    }
    run
}

/// Exit archive (`unpack`): restore all active files to `root` with full conflict preflight &
/// bidirectional SHA-256 verification, then dispose/move `.zpaq` artifacts per `unpack_mode`:
/// - `"backup"` (move `.zpaq` to external `destination` folder — safest!)
/// - `"recycle"` (send `.zpaq` to Recycle Bin; refuses silent permanent delete)
/// - `"permanent"` (only if `confirmed_permanent == true`)
/// - `"keep"` (disarm archive status, keep `.zpaq` in place with `restoredArchive` hash proof)
pub fn execute_unpack(
    root: &Path,
    name: &str,
    unpack_mode: &str,
    destination: &Path,
    sequential: bool,
    auto_unmount: bool,
    confirmed_permanent: bool,
) -> Result<Value> {
    let project_name = root
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    begin_workflow(
        "unpack",
        "退出归档（全量还原并处理归档分卷）",
        &project_name,
        &root.to_string_lossy(),
        &[
            ("preflight", "预检挂载状态、分卷与备份目录"),
            ("verify", "校验归档包完整性 (zpaqfranz t)"),
            ("stage_check", "同盘暂存解包与全量冲突预检"),
            ("restore_verify", "原子落盘恢复时间并双向核对 SHA-256"),
            ("dispose_vault", "解除归档态并处理 .zpaq 分卷"),
        ],
    );

    let run = (|| -> Result<Value> {
        if unpack_mode == "permanent" && !confirmed_permanent {
            return Err("永久删除归档分卷必须经过清单核对与二次确认".into());
        }
        if unpack_mode == "backup" {
            if !destination.is_absolute() || !destination.is_dir() {
                return Err("请选择有效的项目外备份目录来存放旧归档分卷".into());
            }
            if destination.canonicalize()?.starts_with(root.canonicalize()?) {
                return Err("备份目录必须在项目文件夹之外".into());
            }
        }

        activate_step(0, "正在检查挂载状态与分卷完整性…");
        ensure_not_mounted(root, auto_unmount)?;
        let meta = read_catalog(root)?;
        if meta["archive"]["mode"] != "archived" {
            return Err("未找到有效的归档清单".into());
        }
        ensure_not_drifted(&meta)?;

        let (target, artifacts) = volumes(root, name)?;
        check_volumes(
            &artifacts,
            meta["archive"]["volumeCount"].as_u64().unwrap_or(1).max(1),
            name,
        )?;

        activate_step(1, "正在校验归档包完整性…");
        engine::verify(root, &target)?;

        let records = listed(&meta);
        let removed_set = removed_path_set(&meta);
        let active_rels: Vec<String> = records.keys().cloned().collect();

        activate_step(2, "正在解压到同盘暂存区并执行全量冲突预检…");
        let stage = create_same_drive_staging(root)?;
        engine::extract_all_to_stage(&target, stage.path(), sequential, false)?;

        // Check if archive contains unexpected files not in active records or explicit removedPaths.
        let mut unexpected = Vec::new();
        let mut stack = vec![stage.path().to_path_buf()];
        while let Some(dir) = stack.pop() {
            for e in fs::read_dir(dir)? {
                let e = e?;
                let p = e.path();
                if e.file_type()?.is_dir() {
                    stack.push(p);
                    continue;
                }
                let rel = p
                    .strip_prefix(stage.path())?
                    .to_string_lossy()
                    .replace('\\', "/");
                if !records.contains_key(&rel) && !removed_set.contains(&rel) {
                    unexpected.push(rel);
                }
            }
        }
        if !unexpected.is_empty() {
            for u in &unexpected {
                push_issue("warning", u.clone(), "归档包中存在未记录在清单内的文件");
            }
            return Err(format!(
                "归档包中包含 {} 个清单外文件，已停止操作并保留归档（请先执行「从归档重建清单」后再退出归档）：{}",
                unexpected.len(),
                unexpected
                    .iter()
                    .take(6)
                    .cloned()
                    .collect::<Vec<_>>()
                    .join("、")
            )
            .into());
        }

        // Full conflict preflight BEFORE writing a single file to root!
        let conflicts = preflight_checkout_conflicts(root, stage.path(), &active_rels)?;
        if !conflicts.is_empty() {
            for (p, r) in &conflicts {
                push_issue("conflict", p.clone(), r.clone());
            }
            return Err(format!(
                "发现 {} 个本地修改冲突，已中止退出归档（未写入任何文件，归档与本地修改均完好）：{}",
                conflicts.len(),
                conflicts
                    .iter()
                    .take(5)
                    .map(|(p, _)| p.as_str())
                    .collect::<Vec<_>>()
                    .join("、")
            )
            .into());
        }

        // Step 4: Restore all active files + bidirectional SHA-256 verification!
        activate_step(
            3,
            format!("正在还原 {} 个文件并逐文件核对 SHA-256…", active_rels.len()),
        );
        let total = active_rels.len().max(1);
        for (i, rel) in active_rels.iter().enumerate() {
            let pct = (((i + 1) as f64 / total as f64) * 100.0).round() as u8;
            update_step_progress(
                Some(pct),
                format!("还原与核对 ({}/{})：{}", i + 1, active_rels.len(), rel),
            );
            let staged_file = stage.path().join(rel);
            let orig_mtime = records.get(rel).map(entry_mtime_ms);
            copy_into_preserving_mtime(root, rel, &staged_file, orig_mtime)?;
            if sha256_file_bytes(&staged_file)? != sha256_file_bytes(&root.join(rel))? {
                return Err(format!("还原后校验失败：{rel} 内容不一致，已保留归档").into());
            }
        }

        // Step 5: Record restoredArchive + artifact digests BEFORE removing `.zpaq`!
        activate_step(4, "全量还原校验 100% 通过，正在处理旧归档分卷…");
        let mut restored_files = serde_json::Map::new();
        for p in &artifacts {
            let key = p.file_name().unwrap().to_string_lossy().into_owned();
            restored_files.insert(key, json!(sha256_file_bytes(p)?));
        }
        let data = json!({
            "archive": Value::Null,
            "groups": [{ "files": records.into_values().collect::<Vec<_>>() }],
            "restoredArchive": meta["archive"].clone(),
            "restoredFiles": Value::Object(restored_files),
        });
        store_catalog(root, &data)?;

        let mut backup_path_out: Option<PathBuf> = None;
        let mut skipped_artifacts = 0usize;

        // Temporarily unlock `.zpaq` artifacts before moving/recycling/deleting them;
        // if removal fails or mode is "keep", guard automatically re-locks if previously locked.
        let mut unlock_guard = super::lock::TempUnlockGuard::acquire(
            root,
            name,
            unpack_mode != "keep",
        )?;

        match unpack_mode {
            "backup" => {
                let prefix = format!(
                    "{}-archive-backup-",
                    root.file_name().unwrap().to_string_lossy()
                );
                let bundle = tempfile::Builder::new()
                    .prefix(&prefix)
                    .tempdir_in(destination)?;
                for src in &artifacts {
                    let dst = bundle.path().join(src.file_name().unwrap());
                    copy_new(src, &dst)?;
                    if sha256_file_bytes(src)? != sha256_file_bytes(&dst)? {
                        return Err("备份归档分卷校验失败，原分卷已保留".into());
                    }
                }
                let kept_dir = bundle.keep();
                backup_path_out = Some(kept_dir);
                // After verified external backup copy, recycle/remove original artifacts from project root.
                let (_, failed) = delete_paths_safely(&artifacts, false, false)?;
                for (p, r) in &failed {
                    skipped_artifacts += 1;
                    push_issue("warning", p.file_name().unwrap().to_string_lossy().into_owned(), r.clone());
                }
                if skipped_artifacts == 0 {
                    unlock_guard.disarm();
                }
            }
            "recycle" => {
                let (_, failed) = delete_paths_safely(&artifacts, false, false)?;
                for (p, r) in &failed {
                    skipped_artifacts += 1;
                    push_issue("locked", p.file_name().unwrap().to_string_lossy().into_owned(), r.clone());
                }
                if skipped_artifacts == 0 {
                    unlock_guard.disarm();
                }
            }
            "permanent" => {
                let (_, failed) = delete_paths_safely(&artifacts, true, confirmed_permanent)?;
                for (p, r) in &failed {
                    skipped_artifacts += 1;
                    push_issue("error", p.file_name().unwrap().to_string_lossy().into_owned(), r.clone());
                }
                if skipped_artifacts == 0 {
                    unlock_guard.disarm();
                }
            }
            _ => {
                // "keep" — leave `.zpaq` artifacts intact (and re-locked if previously locked).
            }
        }

        let counts = WorkflowCounts {
            total: active_rels.len(),
            processed: active_rels.len(),
            reclaimed: artifacts.len().saturating_sub(skipped_artifacts),
            skipped: skipped_artifacts,
            ..Default::default()
        };
        set_counts(counts.clone());

        let msg = match unpack_mode {
            "backup" => format!(
                "已完整还原 {} 个文件，并将旧归档分卷备份至 {}",
                active_rels.len(),
                backup_path_out
                    .as_ref()
                    .map(|p| p.display().to_string())
                    .unwrap_or_default()
            ),
            "keep" => format!(
                "已完整还原 {} 个文件并解除归档态，旧 .zpaq 分卷已按要求暂留在项目根目录",
                active_rels.len()
            ),
            _ => format!(
                "已完整还原 {} 个文件并{}{}个归档分卷{}",
                active_rels.len(),
                if unpack_mode == "permanent" { "永久删除 " } else { "回收 " },
                artifacts.len().saturating_sub(skipped_artifacts),
                if skipped_artifacts > 0 {
                    format!("（有 {skipped_artifacts} 个分卷未能移走，已安全记录可后续回收）")
                } else {
                    String::new()
                }
            ),
        };

        let snap = finish_workflow(
            if skipped_artifacts > 0 { "warning" } else { "succeeded" },
            &msg,
            Some(NextActionHint {
                message: if skipped_artifacts > 0 || unpack_mode == "keep" {
                    "旧归档分卷仍在根目录，核对无误后可通过「回收残留归档」清理".to_owned()
                } else {
                    "项目已恢复为普通文件夹，所有文件均在本地可直接编辑".to_owned()
                },
                action: if skipped_artifacts > 0 || unpack_mode == "keep" {
                    "leftover".to_owned()
                } else {
                    String::new()
                },
                label: if skipped_artifacts > 0 || unpack_mode == "keep" {
                    "处理残留归档".to_owned()
                } else {
                    String::new()
                },
            }),
        );
        Ok(json!({
            "message": msg,
            "count": active_rels.len(),
            "backupPath": backup_path_out,
            "counts": counts,
            "snapshot": snap,
        }))
    })();

    if let Err(ref e) = run {
        finish_workflow(
            "failed",
            e.to_string(),
            Some(NextActionHint {
                message: "退出归档已中止，原有归档与本地文件均未受损".to_owned(),
                action: String::new(),
                label: String::new(),
            }),
        );
    }
    run
}

/// Clean verified leftover `.zpaq` artifacts after a completed `unpack`.
pub fn execute_leftover(
    root: &Path,
    permanent: bool,
    confirmed_permanent: bool,
    auto_unmount: bool,
) -> Result<Value> {
    let project_name = root
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    begin_workflow(
        "leftover",
        "核对并清理残留归档分卷",
        &project_name,
        &root.to_string_lossy(),
        &[
            ("verify", "核对残留分卷哈希与还原记录"),
            ("compare", "比对已还原文件与归档内容一致性"),
            ("delete", if permanent { "永久删除残留归档分卷" } else { "将残留归档分卷移入回收站" }),
        ],
    );

    let run = (|| -> Result<Value> {
        ensure_not_mounted(root, auto_unmount)?;
        let meta = read_catalog(root)?;
        if !meta["archive"].is_null() || !meta["restoredArchive"].is_object() {
            return Err("没有已还原的归档记录，禁止清理未知 .zpaq 文件".into());
        }
        let name = meta["restoredArchive"]["archiveFileName"]
            .as_str()
            .ok_or("还原记录缺少归档文件名")?;
        let (target, artifacts) = volumes(root, name)?;
        if artifacts.is_empty() {
            return Err("项目目录中已不存在残留归档文件".into());
        }

        activate_step(0, "正在核对残留归档分卷哈希…");
        for p in &artifacts {
            let key = p.file_name().unwrap().to_string_lossy();
            if meta["restoredFiles"][key.as_ref()] != json!(sha256_file_bytes(p)?) {
                return Err(format!("残留归档分卷 {key} 已被修改，取消清理").into());
            }
        }

        activate_step(1, "正在核对已还原文件与归档内容完全一致…");
        let stage = create_same_drive_staging(root)?;
        engine::extract_all_to_stage(&target, stage.path(), true, false)?;
        let records = listed(&meta);
        for rel in records.keys() {
            let live = root.join(rel);
            let staged = stage.path().join(rel);
            if !live.is_file() || !staged.is_file() || sha256_file_bytes(&live)? != sha256_file_bytes(&staged)? {
                return Err(format!("文件 {rel} 已在本地修改或缺失，为防止丢失历史备份已取消清理").into());
            }
        }

        activate_step(2, "核对通过，正在清理残留归档分卷…");
        let mut unlock_guard = super::lock::TempUnlockGuard::acquire(root, name, true)?;
        let (deleted, failed) = delete_paths_safely(&artifacts, permanent, confirmed_permanent)?;
        if failed.is_empty() {
            unlock_guard.disarm();
        }
        for (p, r) in &failed {
            push_issue("locked", p.file_name().unwrap().to_string_lossy().into_owned(), r.clone());
        }
        if deleted.is_empty() && !failed.is_empty() {
            return Err(failed[0].1.clone().into());
        }

        let msg = format!(
            "已安全{} {} 个残留归档分卷",
            if permanent { "永久删除" } else { "回收" },
            deleted.len()
        );
        let snap = finish_workflow(
            if failed.is_empty() { "succeeded" } else { "warning" },
            &msg,
            None,
        );
        Ok(json!({ "message": msg, "deletedCount": deleted.len(), "snapshot": snap }))
    })();

    if let Err(ref e) = run {
        finish_workflow("failed", e.to_string(), None);
    }
    run
}

/// Inspect or prune unreferenced orphan thumbnails inside `.filelane/thumbs/`.
pub fn execute_orphan_thumbs(root: &Path, prune: bool) -> Result<Value> {
    let meta = read_catalog(root)?;
    let scanned = scan(root, false)?;
    let mut active_files: Vec<Value> = listed(&meta).into_values().collect();
    if let Some(arr) = scanned["files"].as_array() {
        for f in arr {
            active_files.push(f.clone());
        }
    }
    let orphans = find_orphan_thumbs(root, &active_files)?;
    let total_bytes: u64 = orphans.iter().map(|(_, s)| *s).sum();
    if !prune {
        return Ok(json!({
            "orphans": orphans.iter().map(|(p, s)| json!({ "relPath": p, "size": s })).collect::<Vec<_>>(),
            "count": orphans.len(),
            "bytes": total_bytes,
        }));
    }
    let thumbs_root = root.join(".filelane/thumbs");
    let mut removed = 0usize;
    for (rel, _) in &orphans {
        let p = thumbs_root.join(rel);
        if p.is_file() && fs::remove_file(&p).is_ok() {
            removed += 1;
        }
    }
    prune_empty_subdirs(&thumbs_root);
    Ok(json!({
        "message": format!("已清理 {removed} 张过期缩略图"),
        "removed": removed,
        "bytes": total_bytes,
    }))
}

pub fn build_readable_thumb_for_scan(base: &Path, item: &Value) -> (String, String) {
    let rel = item["relPath"].as_str().unwrap_or_default();
    let size = item["size"].as_u64().unwrap_or(0);
    let mtime_ms = entry_mtime_ms(item);
    let key = compute_thumb_key(rel, size, mtime_ms);
    let readable = build_readable_thumb_rel_path(rel, &key, "jpg", Some(base));
    (key, readable)
}
