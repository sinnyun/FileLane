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
fn unique_copy_path(dir: &Path, name: &std::ffi::OsStr) -> PathBuf {
    let name_path = Path::new(name);
    let stem = name_path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| name.to_string_lossy().into_owned());
    let ext = name_path
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    let first = dir.join(format!("{stem} - 副本{ext}"));
    if first.symlink_metadata().is_err() {
        return first;
    }
    for n in 2..=9999 {
        let candidate = dir.join(format!("{stem} - 副本 ({n}){ext}"));
        if candidate.symlink_metadata().is_err() {
            return candidate;
        }
    }
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    dir.join(format!("{stem} - 副本 ({nonce}){ext}"))
}

fn copy_entry_to(src: &Path, dst: &Path, j: &Arc<Job>) -> Result<()> {
    j.check()?;
    let meta = src.symlink_metadata().map_err(err)?;
    if meta.is_file() {
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent).map_err(err)?;
        }
        fs::copy(src, dst).map_err(err)?;
        return Ok(());
    }
    if meta.is_dir() {
        fs::create_dir_all(dst).map_err(err)?;
        for entry in fs::read_dir(src).map_err(err)? {
            let entry = entry.map_err(err)?;
            let child_src = entry.path();
            let child_dst = dst.join(entry.file_name());
            copy_entry_to(&child_src, &child_dst, j)?;
        }
        return Ok(());
    }
    Err("不支持复制此条目类型".into())
}

fn merge_dir(src: &Path, dst: &Path, copy: bool, j: &Arc<Job>) -> Result<()> {
    j.check()?;
    fs::create_dir_all(dst).map_err(err)?;
    for entry in fs::read_dir(src).map_err(err)? {
        let entry = entry.map_err(err)?;
        let child_src = entry.path();
        let child_dst = dst.join(entry.file_name());
        let src_meta = child_src.symlink_metadata().map_err(err)?;
        if src_meta.is_dir() {
            if child_dst.symlink_metadata().is_ok_and(|m| m.is_dir()) {
                merge_dir(&child_src, &child_dst, copy, j)?;
            } else if copy {
                copy_entry_to(&child_src, &child_dst, j)?;
            } else {
                match fileops::rename_no_replace(&child_src, &child_dst) {
                    Ok(()) => {}
                    Err(_) => {
                        copy_entry_to(&child_src, &child_dst, j)?;
                        fs::remove_dir_all(&child_src).map_err(err)?;
                    }
                }
            }
        } else if src_meta.is_file() {
            fs::copy(&child_src, &child_dst).map_err(err)?;
            if !copy {
                fs::remove_file(&child_src).map_err(err)?;
            }
        }
    }
    if !copy {
        let _ = fs::remove_dir(src);
    }
    Ok(())
}

fn transfer(host: &BackendKernel, r: &Request, j: &Arc<Job>) -> Result<Value> {
    let src = r.path()?;
    let dir = &r.target;
    if !dir.is_absolute() || !dir.is_dir() {
        return Err("请选择有效目标目录".into());
    }
    let name = src.file_name().ok_or("不能移动卷根目录")?;
    let dst = dir.join(name);
    let copy = r.mode == "copy";
    if !copy && r.mode != "move" {
        return Err("无效操作".into());
    }
    let input = src.symlink_metadata().map_err(err)?;
    let sources = &[src.to_owned()];
    let mut replace = false;
    let final_dst = dst.clone();
    if let Ok(existing) = dst.symlink_metadata() {
        let same = src.canonicalize().map_err(err)? == dst.canonicalize().map_err(err)?
            || (src.components().next() == dst.components().next()
                && rf_win::usn::file_id(src)
                    .is_some_and(|id| Some(id) == rf_win::usn::file_id(&dst)));
        if (copy && same) || r.query == "keepBoth" {
            let unique_dst = unique_copy_path(dir, name);
            if copy {
                copy_entry_to(src, &unique_dst, j)?;
            } else {
                match fileops::rename_no_replace(src, &unique_dst) {
                    Ok(()) => {}
                    Err(_) => {
                        copy_entry_to(src, &unique_dst, j)?;
                        if input.is_dir() {
                            fs::remove_dir_all(src).map_err(err)?;
                        } else {
                            fs::remove_file(src).map_err(err)?;
                        }
                    }
                }
            }
            created(host, &unique_dst);
            if !copy {
                update(host, src, FsChangeKind::Removed);
            }
            return Ok(
                json!({"changed":true,"newPath":unique_dst,"changes":if copy{vec![]}else{vec![change(src,&unique_dst)]}}),
            );
        }
        let can_merge = !same
            && input.is_dir()
            && existing.is_dir()
            && (existing.file_attributes() | input.file_attributes()) & 0x400 == 0;
        if r.query == "merge" && can_merge {
            fileops::refuse_into_own_folder(sources, dir).map_err(err)?;
            merge_dir(src, &dst, copy, j)?;
            created(host, &dst);
            if !copy {
                update(host, src, FsChangeKind::Removed);
            }
            return Ok(
                json!({"changed":true,"newPath":dst,"changes":if copy{vec![]}else{vec![change(src,&dst)]}}),
            );
        }
        let can_replace = !same
            && input.is_file()
            && existing.is_file()
            && (existing.file_attributes() | input.file_attributes()) & 0x400 == 0;
        if r.query != "replace" || !can_replace {
            return Ok(json!({
                "conflict": true,
                "canReplace": can_replace,
                "canMerge": can_merge,
                "isDir": input.is_dir(),
                "text": dst,
                "srcSize": input.len(),
                "dstSize": existing.len(),
                "srcMtime": input.modified().ok().map(system_time_to_ms).unwrap_or(0),
                "dstMtime": existing.modified().ok().map(system_time_to_ms).unwrap_or(0),
            }));
        }
        replace = true;
    }
    fileops::refuse_into_own_folder(sources, dir).map_err(err)?;
    let mut moved = false;
    if !copy && !replace {
        match fileops::rename_no_replace(src, &final_dst) {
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
    if !final_dst.try_exists().map_err(err)? || (!copy && src.try_exists().map_err(err)?) {
        return Err("未完全传输，请检查源和目标目录".into());
    }
    created(host, &final_dst);
    if !copy {
        update(host, src, FsChangeKind::Removed)
    }
    Ok(
        json!({"changed":true,"newPath":final_dst,"changes":if copy{vec![]}else{vec![change(src,&final_dst)]}}),
    )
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
fn branch_file(src: &Path) -> Result<PathBuf> {
    if !src.is_absolute() || !src.is_file() {
        return Err("请选择一个有效文件".into());
    }
    let stem = src.file_stem().and_then(|s| s.to_str()).ok_or("文件名无效")?;
    let ext = src.extension().map(|s| format!(".{}", s.to_string_lossy())).unwrap_or_default();
    let prefix = stem.trim_end_matches(|c: char| c.is_ascii_digit());
    let digits = &stem[prefix.len()..];
    let (base, width, mut version) = if !digits.is_empty() && prefix.ends_with(['v', 'V']) {
        (prefix.to_owned(), digits.len(), digits.parse::<u64>().map_err(err)?)
    } else {
        (format!("{stem}_v"), 3, 0)
    };
    let mut input = fs::File::open(src).map_err(err)?;
    loop {
        version = version.checked_add(1).ok_or("版本号超出范围")?;
        let dst = src.with_file_name(format!("{base}{version:0width$}{ext}"));
        let mut output = match fs::File::create_new(&dst) {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(err(e)),
        };
        if let Err(e) = std::io::copy(&mut input, &mut output) {
            drop(output);
            let _ = fs::remove_file(&dst);
            return Err(err(e));
        }
        return Ok(dst);
    }
}

pub(super) fn run(host: &BackendKernel, r: &Request, j: &Arc<Job>) -> Result<Value> {
    if r.op == "branchFile" {
        let [src] = r.paths.as_slice() else {
            return Err("请选择单个文件".into());
        };
        let dst = branch_file(src)?;
        created(host, &dst);
        return Ok(json!({"changed":true,"newPath":dst,"text":dst.file_name().and_then(|s| s.to_str())}));
    }
    if r.op == "createFile" {
        let dir = &r.target;
        if !dir.is_absolute() || !dir.is_dir() {
            return Err("请选择有效目标目录".into());
        }
        let name = r.query.trim();
        rename::validate(name).map_err(|_| "文件名无效")?;
        let mut dst = dir.join(name);
        if dst.symlink_metadata().is_ok() {
            if r.mode == "autoUnique" {
                dst = unique_copy_path(dir, std::ffi::OsStr::new(name));
            } else {
                return Err(format!("目标已存在，未覆盖：{}", dst.display()));
            }
        }
        fs::write(&dst, r.replace.as_bytes()).map_err(err)?;
        created(host, &dst);
        return Ok(json!({"changed":true,"newPath":dst,"text":dst}));
    }
    if r.op == "zip" {
        let first = r.path()?;
        let parent = first.parent().ok_or("无法确定父目录")?;
        let names: Vec<String> = r
            .paths
            .iter()
            .map(|p| {
                if p.parent() != Some(parent) {
                    return Err("仅支持压缩同一目录下的条目".into());
                }
                p.file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .ok_or_else(|| "无效条目名".into())
            })
            .collect::<Result<Vec<_>>>()?;
        let base_name = if r.paths.len() == 1 {
            format!(
                "{}.zip",
                first
                    .file_stem()
                    .unwrap_or_default()
                    .to_string_lossy()
            )
        } else {
            "归档.zip".into()
        };
        let mut out_zip = parent.join(&base_name);
        if out_zip.symlink_metadata().is_ok() {
            out_zip = unique_copy_path(parent, std::ffi::OsStr::new(&base_name));
        }
        let mut cmd = std::process::Command::new("tar.exe");
        cmd.arg("-a").arg("-c").arg("-f").arg(&out_zip).arg("-C").arg(parent);
        for n in &names {
            cmd.arg(n);
        }
        let output = cmd.output().map_err(|e| format!("无法调用 tar.exe：{e}"))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("压缩失败：{stderr}"));
        }
        created(host, &out_zip);
        return Ok(json!({"changed":true,"newPath":out_zip,"text":out_zip}));
    }
    if r.op == "unzip" {
        let archive = r.path()?;
        let parent = archive.parent().ok_or("无法确定父目录")?;
        let stem = archive
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "解压".into());
        let mut dest = parent.join(&stem);
        if dest.symlink_metadata().is_ok() {
            dest = unique_copy_path(parent, std::ffi::OsStr::new(&stem));
        }
        fs::create_dir_all(&dest).map_err(err)?;
        let output = std::process::Command::new("tar.exe")
            .arg("-x")
            .arg("-f")
            .arg(archive)
            .arg("-C")
            .arg(&dest)
            .output()
            .map_err(|e| format!("无法调用 tar.exe：{e}"))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("解压失败：{stderr}"));
        }
        created(host, &dest);
        return Ok(json!({"changed":true,"newPath":dest,"text":dest}));
    }
    if r.op == "openTerminal" {
        let dir = if !r.target.as_os_str().is_empty() {
            r.target.as_path()
        } else {
            r.path()?
        };
        if !dir.is_dir() {
            return Err("目录不存在".into());
        }
        let wt = std::process::Command::new("wt.exe")
            .arg("-d")
            .arg(dir)
            .spawn();
        if wt.is_err() {
            let escaped = dir.display().to_string().replace('\'', "''");
            std::process::Command::new("powershell.exe")
                .args(["-NoExit", "-Command", &format!("Set-Location -LiteralPath '{escaped}'")])
                .spawn()
                .map_err(|e| format!("打开终端失败：{e}"))?;
        }
        return Ok(json!({"text":"已打开终端"}));
    }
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
                        target_root: None,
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsStr;

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "filelane-mut-test-{}-{}",
            label,
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn branch_file_preserves_source_and_skips_existing_versions() {
        let dir = temp_dir("branch");
        for (name, expected) in [("稿件.a.psd", "稿件.a_v001.psd"), ("demoV09", "demoV10")] {
            let src = dir.join(name);
            fs::write(&src, b"original").unwrap();
            assert_eq!(branch_file(&src).unwrap(), dir.join(expected));
            assert_eq!(fs::read(&src).unwrap(), b"original");
        }
        fs::write(dir.join("稿件.a_v002.psd"), b"keep").unwrap();
        let dst = branch_file(&dir.join("稿件.a_v001.psd")).unwrap();
        assert_eq!(dst, dir.join("稿件.a_v003.psd"));
        assert_eq!(fs::read(dst).unwrap(), b"original");
        assert_eq!(fs::read(dir.join("稿件.a_v002.psd")).unwrap(), b"keep");
        assert!(branch_file(&dir).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn unique_copy_path_increments_suffix() {
        let dir = temp_dir("unique");
        let orig = dir.join("report.txt");
        fs::write(&orig, "v1").unwrap();
        let c1 = unique_copy_path(&dir, OsStr::new("report.txt"));
        assert_eq!(c1.file_name().unwrap(), "report - 副本.txt");
        fs::write(&c1, "v2").unwrap();
        let c2 = unique_copy_path(&dir, OsStr::new("report.txt"));
        assert_eq!(c2.file_name().unwrap(), "report - 副本 (2).txt");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn merge_dir_combines_files_and_subfolders() {
        let root = temp_dir("merge");
        let src = root.join("src");
        let dst = root.join("dst");
        fs::create_dir_all(src.join("sub")).unwrap();
        fs::create_dir_all(dst.join("sub")).unwrap();
        fs::write(src.join("a.txt"), "new-a").unwrap();
        fs::write(src.join("sub/b.txt"), "from-src").unwrap();
        fs::write(dst.join("c.txt"), "keep-c").unwrap();
        let job = Arc::new(Job::default());
        merge_dir(&src, &dst, false, &job).unwrap();
        assert_eq!(fs::read_to_string(dst.join("a.txt")).unwrap(), "new-a");
        assert_eq!(fs::read_to_string(dst.join("sub/b.txt")).unwrap(), "from-src");
        assert_eq!(fs::read_to_string(dst.join("c.txt")).unwrap(), "keep-c");
        assert!(!src.exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn create_file_writes_content_and_supports_auto_unique() {
        let dir = temp_dir("create-file");
        let name = "note.txt";
        let first = dir.join(name);
        fs::write(&first, "hello").unwrap();
        let next = unique_copy_path(&dir, OsStr::new(name));
        assert_eq!(next.file_name().unwrap(), "note - 副本.txt");
        fs::write(&next, "world").unwrap();
        assert_eq!(fs::read_to_string(&next).unwrap(), "world");
        let _ = fs::remove_dir_all(&dir);
    }
}
