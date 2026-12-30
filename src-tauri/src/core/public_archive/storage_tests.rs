//! Isolated archive acceptance fixtures; never use the user's profile or source library.
use super::*;
use std::path::Path;

fn req(dir: &Path, paths: Vec<PathBuf>, id: &str) -> ImportRequest {
    ImportRequest {
        directory: dir.to_string_lossy().into(),
        paths: Some(paths),
        batch_id: id.into(),
        group: "会场".into(),
        tags: vec!["酒店".into()],
        timestamp: "2026-12-30T00:00:00.000Z".into(),
    }
}

#[test]
fn preserves_empty_root_and_empty_nested_dirs_when_reopening_and_migrating() {
    let temp = tempfile::tempdir().unwrap();
    let (config, arch, newer, source) = (
        temp.path().join("profile"),
        temp.path().join("A"),
        temp.path().join("B"),
        temp.path().join("input"),
    );
    for path in [&arch, &newer, &source] {
        fs::create_dir(path).unwrap();
    }
    let hotel = source.join("酒店");
    fs::create_dir_all(hotel.join("1F/活动")).unwrap();
    fs::create_dir_all(hotel.join("2F/待补图")).unwrap();
    let file = hotel.join("1F/.futureformat");
    fs::write(&file, "floorplan").unwrap();
    let empty = source.join("纯空.文件夹");
    fs::create_dir(&empty).unwrap();
    set_directory(&config, arch.to_str().unwrap()).unwrap();
    // Overlapping selections must not put a second copy of the same file in the index.
    assert_eq!(
        import_files(&config, req(&arch, vec![file.clone(), hotel, empty], "A")).unwrap()["count"],
        4
    );
    let a = load_store(&config).unwrap().1;
    let moved = set_directory(&config, newer.to_str().unwrap()).unwrap().1;
    for (store, root) in [(&a, &arch), (&moved, &newer)] {
        assert_eq!(store.entries.len(), 4);
        for rel in ["1F/活动", "2F/待补图", ""] {
            let e = store
                .entries
                .iter()
                .find(|e| e.collection_path.as_deref() == Some(rel))
                .unwrap();
            assert_eq!(e.file_meta.as_ref().unwrap().is_directory, Some(true));
            let path = Path::new(e.source_path.as_ref().unwrap());
            assert!(path.is_dir() && path.starts_with(root));
            if rel.is_empty() {
                assert_eq!(e.title, "纯空.文件夹");
            }
        }
    }
    assert_eq!(load_store(&config).unwrap().1, moved);
    assert_eq!(fs::read(file).unwrap(), b"floorplan");
}

#[test]
fn duplicate_batch_or_stale_window_does_not_replace_index_or_leave_copies() {
    let temp = tempfile::tempdir().unwrap();
    let config = temp.path().join("profile");
    let arch = temp.path().join("A");
    fs::create_dir(&arch).unwrap();
    let (index, first) = set_directory(&config, arch.to_str().unwrap()).unwrap();
    let source = temp.path().join("art.dat");
    fs::write(&source, "unchanged").unwrap();
    import_files(&config, req(&arch, vec![source.clone()], "same")).unwrap();
    let saved = fs::read(&index).unwrap();
    assert!(import_files(&config, req(&arch, vec![source.clone()], "same")).is_err());
    assert!(save_store_checked(&config, &first, Some(&first.updated_at)).is_err());
    assert_eq!(fs::read(index).unwrap(), saved);
    assert_eq!(fs::read_dir(arch.join("files")).unwrap().count(), 1);
    assert_eq!(fs::read(source).unwrap(), b"unchanged");
}

#[test]
fn incomplete_index_is_not_replaced_and_nested_destination_is_not_created() {
    let temp = tempfile::tempdir().unwrap();
    let (config, arch, other) = (
        temp.path().join("profile"),
        temp.path().join("A"),
        temp.path().join("other"),
    );
    for p in [&arch, &other] {
        fs::create_dir(p).unwrap();
    }
    let (_, original) = set_directory(&config, arch.to_str().unwrap()).unwrap();
    let nested = arch.join("nested");
    fs::create_dir(&nested).unwrap();
    assert!(set_directory(&config, nested.to_str().unwrap()).is_err());
    assert_eq!(fs::read_dir(&nested).unwrap().count(), 0);
    let malformed = br#"{"version":2,"updatedAt":"x","groups":[]}"#;
    fs::write(other.join(PUBLIC_ARCHIVE_FILENAME), malformed).unwrap();
    assert!(set_directory(&config, other.to_str().unwrap()).is_err());
    assert_eq!(
        fs::read(other.join(PUBLIC_ARCHIVE_FILENAME)).unwrap(),
        malformed
    );
    assert_eq!(load_store(&config).unwrap().1, original);
}

#[test]
fn archive_copy_is_independent_even_when_source_has_another_hard_link() {
    let root = tempfile::tempdir().unwrap();
    let config = root.path().join("profile");
    let arch = root.path().join("archive");
    fs::create_dir(&arch).unwrap();
    let source = root.path().join("source.bin");
    let alias = root.path().join("second.bin");
    fs::write(&source, b"original").unwrap();
    fs::hard_link(&source, &alias).unwrap();
    set_directory(&config, arch.to_str().unwrap()).unwrap();
    import_files(&config, req(&arch, vec![alias.clone()], "alias")).unwrap();
    let store = load_store(&config).unwrap().1;
    let imported = Path::new(store.entries[0].source_path.as_ref().unwrap());
    fs::write(imported, b"archive-only").unwrap();
    assert_eq!(fs::read(&source).unwrap(), b"original");
    assert_eq!(fs::read(alias).unwrap(), b"original");
}

#[test]
fn same_profile_concurrent_writer_fails_without_touching_existing_store() {
    let temp = tempfile::tempdir().unwrap();
    let config = temp.path().join("profile");
    let dir = temp.path().join("archive");
    fs::create_dir(&dir).unwrap();
    let (index, mut store) = set_directory(&config, dir.to_str().unwrap()).unwrap();
    let before = fs::read(&index).unwrap();
    let lock = fs::File::open(config.join(".public-archive.write-lock")).unwrap();
    lock.try_lock().unwrap();
    store.tags.push("stale".into());
    assert!(save_store_checked(&config, &store, Some(&store.updated_at)).is_err());
    assert_eq!(fs::read(index).unwrap(), before);
    drop(lock);
    assert!(save_store_checked(&config, &store, Some(&store.updated_at)).is_ok());
}

#[test]
fn same_client_timestamp_two_edits_never_reuses_a_revision() {
    let temp = tempfile::tempdir().unwrap();
    let config = temp.path().join("profile");
    let dir = temp.path().join("archive");
    fs::create_dir(&dir).unwrap();
    let (_, mut edited) = set_directory(&config, dir.to_str().unwrap()).unwrap();
    let expected = edited.updated_at.clone();
    edited.updated_at = "2000-01-01T00:00:00Z".into();
    edited.tags.push("A".into());
    let a = save_store_checked(&config, &edited, Some(&expected))
        .unwrap()
        .1;
    edited.tags.push("B".into());
    let b = save_store_checked(&config, &edited, Some(&a.updated_at))
        .unwrap()
        .1;
    assert!(a.updated_at < b.updated_at);
    assert!(save_store_checked(&config, &edited, Some(&a.updated_at)).is_err());
}

#[test]
fn directory_link_or_linked_ancestor_is_not_a_regular_collection_or_library() {
    let temp = tempfile::tempdir().unwrap();
    let config = temp.path().join("profile");
    let dir = temp.path().join("archive");
    let real = temp.path().join("source");
    let link = temp.path().join("alias");
    fs::create_dir(&dir).unwrap();
    fs::create_dir(&real).unwrap();
    fs::write(real.join("art.pdf"), "original").unwrap();
    #[cfg(windows)]
    assert!(
        std::process::Command::new("cmd.exe")
            .args(["/d", "/c", "mklink", "/j"])
            .arg(&link)
            .arg(&real)
            .output()
            .unwrap()
            .status
            .success()
    );
    #[cfg(unix)]
    std::os::unix::fs::symlink(&real, &link).unwrap();
    let (_, empty) = set_directory(&config, dir.to_str().unwrap()).unwrap();
    assert!(import_files(&config, req(&dir, vec![link.join("art.pdf")], "file")).is_err());
    assert!(import_files(&config, req(&dir, vec![link.clone()], "folder")).is_err());
    assert!(set_directory(&config, link.to_str().unwrap()).is_err());
    assert_eq!(load_store(&config).unwrap().1, empty);
    assert_eq!(fs::read_dir(real).unwrap().count(), 1);
}
