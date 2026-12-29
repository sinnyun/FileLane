//! Read-only scope checks shared by unelevated and elevated archive protection.
//! No recursive discovery and no archive content reads. Rechecking names is
//! preflight, not a filesystem transaction; the ACL writer must verify and
//! mutate the same open object, and must never grant access to arbitrary paths.
use super::catalog::{check_volumes, volumes};
use super::engine::Result;
use crate::core::fs_walk::{check_library_ancestors, existing_library_path};
use serde_json::{Value, json};
use std::{fs, path::{Path, PathBuf}};

pub(crate) fn check_root(root: &Path) -> Result<()> {
    check_library_ancestors(root)?;
    if !root.symlink_metadata()?.is_dir() {
        return Err("请选择有效的项目目录，已保留原权限".into());
    }
    Ok(())
}

/// The lock workflow only needs these two small JSON documents, not thumbnails,
/// annotations or archive payloads. Fail with an actionable reason when a
/// metadata file is explicitly marked as requiring recall; never read it just
/// to discover whether the ACL may be changed.
pub(crate) fn read_optional_manifest(path: &Path) -> Result<Option<Value>> {
    if !existing_library_path(path)? { return Ok(None); }
    let meta = path.symlink_metadata()?;
    if !meta.is_file() { return Err(format!("项目清单不是常规文件：{}", path.display()).into()); }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::{FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS, FILE_ATTRIBUTE_RECALL_ON_OPEN};
        if meta.file_attributes() & (FILE_ATTRIBUTE_OFFLINE | FILE_ATTRIBUTE_RECALL_ON_OPEN | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS) != 0 {
            return Err(format!("项目清单尚未在本机就绪，请先在同步盘中保留该清单后重试：{}",path.display()).into());
        }
    }
    let data: Value = serde_json::from_reader(std::io::BufReader::new(fs::File::open(path)?))?;
    if !data.is_object() || data["version"].as_u64().is_some_and(|version| version != 1) {
        return Err(format!("无法识别项目清单：{}", path.display()).into());
    }
    Ok(Some(data))
}

/// Mirror read_catalog's archive/restoredArchive precedence, without invoking
/// that routine's lock inspection (which could recurse into validate).
pub(crate) fn catalog_for_lock(root: &Path) -> Result<Value> {
    check_root(root)?;
    let original = read_optional_manifest(&root.join(".folio-meta/manifest.json"))?
        .unwrap_or(Value::Null);
    let mut archive = original["archive"].clone();
    let mut restored = original["restoredArchive"].clone();
    if let Some(mut overlay) = read_optional_manifest(&root.join(".filelane/archive.json"))? {
        archive = overlay["archive"].take();
        if !overlay["restoredArchive"].is_null() { restored = overlay["restoredArchive"].take(); }
    }
    if archive["mode"] == "archived" && !archive["archiveFileName"].is_string() {
        return Err("归档缺少文件名，已保留原权限".into());
    }
    Ok(json!({"archive":archive, "restoredArchive":restored}))
}

pub(crate) fn validate(root: &Path, artifacts: &[PathBuf]) -> Result<()> {
    if artifacts.is_empty() { return Err("未找到归档分卷，已保留项目目录原权限".into()); }
    let folder = root.file_name().and_then(|s| s.to_str()).ok_or("项目目录没有有效名称")?;
    let catalog = catalog_for_lock(root)?;
    let default_name = format!("{folder}.zpaq");
    let header = if catalog["archive"]["archiveFileName"].is_string() {
        &catalog["archive"]
    } else { &catalog["restoredArchive"] };
    let name = header["archiveFileName"].as_str().unwrap_or(&default_name);
    let (_, expected) = volumes(root, name)?;
    check_volumes(&expected, header["volumeCount"].as_u64().unwrap_or(1).max(1), name)?;
    let mut supplied = artifacts.to_vec();
    for path in &supplied {
        if path.parent() != Some(root) { return Err("归档分卷必须是已核验项目目录的直接文件".into()); }
        check_library_ancestors(path)?;
    }
    supplied.sort();
    if supplied != expected {
        return Err("提交的分卷与磁盘上的当前归档不完全一致，请刷新后重试；未更改权限".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_complete_direct_current_archive_sets_are_eligible() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("Project");
        fs::create_dir(&root).unwrap();
        let p = |name| root.join(name);
        for name in ["Project_001.zpaq", "Project_002.zpaq", "Project_backup.index", "Other.zpaq", "notes.txt"] {
            fs::write(p(name), b"fixture").unwrap();
        }
        let current = vec![p("Project_002.zpaq"), p("Project_backup.index"), p("Project_001.zpaq")];
        validate(&root, &current).unwrap();
        assert!(validate(&root, &[]).is_err());
        assert!(validate(&root, &current[..2]).is_err());
        assert!(validate(&root, &[p("Other.zpaq")]).is_err());
        let mut with_extra = current.clone();
        with_extra.push(p("notes.txt"));
        assert!(validate(&root, &with_extra).is_err());
        with_extra.pop();
        with_extra.push(current[0].clone());
        assert!(validate(&root, &with_extra).is_err());
        fs::remove_file(p("Project_001.zpaq")).unwrap();
        assert!(validate(&root, &current[..2]).is_err());
    }

    #[test]
    fn backup_or_index_without_data_is_not_a_project_to_lock() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("Proj");
        fs::create_dir(&root).unwrap();
        let backup = root.join("Proj_backup.txt");
        fs::write(&backup,b"fixture").unwrap();
        assert!(validate(&root,&[backup]).is_err());
    }

    #[test]
    fn renamed_archive_uses_manifest_not_a_supplied_filename() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("Folder");
        fs::create_dir_all(root.join(".folio-meta")).unwrap();
        fs::write(root.join(".folio-meta/manifest.json"), br#"{"version":1,"archive":{"mode":"archived","archiveFileName":"Design.zpaq","volumeCount":1}}"#).unwrap();
        let volume = root.join("Design.zpaq");
        fs::write(&volume,b"fixture").unwrap();
        validate(&root,&[volume]).unwrap();
        let other = root.join("Folder.zpaq");
        fs::write(&other,b"fixture").unwrap();
        assert!(validate(&root,&[other]).is_err());
    }

    #[test]
    fn lock_hint_preserves_overlay_metadata() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join(".filelane");
        fs::create_dir(&dir).unwrap();
        let doc = json!({"archive":{"mode":"archived","archiveFileName":"X.zpaq","custom":42},"untouched":{"note":true}});
        fs::write(dir.join("archive.json"),doc.to_string()).unwrap();
        super::super::catalog::store_lock_flag(tmp.path(), true).unwrap();
        let result = read_optional_manifest(&dir.join("archive.json")).unwrap().unwrap();
        let mut expected = doc;
        expected["archive"]["protectedLock"] = json!(true);
        assert_eq!(result,expected);
    }
}
