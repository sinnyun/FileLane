use super::arena::{RawScannedEntry as Entry, stable_entry_id};
use crate::core::fs_walk::{WalkPolicy, system_time_to_ms, walk_checked};
use rf_win::usn;
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering::Relaxed},
        mpsc::Sender,
    },
};

#[derive(serde::Serialize, serde::Deserialize)]
struct Snapshot {
    root: PathBuf,
    journal: u64,
    next: i64,
    dirs: HashMap<PathBuf, u64>,
    entries: Vec<Entry>,
}

impl Snapshot {
    fn save(&self, path: &Path) {
        let _ = (|| -> std::io::Result<()> {
            let dir = path.parent().unwrap();
            fs::create_dir_all(dir)?;
            let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
            let mut buf = std::io::BufWriter::new(tmp.as_file_mut());
            serde_json::to_writer(&mut buf, self)?;
            buf.flush()?;
            drop(buf);
            tmp.persist(path)?;
            Ok(())
        })();
    }
    fn refresh(&mut self, changed: &HashSet<u64>, cancel: &AtomicBool) -> Option<()> {
        let dirty = self
            .dirs
            .iter()
            .filter(|(_, id)| changed.contains(id))
            .map(|(dir, _)| dir.clone())
            .collect::<HashSet<_>>();
        if dirty.is_empty() {
            return Some(());
        }
        let policy = WalkPolicy::workspace_index();
        let mut fresh = vec![];
        for dir in &dirty {
            if cancel.load(Relaxed) || usn::file_id(dir)? != self.dirs[dir] {
                return None;
            }
            for file in fs::read_dir(dir).ok()? {
                let file = file.ok()?;
                let path = file.path();
                let meta = file.metadata().ok()?;
                if !policy.allows_entry(
                    file.file_name().to_str()?,
                    meta.is_dir(),
                    meta.is_symlink(),
                    &path,
                ) {
                    continue;
                }
                if meta.is_dir() && self.dirs.get(&path) != Some(&usn::file_id(&path)?) {
                    return None;
                }
                fresh.push(Entry {
                    path,
                    is_dir: meta.is_dir(),
                    size: if meta.is_dir() { 0 } else { meta.len() },
                    mtime_ms: system_time_to_ms(meta.modified().ok()?),
                });
            }
        }
        let mut before = 0;
        self.entries.retain(|e| {
            let remove = e.path.parent().is_some_and(|p| dirty.contains(p));
            if remove && e.is_dir {
                before += 1
            }
            !remove
        });
        if fresh.iter().filter(|e| e.is_dir).count() != before {
            return None;
        }
        self.entries.extend(fresh);
        Some(())
    }
}

fn load(
    path: &Path,
    root: &Path,
    root_id: u64,
    journal: &usn::Journal,
    cancel: &AtomicBool,
) -> Option<Snapshot> {
    let file = fs::File::open(path).ok()?;
    if file.metadata().ok()?.len() > 128 * 1024 * 1024 {
        return None;
    }
    let mut s: Snapshot = serde_json::from_reader(std::io::BufReader::new(file)).ok()?;
    if s.root != root || s.journal != journal.id || s.dirs.get(root) != Some(&root_id) {
        return None;
    }
    let valid = |p: &Path| {
        p.strip_prefix(root).is_ok_and(|tail| {
            tail.components()
                .all(|c| matches!(c, std::path::Component::Normal(_)))
        })
    };
    if !s.dirs.keys().all(|p| valid(p)) || !s.entries.iter().all(|e| valid(&e.path)) {
        return None;
    }
    let (changed, next) = usn::changed_folders(root, s.journal, s.next, 32768).ok()?;
    if next < journal.next {
        return None;
    }
    s.refresh(&changed, cancel)?;
    s.next = next;
    Some(s)
}

/// Returns false only before emitting anything, so the caller can safely fall back to the normal walker.
pub(super) fn stream(
    root: &Path,
    cache: &Path,
    cancel: &Arc<AtomicBool>,
    tx: &Sender<Entry>,
) -> bool {
    if !root.is_absolute() || !root.is_dir() || cache.starts_with(root) {
        return false;
    }
    let (Some(journal), Some(root_id)) = (usn::query(root), usn::file_id(root)) else {
        return false;
    };
    let path = cache.join(format!("{}.json", stable_entry_id(root)));
    if let Some(s) = load(&path, root, root_id, &journal, cancel) {
        for e in &s.entries {
            if cancel.load(Relaxed) || tx.send(e.clone()).is_err() {
                return true;
            }
        }
        tracing::debug!(count = s.entries.len(), "USN snapshot refreshed");
        if !cancel.load(Relaxed) {
            s.save(&path)
        }
        return true;
    }
    // Capture the cursor before walking so changes made during this scan are replayed next time.
    let entries = Arc::new(Mutex::new(Some(Vec::new())));
    let saved = entries.clone();
    let sender = tx.clone();
    let complete = walk_checked(
        root,
        WalkPolicy::workspace_index(),
        cancel.clone(),
        move |e| {
            let entry = Entry {
                path: e.path,
                is_dir: e.is_dir,
                size: e.size,
                mtime_ms: e.mtime_ms,
            };
            if sender.send(entry.clone()).is_err() {
                return false;
            }
            let mut state = saved.lock().unwrap();
            if let Some(list) = state.as_mut() {
                if list.len() >= 500_000 {
                    *state = None
                } else {
                    list.push(entry)
                }
            }
            true
        },
    );
    if !complete {
        return true;
    }
    let Some(entries) = entries.lock().unwrap().take() else {
        return true;
    };
    let mut dirs = HashMap::from([(root.to_owned(), root_id)]);
    for e in entries.iter().filter(|e| e.is_dir) {
        if cancel.load(Relaxed) {
            return true;
        }
        let Some(id) = usn::file_id(&e.path) else {
            return true;
        };
        dirs.insert(e.path.clone(), id);
    }
    if !cancel.load(Relaxed) {
        Snapshot {
            root: root.to_owned(),
            journal: journal.id,
            next: journal.next,
            dirs,
            entries,
        }
        .save(&path);
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn refresh_replaces_only_dirty_directories_and_rejects_tree_changes() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_owned();
        let id = usn::file_id(&root).unwrap();
        let cancel = AtomicBool::new(false);
        let mut s = Snapshot {
            root: root.clone(),
            journal: 1,
            next: 0,
            dirs: HashMap::from([(root.clone(), id)]),
            entries: vec![],
        };
        let file = root.join("first.txt");
        fs::write(&file, "a").unwrap();
        let dirty = HashSet::from([id]);
        s.refresh(&dirty, &cancel).unwrap();
        assert_eq!(s.entries[0].size, 1);
        fs::write(&file, "longer").unwrap();
        s.refresh(&dirty, &cancel).unwrap();
        assert_eq!(s.entries.len(), 1);
        assert_eq!(s.entries[0].size, 6);
        fs::remove_file(file).unwrap();
        s.refresh(&dirty, &cancel).unwrap();
        assert!(s.entries.is_empty());
        fs::create_dir(root.join("new")).unwrap();
        assert!(s.refresh(&dirty, &cancel).is_none());
    }
    #[test]
    fn journal_round_trip_when_available() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("project");
        let cache = tmp.path().join("cache");
        fs::create_dir(&root).unwrap();
        let Some(_) = usn::query(&root) else { return };
        let cancel = Arc::new(AtomicBool::new(false));
        let (tx, rx) = std::sync::mpsc::channel();
        fs::write(root.join("test.txt"), "old").unwrap();
        assert!(stream(&root, &cache, &cancel, &tx));
        assert_eq!(rx.try_recv().unwrap().size, 3);
        fs::write(root.join("test.txt"), "updated").unwrap();
        let journal = usn::query(&root).unwrap();
        let path = cache.join(format!("{}.json", stable_entry_id(&root)));
        let snapshot = load(
            &path,
            &root,
            usn::file_id(&root).unwrap(),
            &journal,
            &cancel,
        )
        .unwrap();
        assert_eq!(snapshot.entries[0].size, 7);
    }
}
