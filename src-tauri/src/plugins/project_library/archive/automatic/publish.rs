//! Redo an already-journalled increment, without an overwrite-by-name operation.
//! New volumes first, small indexes next, catalog last. Never delete cloud artifacts.
//! Same-volume handoffs and a local journal cannot impose ordering on a cloud provider.
use super::*;

fn invalid() -> Box<dyn std::error::Error + Send + Sync> {
    "增量提交记录与预期的原分卷不符，未替换任何未确认文件".into()
}
fn digest_ok(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

// A persisted journal is data, not authority to replace an arbitrary project file.
fn validate(job: &Job) -> Result<()> {
    let name = &job.archive;
    if !catalog::safe(name)
        || name.contains('/')
        || !name.to_ascii_lowercase().ends_with(".zpaq")
        || name.len() <= 5
        || job.original.len() < 3
        || job.outputs.len() < 4
    {
        return Err(invalid());
    }
    let stem = &name[..name.len() - 5];
    let idx = format!("{stem}_00000000_backup.index");
    let txt = format!("{stem}_00000000_backup.txt");
    let n = job.original.len() - 2;
    if job.old_tokens.len() != n
        || !job.original.contains_key(&idx)
        || !job.original.contains_key(&txt)
        || (1..=n).any(|i| !job.original.contains_key(&format!("{stem}_{i:08}.zpaq")))
    {
        return Err(invalid());
    }
    let added = job.outputs.len() - 3;
    for (i, out) in job.outputs.iter().enumerate() {
        let expected = if i < added {
            format!("{stem}_{:08}.zpaq", n + i + 1)
        } else {
            [&*idx, &*txt, MANIFEST][i - added].to_owned()
        };
        if out.name != expected
            || (i >= added) != out.old.is_some()
            || !digest_ok(&out.new)
            || out
                .old
                .as_ref()
                .is_some_and(|s| !digest_ok(s) || s == &out.new)
        {
            return Err(invalid());
        }
    }
    Ok(())
}

#[cfg(windows)]
fn check_object(f: &fs::File, directory: bool) -> Result<()> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::{Storage::FileSystem::*, System::SystemServices::*};
    let mut tag = FILE_ATTRIBUTE_TAG_INFO::default();
    if unsafe {
        GetFileInformationByHandleEx(
            f.as_raw_handle(),
            FileAttributeTagInfo,
            std::ptr::from_mut(&mut tag).cast(),
            std::mem::size_of_val(&tag) as u32,
        )
    } == 0
    {
        return Err(io::Error::last_os_error().into());
    }
    if (tag.FileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0) != directory
        || (tag.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
            && tag.ReparseTag & !IO_REPARSE_TAG_CLOUD_MASK != IO_REPARSE_TAG_CLOUD)
    {
        return Err("发布目标或上级目录是未经确认的链接".into());
    }
    if !directory {
        if tag.FileAttributes
            & (FILE_ATTRIBUTE_OFFLINE
                | FILE_ATTRIBUTE_RECALL_ON_OPEN
                | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS)
            != 0
        {
            return Err("云端占位文件未完整保留在本机，未触发下载".into());
        }
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        if unsafe { GetFileInformationByHandle(f.as_raw_handle(), &mut info) } == 0 {
            return Err(io::Error::last_os_error().into());
        }
        if info.nNumberOfLinks != 1 {
            return Err("归档或暂存文件含硬链接，已暂停".into());
        }
    }
    Ok(())
}

fn pin_dirs(leaf: &Path) -> Result<Vec<fs::File>> {
    lock_paths::check_root(leaf)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::*;
        let mut pins = Vec::new();
        for d in leaf.ancestors().collect::<Vec<_>>().into_iter().rev() {
            let h = fs::OpenOptions::new()
                .access_mode(0)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
                .open(d)?;
            check_object(&h, true)?;
            pins.push(h);
        }
        Ok(pins)
    }
    #[cfg(not(windows))]
    {
        Ok(Vec::new())
    }
}
fn open(p: &Path, moving: bool) -> Result<fs::File> {
    conflicts::local_file(p)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::{Foundation::GENERIC_READ, Storage::FileSystem::*};
        let f = fs::OpenOptions::new()
            .access_mode(GENERIC_READ | if moving { DELETE } else { 0 })
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(p)?;
        check_object(&f, false)?;
        Ok(f)
    }
    #[cfg(not(windows))]
    {
        use std::os::unix::fs::MetadataExt;
        let f = conflicts::open_local(p, moving)?;
        if f.metadata()?.nlink() != 1 {
            return Err("硬链接不是独立归档文件".into());
        }
        Ok(f)
    }
}
fn digest(mut f: &fs::File) -> Result<String> {
    let mut h = Sha256::new();
    io::copy(&mut f, &mut h)?;
    Ok(format!("{:x}", h.finalize()))
}
fn sig(p: &Path) -> Result<Option<String>> {
    if existing_library_path(p)? {
        Ok(Some(digest(&open(p, false)?)?))
    } else {
        Ok(None)
    }
}

// Never replace an existing file's DACL with the work directory's weaker policy.
// No ACL (on the old object or staged object) is rewritten by this path.
#[cfg(windows)]
fn access_policy(f: &fs::File) -> Result<Vec<u32>> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Security::*;
    let mut n = 0;
    let flags = OWNER_SECURITY_INFORMATION | GROUP_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION;
    unsafe {
        GetKernelObjectSecurity(f.as_raw_handle(), flags, std::ptr::null_mut(), 0, &mut n);
    }
    if n == 0 {
        return Err(io::Error::last_os_error().into());
    }
    let mut data = vec![0u32; (n as usize).div_ceil(4)];
    if unsafe {
        GetKernelObjectSecurity(
            f.as_raw_handle(),
            flags,
            data.as_mut_ptr().cast(),
            n,
            &mut n,
        )
    } == 0
    {
        return Err(io::Error::last_os_error().into());
    }
    Ok(data)
}
fn policy_same(first: &fs::File, second: &fs::File) -> Result<()> {
    #[cfg(windows)]
    if access_policy(first)? != access_policy(second)? {
        return Err("暂存文件与原归档权限不同。为保留原权限，已暂停发布，本地修改仍在。".into());
    }
    #[cfg(not(windows))]
    let _ = (first, second);
    Ok(())
}

// Windows uses the verified handle, never a second path lookup or replace flag.
fn move_exact(src: &Path, dst: &Path, expected: &str) -> Result<()> {
    let h = open(src, true)?;
    if digest(&h)? != expected {
        return Err("待移动文件已变更，已保留当前内容".into());
    }
    #[cfg(windows)]
    {
        conflicts::relocate(&h, src, dst)?;
    }
    // Desktop is Windows. For Unix fixtures, link is the atomic no-clobber claim;
    // a crash before unlink is detected as a multi-link file and safely pauses.
    #[cfg(not(windows))]
    {
        use std::os::unix::fs::MetadataExt;
        let a = h.metadata()?;
        let b = src.symlink_metadata()?;
        if (a.dev(), a.ino()) != (b.dev(), b.ino()) {
            return Err(invalid());
        }
        fs::hard_link(src, dst)?;
        fs::remove_file(src)?;
    }
    Ok(())
}

#[derive(PartialEq, Eq, Debug)]
enum Step {
    New,
    SaveOld,
    Install,
    Done,
}
fn step(out: &Output, src: Option<&str>, dst: Option<&str>, backup: Option<&str>) -> Result<Step> {
    if src.is_none() && dst == Some(out.new.as_str()) && backup == out.old.as_deref() {
        return Ok(Step::Done);
    }
    if src == Some(out.new.as_str()) {
        match out.old.as_deref() {
            None if dst.is_none() && backup.is_none() => return Ok(Step::New),
            Some(old) if dst == Some(old) && backup.is_none() => return Ok(Step::SaveOld),
            Some(old) if dst.is_none() && backup == Some(old) => return Ok(Step::Install),
            _ => {}
        }
    }
    Err(format!(
        "{} 出现未预期的版本；没有覆盖，请核对原件和盘外工作副本",
        out.name
    )
    .into())
}
fn prev(stage: &Path, i: usize) -> PathBuf {
    stage.join(format!("previous-{i}"))
}

/// A remote revision may arrive after local preparation but before our first move.
/// Evidence must come solely from intact private staging; no shared files are deleted.
pub(super) fn not_started(work: &Path, job: &Job) -> Result<bool> {
    validate(job)?;
    if job.stage.parent() != Some(work) || !part_name(&job.stage)?.starts_with(".append-") {
        return Err(invalid());
    }
    let _pins = pin_dirs(&job.stage.join(".filelane"))?;
    let mut expected: BTreeSet<String> = job
        .outputs
        .iter()
        .filter(|o| o.name != MANIFEST)
        .map(|o| o.name.clone())
        .collect();
    expected.insert(".filelane".into());
    let mut seen = BTreeSet::new();
    for e in fs::read_dir(&job.stage)? {
        seen.insert(e?.file_name().into_string().map_err(|_| invalid())?);
    }
    if seen != expected {
        return Ok(false);
    }
    let inner = fs::read_dir(job.stage.join(".filelane"))?.collect::<io::Result<Vec<_>>>()?;
    if inner.len() != 1 || inner[0].file_name() != "archive.json" {
        return Ok(false);
    }
    for o in &job.outputs {
        if sig(&job.stage.join(&o.name))?.as_deref() != Some(&o.new) {
            return Ok(false);
        }
    }
    Ok(true)
}

pub(super) fn publish(root: &Path, work: &Path, job: &Job) -> Result<()> {
    validate(job)?;
    if job.stage.parent() != Some(work) || !part_name(&job.stage)?.starts_with(".append-") {
        return Err(invalid());
    }
    let mut _dirs = pin_dirs(&job.stage.join(".filelane"))?;
    _dirs.extend(pin_dirs(&root.join(".filelane"))?);
    if engine::is_mounted(root) {
        return Err("请先卸载正在使用的归档".into());
    }
    // A partially installed catalog may be briefly absent. The verified journal
    // supplies ONLY the archive basename, never a replacement manifest.
    let meta = json!({"archive":{"archiveFileName":&job.archive}});
    conflicts::require_clear(root, &meta)?;
    let (_, current) = catalog::volumes(root, &job.archive)?;
    for p in &current {
        let name = part_name(p)?;
        if !job.original.contains_key(&name) && !job.outputs.iter().any(|o| o.name == name) {
            return Err(invalid());
        }
    }
    let mut acl_targets = current.clone();
    let manifest = root.join(MANIFEST);
    if existing_library_path(&manifest)? {
        acl_targets.push(manifest);
    }
    lock::verify_journal_objects_unlocked(root, &acl_targets)?;
    let mut immutable = Vec::new();
    for (name, expected) in &job.original {
        if !job.outputs.iter().any(|o| &o.name == name) {
            let p = root.join(name);
            let f = open(&p, false)?;
            if stamp(&p)? != *expected || job.old_tokens.get(name) != Some(&change_token(&p)?) {
                return Err("旧分卷已变化，已停止提交".into());
            }
            immutable.push(f);
        }
    }
    let template = immutable.first().ok_or_else(invalid)?;
    // Check *every* pending output before installing the first. On recovery,
    // only the old/new/backup combination for this transaction is accepted.
    for (i, o) in job.outputs.iter().enumerate() {
        let src = job.stage.join(&o.name);
        let dst = root.join(&o.name);
        let bak = prev(&job.stage, i);
        let op = step(
            o,
            sig(&src)?.as_deref(),
            sig(&dst)?.as_deref(),
            sig(&bak)?.as_deref(),
        )?;
        if op != Step::Done {
            let f = open(&src, false)?;
            match op {
                Step::SaveOld => policy_same(&f, &open(&dst, false)?)?,
                Step::Install => policy_same(&f, &open(&bak, false)?)?,
                Step::New => policy_same(&f, template)?,
                Step::Done => {}
            }
        }
    }
    let mut installed = Vec::new();
    for (i, o) in job.outputs.iter().enumerate() {
        let src = job.stage.join(&o.name);
        let dst = root.join(&o.name);
        let bak = prev(&job.stage, i);
        let op = step(
            o,
            sig(&src)?.as_deref(),
            sig(&dst)?.as_deref(),
            sig(&bak)?.as_deref(),
        )?;
        if o.name == MANIFEST {
            let (_, parts) = catalog::volumes(root, &job.archive)?;
            let expected = job.original.len() + job.outputs.len() - 3;
            if parts.len() != expected
                || parts.iter().any(|p| {
                    part_name(p).map_or(true, |n| {
                        !job.original.contains_key(&n) && !job.outputs.iter().any(|x| x.name == n)
                    })
                })
            {
                return Err("提交清单前发现其他分卷，已保留修改".into());
            }
            conflicts::require_clear(root, &meta)?;
        }
        if op != Step::Done {
            if op == Step::SaveOld {
                move_exact(&dst, &bak, o.old.as_deref().ok_or_else(invalid)?)?;
            }
            move_exact(&src, &dst, &o.new)?;
        }
        // Deny concurrent writes/replacements to already-installed objects until
        // the manifest is published and the postcondition is checked.
        let held = open(&dst, false)?;
        if digest(&held)? != o.new {
            return Err("发布后归档内容变化，已停止".into());
        }
        installed.push(held);
    }
    let complete = catalog::read_catalog(root)?;
    if complete["catalogOutOfSync"] == true
        || tx::catalog_revision(root)? != job.outputs.last().map(|o| o.new.clone())
    {
        return Err("提交后核对失败，已保留本机事务以供重试".into());
    }
    Ok(())
}

fn clean_old(p: &Path, old: &str) -> Result<()> {
    let h = open(p, true)?;
    if digest(&h)? != old {
        return Err(invalid());
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::*;
        let mut info = FILE_DISPOSITION_INFO { DeleteFile: true };
        if unsafe {
            SetFileInformationByHandle(
                h.as_raw_handle(),
                FileDispositionInfo,
                std::ptr::from_mut(&mut info).cast(),
                std::mem::size_of_val(&info) as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error().into());
        }
    }
    #[cfg(not(windows))]
    {
        fs::remove_file(p)?;
    }
    Ok(())
}
pub(super) fn cleanup(job: &Job) {
    // No recursive deletion, no cleanup of unexpected names or content.
    if validate(job).is_err() {
        return;
    }
    let Ok(_pin) = pin_dirs(&job.stage) else {
        return;
    };
    for (i, o) in job.outputs.iter().enumerate() {
        if let Some(old) = &o.old {
            let p = prev(&job.stage, i);
            let _ = clean_old(&p, old);
        }
    }
    drop(_pin);
    let _ = fs::remove_dir(job.stage.join(".filelane"));
    let _ = fs::remove_dir(&job.stage);
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn redo_each_interruption_rejects_foreign_and_same_name_races() {
        let out = Output {
            name: "index".into(),
            old: Some("old".into()),
            new: "new".into(),
        };
        assert_eq!(
            step(&out, Some("new"), Some("old"), None).unwrap(),
            Step::SaveOld
        );
        assert_eq!(
            step(&out, Some("new"), None, Some("old")).unwrap(),
            Step::Install
        );
        assert_eq!(
            step(&out, None, Some("new"), Some("old")).unwrap(),
            Step::Done
        );
        for state in [
            (Some("new"), Some("remote"), None),
            (Some("new"), Some("remote"), Some("old")),
            (Some("new"), None, Some("foreign-backup")),
            (Some("new"), Some("new"), None),
        ] {
            assert!(step(&out, state.0, state.1, state.2).is_err());
        }
        let part = Output {
            name: "part".into(),
            old: None,
            new: "new".into(),
        };
        assert_eq!(step(&part, Some("new"), None, None).unwrap(), Step::New);
        assert_eq!(step(&part, None, Some("new"), None).unwrap(), Step::Done);
        assert!(step(&part, Some("new"), Some("foreign"), None).is_err());
    }
    #[test]
    fn refuses_same_name_hard_links_without_touching_them() -> Result<()> {
        let d = tempfile::tempdir()?;
        let p = d.path().join("mutable");
        let other = d.path().join("outside-fixture");
        fs::write(&p, b"keep both")?;
        let sha = sig(&p)?.unwrap();
        fs::hard_link(&p, &other)?;
        let new = d.path().join("not-created");
        assert!(move_exact(&p, &new, &sha).is_err());
        assert_eq!(fs::read(&p)?, fs::read(&other)?);
        assert!(!new.exists());
        Ok(())
    }
    #[test]
    fn no_clobber_operates_on_fixture_objects() -> Result<()> {
        let d = tempfile::tempdir()?;
        let src = d.path().join("source");
        let dst = d.path().join("dest");
        fs::write(&src, b"expected")?;
        fs::write(&dst, b"foreign")?;
        let expected = sig(&src)?.unwrap();
        assert!(move_exact(&src, &dst, &expected).is_err());
        assert_eq!(fs::read(&dst)?, b"foreign");
        assert_eq!(fs::read(&src)?, b"expected");
        let backup = d.path().join("previous-1");
        let foreign = sig(&dst)?.unwrap();
        move_exact(&dst, &backup, &foreign)?;
        fs::write(&dst, b"yet another")?;
        assert!(move_exact(&src, &dst, &expected).is_err());
        assert_eq!(fs::read(&backup)?, b"foreign");
        assert_eq!(fs::read(&dst)?, b"yet another");
        Ok(())
    }
}

#[cfg(test)]
mod recovery_fixture {
    use super::*;
    // These are synthetic transaction objects, not user files. The native engine's
    // actual packed-format/readback proof is exercised by the separate append fixture.
    #[test]
    fn journal_replays_every_published_boundary_without_rewriting_old_volumes() -> Result<()> {
        const NAMES: [&str; 4] = [
            "Demo_00000002.zpaq",
            "Demo_00000000_backup.index",
            "Demo_00000000_backup.txt",
            MANIFEST,
        ];
        for cut in 0..=10 {
            let temp = tempfile::tempdir()?;
            let work = temp.path().join("outside");
            let root = temp.path().join("mock-cloud").join("Demo");
            let stage = work.join(".append-dry-fixture");
            fs::create_dir_all(root.join(".filelane"))?;
            fs::create_dir_all(stage.join(".filelane"))?;
            let part = root.join("Demo_00000001.zpaq");
            fs::write(&part, b"immutable original archive")?;
            for n in &NAMES[1..3] {
                fs::write(root.join(n), format!("old {n}"))?;
            }
            let old = vec![part.clone(), root.join(NAMES[1]), root.join(NAMES[2])];
            let mut original = BTreeMap::new();
            for p in &old {
                original.insert(part_name(p)?, stamp(p)?);
            }
            let overlay = |n: usize, list: &[PathBuf]| {
                json!({"archive":{"mode":"archived","archiveFileName":"Demo.zpaq",
                "volumeCount":n,"archiveLayout":"backup-chunk","volumesDigest":catalog::compute_volumes_digest(list)}})
            };
            catalog::store_catalog(&root, &overlay(1, &old))?;
            let mut final_parts = vec![part.clone()];
            for n in &NAMES[..3] {
                let p = stage.join(n);
                fs::write(&p, format!("next {n}"))?;
                final_parts.push(p);
            }
            catalog::store_catalog(&stage, &overlay(2, &final_parts))?;
            let mut outputs = vec![];
            for n in &NAMES {
                outputs.push(Output {
                    name: (*n).into(),
                    old: sig(&root.join(n))?,
                    new: sig(&stage.join(n))?.unwrap(),
                });
            }
            let journal = Job {
                archive: "Demo.zpaq".into(),
                stage: stage.clone(),
                old_tokens: BTreeMap::from([(part_name(&part)?, change_token(&part)?)]),
                original,
                outputs,
                edits: BTreeMap::new(),
            };
            let persisted = serde_json::to_vec(&journal)?;
            assert!(not_started(&work, &journal)?);
            if cut == 9 {
                fs::write(stage.join(NAMES[0]), b"changed while staged")?;
                assert!(!not_started(&work, &journal)?);
                continue;
            }
            if cut == 10 {
                #[cfg(windows)]
                {
                    let artifacts = catalog::volumes(&root, &journal.archive)?.1;
                    lock::set_journal_fixture_lock(&root, &artifacts, true)?;
                    // Release synthetic ACLs even if the tested operation unexpectedly succeeds.
                    let result = publish(&root, &work, &journal);
                    lock::set_journal_fixture_lock(&root, &artifacts, false)?;
                    assert!(result.is_err());
                    assert!(!root.join(NAMES[0]).exists());
                }
                continue;
            }
            if cut == 8 {
                // Same length and restored last-write time: the file identity must still reject it.
                let time = part.metadata()?.modified()?;
                let foreign = work.join("foreign");
                fs::write(&foreign, vec![b'!'; fs::read(&part)?.len()])?;
                fs::OpenOptions::new()
                    .write(true)
                    .open(&foreign)?
                    .set_modified(time)?;
                fs::rename(foreign, &part)?;
                let before = sig(&root.join(MANIFEST))?;
                assert!(publish(&root, &work, &journal).is_err());
                assert_eq!(sig(&root.join(MANIFEST))?, before);
                assert!(!root.join(NAMES[0]).exists());
                continue;
            }
            let mut count = 0;
            for (i, o) in journal.outputs.iter().enumerate() {
                if let Some(prev_sha) = &o.old {
                    if count < cut {
                        move_exact(&root.join(&o.name), &prev(&stage, i), prev_sha)?;
                    }
                    count += 1;
                }
                if count < cut {
                    move_exact(&stage.join(&o.name), &root.join(&o.name), &o.new)?;
                }
                count += 1;
            }
            drop(journal);
            let reopened: Job = serde_json::from_slice(&persisted)?;
            assert_eq!(not_started(&work, &reopened)?, cut == 0);
            publish(&root, &work, &reopened)
                .map_err(|e| format!("replay after move {cut}: {e}"))?;
            // A crash between verification and local-state persistence is also idempotent.
            publish(&root, &work, &reopened)?;
            for o in &reopened.outputs {
                assert_eq!(sig(&root.join(&o.name))?.unwrap(), o.new);
            }
            assert_eq!(fs::read(&part)?, b"immutable original archive");
            cleanup(&reopened);
            assert!(
                !stage.exists(),
                "local transaction cleanup after move {cut}"
            );
        }
        Ok(())
    }
}
