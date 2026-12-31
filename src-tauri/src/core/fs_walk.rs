use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use ignore::{WalkBuilder, WalkState};

/// Visibility for browser results that have metadata but no native directory record.
#[cfg(windows)]
pub(crate) fn hidden_for_browsing(meta: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Storage::FileSystem::{FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_SYSTEM};
    meta.file_attributes() & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM) != 0
}

/// Raw entry produced by the shared parallel directory walker.
#[derive(Debug, Clone)]
pub struct WalkedEntry {
    pub path: PathBuf,
    pub is_dir: bool,
    pub size: u64,
    pub mtime_ms: u64,
}

/// Configurable filtering policy for the shared `ignore::WalkBuilder` walker.
#[derive(Debug, Clone)]
pub struct WalkPolicy {
    pub excluded_dirs: Vec<String>,
    pub skip_hidden_dirs: bool,
    pub skip_symlinks: bool,
    pub skip_reparse_points: bool,
    pub skip_temp_files: bool,
    pub ignored_dir_names: &'static [&'static str],
    pub ignored_file_names: &'static [&'static str],
}

impl WalkPolicy {
    /// Policy used by `fs_indexer` for active workspace / browse / project indexing.
    pub fn workspace_index() -> Self {
        Self {
            excluded_dirs: Vec::new(),
            skip_hidden_dirs: false,
            skip_symlinks: false,
            skip_reparse_points: false,
            skip_temp_files: false,
            ignored_dir_names: &[".filelane", ".lane", ".git", "node_modules"],
            ignored_file_names: &[".ds_store", "thumbs.db", "desktop.ini"],
        }
    }

    /// Policy used by `project_intelligence` when falling back to direct disk walk.
    pub fn project_intelligence() -> Self {
        Self {
            excluded_dirs: Vec::new(),
            skip_hidden_dirs: false,
            skip_symlinks: false,
            skip_reparse_points: false,
            skip_temp_files: false,
            ignored_dir_names: &[".filelane", ".lane", ".git", "node_modules", "target"],
            ignored_file_names: &[".ds_store", "thumbs.db", "desktop.ini"],
        }
    }

    /// Policy used by `project_library` when scanning project folders and library roots.
    pub fn library_project() -> Self {
        Self {
            excluded_dirs: Vec::new(),
            skip_hidden_dirs: true,
            skip_symlinks: true,
            skip_reparse_points: true,
            skip_temp_files: true,
            ignored_dir_names: &[
                "node_modules",
                "__pycache__",
                "$recycle.bin",
                "system volume information",
            ],
            ignored_file_names: &[
                ".ds_store",
                "thumbs.db",
                "desktop.ini",
                "$recycle.bin",
                "system volume information",
                "node_modules",
                "__pycache__",
            ],
        }
    }

    /// Check whether a directory entry with given name and attributes should be traversed/included.
    pub fn allows_entry(&self, name: &str, is_dir: bool, is_symlink: bool, path: &Path) -> bool {
        if !self.allows_entry_name(name, is_dir, is_symlink) { return false; }
        #[cfg(windows)]
        if self.skip_reparse_points && check_library_path(path).is_err() { return false; }
        #[cfg(not(windows))]
        let _ = path;
        true
    }

    pub(crate) fn allows_entry_name(&self, name: &str, is_dir: bool, is_symlink: bool) -> bool {
        if self.skip_symlinks && is_symlink {
            return false;
        }
        let lower = name.to_ascii_lowercase();
        if is_dir {
            if self.skip_hidden_dirs && lower.starts_with('.') {
                return false;
            }
            if self.ignored_dir_names.contains(&lower.as_str())
                || self.excluded_dirs.iter().any(|dir| dir.eq_ignore_ascii_case(name))
            {
                return false;
            }
        } else {
            if self.ignored_file_names.contains(&lower.as_str()) {
                return false;
            }
            if self.skip_temp_files && (lower.starts_with("~$") || lower.ends_with(".tmp")) {
                return false;
            }
        }
        true
    }
}

#[cfg(windows)]
fn is_cloud_tag(tag: u32) -> bool {
    use windows_sys::Win32::System::SystemServices::{IO_REPARSE_TAG_CLOUD, IO_REPARSE_TAG_CLOUD_MASK};
    tag & !IO_REPARSE_TAG_CLOUD_MASK == IO_REPARSE_TAG_CLOUD
}

/// Only known redirect tags are an intentional exclusion; an unknown tag or
/// unavailable metadata is an incomplete scan, not a "not a project" result.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub(crate) enum LibraryEntryKind { Allowed, Redirect }

#[cfg(windows)]
fn library_tag_kind(tag: u32) -> io::Result<LibraryEntryKind> {
    use windows_sys::Win32::System::SystemServices::{IO_REPARSE_TAG_MOUNT_POINT, IO_REPARSE_TAG_SYMLINK};
    if is_cloud_tag(tag) {
        Ok(LibraryEntryKind::Allowed)
    } else if matches!(tag, IO_REPARSE_TAG_MOUNT_POINT | IO_REPARSE_TAG_SYMLINK) {
        Ok(LibraryEntryKind::Redirect)
    } else {
        Err(io::Error::new(io::ErrorKind::InvalidData, format!("无法核验重解析点类型 {tag:#010x}")))
    }
}

/// Cloud Files placeholders are not redirects. Inspect the tag without following
/// links or reading file contents. Unknown tags and lookup failures stay blocked.
#[cfg(windows)]
pub(crate) fn library_entry_kind(path: &Path) -> io::Result<LibraryEntryKind> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_TAG_INFO, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FileAttributeTagInfo, GetFileInformationByHandleEx,
    };

    let meta = path.symlink_metadata()?;
    if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0 {
        return Ok(LibraryEntryKind::Allowed);
    }
    let file = std::fs::OpenOptions::new()
        .access_mode(0)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let mut info = FILE_ATTRIBUTE_TAG_INFO::default();
    let ok = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileAttributeTagInfo,
            std::ptr::from_mut(&mut info).cast(),
            std::mem::size_of_val(&info) as u32,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    library_tag_kind(info.ReparseTag)
}

#[cfg(not(windows))]
pub(crate) fn library_entry_kind(path: &Path) -> io::Result<LibraryEntryKind> {
    Ok(if path.symlink_metadata()?.is_symlink() { LibraryEntryKind::Redirect } else { LibraryEntryKind::Allowed })
}

pub(crate) fn check_library_path(path: &Path) -> io::Result<()> {
    match library_entry_kind(path)? {
        LibraryEntryKind::Allowed => Ok(()),
        LibraryEntryKind::Redirect => Err(io::Error::new(io::ErrorKind::InvalidInput, format!("不允许链接或目录联接：{}", path.display()))),
    }
}

/// Refuse ambiguous DOS names/namespaces before metadata access. Even a
/// verbatim disk/UNC path may not introduce traversal or an alternate stream.
fn validate_library_spelling(path: &Path) -> io::Result<()> {
    use std::path::Component;
    let invalid = || io::Error::new(io::ErrorKind::InvalidInput, format!("项目库路径无效：{}", path.display()));
    if !path.is_absolute() { return Err(invalid()); }
    for c in path.components() {
        match c {
            Component::ParentDir => return Err(invalid()),
            #[cfg(windows)]
            Component::Prefix(prefix) => {
                use std::path::Prefix::*;
                match prefix.kind() {
                    Disk(_) | VerbatimDisk(_) => (),
                    UNC(server,share) | VerbatimUNC(server,share) if !server.is_empty() && !share.is_empty()
                        && server != "." && server != "?" && share != "." && share != ".."
                        && !share.eq_ignore_ascii_case("pipe") && !share.eq_ignore_ascii_case("mailslot") => (),
                    _ => return Err(invalid()),
                }
            }
            #[cfg(windows)]
            Component::Normal(name) => {
                let name = name.to_str().ok_or_else(invalid)?;
                let basename = name.split('.').next().unwrap_or("").trim_end().to_ascii_uppercase();
                if name.ends_with([' ', '.']) || name.chars().any(|c| c.is_control() || r#"<>:"/\\|?*"#.contains(c))
                    || matches!(basename.as_str(), "CON"|"PRN"|"AUX"|"NUL"|"CONIN$"|"CONOUT$")
                    || basename.strip_prefix("COM").or_else(||basename.strip_prefix("LPT"))
                        .is_some_and(|n| n.chars().count()==1 && "0123456789¹²³".contains(n))
                { return Err(invalid()); }
            }
            _ => (),
        }
    }
    Ok(())
}

/// Validate the spelling and every original component, before any canonicalization;
/// metadata-only, never opens a volume's contents. A missing optional path is
/// distinguished from an unverifiable ancestor. This is a point-in-time preflight,
/// not a substitute for operating on the verified handle at mutation time.
pub(crate) fn existing_library_path(path: &Path) -> io::Result<bool> {
    existing_path_with(path, check_library_path)
}
fn existing_path_with(path: &Path, mut inspect: impl FnMut(&Path) -> io::Result<()>) -> io::Result<bool> {
    validate_library_spelling(path)?;
    let ancestors: Vec<_> = path.ancestors().collect();
    for part in ancestors.into_iter().rev() {
        match inspect(part) {
            Ok(()) => (),
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
            Err(e) => return Err(io::Error::new(e.kind(),format!("{}：{e}",part.display()))),
        }
    }
    Ok(true)
}

pub(crate) fn check_library_ancestors(path: &Path) -> io::Result<()> {
    if existing_library_path(path)? { Ok(()) } else {
        Err(io::Error::new(io::ErrorKind::NotFound, format!("项目库路径不存在：{}", path.display())))
    }
}

#[cfg(all(test, windows))]
#[test]
fn library_accepts_cloud_placeholders_but_not_redirects() {
    use windows_sys::Win32::System::SystemServices::{
        IO_REPARSE_TAG_CLOUD, IO_REPARSE_TAG_CLOUD_F, IO_REPARSE_TAG_MOUNT_POINT,
        IO_REPARSE_TAG_SYMLINK,
    };
    assert!(is_cloud_tag(0x9000601a)); // Huawei Home Storage, CLOUD_6
    assert!(is_cloud_tag(IO_REPARSE_TAG_CLOUD));
    assert!(is_cloud_tag(IO_REPARSE_TAG_CLOUD_F));
    assert!(!is_cloud_tag(IO_REPARSE_TAG_SYMLINK));
    assert!(!is_cloud_tag(IO_REPARSE_TAG_MOUNT_POINT));
    assert!(!is_cloud_tag(0x9000601b));
    for variant in 0..16 {
        assert_eq!(library_tag_kind(IO_REPARSE_TAG_CLOUD | (variant << 12)).unwrap(), LibraryEntryKind::Allowed);
    }
    assert_eq!(library_tag_kind(IO_REPARSE_TAG_MOUNT_POINT).unwrap(), LibraryEntryKind::Redirect);
    assert!(library_tag_kind(0x9000601b).is_err());
}

/// Workspace-default ignored entry name check (preserved for backward compatibility).
pub fn is_ignored_workspace_name(name: &str) -> bool {
    matches!(
        name,
        ".filelane" | ".lane" | ".git" | "node_modules" | ".DS_Store" | "Thumbs.db" | "desktop.ini"
    )
}

pub fn system_time_to_ms(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

/// Parallel streaming walk using `ignore::WalkBuilder`.
/// `on_entry` returns `true` to continue walking or `false` to quit early.
pub fn walk_streaming<F>(root: &Path, policy: WalkPolicy, cancel: Arc<AtomicBool>, on_entry: F)
where
    F: Fn(WalkedEntry) -> bool + Send + Sync + 'static,
{
    walk_checked(root,policy,cancel,on_entry);
}

/// False when any directory or metadata could not be read. Incomplete walks must not seed persistent snapshots.
pub(crate) fn walk_checked<F>(root:&Path,policy:WalkPolicy,cancel:Arc<AtomicBool>,on_entry:F)->bool
where F: Fn(WalkedEntry)->bool+Send+Sync+'static,
{
    let complete=AtomicBool::new(true);
    let threads = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);

    let filter_policy = policy.clone();
    let walker = WalkBuilder::new(root)
        .hidden(false)
        .ignore(false)
        .git_ignore(false)
        .git_global(false)
        .git_exclude(false)
        .follow_links(false)
        .filter_entry(move |entry| {
            if entry.depth() == 0 {
                return true;
            }
            let name = entry.file_name().to_string_lossy();
            let ft = entry.file_type();
            let is_dir = ft.is_some_and(|t| t.is_dir());
            let is_symlink = ft.is_some_and(|t| t.is_symlink());
            filter_policy.allows_entry(&name, is_dir, is_symlink, entry.path())
        })
        .threads(threads)
        .build_parallel();

    let cb = Arc::new(on_entry);
    walker.run(|| {
        let complete=&complete;
        let cb = Arc::clone(&cb);
        let cancel = Arc::clone(&cancel);
        let entry_policy = policy.clone();
        Box::new(move |result| {
            if cancel.load(Ordering::Relaxed) {
                return WalkState::Quit;
            }
            let Ok(entry) = result else {
                complete.store(false, Ordering::Relaxed);
                return WalkState::Continue;
            };
            if entry.depth() == 0 {
                return WalkState::Continue;
            }
            let ft = entry.file_type();
            if entry_policy.skip_symlinks && ft.is_some_and(|t| t.is_symlink()) {
                return WalkState::Continue;
            }
            let is_dir = ft.is_some_and(|t| t.is_dir());
            let (size, mtime_ms) = match entry.metadata() {
                Ok(meta) => (
                    if is_dir { 0 } else { meta.len() },
                    meta.modified().map(system_time_to_ms).unwrap_or(0),
                ),
                Err(_) => {complete.store(false,Ordering::Relaxed);(0,0)},
            };
            let walked = WalkedEntry {
                path: entry.into_path(),
                is_dir,
                size,
                mtime_ms,
            };
            if cb(walked) {
                WalkState::Continue
            } else {
                WalkState::Quit
            }
        })
    });
    complete.load(Ordering::Relaxed) && !cancel.load(Ordering::Relaxed)
}

/// Collect all files (excluding directories) under `root` in parallel using `WalkBuilder`.
pub fn collect_files_parallel(root: &Path, policy: WalkPolicy) -> io::Result<Vec<WalkedEntry>> {
    if !root.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            format!("directory does not exist: {}", root.display()),
        ));
    }
    let collected = Arc::new(Mutex::new(Vec::<WalkedEntry>::new()));
    let collected_ref = Arc::clone(&collected);
    walk_streaming(root, policy, Arc::new(AtomicBool::new(false)), move |entry| {
        if !entry.is_dir
            && let Ok(mut guard) = collected_ref.lock()
        {
            guard.push(entry);
        }
        true
    });
    let mut entries = Arc::try_unwrap(collected)
        .map(|m| m.into_inner().unwrap_or_default())
        .unwrap_or_else(|arc| arc.lock().map(|g| g.clone()).unwrap_or_default());
    entries.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(entries)
}

/// List direct child directory names under `root` matching `policy`, sorted case-insensitively.
pub fn list_direct_subdirs(root: &Path, policy: &WalkPolicy) -> io::Result<Vec<String>> {
    let mut dirs = Vec::new();
    for entry in std::fs::read_dir(root)? {
        let e = entry?;
        let ft = e.file_type()?;
        if !ft.is_dir() {
            continue;
        }
        let name = e.file_name().to_string_lossy().into_owned();
        if policy.allows_entry(&name, true, ft.is_symlink(), &e.path()) {
            dirs.push(name);
        }
    }
    dirs.sort_by_cached_key(|s| s.to_lowercase());
    Ok(dirs)
}

#[cfg(test)]
mod preference_tests {
    use super::*;

    #[test]
    fn library_preflight_stops_at_unverified_ancestor_before_leaf() {
        let tmp = tempfile::tempdir().unwrap();
        let ancestor = tmp.path().join("parent");
        let leaf = ancestor.join("regular-child");
        let mut inspected = Vec::new();
        let result = existing_path_with(&leaf, |component| {
            inspected.push(component.to_owned());
            if component == ancestor { return Err(io::Error::from(io::ErrorKind::PermissionDenied)); }
            Ok(())
        });
        assert_eq!(result.unwrap_err().kind(), io::ErrorKind::PermissionDenied);
        assert_eq!(inspected.last(), Some(&ancestor));
        assert!(!inspected.contains(&leaf));
        let traversal = tmp.path().join("parent").join("..").join("child");
        assert!(existing_path_with(&traversal, |_| panic!("invalid spelling must not be opened")).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn library_accepts_disk_and_share_names_not_devices_or_alternate_streams() {
        for allowed in [r"C:\Design\Project",r"\\?\C:\Design\Project",r"\\server\share\Project",r"\\?\UNC\server\share\Project"] {
            assert!(validate_library_spelling(Path::new(allowed)).is_ok(), "{allowed}");
        }
        for blocked in [r"\\.\PhysicalDrive0",r"\\?\GLOBALROOT\Device\HarddiskVolume1",r"C:\Design\file:stream",r"C:\Design\CON.txt",r"\\.\pipe\x",r"C:\Design\ambiguous."] {
            assert!(validate_library_spelling(Path::new(blocked)).is_err(),"{blocked}");
        }
    }

    #[test]
    fn workspace_exclusions_skip_only_matching_directories() {
        let dir = tempfile::tempdir().unwrap();
        let generated = dir.path().join("BUILD");
        std::fs::create_dir(&generated).unwrap();
        std::fs::write(generated.join("generated.txt"), b"").unwrap();
        let keep = dir.path().join("builder.txt");
        std::fs::write(&keep, b"").unwrap();
        let mut policy = WalkPolicy::workspace_index();
        policy.excluded_dirs.push("build".into());
        assert!(policy.allows_entry("build", false, false, &keep));
        let entries = collect_files_parallel(dir.path(), policy).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].path, keep);
    }
}
