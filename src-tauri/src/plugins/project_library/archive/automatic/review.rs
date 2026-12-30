//! Explicit, three-way review of an externally changed archive. Never replace or
//! delete a working file. Choosing the remote version switches the tracked path
//! to a freshly extracted copy; the previous path stays unchanged for recovery.
use super::*;

struct Row {
    key: String,
    rel: String,
    local: PathBuf,
    local_sha: Option<String>,
    remote_sha: Option<String>,
    remote: Option<PathBuf>,
    status: &'static str,
}

fn classify(base: &str, local: Option<&str>, remote: Option<&str>) -> &'static str {
    match (local, remote) {
        (None, _) | (_, None) => "missing",
        (Some(local), Some(remote)) if local == remote || remote == base => "unchanged",
        (Some(local), Some(_)) if local == base => "remote",
        _ => "both",
    }
}

fn digest(file: &fs::File) -> Result<String> {
    let mut input = file.try_clone()?;
    let mut sha = Sha256::new();
    io::copy(&mut input, &mut sha)?;
    Ok(format!("{:x}", sha.finalize()))
}

struct Snapshot {
    revision: String,
    base: String,
    rows: Vec<Row>,
    deferred_stage: Option<PathBuf>,
    // Hold every original object that was inspected, so an editor or sync client
    // cannot modify it in between the review and local state commit on Windows.
    _guards: Vec<fs::File>,
}

fn snapshot(state: &State, root: &Path, staged: &Path) -> Result<Snapshot> {
    lock_paths::check_root(root)?;
    let project = root
        .file_name()
        .and_then(|v| v.to_str())
        .filter(|v| catalog::safe(v))
        .ok_or("项目名称无效")?;
    let deferred_stage = if let Some(job) = state.jobs.get(project) {
        match append::not_started(&state.work, job) {
            Ok(true) => Some(job.stage.clone()),
            Ok(false) => return Err(format!(
                "该项目的增量提交已开始发布，不能自动采用他处基线；本地文件与暂存目录已保留，需先核对：{}",
                job.stage.display()
            ).into()),
            Err(e) => return Err(format!(
                "无法确认原增量提交是否已开始，已暂停采用。本地文件与暂存目录已保留：{} · {e}",
                job.stage.display()
            ).into()),
        }
    } else {
        None
    };
    let base = state
        .revisions
        .get(project)
        .ok_or("没有可对比的本机归档基线")?
        .clone();
    let mut guards = vec![conflicts::open_local(
        &root.join(".filelane/archive.json"),
        false,
    )?];
    let revision = tx::catalog_revision(root)?.ok_or("远端归档清单尚未就绪")?;
    if revision == base {
        return Err("原归档清单没有变化，无需采用其他设备基线".into());
    }
    let meta = catalog::read_catalog(root)?;
    let header = &meta["archive"];
    if header["mode"] != "archived"
        || header["archiveLayout"] != "backup-chunk"
        || meta["catalogOutOfSync"] == true
    {
        return Err("其他设备的清单与完整分卷尚未一致，请等待同步完成".into());
    }
    conflicts::require_clear(root, &meta)?;
    let name = header["archiveFileName"].as_str().ok_or("归档文件名无效")?;
    let (target, artifacts) = catalog::volumes(root, name)?;
    let count = header["volumeCount"].as_u64().ok_or("缺少分卷数")?;
    catalog::check_volumes(&artifacts, count, name)?;
    let stem = &name[..name.len() - 5];
    if target == root.join(name)
        || artifacts.len() as u64 != count + 2
        || !artifacts.contains(&root.join(format!("{stem}_00000000_backup.index")))
        || !artifacts.contains(&root.join(format!("{stem}_00000000_backup.txt")))
        || header["volumesDigest"] != catalog::compute_volumes_digest(&artifacts)
    {
        return Err("分卷或索引尚未完整同步，不能采用当前基线".into());
    }
    for path in &artifacts {
        guards.push(conflicts::open_local(path, false)?);
    }
    let records = catalog::listed(&meta);
    let removed = catalog::removed_path_set(&meta);
    let mut rows = Vec::new();
    let prefix = format!("{project}/");
    for (key, item) in state.files.iter().filter(|(k, _)| k.starts_with(&prefix)) {
        let rel = &key[prefix.len()..];
        if !catalog::safe(key) {
            return Err("工作文件路径无效".into());
        }
        let local = source(&state.work, key, item)?;
        let local_sha = if existing_library_path(&local)? {
            let handle = conflicts::open_local(&local, false)?;
            let sha = digest(&handle)?;
            guards.push(handle);
            Some(sha)
        } else {
            None
        };
        let (remote, remote_sha) = if let Some(rec) =
            records.get(rel).filter(|_| !removed.contains(rel))
        {
            let dest = staged.join(key);
            make_dirs(dest.parent().ok_or("缺少审核目录")?)?;
            engine::extract_exact_file(&target, rel, staged, &dest)?;
            let remote_file = conflicts::open_local(&dest, false)?;
            let sha = digest(&remote_file)?;
            if Some(remote_file.metadata()?.len()) != rec["size"].as_u64()
                || rec["sha256"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .is_some_and(|s| !s.eq_ignore_ascii_case(&sha))
            {
                return Err(format!("{rel} 远端提取内容与清单不一致").into());
            }
            // If a real file coexists at the sync root, do not silently choose
            // between that independently editable object and the archived version.
            let live = root.join(rel);
            if existing_library_path(&live)? {
                let handle = conflicts::open_local(&live, false)?;
                if digest(&handle)? != sha {
                    return Err(
                        format!("{rel} 同步目录内的原文件与归档内容不同，请先核对二者").into(),
                    );
                }
                guards.push(handle);
            }
            (Some(dest), Some(sha))
        } else {
            if existing_library_path(&root.join(rel))? {
                return Err(format!("{rel} 已从归档移除，但同步目录内仍有原文件，请先核对").into());
            }
            (None, None)
        };
        let status = classify(&item.digest, local_sha.as_deref(), remote_sha.as_deref());
        // Even "unchanged" can converge from independent edits. Adopting the
        // current remote digest will correctly remove the pending work in that case.
        rows.push(Row {
            key: key.clone(),
            rel: rel.into(),
            local,
            local_sha,
            remote_sha,
            remote,
            status,
        });
    }
    if rows.is_empty() {
        return Err("此项目没有本机跟踪的工作文件".into());
    }
    if tx::catalog_revision(root)?.as_ref() != Some(&revision)
        || catalog::compute_volumes_digest(&catalog::volumes(root, name)?.1)
            != header["volumesDigest"]
    {
        return Err("审核期间同步目录发生变化，请稍后重新审核".into());
    }
    Ok(Snapshot {
        revision,
        base,
        rows,
        deferred_stage,
        _guards: guards,
    })
}

fn local_key(work: &Path, root: &Path, key: &str) -> Result<String> {
    let prefix = root.strip_prefix(work)?.to_str().ok_or("审核目录无效")?;
    let value = format!("{prefix}/{key}");
    if !catalog::safe(&value) {
        return Err("审核工作文件路径无效".into());
    }
    Ok(value)
}

fn stage(work: &Path) -> Result<tempfile::TempDir> {
    Ok(tempfile::Builder::new()
        .prefix(".review-current-")
        .rand_bytes(16)
        .tempdir_in(work)?)
}

pub(crate) fn review(config: &Path, root: &Path) -> Result<Value> {
    let library = root.parent().ok_or("无项目库")?;
    let file = state_file(config, library);
    let lock = tx::project_lock(&file);
    let _state_guard = lock.write().map_err(|_| "工作区忙")?;
    let state = current(&file, library)?;
    check_writer(library, &state, false)?;
    let lock = tx::project_lock(root);
    let _project_guard = lock.try_read().map_err(|_| "项目正在使用，稍后审核")?;
    let ready = stage(&state.work)?;
    let snap = snapshot(&state, root, ready.path())?;
    let mut files = Vec::new();
    let mut keep = false;
    for row in &snap.rows {
        // Keep only changed, explicitly reviewed remote files for user preview.
        // Avoid retaining a full set of unchanged work files on every review.
        let remote_path = if row.status != "unchanged" {
            if let (Some(path), Some(sha)) = (&row.remote, &row.remote_sha) {
                // The same explicit review does not create another copy every
                // time a panel opens. If an operator edited a previous preview,
                // retain it as-is and return this new verified snapshot instead.
                let tag = format!(
                    "{:x}",
                    Sha256::digest(format!("{}|{}|{}", snap.revision, row.key, sha))
                );
                let preview = state
                    .work
                    .join(format!(".review-preview-{tag}"))
                    .join(&row.key);
                let reused = if existing_library_path(&preview)? {
                    conflicts::open_local(&preview, false)
                        .and_then(|f| digest(&f))
                        .is_ok_and(|existing| &existing == sha)
                } else {
                    make_dirs(preview.parent().ok_or("缺少审核预览目录")?)?;
                    catalog::copy_new(path, &preview)?;
                    true
                };
                if reused {
                    fs::remove_file(path)?;
                    Some(preview)
                } else {
                    keep = true;
                    Some(path.clone())
                }
            } else {
                None
            }
        } else {
            if let Some(path) = &row.remote {
                fs::remove_file(path)?;
            }
            None
        };
        files.push(json!({
            "rel":row.rel, "status":row.status,
            "localPath":row.local, "remotePath":remote_path,
            "localSha":row.local_sha, "remoteSha":row.remote_sha,
            "localExists":row.local_sha.is_some(), "remoteExists":row.remote_sha.is_some()
        }));
    }
    // Explicitly produced review snapshots are ordinary copies outside sync.
    // Do not delete them behind an editor currently using the preview.
    if keep {
        let _ = ready.keep();
    }
    Ok(
        json!({"revision":snap.revision,"base":snap.base,"files":files,"deferredStage":snap.deferred_stage}),
    )
}

fn decision(row: &Row, choices: &Value) -> Result<&'static str> {
    if row.status == "unchanged" {
        // Remote may equal local even when the old base differed; the following
        // adoption establishes the verified digest without rewriting the file.
        return Ok("local");
    }
    let choice = choices
        .get(&row.rel)
        .ok_or_else(|| format!("{} 尚未选择本机或远端版本", row.rel))?;
    if !choice.is_object()
        || choice.get("localSha") != Some(&json!(row.local_sha))
        || choice.get("remoteSha") != Some(&json!(row.remote_sha))
    {
        return Err(format!("{} 的内容已变化，请重新审核", row.rel).into());
    }
    match choice["choice"].as_str() {
        Some("local") if row.local_sha.is_some() => Ok("local"),
        Some("remote") => Ok("remote"),
        _ => Err(format!("{} 选择无效（本机文件不存在时不能采用本机）", row.rel).into()),
    }
}

pub(crate) fn adopt(config: &Path, root: &Path, revision: &str, choices: &Value) -> Result<Value> {
    let library = root.parent().ok_or("无项目库")?;
    let file = state_file(config, library);
    let lock = tx::project_lock(&file);
    let _state_guard = lock.write().map_err(|_| "工作区忙")?;
    let mut state = current(&file, library)?;
    check_writer(library, &state, false)?;
    let lock = tx::project_lock(root);
    let _project_guard = lock.try_write().map_err(|_| "项目正在使用，稍后审核")?;
    let stage = stage(&state.work)?;
    let snap = snapshot(&state, root, stage.path())?;
    if snap.revision != revision {
        return Err("远端清单已变化，请重新审核".into());
    }
    let decisions = snap
        .rows
        .iter()
        .map(|row| decision(row, choices))
        .collect::<Result<Vec<_>>>()?;
    let mut preserved = Vec::new();
    let mut keep = false;
    for (row, decision) in snap.rows.iter().zip(decisions) {
        if decision == "remote" {
            if row.local_sha.is_some() {
                preserved.push(row.local.clone());
            }
            if row.remote_sha.is_none() {
                // Remote deletion is adopted only after explicit review.
                // The previous local file, if any, remains outside sync.
                state.files.remove(&row.key);
                continue;
            }
        }
        let item = state.files.get_mut(&row.key).ok_or("跟踪工作文件不存在")?;
        if decision == "remote" {
            let remote = row.remote.as_ref().ok_or("缺少远端文件")?;
            item.local_key = Some(local_key(&state.work, stage.path(), &row.key)?);
            fs::OpenOptions::new()
                .write(true)
                .open(remote)?
                .sync_all()?;
            item.saved = stamp(remote)?;
            keep = true;
        } else {
            item.saved = stamp(&row.local)?;
            if let Some(path) = &row.remote {
                fs::remove_file(path)?;
            }
        }
        item.digest = row.remote_sha.clone().unwrap_or_default();
        item.pending = None;
        item.change_token = None;
        item.base = base_stamp(root, &row.rel)?;
        item.base_token = live_token(root, &row.rel)?;
    }
    if tx::catalog_revision(root)?.as_ref() != Some(&snap.revision) {
        return Err("提交审核期间归档发生变化，未采用当前基线".into());
    }
    let project = root
        .file_name()
        .and_then(|v| v.to_str())
        .ok_or("项目名无效")?;
    state
        .revisions
        .insert(project.to_owned(), snap.revision.clone());
    // Only an entirely unstarted (no shared mutation) local staging job can
    // be deferred. Do not erase staging files: an older staged edit may no
    // longer match the editor's current local contents and still be valuable.
    if let Some(path) = &snap.deferred_stage {
        let job = state
            .jobs
            .get(project)
            .ok_or("原增量提交记录已变动，请重新审核")?;
        if &job.stage != path || !append::not_started(&state.work, job)? {
            return Err(format!(
                "原增量提交已开始，未采用新基线。暂存目录：{}",
                path.display()
            )
            .into());
        }
        state.jobs.remove(project);
    }
    // Keep the remote work directory *before* committing its new pointer.
    // After a crash the old file is still intact and the orphan is recoverable.
    if keep {
        let _ = stage.keep();
    }
    save(&file, &state)?;
    let mut result = summary(&state, library);
    result["revision"] = json!(snap.revision);
    result["preserved"] = json!(preserved);
    result["deferredStage"] = json!(snap.deferred_stage);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_three_way_content_and_missing() {
        assert_eq!(classify("old", Some("edit"), Some("old")), "unchanged");
        assert_eq!(classify("old", Some("old"), Some("incoming")), "remote");
        assert_eq!(classify("old", Some("local"), Some("incoming")), "both");
        assert_eq!(classify("old", Some("same"), Some("same")), "unchanged");
        assert_eq!(classify("old", None, Some("old")), "missing");
        assert_eq!(classify("old", Some("old"), None), "missing");
    }

    #[test]
    fn decisions_reject_stale_content_or_missing_local() {
        let mut row = Row {
            key: "project/file.txt".into(),
            rel: "file.txt".into(),
            local: PathBuf::new(),
            local_sha: Some("a".into()),
            remote_sha: Some("b".into()),
            remote: None,
            status: "both",
        };
        assert!(decision(&row, &json!({})).is_err());
        assert!(
            decision(
                &row,
                &json!({"file.txt":{"choice":"local","localSha":"old","remoteSha":"b"}})
            )
            .is_err()
        );
        assert_eq!(
            decision(
                &row,
                &json!({"file.txt":{"choice":"local","localSha":"a","remoteSha":"b"}})
            )
            .unwrap(),
            "local"
        );
        row.local_sha = None;
        row.status = "missing";
        assert!(
            decision(
                &row,
                &json!({"file.txt":{"choice":"local","localSha":null,"remoteSha":"b"}})
            )
            .is_err()
        );
        assert_eq!(
            decision(
                &row,
                &json!({"file.txt":{"choice":"remote","localSha":null,"remoteSha":"b"}})
            )
            .unwrap(),
            "remote"
        );
    }

    #[test]
    #[ignore = "requires installed zpaqfranz (isolated temporary archive)"]
    fn adopts_genuine_remote_append_and_preserves_old_local_files() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path();
        let cloud = dir.join("cloud");
        let library = cloud.join("Library");
        let root = library.join("Project");
        fs::create_dir_all(&root)?;
        TEST_ROOT.with(|p| *p.borrow_mut() = Some(cloud));
        let local = |request: Value| {
            super::super::super::execute(
                serde_json::from_value(request)?,
                &dir.join("cache"),
                &dir.join("config"),
            )
        };
        let remote = |request: Value| {
            super::super::super::execute(
                serde_json::from_value(request)?,
                &dir.join("remote-cache"),
                &dir.join("remote-config"),
            )
        };
        for rel in ["both.txt", "remote.txt", "local.txt"] {
            fs::write(root.join(rel), b"base content")?;
        }
        local(json!({"action":"pack","path":root,"chunk":0.25,"sequential":true}))?;
        for rel in ["both.txt", "remote.txt", "local.txt"] {
            fs::remove_file(root.join(rel))?;
        }
        let old_part = fs::read(root.join("Project_00000001.zpaq"))?;
        local(json!({"action":"setSyncMode","path":library,"syncMode":"auto"}))?;
        let open = |rel: &str| -> Result<PathBuf> {
            Ok(PathBuf::from(
                local(json!({"action":"autoEdit","path":root,"rel":rel}))?["path"]
                    .as_str()
                    .ok_or("缺少工作路径")?,
            ))
        };
        let both = open("both.txt")?;
        let remote_old = open("remote.txt")?;
        let local_edit = open("local.txt")?;
        fs::write(&both, b"work computer edit")?;
        fs::write(&local_edit, b"only work computer edit")?;
        // A completed local packing stage is persisted, but publication has not
        // started. An external device advances its archive before our first move.
        let state_path = state_file(&dir.join("config"), &library);
        let mut state = load(&state_path)?;
        let edits = BTreeMap::from([(
            "both.txt".into(),
            append::Change {
                sig: stamp(&both)?,
                sha: catalog::sha256_file_hex(&both)?,
            },
        )]);
        let job = append::prepare(
            &root,
            &state.work,
            &state.revisions["Project"],
            edits,
            &state.files,
        )?;
        let old_stage = job.stage.clone();
        let staged_manifest = fs::read(old_stage.join(".filelane/archive.json"))?;
        assert!(append::not_started(&state.work, &job)?);
        state.jobs.insert("Project".into(), job);
        save(&state_path, &state)?;
        // Simulate a separate device modifying the synchronized archive.
        fs::write(root.join("both.txt"), b"other computer edit")?;
        fs::write(root.join("remote.txt"), b"only other computer edit")?;
        remote(json!({"action":"append","path":root,"chunk":0.25,"sequential":true}))?;
        fs::remove_file(root.join("both.txt"))?;
        fs::remove_file(root.join("remote.txt"))?;

        let review_again = || local(json!({"action":"autoReview","path":root}));
        let selection = |report: &Value| {
            let mut choices = serde_json::Map::new();
            for row in report["files"].as_array().unwrap() {
                if row["status"] == "unchanged" {
                    continue;
                }
                choices.insert(
                    row["rel"].as_str().unwrap().into(),
                    json!({
                        "choice":if row["rel"] == "both.txt" {"local"} else {"remote"},
                        "localSha":row["localSha"],
                        "remoteSha":row["remoteSha"],
                    }),
                );
            }
            Value::Object(choices)
        };
        let adopt_report = |report: &Value| {
            local(json!({
                "action":"autoAdopt","path":root,"rel":report["revision"],"annotations":selection(report)
            }))
        };
        let review = review_again()?;
        assert_eq!(review["deferredStage"], json!(old_stage));
        assert!(load(&state_path)?.jobs.contains_key("Project"));
        let row = |rel: &str| {
            review["files"]
                .as_array()
                .unwrap()
                .iter()
                .find(|row| row["rel"] == rel)
                .unwrap()
        };
        assert_eq!(row("both.txt")["status"], "both");
        assert_eq!(row("remote.txt")["status"], "remote");
        assert_eq!(row("local.txt")["status"], "unchanged");
        let remote_preview = PathBuf::from(row("both.txt")["remotePath"].as_str().unwrap());
        assert_eq!(fs::read(&remote_preview)?, b"other computer edit");
        let fresh_panel = review_again()?;
        let same_preview = fresh_panel["files"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["rel"] == "both.txt")
            .unwrap();
        assert_eq!(same_preview["remotePath"], json!(remote_preview));
        fs::write(&both, b"late work computer edit")?;
        assert!(adopt_report(&review).is_err());
        assert!(load(&state_path)?.jobs.contains_key("Project"));
        assert_eq!(
            fs::read(old_stage.join(".filelane/archive.json"))?,
            staged_manifest
        );
        let current = review_again()?;
        let adopted = adopt_report(&current)?;
        assert_eq!(adopted["deferredStage"], json!(old_stage));
        assert!(!load(&state_path)?.jobs.contains_key("Project"));
        assert_eq!(
            fs::read(old_stage.join(".filelane/archive.json"))?,
            staged_manifest
        );
        assert!(
            adopted["preserved"]
                .as_array()
                .unwrap()
                .iter()
                .any(|p| p == &json!(remote_old))
        );
        assert_eq!(fs::read(&remote_old)?, b"base content");
        let remote_new = open("remote.txt")?;
        assert_ne!(remote_old, remote_new);
        assert_eq!(fs::read(&remote_new)?, b"only other computer edit");
        assert_eq!(fs::read(&both)?, b"late work computer edit");
        assert_eq!(fs::read(&remote_preview)?, b"other computer edit");
        assert_eq!(open("both.txt")?, both);
        assert_eq!(fs::read(root.join("Project_00000001.zpaq"))?, old_part);
        let mut published = 0;
        for _ in 0..4 {
            published += local(json!({"action":"autoTick","path":library}))?["published"]
                .as_u64()
                .unwrap_or(0);
        }
        assert_eq!(published, 1);
        assert_eq!(
            fs::read(old_stage.join(".filelane/archive.json"))?,
            staged_manifest
        );
        assert_eq!(fs::read(root.join("Project_00000001.zpaq"))?, old_part);
        let read = |rel: &str| -> Result<Vec<u8>> {
            let result = remote(json!({"action":"preview","path":root,"rel":rel}))?;
            Ok(fs::read(result["path"].as_str().ok_or("无归档回读文件")?)?)
        };
        assert_eq!(read("both.txt")?, b"late work computer edit");
        assert_eq!(read("remote.txt")?, b"only other computer edit");
        assert_eq!(read("local.txt")?, b"only work computer edit");
        Ok(())
    }
}
