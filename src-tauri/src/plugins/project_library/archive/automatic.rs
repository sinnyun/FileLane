//! In-place Huawei mode. Only explicitly opened work files enter the backup set.
//! Only verified increment volumes and indexes are published to the existing library.
mod append;
mod review;
use super::{
    catalog, conflicts,
    engine::{self, Result},
    lock_paths, sync_mode, tx,
};
use crate::core::fs_walk::existing_library_path;
pub(super) use review::{adopt, review};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs, io,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

#[derive(Serialize, Deserialize)]
struct State {
    work: PathBuf,
    files: BTreeMap<String, Tracked>,
    #[serde(default)]
    jobs: BTreeMap<String, append::Job>,
    #[serde(default)]
    revisions: BTreeMap<String, String>,
    last: Option<u64>,
}

#[derive(Serialize, Deserialize)]
struct Tracked {
    digest: String,
    saved: (u64, u64),
    pending: Option<(u64, u64)>,

    base: Option<(u64, u64)>,
    #[serde(default)]
    local_key: Option<String>,
    // NTFS change time + object identity (not user-controlled last-write time).
    #[serde(default)]
    change_token: Option<String>,
    #[serde(default)]
    base_token: Option<String>,
}

fn stamp(path: &Path) -> Result<(u64, u64)> {
    let m = path.symlink_metadata()?;
    if !m.is_file() {
        return Err("不是常规文件".into());
    }
    Ok((
        m.len(),
        m.modified()?.duration_since(UNIX_EPOCH)?.as_nanos() as u64,
    ))
}

fn source(work: &Path, key: &str, item: &Tracked) -> Result<PathBuf> {
    if !catalog::safe(key) {
        return Err("工作文件名无效".into());
    }
    if let Some(alias) = &item.local_key {
        let (dir, suffix) = alias.split_once('/').ok_or("工作文件位置无效")?;
        if !catalog::safe(alias) || !dir.starts_with(".review-current-") || suffix != key {
            return Err("工作文件位置不属于本项目".into());
        }
        return Ok(work.join(alias));
    }
    Ok(work.join(key))
}

fn live_token(root: &Path, rel: &str) -> Result<Option<String>> {
    let path = root.join(rel);
    if existing_library_path(&path)? {
        Ok(Some(change_token(&path)?))
    } else {
        Ok(None)
    }
}

fn change_token(path: &Path) -> Result<String> {
    let file = conflicts::open_local(path, false)?;
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            BY_HANDLE_FILE_INFORMATION, FILE_BASIC_INFO, FileBasicInfo, GetFileInformationByHandle,
            GetFileInformationByHandleEx,
        };
        let mut basic: FILE_BASIC_INFO = unsafe { std::mem::zeroed() };
        let mut id: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        let h = file.as_raw_handle();
        if unsafe {
            GetFileInformationByHandleEx(
                h,
                FileBasicInfo,
                (&mut basic as *mut FILE_BASIC_INFO).cast(),
                std::mem::size_of_val(&basic) as u32,
            )
        } == 0
            || unsafe { GetFileInformationByHandle(h, &mut id) } == 0
        {
            return Err(io::Error::last_os_error().into());
        }
        Ok(format!(
            "{}:{}:{}:{}",
            id.dwVolumeSerialNumber, id.nFileIndexHigh, id.nFileIndexLow, basic.ChangeTime
        ))
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let m = file.metadata()?;
        Ok(format!(
            "{}:{}:{}:{}",
            m.dev(),
            m.ino(),
            m.ctime(),
            m.ctime_nsec()
        ))
    }
}

fn base_stamp(root: &Path, rel: &str) -> Result<Option<(u64, u64)>> {
    for path in [
        root.join(rel),
        root.join(".filelane/archive.json"),
        root.join(".folio-meta/manifest.json"),
    ] {
        if existing_library_path(&path)? {
            return Ok(Some(stamp(&path)?));
        }
    }
    Ok(None)
}

fn state_file(config: &Path, library: &Path) -> PathBuf {
    sync_mode::file(config, library).with_extension("work.json")
}

pub(super) fn process_lease(config: &Path, library: &Path) -> Result<fs::File> {
    let path = state_file(config, library).with_extension("lease");
    crate::core::fs_walk::check_library_ancestors(path.parent().ok_or("本机配置目录无效")?)?;
    let _ = existing_library_path(&path)?;
    let file = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(&path)?;
    file.try_lock()
        .map_err(|_| "另一个 FileLane 进程正在处理这个库，请稍后重试")?;
    Ok(file)
}

fn save(path: &Path, state: &State) -> Result<()> {
    let tmp = tempfile::NamedTempFile::new_in(path.parent().ok_or("缺少配置目录")?)?;
    serde_json::to_writer(tmp.as_file(), state)?;
    tmp.as_file().sync_all()?;
    tmp.persist(path)?;
    Ok(())
}

fn load(path: &Path) -> Result<State> {
    Ok(serde_json::from_slice(&fs::read(path)?)?)
}

#[cfg(test)]
thread_local! {
    static TEST_ROOT: std::cell::RefCell<Option<PathBuf>> = const {std::cell::RefCell::new(None)};
}

#[cfg(test)]
fn provider() -> Option<PathBuf> {
    TEST_ROOT.with(|p| p.borrow().clone())
}

#[cfg(all(windows, not(test)))]
fn provider() -> Option<PathBuf> {
    use winreg::{RegKey, enums::HKEY_LOCAL_MACHINE};
    let sid = rf_win::dock::startuser::current_sid()?;
    let key = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey(format!(
        r"SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\SyncRootManager\MemoSyncFileProvider!{sid}!MemoSyncFileAccount\UserSyncRoots"
    )).ok()?;
    let path: String = key.get_value(&sid).ok()?;
    Some(path.into())
}

#[cfg(all(not(windows), not(test)))]
fn provider() -> Option<PathBuf> {
    None
}

fn outside(library: &Path, cloud: &Path) -> Result<PathBuf> {
    lock_paths::check_root(cloud)?;
    let prefix = engine::normalize_path_key(cloud);
    if !engine::normalize_path_key(library).starts_with(&format!("{prefix}/")) {
        return Err("项目库不在已注册的华为家庭存储同步目录内".into());
    }
    Ok(cloud
        .parent()
        .ok_or("找不到同步盘外的工作目录")?
        .to_path_buf())
}

// Check policy in an isolated throwaway directory *before* claiming the primary role.
// Never elevate, copy old volumes as a fallback or change a system setting.
#[cfg(windows)]
fn probe_local_staging(work: &Path) -> Result<()> {
    let t = tempfile::tempdir_in(work)?;
    let file = t.path().join("data");
    fs::write(&file, b"staging capability probe")?;
    let link = t.path().join("view");
    std::os::windows::fs::symlink_file(&file,&link)
        .map_err(|e|format!("本机不允许建立只读分卷所需的本地符号链接，未开启自动主机；不需要搬库或关闭 UAC。请检查 Windows 的开发者模式/符号链接权限：{e}"))?;
    if fs::read(&link)? != b"staging capability probe" {
        return Err("本地暂存能力验证失败".into());
    }
    Ok(())
}
#[cfg(not(windows))]
fn probe_local_staging(_: &Path) -> Result<()> {
    Ok(())
}

pub(super) fn enable(config: &Path, library: &Path) -> Result<()> {
    let cloud = provider().ok_or("未识别华为家庭存储同步盘，请检查客户端是否已登录")?;
    let parent = outside(library, &cloud)?;
    let file = state_file(config, library);
    if file.try_exists()? {
        let existing = load(&file)?;
        validate_work(&existing, &parent)?;
        probe_local_staging(&existing.work)?;
        return check_writer(library, &existing, true);
    }
    let dir = tempfile::Builder::new()
        .prefix("FileLane工作区-")
        .rand_bytes(16)
        .tempdir_in(parent)?;
    probe_local_staging(dir.path())?;
    let state = State {
        work: dir.path().to_owned(),
        files: BTreeMap::new(),
        jobs: BTreeMap::new(),
        revisions: BTreeMap::new(),
        last: None,
    };
    save(&file, &state)?;
    let _ = dir.keep();
    check_writer(library, &state, true)
}

fn validate_work(state: &State, parent: &Path) -> Result<()> {
    lock_paths::check_root(&state.work)?;
    if state.work.parent() != Some(parent) || !device(state)?.starts_with("FileLane工作区-") {
        return Err("同步盘位置已变化，已暂停归档自动更新并保留本地文件".into());
    }
    Ok(())
}

fn current(file: &Path, library: &Path) -> Result<State> {
    let state = load(file)?;
    let cloud = provider().ok_or("未找到华为同步盘，归档自动更新已暂停")?;
    validate_work(&state, &outside(library, &cloud)?)?;
    Ok(state)
}

fn device(state: &State) -> Result<&str> {
    state
        .work
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "工作目录名称无效".into())
}

// One immutable claim per device. A missing claim or two claims after
// disconnected setup must stop publication, not elect a winner by timestamp.
fn check_writer(library: &Path, state: &State, claim: bool) -> Result<()> {
    let dir = library.join(".filelane");
    if claim {
        make_dirs(&dir)?;
    } else {
        lock_paths::check_root(&dir)?;
    }
    let id = format!("{:x}", Sha256::digest(device(state)?.as_bytes()));
    let name = format!("auto-primary-{}.json", &id[..24]);
    let path = dir.join(&name);
    for entry in fs::read_dir(&dir)? {
        let found = entry?.file_name().to_string_lossy().into_owned();
        if found.starts_with("auto-primary-") && found != name {
            return Err(
                "已有其他自动归档主机或同步冲突，请保留一台主机，其他电脑选择同步只读副本".into(),
            );
        }
    }
    if claim && !existing_library_path(&path)? {
        let mut tmp = tempfile::NamedTempFile::new_in(&state.work)?;
        serde_json::to_writer(&mut tmp, &id)?;
        tmp.as_file().sync_all()?;
        tmp.persist_noclobber(&path)?;
    }
    if !existing_library_path(&path)?
        || serde_json::from_reader::<_, String>(conflicts::open_local(&path, false)?)? != id
    {
        return Err("自动归档主机标记缺失或已改变，已暂停写入".into());
    }
    Ok(())
}

fn summary(state: &State, _library: &Path) -> Value {
    json!({"work":state.work,"tracked":state.files.len(),"last":state.last})
}

pub(super) fn status(config: &Path, library: &Path) -> Result<Value> {
    Ok(summary(&load(&state_file(config, library))?, library))
}

fn make_dirs(dir: &Path) -> Result<()> {
    if !existing_library_path(dir)? {
        fs::create_dir_all(dir)?;
    }
    lock_paths::check_root(dir)
}

fn key(root: &Path, rel: &str) -> Result<String> {
    let project = root
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("缺少项目名")?;
    let key = format!("{project}/{rel}");
    if !catalog::safe(&key) || rel.to_ascii_lowercase().ends_with(".zpaq") {
        return Err("只能编辑项目内的普通工作文件".into());
    }
    Ok(key)
}

pub(super) fn edit(config: &Path, root: &Path, rel: &str, preview: bool) -> Result<Value> {
    let library = root.parent().ok_or("无项目库")?;
    let file = state_file(config, library);
    let lock = tx::project_lock(&file);
    let _guard = lock.write().map_err(|_| "工作区忙")?;
    let mut state = current(&file, library)?;
    let project_lock = tx::project_lock(root);
    let _read = project_lock
        .try_read()
        .map_err(|_| "项目正在写入，稍后再打开")?;
    let name = key(root, rel)?;
    let mut dest = state.work.join(&name);
    if let Some(item) = state.files.get(&name) {
        dest = source(&state.work, &name, item)?;
        conflicts::local_file(&dest)?;
        return Ok(json!({"path":dest}));
    }
    if preview {
        return Ok(Value::Null);
    }
    // A retired local copy (possibly still open in an editor) is never overwritten.
    let mut local_key = None;
    if existing_library_path(&dest)? {
        let dir = tempfile::Builder::new()
            .prefix(".review-current-")
            .tempdir_in(&state.work)?
            .keep();
        let alias = format!(
            "{}/{}",
            dir.file_name()
                .and_then(|x| x.to_str())
                .ok_or("工作目录无效")?,
            name
        );
        dest = state.work.join(&alias);
        local_key = Some(alias);
    }
    check_writer(library, &state, false)?;
    let project = root
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("项目名无效")?
        .to_owned();
    let revision = tx::catalog_revision(root)?.ok_or("请选择已有 FileLane 分卷归档的项目")?;
    let header = lock_paths::catalog_for_lock(root)?;
    if header["archive"]["mode"] != "archived"
        || header["archive"]["archiveLayout"] != "backup-chunk"
    {
        return Err("自动更新仅支持 FileLane 分卷归档，不会修改单文件归档或未归档项目".into());
    }
    if state
        .revisions
        .get(&project)
        .is_some_and(|saved| saved != &revision)
    {
        return Err("其他设备更新了原归档，请先核对变更".into());
    }
    state.revisions.insert(project, revision.clone());
    let before = base_stamp(root, rel)?;
    let base_token = live_token(root, rel)?;
    let stage = tempfile::tempdir_in(&state.work)?;
    let tmp = stage.path().join("content");
    let live = root.join(rel);
    let meta = catalog::read_catalog(root)?;
    if meta["catalogOutOfSync"] == true {
        return Err("归档和清单尚未一致，请等待同步完成".into());
    }
    conflicts::require_clear(root, &meta)?;
    let archive = meta["archive"]["archiveFileName"]
        .as_str()
        .ok_or("缺少归档清单")?;
    let records = catalog::listed(&meta);
    let record = records
        .get(rel)
        .filter(|_| !catalog::removed_path_set(&meta).contains(rel));
    let (target, artifacts) = catalog::volumes(root, archive)?;
    catalog::check_volumes(
        &artifacts,
        meta["archive"]["volumeCount"].as_u64().unwrap_or(1).max(1),
        archive,
    )?;
    let live_exists = existing_library_path(&live)?;
    if !live_exists && record.is_none() {
        return Err("归档与同步目录中均无此文件".into());
    }
    if live_exists {
        if artifacts.contains(&live) {
            return Err("归档索引不能作为工作文件".into());
        }
        let mut input = conflicts::open_local(&live, false)?;
        let mut output = fs::File::create_new(&tmp)?;
        io::copy(&mut input, &mut output)?;
        output.sync_all()?;
    } else {
        engine::extract_exact_file(&target, rel, stage.path(), &tmp)?;
    }
    // Distinguish a new loose working file from a pre-existing archived version.
    // An independently changed live source is not permission to replace the archive.
    let archived_digest = if let Some(rec) = record {
        let sha = if let Some(expected) = rec["sha256"].as_str().filter(|s| !s.is_empty()) {
            expected.to_lowercase()
        } else if live_exists {
            let archived = stage.path().join("archived");
            engine::extract_exact_file(&target, rel, stage.path(), &archived)?;
            catalog::sha256_file_hex(&archived)?
        } else {
            catalog::sha256_file_hex(&tmp)?
        };
        if Some(conflicts::local_file(&tmp)?.len()) != rec["size"].as_u64()
            || catalog::sha256_file_hex(&tmp)? != sha
        {
            return Err(
                "同步目录文件与原归档的同名版本不同，未加入自动写入；请先分别另存并核对".into(),
            );
        }
        sha
    } else {
        String::new()
    };
    if base_stamp(root, rel)? != before
        || live_token(root, rel)? != base_token
        || tx::catalog_revision(root)?.as_ref() != Some(&revision)
    {
        return Err("提取期间原文件有变化，请重试".into());
    }
    let digest = archived_digest;
    make_dirs(dest.parent().ok_or("无工作目录")?)?;
    // Do not replace a concurrent editor's file.
    fs::hard_link(&tmp, &dest)?;
    state.files.insert(
        name,
        Tracked {
            digest,
            saved: stamp(&dest)?,
            pending: None,

            base: before,
            base_token,
            local_key,
            change_token: None,
        },
    );
    save(&file, &state)?;
    Ok(json!({"path":dest}))
}

pub(super) fn tick(config: &Path, library: &Path) -> Result<Value> {
    let file = state_file(config, library);
    let lock = tx::project_lock(&file);
    let _guard = lock.write().map_err(|_| "工作区忙")?;
    let mut state = current(&file, library)?;
    check_writer(library, &state, false)?;
    let projects: BTreeSet<_> = state
        .files
        .keys()
        .filter_map(|k| k.split_once('/').map(|(p, _)| p.to_owned()))
        .collect();
    let mut issues = Vec::new();
    let mut updated = Vec::new();
    let mut review = Vec::new();
    let mut archives = BTreeMap::new();
    for project in projects {
        if !catalog::safe(&project) {
            return Err("项目名无效".into());
        }
        match append::update(&file, library, &project, &mut state) {
            Ok(true) => {
                let root = library.join(project);
                if let Ok(meta) = lock_paths::catalog_for_lock(&root) {
                    archives.insert(root.clone(), meta["archive"].clone());
                }
                updated.push(root);
            }
            Ok(false) => {}
            Err(e) => {
                let root = library.join(&project);
                let recoverable = state
                    .jobs
                    .get(&project)
                    .is_none_or(append::might_be_unpublished);
                if recoverable
                    && tx::catalog_revision(&root)
                        .ok()
                        .flatten()
                        .zip(state.revisions.get(&project))
                        .is_some_and(|(actual, known)| &actual != known)
                {
                    review.push(root);
                }
                let extra = state
                    .jobs
                    .get(&project)
                    .filter(|_| !recoverable)
                    .map(|j| format!("；本地事务保留在 {}", j.stage.display()))
                    .unwrap_or_default();
                issues.push(format!("{project} · {e}{extra}"));
            }
        }
    }
    let mut report = summary(&state, library);
    report["issues"] = json!(issues);
    report["review"] = json!(review);
    report["archives"] = json!(archives);
    report["published"] = json!(updated.len());
    report["updated"] = json!(updated);
    report["pending"] = json!(state.files.values().filter(|v| v.pending.is_some()).count());
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call(dir: &Path, request: Value) -> Result<Value> {
        super::super::execute(
            serde_json::from_value(request)?,
            &dir.join("cache"),
            &dir.join("config"),
        )
    }

    fn fixture(dir: &Path) -> Result<PathBuf> {
        let cloud = dir.join("cloud");
        TEST_ROOT.with(|p| *p.borrow_mut() = Some(cloud.clone()));
        let library = cloud.join("Library");
        fs::create_dir_all(library.join("Project"))?;
        Ok(library)
    }

    #[test]
    fn in_place_guards() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path();
        let library = fixture(dir)?;
        let root = library.join("Project");
        fs::write(root.join("Project.zpaq"), "original")?;
        let enable = || {
            call(
                dir,
                json!({"action":"setSyncMode","path":library,"syncMode":"auto"}),
            )
        };
        let setup = enable()?;
        assert_eq!(setup, enable()?);
        assert_eq!(
            Path::new(setup["automatic"]["work"].as_str().unwrap()).parent(),
            Some(dir)
        );
        for rel in ["../file.txt", "Project.zpaq", "file.txt"] {
            assert!(call(dir, json!({"action":"autoEdit","path":root,"rel":rel})).is_err());
        }
        for action in [
            "append",
            "reclaim",
            "unpack",
            "extract",
            "lock",
            "saveAnnotations",
        ] {
            assert!(call(dir, json!({"action":action,"path":root})).is_err());
        }
        fs::write(library.join(".filelane/auto-primary-other.json"), "other")?;
        assert!(call(dir, json!({"action":"autoTick","path":library})).is_err());
        assert_eq!(fs::read(root.join("Project.zpaq"))?, b"original");
        TEST_ROOT.with(|p| *p.borrow_mut() = None);
        assert!(call(dir, json!({"action":"autoTick","path":library})).is_err());
        Ok(())
    }

    #[test]
    fn refuses_unrelated_library_and_unsafe_version_directory() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path();
        let library = fixture(dir)?;
        let unrelated = dir.join("cloud-copy");
        fs::create_dir(&unrelated)?;
        assert!(
            call(
                dir,
                json!({"action":"setSyncMode","path":unrelated,"syncMode":"auto"})
            )
            .is_err()
        );
        fs::write(library.join(".filelane"), "blocked")?;
        assert!(
            call(
                dir,
                json!({"action":"setSyncMode","path":library,"syncMode":"auto"})
            )
            .is_err()
        );
        assert_eq!(fs::read(library.join(".filelane"))?, b"blocked");
        Ok(())
    }

    #[test]
    #[ignore = "requires installed zpaqfranz"]
    fn multiple_same_mtime_updates_and_selective_optionlike_members() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path();
        let library = fixture(dir)?;
        let root = library.join("Project");
        let (dash, at) = ("-画稿.txt", "@二号.txt");
        for (name, bytes) in [(dash, b"0000"), (at, b"1111"), ("旁边.txt", b"2222")] {
            fs::write(root.join(name), bytes)?;
        }
        call(
            dir,
            json!({"action":"pack","path":root,"chunk":0.25,"sequential":true}),
        )?;
        for name in [dash, at] {
            fs::remove_file(root.join(name))?;
        }
        call(
            dir,
            json!({"action":"setSyncMode","path":library,"syncMode":"auto"}),
        )?;
        let opened = call(dir, json!({"action":"autoEdit","path":root,"rel":dash}))?;
        let local = Path::new(opened["path"].as_str().unwrap());
        let at_opened = call(dir, json!({"action":"autoEdit","path":root,"rel":at}))?;
        assert_eq!(fs::read(at_opened["path"].as_str().unwrap())?, b"1111");
        let time = local.metadata()?.modified()?;
        let tick = || call(dir, json!({"action":"autoTick","path":library}));
        assert_eq!(tick()?["published"], 0);
        let mut sha = vec![];
        for (i, body) in [b"3333", b"4444"].into_iter().enumerate() {
            sha.push(catalog::sha256_file_hex(
                &root.join(format!("Project_{:08}.zpaq", i + 1)),
            )?);
            fs::write(local, body)?;
            fs::OpenOptions::new()
                .write(true)
                .open(local)?
                .set_modified(time)?;
            assert_eq!(local.metadata()?.modified()?, time);
            assert_eq!(tick()?["pending"], 1);
            let published = tick()?;
            assert_eq!(published["published"], 1, "{published}");
            assert_eq!(tick()?["published"], 0);
            for (j, h) in sha.iter().enumerate() {
                assert_eq!(
                    &catalog::sha256_file_hex(&root.join(format!("Project_{:08}.zpaq", j + 1)))?,
                    h
                );
            }
            let stage = tempfile::tempdir_in(dir)?;
            let readback = stage.path().join("one");
            let archive = catalog::volumes(&root, "Project.zpaq")?.0;
            engine::extract_exact_file(&archive, dash, stage.path(), &readback)?;
            assert_eq!(fs::read(&readback)?, body);
            assert_eq!(fs::read_dir(stage.path())?.count(), 1);
        }
        assert!(!root.join(dash).exists());
        assert!(!library.join(".filelane/versions").exists());
        Ok(())
    }

    #[test]
    #[ignore = "requires installed zpaqfranz"]
    fn increment_updates_original_and_keeps_old_parts() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path();
        let library = fixture(dir)?;
        let root = library.join("Project");
        fs::write(root.join("item.txt"), b"archived content")?;
        call(
            dir,
            json!({"action":"pack","path":root,"chunk":0.25,"sequential":true}),
        )?;
        fs::remove_file(root.join("item.txt"))?;
        let base = fs::read(root.join(".filelane/archive.json"))?;
        call(
            dir,
            json!({"action":"setSyncMode","path":library,"syncMode":"auto"}),
        )?;
        let result = call(
            dir,
            json!({"action":"autoEdit","path":root,"rel":"item.txt"}),
        )?;
        assert_eq!(
            fs::read(result["path"].as_str().unwrap())?,
            b"archived content"
        );
        assert!(!root.join("item.txt").exists());
        assert_eq!(fs::read(root.join(".filelane/archive.json"))?, base);
        let first = fs::read(root.join("Project_00000001.zpaq"))?;
        let check = || call(dir, json!({"action":"autoTick","path":library}));
        let local = PathBuf::from(result["path"].as_str().unwrap());
        fs::write(&local, b"new file content")?;
        assert_eq!(check()?["pending"], 1);
        let report = check()?;
        assert_eq!(report["published"], 1, "{report}");
        assert_eq!(check()?["published"], 0);
        assert_eq!(fs::read(root.join("Project_00000001.zpaq"))?, first);
        assert!(!library.join(".filelane/versions").exists());
        assert_eq!(catalog::read_catalog(&root)?["archive"]["versions"], 2);
        call(dir, json!({"action":"verify","path":root}))?;
        let res = call(
            dir,
            json!({"action":"preview","path":root,"rel":"item.txt"}),
        )?;
        assert_eq!(
            fs::read(res["path"].as_str().unwrap())?,
            b"new file content"
        );
        fs::write(&local, b"third edit")?;
        assert_eq!(check()?["pending"], 1);
        let mut manifest = fs::read(root.join(".filelane/archive.json"))?;
        manifest.push(b' ');
        fs::write(root.join(".filelane/archive.json"), &manifest)?;
        assert_eq!(check()?["issues"].as_array().unwrap().len(), 1);
        assert_eq!(fs::read(root.join(".filelane/archive.json"))?, manifest);
        assert!(!root.join("Project_00000003.zpaq").exists());
        Ok(())
    }
}
