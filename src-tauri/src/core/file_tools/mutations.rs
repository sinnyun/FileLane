use super::*;
use rf_core::rename::{self, Mode, RenameItem, RenameSpec};
fn update(host: &BackendKernel, p: &Path, kind: FsChangeKind) {
    if let (Some(parent), Ok(service)) =
        (p.parent(), host.ctx().try_service::<IndexUpdateService>())
    {
        service.0.apply_fs_changes(
            &parent.to_string_lossy(),
            &[FsChangeEvent {
                kind,
                path: p.display().to_string(),
                entry: None,
            }],
        );
    }
}
pub(super) fn created(host: &BackendKernel, p: &Path) {
    update(host, p, FsChangeKind::Created);
}
fn change(src: &Path, dst: &Path) -> Value {
    json!({"from":src,"to":dst})
}
fn transfer(host: &BackendKernel, r: &Request, j: &Arc<Job>) -> Result<Value> {
    let src = r.path()?;
    let dir = &r.target;
    if !dir.is_absolute() || !dir.is_dir() {
        return Err("请选择有效目标目录".into());
    }
    let dst = dir.join(src.file_name().ok_or("不能移动卷根目录")?);
    let copy = r.mode == "copy";
    if !copy && r.mode != "move" {
        return Err("无效操作".into());
    }
    let input = src.symlink_metadata().map_err(err)?;
    let sources = &[src.to_owned()];
    fileops::refuse_into_own_folder(sources, dir).map_err(err)?;
    let mut replace = false;
    if let Ok(existing) = dst.symlink_metadata() {
        let same = src.canonicalize().map_err(err)? == dst.canonicalize().map_err(err)?
            || (src.components().next() == dst.components().next()
                && rf_win::usn::file_id(src)
                    .is_some_and(|id| Some(id) == rf_win::usn::file_id(&dst)));
        let can_replace = !same
            && input.is_file()
            && existing.is_file()
            && (existing.file_attributes() | input.file_attributes()) & 0x400 == 0;
        if r.query != "replace" || !can_replace {
            return Ok(json!({"conflict":true,"canReplace":can_replace,"text":dst}));
        }
        replace = true;
    }
    let mut moved = false;
    if !copy && !replace {
        match fileops::rename_no_replace(src, &dst) {
            Ok(()) => moved = true,
            Err(e) if e.raw_os_error() == Some(17) => {}
            Err(e) => return Err(err(e)),
        }
    }
    if !moved {
        let kind = if copy {
            fileops::Transfer::Copy
        } else {
            fileops::Transfer::Move
        };
        if !fastcopy::transfer(kind, sources, dir, j.tracker(replace)).map_err(err)? {
            return Err("传输已取消或发生冲突，请检查目标".into());
        }
    }
    if !dst.try_exists().map_err(err)? || (!copy && src.try_exists().map_err(err)?) {
        return Err("未完全传输，请检查源和目标目录".into());
    }
    created(host, &dst);
    if !copy {
        update(host, src, FsChangeKind::Removed)
    }
    Ok(json!({"changed":true,"newPath":dst,"changes":if copy{vec![]}else{vec![change(src,&dst)]}}))
}
fn category(p: &Path) -> String {
    let ext = p
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    match ext.as_str() {
        "jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp" | "svg" | "avif" | "heic" | "tiff" => {
            "图片"
        }
        "psd" | "psb" | "ai" | "fig" | "xd" | "cdr" | "sketch" | "kra" | "indd" => "设计源文件",
        "mp4" | "mkv" | "mov" | "avi" | "webm" => "视频",
        "mp3" | "wav" | "flac" | "aac" | "ogg" => "音频",
        "zip" | "7z" | "rar" | "gz" | "tar" => "压缩包",
        "pdf" | "docx" | "xlsx" | "pptx" | "md" | "txt" | "csv" => "文档",
        _ => "其他",
    }
    .into()
}
fn plan(r: &Request) -> Result<Vec<PathBuf>> {
    let parent = r.path()?.parent().ok_or("请选择同目录下的文件")?;
    let mut seen = HashSet::new();
    let mut items = vec![];
    let organize = matches!(r.op.as_str(), "organize" | "applyOrganize");
    for p in &r.paths {
        if p.parent() != Some(parent) || !seen.insert(p.clone()) {
            return Err("请选择同一目录中不重复的条目".into());
        }
        let meta = p.symlink_metadata().map_err(err)?;
        if organize && !meta.is_file() {
            return Err("整理仅接受普通文件".into());
        }
        let name = p.file_name().and_then(|s| s.to_str()).ok_or("文件名无效")?;
        items.push(
            RenameItem::new(
                name,
                meta.is_dir(),
                meta.modified().map(system_time_to_ms).unwrap_or(0) as i64,
            )
            .with_created(meta.created().map(system_time_to_ms).unwrap_or(0) as i64),
        );
    }
    if organize {
        return r
            .paths
            .iter()
            .map(|src| {
                let sub = if r.mode == "extension" {
                    let ext = src
                        .extension()
                        .and_then(|s| s.to_str())
                        .unwrap_or("")
                        .to_lowercase();
                    if ext.is_empty() {
                        "无扩展名".into()
                    } else {
                        ext
                    }
                } else {
                    category(src)
                };
                rename::validate(&sub).map_err(|_| "分类名无效")?;
                let dir = parent.join(sub);
                if dir
                    .symlink_metadata()
                    .is_ok_and(|m| !m.is_dir() || m.file_attributes() & 0x400 != 0)
                {
                    return Err("分类目录被文件或链接占用".into());
                }
                let dst = dir.join(src.file_name().unwrap());
                if dst.symlink_metadata().is_ok() {
                    return Err(format!("目标已存在：{}", dst.display()));
                }
                Ok(dst)
            })
            .collect();
    }
    let mut spec = RenameSpec::new(if matches!(r.mode.as_str(), "regex" | "replace") {
        if r.query.is_empty() {
            return Err("请输入查找内容".into());
        }
        Mode::FindReplace {
            find: r.query.clone(),
            replace: r.replace.clone(),
            case_insensitive: false,
            regex: r.mode == "regex",
        }
    } else {
        Mode::Pattern {
            pattern: r.query.clone(),
            start: 1,
            step: 1,
        }
    });
    for file in fs::read_dir(parent).map_err(err)? {
        let file = file.map_err(err)?;
        if !seen.contains(&file.path()) {
            spec.existing
                .push(file.file_name().to_string_lossy().into_owned())
        }
    }
    rename::compute(&items, &spec)
        .into_iter()
        .map(|n| {
            let n = n.map_err(|e| format!("改名校验失败：{e:?}"))?;
            rename::validate(&n).map_err(|_| "名称无效")?;
            if n.trim() != n {
                return Err("名称首尾不能有空格".into());
            }
            Ok(parent.join(n))
        })
        .collect()
}
pub(super) fn run(host: &BackendKernel, r: &Request, j: &Arc<Job>) -> Result<Value> {
    if r.op == "transfer" {
        return transfer(host, r, j);
    }
    if matches!(r.op.as_str(), "resume" | "discard") {
        let item = fastcopy::interrupted()
            .into_iter()
            .find(|i| i.journal.file_name().and_then(|n| n.to_str()) == Some(&r.key))
            .ok_or("记录已失效")?;
        if r.op == "discard" {
            fastcopy::discard(&item.journal);
            return Ok(json!({"text":"已移除记录"}));
        }
        if !item.dest.is_dir() {
            return Err("目标目录不可用".into());
        }
        if !fastcopy::resume(&item.journal, j.tracker(false)).map_err(err)? {
            return Err("恢复中断，请核对目标目录".into());
        }
        let mut changes = vec![];
        for src in item.sources {
            if let Some(name) = src.file_name() {
                let dst = item.dest.join(name);
                if dst.exists() {
                    created(host, &dst);
                    if matches!(item.kind, fileops::Transfer::Move)
                        && matches!(src.try_exists(), Ok(false))
                    {
                        update(host, &src, FsChangeKind::Removed);
                        changes.push(change(&src, &dst))
                    }
                }
            }
        }
        return Ok(json!({"text":"传输已恢复","changed":true,"changes":changes}));
    }
    let targets = plan(r)?;
    if !r.op.starts_with("apply") {
        return Ok(
            json!({"paths":targets,"rows":r.paths.iter().zip(&targets).map(|(a,b)|row(a.display().to_string(),b.display())).collect::<Vec<_>>()}),
        );
    }
    if targets != r.expected {
        return Err("目标发生变化，请重新预览".into());
    }
    let mut current = r.paths.clone();
    let mut errors = vec![];
    if r.op == "applyOrganize" {
        for (i, dst) in targets.iter().enumerate() {
            if j.check().is_err() {
                errors.push("已停止整理".into());
                break;
            }
            let dir = dst.parent().unwrap();
            let result = (|| {
                fs::create_dir_all(dir).map_err(err)?;
                if dir.symlink_metadata().map_err(err)?.file_attributes() & 0x400 != 0 {
                    return Err("拒绝整理到链接目录".to_string());
                }
                created(host, dir);
                let path = super::super::transfer::run(
                    host,
                    &MoveEntryRequest {
                        source_path: r.paths[i].display().to_string(),
                        target_dir: dir.display().to_string(),
                        entry_name: None,
                    },
                    false,
                )?;
                Ok(PathBuf::from(path))
            })();
            match result {
                Ok(path) => current[i] = path,
                Err(e) => errors.push(format!("{}：{e}", r.paths[i].display())),
            }
            j.progress(
                i as u64 + 1,
                targets.len() as u64,
                dst.display().to_string(),
            );
        }
    } else {
        let parent = r.path()?.parent().unwrap();
        let pairs = r
            .paths
            .iter()
            .zip(&targets)
            .map(|(a, b)| {
                (
                    a.file_name().unwrap().to_string_lossy().into_owned(),
                    b.file_name().unwrap().to_string_lossy().into_owned(),
                )
            })
            .collect::<Vec<_>>();
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let steps = rename::plan(&pairs, |i| format!(".filelane-{nonce}-{i}.tmp"));
        let mut undo = vec![];
        for (n, step) in steps.iter().enumerate() {
            let src = parent.join(&step.from);
            let Some(i) = current.iter().position(|p| p == &src) else {
                errors.push("改名计划不一致".into());
                break;
            };
            match j.check().and_then(|_| {
                super::super::transfer::rename(
                    host,
                    &RenameEntryRequest {
                        source_path: src.display().to_string(),
                        new_name: step.to.clone(),
                    },
                )
            }) {
                Ok(p) => {
                    current[i] = p.into();
                    undo.push((i, step.from.clone()))
                }
                Err(e) => {
                    errors.push(e);
                    break;
                }
            }
            j.progress(n as u64 + 1, steps.len() as u64, step.to.clone());
        }
        if !errors.is_empty() {
            for (i, name) in undo.into_iter().rev() {
                match super::super::transfer::rename(
                    host,
                    &RenameEntryRequest {
                        source_path: current[i].display().to_string(),
                        new_name: name,
                    },
                ) {
                    Ok(p) => current[i] = p.into(),
                    Err(e) => errors.push(format!("回滚失败：{e}")),
                }
            }
        }
    }
    let changes = r
        .paths
        .iter()
        .zip(&current)
        .filter(|(a, b)| a != b)
        .map(|(a, b)| change(a, b))
        .collect::<Vec<_>>();
    Ok(
        json!({"changed":!changes.is_empty(),"changes":changes,"text":format!("已变更 {} 项\n{}",changes.len(),errors.join("\n"))}),
    )
}
