//! Stage a ZPAQ backup transaction outside the sync root. Old parts are held
//! read-only throughout packing. A durable redo record covers the multi-file
//! publish; only the last rename advances the visible catalog.
use super::*;
#[path = "publish.rs"]
mod publication;
use crate::plugins::project_library::archive::{lock, thumbs};

#[derive(Serialize, Deserialize)]
pub(super) struct Job {
    archive: String,
    pub(super) stage: PathBuf,
    original: BTreeMap<String, (u64, u64)>,
    #[serde(default)]
    old_tokens: BTreeMap<String, String>,
    outputs: Vec<Output>,
    edits: BTreeMap<String, Change>,
}

#[derive(Serialize, Deserialize)]
struct Output {
    name: String,
    old: Option<String>,
    new: String,
}

#[derive(Serialize, Deserialize)]
pub(super) struct Change {
    pub sig: (u64, u64),
    pub sha: String,
}

fn part_name(path: &Path) -> Result<String> {
    Ok(path
        .file_name()
        .and_then(|v| v.to_str())
        .ok_or("无效的归档文件名")?
        .to_owned())
}

fn guard(root: &Path, files: &[PathBuf]) -> Result<()> {
    if engine::is_mounted(root) {
        return Err("只读挂载中，卸载后自动重试".into());
    }
    let status = lock::inspect_project_lock(root, files);
    if (cfg!(windows) && !status.supported) || status.locked || status.unknown || status.partial {
        return Err("归档有防删锁或权限无法核实，已保留本地修改".into());
    }
    conflicts::require_clear(root, &lock_paths::catalog_for_lock(root)?)
}

fn hash(path: &Path) -> Result<String> {
    let mut src = conflicts::open_local(path, false)?;
    let mut digest = Sha256::new();
    io::copy(&mut src, &mut digest)?;
    Ok(format!("{:x}", digest.finalize()))
}

const MANIFEST: &str = ".filelane/archive.json";

pub(super) fn prepare(
    root: &Path,
    work: &Path,
    revision: &str,
    edits: BTreeMap<String, Change>,
    tracked: &BTreeMap<String, Tracked>,
) -> Result<Job> {
    let meta = catalog::read_catalog(root)?;
    let header = &meta["archive"];
    if header["mode"] != "archived" || meta["catalogOutOfSync"] == true {
        return Err("原归档尚未就绪或被外部修改，已暂停自动更新".into());
    }
    let name = header["archiveFileName"].as_str().ok_or("找不到原归档")?;
    let (target, files) = catalog::volumes(root, name)?;
    guard(root, &files)?;
    let count = header["volumeCount"].as_u64().ok_or("缺少分卷数")?;
    catalog::check_volumes(&files, count, name)?;
    if target == root.join(name) || header["archiveLayout"] != "backup-chunk" {
        return Err("自动更新仅支持 FileLane 分卷归档，原有单文件归档已保留".into());
    }
    let stem = &name[..name.len() - 5];
    let index = format!("{stem}_00000000_backup.index");
    let txt = format!("{stem}_00000000_backup.txt");
    if !files.contains(&root.join(&index))
        || !files.contains(&root.join(&txt))
        || files.len() as u64 != count + 2
    {
        return Err("分卷或备份索引不完整，等待同步后重试".into());
    }
    let stage = tempfile::tempdir_in(work)?;
    let dir = stage.path();
    let mut original = BTreeMap::new();
    let mut old_tokens = BTreeMap::new();
    let mut handles = Vec::new();
    let mut combined = Vec::new();
    let mut hashes = BTreeMap::new();
    for src in &files {
        let part = part_name(src)?;
        let dest = dir.join(&part);
        handles.push(conflicts::open_local(src, false)?);
        original.insert(part.clone(), stamp(src)?);
        if part == index || part == txt {
            hashes.insert(part, hash(src)?);
            catalog::copy_new(src, &dest)?;
            combined.push(dest);
        } else {
            old_tokens.insert(part, change_token(src)?);
            // Never hard-link a cloud placeholder. An exclusive read share
            // on the actual volume forbids the engine from truncating it.
            #[cfg(windows)]
            std::os::windows::fs::symlink_file(src, &dest)
                .map_err(|e| format!("无法建立临时分卷引用，请检查 Windows 开发者模式：{e}"))?;
            #[cfg(not(windows))]
            std::os::unix::fs::symlink(src, &dest)?;
            combined.push(src.clone());
        }
    }
    let mut overlay: Value = serde_json::from_slice(&fs::read(root.join(MANIFEST))?)?;
    if tx::catalog_revision(root)?.as_deref() != Some(revision)
        || header["volumesDigest"] != catalog::compute_volumes_digest(&files)
    {
        return Err("准备更新期间归档发生变化，已暂停".into());
    }
    let project = part_name(root)?;
    let mut groups = meta["groups"].as_array().cloned().unwrap_or_default();
    let mut records = BTreeMap::new();
    let mut removed = catalog::removed_path_set(&meta);
    for (rel, change) in &edits {
        let key = format!("{project}/{rel}");
        let src = source(work, &key, tracked.get(&key).ok_or("没有该工作文件")?)?;
        let dst = dir.join(rel);
        if !catalog::safe(rel) || existing_library_path(&dst)? {
            return Err("工作文件与归档分卷同名".into());
        }
        make_dirs(dst.parent().ok_or("缺少文件目录")?)?;
        let ms = change.sig.1 / 1_000_000;
        let _read = conflicts::open_local(&src, false)?;
        catalog::copy_new_with_mtime(&src, &dst, Some(ms))?;
        if stamp(&src)? != change.sig || hash(&dst)? != change.sha {
            return Err("文件仍在保存，稍后自动重试".into());
        }
        records.insert(
            rel.clone(),
            json!({"relPath":rel,"size":change.sig.0,"mtimeMs":ms,"sha256":change.sha,
             "thumbKey":thumbs::compute_thumb_key(rel,change.sig.0,ms)}),
        );
        removed.remove(rel);
    }
    let batch: Vec<_> = edits.keys().cloned().collect();
    engine::pack_increment(
        dir,
        name,
        header["chunkSizeGb"]
            .as_f64()
            .unwrap_or(8.)
            .clamp(0.25, 1024.),
        header["compressionMethod"].as_str().unwrap_or(""),
        &batch,
    )?;
    let archive = dir.join(part_name(&target)?);
    let readback = tempfile::tempdir_in(work)?;
    for (i, (rel, change)) in edits.iter().enumerate() {
        let dst = readback.path().join(i.to_string());
        engine::extract_exact_file(&archive, rel, readback.path(), &dst)?;
        if hash(&dst)? != change.sha {
            return Err(format!("{rel} 增量回读不一致，未发布").into());
        }
    }
    let mut outputs = Vec::new();
    let mut next = count + 1;
    loop {
        let part = format!("{stem}_{next:08}.zpaq");
        let path = dir.join(&part);
        if !existing_library_path(&path)? {
            break;
        }
        outputs.push(Output {
            name: part,
            old: None,
            new: hash(&path)?,
        });
        combined.push(path);
        next += 1;
    }
    if outputs.is_empty() {
        return Err("没有生成新的增量分卷，未修改原归档".into());
    }
    for part in [index, txt] {
        let new = hash(&dir.join(&part))?;
        let old = hashes.remove(&part);
        if old.as_ref() == Some(&new) {
            return Err("归档索引未更新".into());
        }
        outputs.push(Output {
            name: part,
            old,
            new,
        });
    }
    let updated = &mut overlay["archive"];
    updated["volumeCount"] = json!(next - 1);
    updated["archiveBytes"] = json!(
        combined
            .iter()
            .map(|p| p.metadata().map(|m| m.len()))
            .collect::<io::Result<Vec<_>>>()?
            .iter()
            .sum::<u64>()
    );
    updated["versions"] = json!(header["versions"].as_u64().unwrap_or(1) + 1);
    updated["archivedAt"] = json!(catalog::now_ms());
    updated["volumesDigest"] = json!(catalog::compute_volumes_digest(&combined));
    let fields = updated.as_object_mut().ok_or("无效归档清单")?;
    for field in ["lockStatus", "protectedLock", "verifiedAt"] {
        fields.remove(field);
    }
    let mut seen = BTreeSet::new();
    for group in &mut groups {
        if let Some(files) = group["files"].as_array_mut() {
            for entry in files {
                if let Some(rel) = entry["relPath"].as_str().map(str::to_owned) {
                    if let Some(fields) = records.get(&rel).and_then(Value::as_object) {
                        for (k, v) in fields {
                            entry[k] = v.clone();
                        }
                        seen.insert(rel);
                    }
                }
            }
        }
    }
    let extra: Vec<_> = records
        .into_iter()
        .filter(|(rel, _)| !seen.contains(rel))
        .map(|(_, v)| v)
        .collect();
    if !extra.is_empty() {
        if let Some(files) = groups.first_mut().and_then(|g| g["files"].as_array_mut()) {
            files.extend(extra);
        } else {
            groups.push(json!({"files":extra}));
        }
    }
    // Remove device-only extraction fingerprints for entries replaced by the new archived version.
    if let Some(items) = overlay["archive"]
        .get_mut("extractedFiles")
        .and_then(Value::as_array_mut)
    {
        items.retain(|v| {
            v["relPath"]
                .as_str()
                .is_none_or(|rel| !edits.contains_key(rel))
        });
    }
    overlay["groups"] = json!(groups);
    overlay["removedPaths"] = json!(removed);
    // Verify every active member of the combined archive, not just the changed files.
    catalog::stamp_verified(&mut overlay, &engine::list_archive_entries(dir, &archive)?)?;
    catalog::store_catalog(dir, &overlay)?;
    outputs.push(Output {
        name: MANIFEST.into(),
        old: Some(revision.to_owned()),
        new: hash(&dir.join(MANIFEST))?,
    });

    // Retain only finished outputs on a retry, never the input copies or links.
    let ready = tempfile::Builder::new()
        .prefix(".append-")
        .tempdir_in(work)?;
    catalog::ensure_safe_dir(&ready.path().join(".filelane"))?;
    for out in &outputs {
        let dest = ready.path().join(&out.name);
        fs::rename(dir.join(&out.name), &dest)?;
        fs::OpenOptions::new().write(true).open(&dest)?.sync_all()?;
    }
    Ok(Job {
        archive: name.into(),
        stage: ready.keep(),
        original,
        old_tokens,
        outputs,
        edits,
    })
}

pub(super) fn might_be_unpublished(job: &Job) -> bool {
    // This cheap condition ONLY governs whether to show Review. Actual withdrawal
    // requires a fresh full check of the journal and all hashes on explicit confirmation.
    job.outputs.iter().enumerate().all(|(i, o)| {
        job.stage.join(&o.name).is_file() && !job.stage.join(format!("previous-{i}")).exists()
    })
}

pub(super) fn not_started(work: &Path, job: &Job) -> Result<bool> {
    publication::not_started(work, job)
}

pub(super) fn update(
    file: &Path,
    library: &Path,
    project: &str,
    state: &mut State,
) -> Result<bool> {
    let root = library.join(project);
    let lock = tx::project_lock(&root);
    let _guard = lock.try_write().map_err(|_| "项目正在使用，稍后自动重试")?;
    lock_paths::check_root(&root)?;
    let prefix = format!("{project}/");
    if !state.jobs.contains_key(project) {
        let mut edits = BTreeMap::new();
        let mut changed = false;
        let mut waiting = false;
        for (key, item) in state
            .files
            .iter_mut()
            .filter(|(k, _)| k.starts_with(&prefix))
        {
            let rel = &key[prefix.len()..];
            if !catalog::safe(key) {
                return Err("工作文件路径无效".into());
            }
            let src = source(&state.work, key, item)?;
            conflicts::local_file(&src)?;
            let sig = stamp(&src)?;
            let token = change_token(&src)?;
            if sig == item.saved && item.change_token.as_ref() == Some(&token) {
                changed |= item.pending.take().is_some();
                continue;
            }
            // Legacy/reviewed records have no cached token. A single content read
            // bootstraps it; idle ticks thereafter inspect metadata, never TB of payload.
            if item.pending.is_none()
                && sig == item.saved
                && item.change_token.is_none()
                && hash(&src)? == item.digest
            {
                item.change_token = Some(token);
                changed = true;
                continue;
            }
            if item.pending != Some(sig) {
                item.pending = Some(sig);
                changed = true;
                waiting = true;
                continue;
            }
            let sha = hash(&src)?;
            if item.digest == sha {
                item.saved = sig;
                item.change_token = Some(token);
                item.pending = None;
                changed = true;
            } else {
                edits.insert(rel.to_owned(), Change { sig, sha });
            }
        }
        if changed {
            save(file, state)?;
        }
        let revision = state
            .revisions
            .get(project)
            .ok_or("请重新确认原归档后启用自动更新")?;
        if tx::catalog_revision(&root)?.as_ref() != Some(revision) {
            return Err("其他设备已更新归档清单，请核对后合并，本地修改已保留".into());
        }
        for (key, item) in state.files.iter().filter(|(k, _)| k.starts_with(&prefix)) {
            if base_stamp(&root, &key[prefix.len()..])? != item.base
                || live_token(&root, &key[prefix.len()..])? != item.base_token
            {
                return Err("同步目录的原文件已变化，已暂停自动更新".into());
            }
        }
        if edits.is_empty() || waiting {
            return Ok(false);
        }
        let job = prepare(&root, &state.work, revision, edits, &state.files)?;
        state.jobs.insert(project.to_owned(), job);
        save(file, state)?;
    }
    check_writer(library, state, false)?;
    let job = &state.jobs[project];
    let visible = tx::catalog_revision(&root)?;
    let marker = job.outputs.last().ok_or("事务缺少提交清单")?;
    if visible.is_some()
        && visible.as_ref() != marker.old.as_ref()
        && visible.as_ref() != Some(&marker.new)
    {
        return Err(
            "其他设备在提交前更新了归档；工作文件与已准备的本机增量仍被保留，请核对".into(),
        );
    }
    if visible.as_ref() != Some(&marker.new) {
        for (key, item) in state.files.iter().filter(|(k, _)| k.starts_with(&prefix)) {
            if live_token(&root, &key[prefix.len()..])? != item.base_token {
                return Err(
                    "发布前同步目录的源文件发生变化，本地工作文件和待提交增量均已保留".into(),
                );
            }
        }
    }
    publication::publish(&root, &state.work, job)?;
    let revision = job.outputs.last().ok_or("缺少提交清单")?.new.clone();
    for (key, item) in state
        .files
        .iter_mut()
        .filter(|(k, _)| k.starts_with(&prefix))
    {
        let rel = &key[prefix.len()..];
        if let Some(edit) = job.edits.get(rel) {
            item.saved = edit.sig;
            item.pending = None;
            item.digest = edit.sha.clone();
            item.change_token = None; // Never mark concurrent post-pack edits as published.
        }
        if !existing_library_path(&root.join(rel))? {
            item.base = base_stamp(&root, rel)?;
        }
    }
    state.revisions.insert(project.into(), revision);
    state.last = Some(catalog::now_ms());
    let finished = state.jobs.remove(project).ok_or("缺少提交记录")?;
    save(file, state)?;
    publication::cleanup(&finished);
    Ok(true)
}
