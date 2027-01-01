//! Integration regressions for the same operation used by the Eagle IPC handlers.
//! Every archive, library and SQLite database is temporary. Nothing uses an installed
//! Eagle instance, network, system picker, or a user's real vault.
use super::super::db::{NewEntryRecord, VaultDb};
use super::{EagleRequest, Mode, apply};
use crate::core::services::AssetMediaRegistry;
use crate::shared::domain::{AssetStorageMode, PublicArchiveEntry};
use crate::shared::protocol::{AssetBatchMutation, AssetVaultQuery, ManageFoldersRequest};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tempfile::TempDir;
use zip::{ZipWriter, write::SimpleFileOptions};

const ORIGINAL: &[u8] = b"A tiny editable text document.\n";
const TITLE: &str = "素材 样本";
const URL: &str = "https://example.invalid/asset";
fn raw_item(id: &str) -> Value {
    json!({
        "id":id,"name":TITLE,"ext":"txt","annotation":"Eagle 原始注释","tags":["参考","蓝色"],
        "folders":["CHILD"],"star":4,"url":URL,"size":ORIGINAL.len(),
        "mtime":1700000000000i64,"btime":1690000000000i64,"modificationTime":1700000000000i64,
        "width":100,"height":50,"palettes":[{"color":[20,40,80],"ratio":75}],
        "comments":[{"id":"C0","annotation":"位置标注","x":3,"y":5}],
        "myFutureField":{"keep":["x",42]}
    })
}
fn root_folder() -> Value {
    json!({"id":"ROOT","name":"Eagle 顶层","children":[{"id":"CHILD","name":"子分类","children":[]}]})
}
fn library_header() -> Value {
    json!({"name":"验收库","applicationVersion":"4.0.0","folders":[root_folder()],
           "tagsGroups":[{"name":"色彩","tags":["蓝色"]}],"quickAccess":[{"type":"folder","id":"CHILD"}],
           "smartFolders":[]})
}
fn scratch_lib(parent: &Path, name: &str, id: &str) -> PathBuf {
    let root = parent.join(name);
    let info = root.join("images").join(format!("{id}.info"));
    fs::create_dir_all(&info).unwrap();
    fs::write(
        root.join("metadata.json"),
        serde_json::to_vec(&library_header()).unwrap(),
    )
    .unwrap();
    fs::write(
        info.join("metadata.json"),
        serde_json::to_vec(&raw_item(id)).unwrap(),
    )
    .unwrap();
    fs::write(info.join(format!("{TITLE}.txt")), ORIGINAL).unwrap();
    fs::write(
        info.join(format!("{TITLE}_thumbnail.png")),
        b"only a thumbnail",
    )
    .unwrap();
    fs::write(root.join("mtime.json"), br#"{"all":1}"#).unwrap();
    root
}
// BTreeMap snapshots prove that the upstream library is byte-for-byte unchanged.
fn files(root: &Path) -> BTreeMap<String, Vec<u8>> {
    let mut output = BTreeMap::new();
    if !root.is_dir() {
        return output;
    }
    let mut dirs = vec![root.to_path_buf()];
    while let Some(dir) = dirs.pop() {
        for en in fs::read_dir(&dir).unwrap() {
            let en = en.unwrap();
            let path = en.path();
            if en.file_type().unwrap().is_dir() {
                dirs.push(path)
            } else {
                output.insert(
                    path.strip_prefix(root)
                        .unwrap()
                        .to_string_lossy()
                        .replace('\\', "/"),
                    fs::read(path).unwrap(),
                );
            }
        }
    }
    output
}
fn pack(path: &Path, rows: &[(String, Vec<u8>)]) {
    let mut zip = ZipWriter::new(fs::File::create(path).unwrap());
    for (name, data) in rows {
        zip.start_file(name, SimpleFileOptions::default()).unwrap();
        zip.write_all(data).unwrap();
    }
    zip.finish().unwrap();
}
fn pack_members() -> Vec<(String, Vec<u8>)> {
    let item = raw_item("ITEM01");
    let header = json!({"images":[item],"folder":root_folder()});
    vec![
        ("pack.json".into(), serde_json::to_vec(&header).unwrap()),
        (
            "ITEM01.info/metadata.json".into(),
            serde_json::to_vec(&item).unwrap(),
        ),
        (format!("ITEM01.info/{TITLE}.txt"), ORIGINAL.to_vec()),
        (
            format!("ITEM01.info/{TITLE}_thumbnail.png"),
            b"preview only".to_vec(),
        ),
    ]
}
struct Case {
    tmp: TempDir,
    db: VaultDb,
    media: AssetMediaRegistry,
}
impl Case {
    fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("FileLane");
        fs::create_dir_all(&p).unwrap();
        let (db, _) = VaultDb::open_or_create(&p, Some("临时验收")).unwrap();
        Self {
            tmp,
            db,
            media: AssetMediaRegistry::new(),
        }
    }
    fn act(
        &self,
        mode: Mode,
        path: &Path,
        folder: Option<&str>,
        src: Option<&str>,
    ) -> Result<super::EagleReport, String> {
        apply(
            &self.db,
            &self.media,
            mode,
            EagleRequest {
                vault_id: self.db.vault_id.clone(),
                path: path.to_string_lossy().into_owned(),
                folder_id: folder.map(str::to_owned),
                source_id: src.map(str::to_owned),
            },
        )
    }
    fn rows(&self) -> Vec<PublicArchiveEntry> {
        self.db
            .query_layout(&AssetVaultQuery::default())
            .unwrap()
            .items
            .iter()
            .map(|r| self.db.get_entry(&r.id).unwrap().unwrap())
            .collect()
    }
    fn folder(&self, id: &str) {
        self.db
            .manage_folders(&ManageFoldersRequest {
                id: Some(id.into()),
                action: "create".into(),
                name: Some("我的归档目录".into()),
                ..Default::default()
            })
            .unwrap();
    }
}
fn asset(c: &Case) -> PublicArchiveEntry {
    c.rows()
        .into_iter()
        .find(|e| e.title == TITLE)
        .expect("one mapped asset, not a thumbnail or sidecar")
}
fn path(db: &VaultDb, e: &PublicArchiveEntry) -> PathBuf {
    db.vault_dir
        .join(e.source_path.as_ref().expect("physical file"))
}
fn assert_item(c: &Case, e: &PublicArchiveEntry, mode: AssetStorageMode) {
    assert_eq!(e.storage_mode, Some(mode));
    assert_eq!(e.source_url.as_deref(), Some(URL));
    assert_eq!(e.note.as_deref(), Some("Eagle 原始注释"));
    assert_eq!(e.rating, Some(4));
    assert!(e.tags.iter().any(|t| t == "参考") && e.tags.iter().any(|t| t == "蓝色"));
    let children = c.db.list_virtual_folders().unwrap();
    let top = children.iter().find(|v| v.name == "Eagle 顶层").unwrap();
    let child = children.iter().find(|v| v.name == "子分类").unwrap();
    assert_eq!(child.parent_id.as_deref(), Some(top.id.as_str()));
    assert!(e.folder_ids.as_ref().unwrap().contains(&child.id));
    let ext = serde_json::to_value(e.extensions.as_ref().unwrap()).unwrap();
    assert_eq!(
        ext["eagle"]["metadata"]["comments"],
        raw_item("ITEM01")["comments"]
    );
    assert_eq!(
        ext["eagle"]["metadata"]["myFutureField"],
        raw_item("ITEM01")["myFutureField"]
    );
    assert_eq!(e.file_meta.as_ref().unwrap().width_px, Some(100));
    assert!(
        e.dominant_colors
            .as_ref()
            .unwrap()
            .iter()
            .any(|v| v.hex.eq_ignore_ascii_case("#142850") && (v.weight - 0.75).abs() < 0.001)
    );
}
#[test]
fn native_pack_copies_once_into_selected_folder_with_original_metadata() {
    let c = Case::new();
    c.folder("destination");
    let p = c.tmp.path().join("分类.eaglepack");
    pack(&p, &pack_members());
    let before = fs::read(&p).unwrap();
    let report = c.act(Mode::Pack, &p, Some("destination"), None).unwrap();
    assert_eq!(report.imported, 1);
    let e = asset(&c);
    assert_eq!(c.db.entry_count(), 1);
    assert_item(&c, &e, AssetStorageMode::Managed);
    let dst = path(&c.db, &e).canonicalize().unwrap();
    assert!(dst.starts_with(c.db.vault_dir.canonicalize().unwrap()));
    assert_eq!(fs::read(&dst).unwrap(), ORIGINAL);
    let top =
        c.db.list_virtual_folders()
            .unwrap()
            .into_iter()
            .find(|v| v.name == "Eagle 顶层")
            .unwrap();
    assert_eq!(top.parent_id.as_deref(), Some("destination"));
    let redo = c.act(Mode::Pack, &p, Some("destination"), None).unwrap();
    assert_eq!(redo.imported, 0);
    assert_eq!(redo.existing, 1);
    assert_eq!(asset(&c).id, e.id);
    assert_eq!(c.db.entry_count(), 1);
    assert_eq!(fs::read(&p).unwrap(), before);
    c.folder("destination2");
    let second = c.act(Mode::Pack, &p, Some("destination2"), None).unwrap();
    let at_root = c.act(Mode::Pack, &p, None, None).unwrap();
    assert_eq!((second.imported, second.existing), (0, 1));
    assert_eq!((at_root.imported, at_root.existing), (0, 1));
    let f = c.db.list_virtual_folders().unwrap();
    let retained = asset(&c);
    assert_eq!(retained.id, e.id);
    assert_eq!(path(&c.db, &retained).canonicalize().unwrap(), dst);
    assert_eq!(c.db.entry_count(), 1);
    assert_eq!(files(&c.db.vault_dir.join("files")).len(), 1);
    for expected_parent in [Some("destination"), Some("destination2"), None] {
        let parent = f
            .iter()
            .find(|v| v.name == "Eagle 顶层" && v.parent_id.as_deref() == expected_parent)
            .expect("one tree per destination");
        let child = f
            .iter()
            .find(|v| v.parent_id.as_deref() == Some(&parent.id) && v.name == "子分类")
            .unwrap();
        assert!(retained.folder_ids.as_ref().unwrap().contains(&child.id));
    }

    // Detach only our temporary source, not an actual user file.
    fs::rename(&p, c.tmp.path().join("source-not-mounted")).unwrap();
    assert_eq!(fs::read(dst).unwrap(), ORIGINAL);
}
#[test]
fn wrapped_library_pack_imports_only_originals() {
    let c = Case::new();
    let src = scratch_lib(c.tmp.path(), "样板.library", "ITEM01");
    let p = c.tmp.path().join("导出库.eaglepack");
    let rows = files(&src)
        .into_iter()
        .map(|(n, b)| (format!("样板.library/{n}"), b))
        .collect::<Vec<_>>();
    pack(&p, &rows);
    let result = c.act(Mode::Pack, &p, None, None).unwrap();
    assert_eq!(result.imported, 1);
    assert_item(&c, &asset(&c), AssetStorageMode::Managed);
    assert_eq!(c.db.entry_count(), 1);
    assert_eq!(fs::read(path(&c.db, &asset(&c))).unwrap(), ORIGINAL);
}
#[test]
fn library_index_in_place_reopens_and_relink_preserves_local_edits() {
    let c = Case::new();
    let src = scratch_lib(c.tmp.path(), "原位置.library", "ITEM01");
    let snapshot = files(&src);
    let out = c.act(Mode::Index, &src, None, None).unwrap();
    assert_eq!(out.imported, 1);
    let sid = out.source_id.unwrap();
    let e = asset(&c);
    assert_item(&c, &e, AssetStorageMode::Indexed);
    assert_eq!(e.source_id, Some(sid.clone()));
    assert!(
        path(&c.db, &e)
            .canonicalize()
            .unwrap()
            .starts_with(src.canonicalize().unwrap())
    );
    assert!(files(&c.db.vault_dir.join("files")).is_empty());
    assert_eq!(snapshot, files(&src));
    c.folder("local");
    c.db.batch_mutate(&AssetBatchMutation {
        ids: vec![e.id.clone()],
        add_tags: Some(vec!["本地标记".into()]),
        rating: Some(5),
        add_folder_ids: Some(vec!["local".into()]),
        note: Some("本地编辑".into()),
        ..Default::default()
    })
    .unwrap();
    let again = c.act(Mode::Index, &src, None, None).unwrap();
    assert_eq!(again.existing, 1);
    assert_eq!(again.source_id.as_deref(), Some(sid.as_str()));
    assert_eq!(c.db.entry_count(), 1);
    let moved = c.tmp.path().join("不同盘目录模拟").join("改名.library");
    fs::create_dir_all(moved.parent().unwrap()).unwrap();
    fs::rename(&src, &moved).unwrap();
    let wrong = scratch_lib(c.tmp.path(), "另一个.library", "OTHERITEM");
    let prev = asset(&c);
    assert!(c.act(Mode::Relink, &src, None, Some(&sid)).is_err());
    assert!(c.act(Mode::Relink, &wrong, None, Some(&sid)).is_err());
    assert_eq!(
        asset(&c),
        prev,
        "wrong/offline roots cannot replace the original data"
    );
    c.act(Mode::Relink, &moved, None, Some(&sid)).unwrap();
    let e2 = asset(&c);
    assert_eq!(e2.id, e.id);
    assert_eq!(e2.source_id.as_deref(), Some(sid.as_str()));
    assert_eq!(e2.rating, Some(5));
    assert_eq!(e2.note.as_deref(), Some("本地编辑"));
    assert!(e2.tags.iter().any(|t| t == "本地标记"));
    assert!(e2.folder_ids.as_ref().unwrap().iter().any(|v| v == "local"));
    assert!(
        path(&c.db, &e2)
            .canonicalize()
            .unwrap()
            .starts_with(moved.canonicalize().unwrap())
    );
    assert_eq!(fs::read(path(&c.db, &e2)).unwrap(), ORIGINAL);
    let folder_rows = c.db.list_virtual_folders().unwrap();
    assert_eq!(folder_rows.iter().filter(|v| v.name == "子分类").count(), 1);
    assert_eq!(files(&moved), snapshot);
    assert!(files(&c.db.vault_dir.join("files")).is_empty());
    let (cold, _) = VaultDb::open_or_create(&c.db.vault_dir, None).unwrap();
    assert_eq!(cold.get_entry(&e.id).unwrap().unwrap(), e2);
    let root = cold
        .list_sources()
        .unwrap()
        .into_iter()
        .find(|s| s.id == sid)
        .unwrap()
        .root_path
        .unwrap();
    assert_eq!(
        PathBuf::from(root).canonicalize().unwrap(),
        moved.canonicalize().unwrap()
    );
}
#[test]
fn failures_do_not_publish_files_folders_or_sources_and_leave_unrelated_rows() {
    let c = Case::new();
    let legacy: PublicArchiveEntry = serde_json::from_value(json!({
        "id":"old-asset","kind":"asset","category":"原有分类","title":"无关原条目","tags":["保留"],
        "createdAt":"2025-01-01T00:00:00Z","updatedAt":"2025-01-01T00:00:00Z",
        "storageMode":"managed","extensions":{"userMetadata":{"future":[1,9]}}
    }))
    .unwrap();
    c.db.batch_upsert_entries(&[NewEntryRecord {
        entry: legacy,
        path_tokens: "old-asset".into(),
    }])
    .unwrap();
    let before = c.rows();
    let sources = c.db.list_sources().unwrap();
    let folders = c.db.list_virtual_folders().unwrap();
    let p = c.tmp.path().join("无效.eaglepack");
    pack(&p, &pack_members());
    assert!(c.act(Mode::Pack, &p, Some("no-such-folder"), None).is_err());
    let mut missing = pack_members();
    missing.retain(|(n, _)| !n.ends_with(".txt"));
    // Unlike an Eagle bookmark this missing original has no fallback URL.
    let mut item = raw_item("ITEM01");
    item["url"] = json!("");
    missing[0].1 = serde_json::to_vec(&json!({"images":[item],"folder":root_folder()})).unwrap();
    pack(&p, &missing);
    assert!(c.act(Mode::Pack, &p, None, None).is_err());
    // A structural invalid-path row has no data and is never extracted.
    let mut bad = pack_members();
    bad.push(("../refused-component".into(), vec![]));
    pack(&p, &bad);
    assert!(c.act(Mode::Pack, &p, None, None).is_err());
    assert_eq!(c.rows(), before);
    assert_eq!(c.db.list_virtual_folders().unwrap(), folders);
    assert_eq!(c.db.list_sources().unwrap(), sources);
    assert!(files(&c.db.vault_dir.join("files")).is_empty());
}

#[test]
fn wrapped_pack_missing_late_original_rolls_back_physical_copies_and_folder_rows() {
    let c = Case::new();
    let src = scratch_lib(c.tmp.path(), "rollback.library", "A_FIRST");
    let missing = src.join("images/Z_SECOND.info");
    fs::create_dir_all(&missing).unwrap();
    let mut data = raw_item("Z_SECOND");
    data["url"] = json!("");
    fs::write(
        missing.join("metadata.json"),
        serde_json::to_vec(&data).unwrap(),
    )
    .unwrap();
    let p = c.tmp.path().join("部分素材丢失.eaglepack");
    let rows = files(&src).into_iter().collect::<Vec<_>>();
    pack(&p, &rows);
    let before = files(&src);
    let folders = c.db.list_virtual_folders().unwrap();
    assert!(c.act(Mode::Pack, &p, None, None).is_err());
    assert_eq!(c.db.entry_count(), 0);
    assert_eq!(c.db.list_virtual_folders().unwrap(), folders);
    assert!(files(&c.db.vault_dir.join("files")).is_empty());
    assert_eq!(files(&src), before);
}

#[test]
fn linked_web_bookmark_is_retained_but_missing_document_with_attribution_is_not_a_bookmark() {
    let c = Case::new();
    let p = c.tmp.path().join("书签.eaglepack");
    let id = "URL001";
    let item =
        json!({"id":id,"name":"网页收藏","ext":"url","url":URL,"tags":["参考"],"folders":[]});
    pack(
        &p,
        &[
            (
                "pack.json".into(),
                serde_json::to_vec(&json!({"images":[item]})).unwrap(),
            ),
            (
                format!("{id}.info/metadata.json"),
                serde_json::to_vec(&item).unwrap(),
            ),
        ],
    );
    c.act(Mode::Pack, &p, None, None).unwrap();
    let before = c.rows();
    assert_eq!(before.len(), 1);
    assert_eq!(before[0].source_url.as_deref(), Some(URL));
    assert!(before[0].source_path.is_none());
    let mut missing = pack_members();
    missing.retain(|(n, _)| !n.ends_with(".txt")); // retains genuine attribution URL in the metadata
    pack(&p, &missing);
    assert!(
        c.act(Mode::Pack, &p, None, None).is_err(),
        "a missing original must not silently become a bookmark"
    );
    assert_eq!(c.rows(), before);
}

#[test]
fn same_path_replaced_by_unrelated_library_cannot_repurpose_existing_source() {
    let c = Case::new();
    let src = scratch_lib(c.tmp.path(), "external.library", "SET_A");
    let first = c.act(Mode::Index, &src, None, None).unwrap();
    let before = c.rows();
    fs::rename(&src, c.tmp.path().join("old.library")).unwrap();
    let replaced = scratch_lib(c.tmp.path(), "external.library", "SET_B");
    assert!(
        c.act(Mode::Index, &replaced, None, None).is_err(),
        "an unrelated library at the same drive path is not the existing source"
    );
    assert_eq!(c.rows(), before);
    let sid = first.source_id.unwrap();
    let descriptor: Value =
        c.db.get_meta(&format!("eagle.source.{sid}"))
            .unwrap()
            .unwrap();
    assert_eq!(
        descriptor["header"]["tagsGroups"],
        library_header()["tagsGroups"]
    );
    assert_eq!(
        descriptor["header"]["quickAccess"],
        library_header()["quickAccess"]
    );
}

#[tokio::test]
async fn production_bridge_routes_use_camel_case_payloads_and_publish_committed_results() {
    use crate::core::{BridgeRegistry, EventBus};
    use crate::shared::protocol::{commands as cmd, events};
    use std::sync::Arc;
    let temp = tempfile::tempdir().unwrap();
    let registry = BridgeRegistry::new();
    let media = Arc::new(AssetMediaRegistry::new());
    let events = Arc::new(EventBus::new());
    let manager = Arc::new(super::super::session::VaultManager::new(
        temp.path().join("config"),
        media.clone(),
        events.clone(),
    ));
    let (vault, _, _) = manager
        .create_or_open(temp.path().join("vault").to_str().unwrap(), Some("实例"))
        .unwrap();
    let mut cleanup = vec![];
    super::register(&registry, &manager, &media, &events, &mut cleanup);
    let mut stream = events.subscribe();
    let src = scratch_lib(temp.path(), "输入.library", "REALID");
    let source_before = files(&src);
    let req = json!({"vaultId":vault.id,"path":src});
    let idx = registry
        .invoke(cmd::ASSET_VAULT_INDEX_EAGLE_LIBRARY, req)
        .await
        .unwrap();
    assert_eq!(idx["imported"], 1);
    let id = idx["sourceId"].as_str().unwrap();
    let ev = stream.try_recv().unwrap();
    assert_eq!(ev.event, events::ASSET_VAULT_ENTRIES_CHANGED);
    assert_eq!(ev.payload["vaultId"], vault.id);
    let moved = temp.path().join("新名称.library");
    fs::rename(src, &moved).unwrap();
    let rel = registry
        .invoke(
            cmd::ASSET_VAULT_RELINK_EAGLE_LIBRARY,
            json!({"vaultId":vault.id,"sourceId":id,"path":moved}),
        )
        .await
        .unwrap();
    assert_eq!(rel["sourceId"], id);
    assert_eq!(rel["existing"], 1);
    let p = temp.path().join("物料.eaglepack");
    pack(&p, &pack_members());
    let failed = registry
        .invoke(
            cmd::ASSET_VAULT_IMPORT_EAGLE_PACK,
            json!({"vaultId":"stale-vault","path":p}),
        )
        .await;
    assert!(failed.is_err());
    let published = registry
        .invoke(
            cmd::ASSET_VAULT_IMPORT_EAGLE_PACK,
            json!({"vaultId":vault.id,"path":p}),
        )
        .await
        .unwrap();
    assert_eq!(published["imported"], 1);
    assert_eq!(manager.require_active_db().unwrap().entry_count(), 2);
    assert_eq!(files(&moved), source_before);
    for dispose in cleanup {
        dispose();
    }
    assert!(registry.registered_commands().is_empty());
    manager.stop_active_session();
}

#[test]
fn reindex_merges_new_eagle_values_without_replacing_filelane_edits() {
    let c = Case::new();
    let src = scratch_lib(c.tmp.path(), "编辑.library", "ITEM01");
    c.act(Mode::Index, &src, None, None).unwrap();
    let initial = asset(&c);
    c.db.batch_mutate(&AssetBatchMutation {
        ids: vec![initial.id.clone()],
        rating: Some(5),
        add_tags: Some(vec!["本地标签".into()]),
        ..Default::default()
    })
    .unwrap();
    let children = c.db.list_virtual_folders().unwrap();
    let root = children.iter().find(|f| f.name == "Eagle 顶层").unwrap();
    let child = children.iter().find(|f| f.name == "子分类").unwrap();
    c.db.manage_folders(&ManageFoldersRequest {
        action: "rename".into(),
        id: Some(root.id.clone()),
        name: Some("本地文件夹名称".into()),
        ..Default::default()
    })
    .unwrap();
    let mut raw = raw_item("ITEM01");
    raw["tags"] = json!(["蓝色", "新增标签"]);
    raw["star"] = json!(2);
    raw["annotation"] = json!("Eagle 端更改");
    raw["myFutureField"] = json!({"new":[true,42]});
    fs::write(
        src.join("images/ITEM01.info/metadata.json"),
        serde_json::to_vec(&raw).unwrap(),
    )
    .unwrap();
    let mut head = library_header();
    head["folders"][0]["name"] = json!("Eagle 新名称");
    head["folders"][0]["children"][0]["name"] = json!("更新后的子分类");
    fs::write(
        src.join("metadata.json"),
        serde_json::to_vec(&head).unwrap(),
    )
    .unwrap();
    let before = files(&src);
    c.act(Mode::Index, &src, None, None).unwrap();
    let updated = asset(&c);
    assert_eq!(updated.rating, Some(5));
    assert_eq!(updated.note.as_deref(), Some("Eagle 端更改"));
    assert!(updated.tags.iter().any(|t| t == "本地标签"));
    assert!(updated.tags.iter().any(|t| t == "新增标签"));
    assert!(!updated.tags.iter().any(|t| t == "参考"));
    assert_eq!(
        updated.extensions.unwrap()["eagle"]["metadata"]["myFutureField"],
        raw["myFutureField"]
    );
    let res = c.db.list_virtual_folders().unwrap();
    assert_eq!(
        res.iter().find(|f| f.id == root.id).unwrap().name,
        "本地文件夹名称"
    );
    assert_eq!(
        res.iter().find(|f| f.id == child.id).unwrap().name,
        "更新后的子分类"
    );
    assert_eq!(files(&src), before);
}

#[test]
fn original_pack_and_sidecar_metadata_disagreements_are_not_silently_discarded() {
    let c = Case::new();
    let p = c.tmp.path().join("批注来源.eaglepack");
    let mut rows = pack_members();
    let mut side = raw_item("ITEM01");
    side["annotation"] = json!("sidecar 中另一份原始注释");
    rows[1].1 = serde_json::to_vec(&side).unwrap();
    pack(&p, &rows);
    c.act(Mode::Pack, &p, None, None).unwrap();
    let e = asset(&c);
    assert_eq!(e.note.as_deref(), Some("Eagle 原始注释"));
    assert_eq!(
        e.extensions.unwrap()["eagle"]["sidecarConflicts"]["annotation"],
        side["annotation"]
    );

    let p = c.tmp.path().join("无文件书签.eaglepack");
    let bookmark = json!({"id":"LINK01","name":"纯链接","ext":"website","url":URL});
    pack(
        &p,
        &[(
            "pack.json".into(),
            serde_json::to_vec(&json!({"images":[bookmark]})).unwrap(),
        )],
    );
    let r = c.act(Mode::Pack, &p, None, None).unwrap();
    assert_eq!(r.imported, 1);
    assert_eq!(r.missing, 0);
    assert_eq!(
        c.rows()
            .into_iter()
            .find(|e| e.title == "纯链接")
            .unwrap()
            .source_url
            .as_deref(),
        Some(URL)
    );
}

#[test]
fn remove_index_source_preserves_eagle_bytes_and_rejects_stale_rescan() {
    let c = Case::new();
    let upstream = scratch_lib(c.tmp.path(), "移除索引.library", "ITEM01");
    let before = files(&upstream);
    let id = c
        .act(Mode::Index, &upstream, None, None)
        .unwrap()
        .source_id
        .unwrap();
    assert_eq!(c.db.list_virtual_folders().unwrap().len(), 2);
    assert_eq!(c.db.remove_source(&id, true).unwrap(), (true, 1));
    assert!(c.rows().is_empty());
    assert!(c.db.list_virtual_folders().unwrap().is_empty());
    assert!(
        c.db.get_meta::<Value>(&format!("eagle.source.{id}"))
            .unwrap()
            .is_none()
    );
    assert!(c.act(Mode::Rescan, &upstream, None, Some(&id)).is_err());
    assert!(c.rows().is_empty());
    let new = c
        .act(Mode::Index, &upstream, None, None)
        .unwrap()
        .source_id
        .unwrap();
    assert_ne!(new, id);
    assert_eq!(c.rows().len(), 1);
    assert_eq!(files(&upstream), before);
}

#[test]
fn removing_eagle_index_does_not_remove_manually_created_child_folder() {
    let c = Case::new();
    let upstream = scratch_lib(c.tmp.path(), "用户目录.library", "ITEM01");
    let id = c
        .act(Mode::Index, &upstream, None, None)
        .unwrap()
        .source_id
        .unwrap();
    let parent =
        c.db.list_virtual_folders()
            .unwrap()
            .into_iter()
            .find(|f| f.name == "子分类")
            .unwrap()
            .id;
    c.db.manage_folders(&ManageFoldersRequest {
        action: "create".into(),
        id: Some("user-child".into()),
        parent_id: Some(parent),
        name: Some("我的分类".into()),
        ..Default::default()
    })
    .unwrap();
    c.db.remove_source(&id, true).unwrap();
    let folders = c.db.list_virtual_folders().unwrap();
    assert_eq!(folders.len(), 3);
    assert!(folders.iter().any(|f| f.id == "user-child"));
}
