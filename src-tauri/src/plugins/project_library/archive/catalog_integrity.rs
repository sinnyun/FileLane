//! Validate the logical inventory, not the size of the compressed volumes.
use super::{Result, safe};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};

struct Inventory<'a> {
    rows: BTreeMap<&'a str, &'a Value>,
    bytes: u64,
    invalid: bool,
}

fn inventory(groups: &Value) -> Inventory<'_> {
    let mut out = Inventory { rows: BTreeMap::new(), bytes: 0, invalid: false };
    let mut case_keys = HashSet::new();
    let Some(groups) = groups.as_array() else { out.invalid = true; return out };
    for group in groups {
        let Some(files) = group["files"].as_array() else { out.invalid = true; continue };
        for file in files {
            let (Some(rel), Some(size)) = (file["relPath"].as_str(), file["size"].as_u64()) else {
                out.invalid = true; continue;
            };
            if !safe(rel) || !file["mtimeMs"].is_number() || !case_keys.insert(rel.to_lowercase()) {
                out.invalid = true; continue;
            }
            let Some(sum) = out.bytes.checked_add(size) else { out.invalid = true; continue };
            out.bytes = sum;
            out.rows.insert(rel, file);
        }
    }
    out
}

// Old LocalFolio counts describe the initial snapshot, not necessarily the current one.
// In particular an automatic append can inherit the old header and increment versions.
fn expected(header: &Value) -> Option<(u64, Option<u64>)> {
    if header["mode"] != "archived" { return None }
    let totals = &header["catalogTotals"];
    if totals["version"].as_u64() == Some(1) {
        return Some((totals["fileCount"].as_u64()?, Some(totals["totalBytes"].as_u64()?)));
    }
    if header["versions"].as_u64() != Some(1) { return None }
    Some((header["archivedFileCount"].as_u64()?, header["originalBytes"].as_u64()))
}

fn removed(meta: &Value) -> Option<HashSet<&str>> {
    if meta["removedPaths"].is_null() { return Some(HashSet::new()) }
    meta["removedPaths"].as_array()?.iter().map(|v| v.as_str().filter(|r| safe(r))).collect()
}

fn totals_match(count: u64, bytes: u64, need: (u64, Option<u64>), tombstones: usize) -> bool {
    if tombstones == 0 { count == need.0 && need.1.is_none_or(|b| b == bytes) }
    else { count == need.0 || count.checked_add(tombstones as u64) == Some(need.0) }
}

/// Read-only: report the contents of FileLane catalog; never substitute a legacy inventory.
pub(super) fn assess(data: &mut Value) -> Option<String> {
    let need = expected(&data["archive"])?;
    let found = inventory(&data["groups"]);
    let tombstones = removed(data);
    let n = found.rows.len() as u64;
    if !found.invalid && tombstones.as_ref().is_some_and(|r|
        r.iter().all(|p| !found.rows.contains_key(p)) && totals_match(n, found.bytes, need, if data["archive"]["catalogTotals"].is_null() {r.len()} else {0})
    ) { return None; }
    let reason = format!("归档清单与记录不一致（清单 {n} 项，归档头 {} 项），条目或总字节数未通过核对；请勿按当前清单恢复或释放文件。", need.0)
    ;
    let diag = json!({"status":"incomplete","expectedFileCount":need.0,"actualFileCount":n,
                      "expectedBytes":need.1,"actualBytes":found.bytes,"reason":&reason});

    data["catalogIntegrity"] = diag;
    Some(reason)
}

/// Legacy archives (e.g. LocalFolio) may contain app/OS cache files that were
/// excluded from the logical inventory count (`archivedFileCount`/`originalBytes`).
pub(crate) fn is_ignored_archive_cache(rel: &str) -> bool {
    let first_is_legacy_cache = rel
        .split('/')
        .next()
        .is_some_and(|s| s.eq_ignore_ascii_case(".project_data"));
    if first_is_legacy_cache {
        return true;
    }
    let base = rel.rsplit('/').next().unwrap_or(rel);
    matches!(
        base.to_ascii_lowercase().as_str(),
        "thumbs.db" | "desktop.ini" | ".ds_store"
    )
}

/// A small or unreadable listing must never replace a catalog, including one already damaged.
pub(super) fn check_rebuild(meta: &Value, files: &[Value]) -> Result<()> {
    let new_groups = json!([{ "files":files }]);
    let new = inventory(&new_groups);
    let removed = removed(meta).ok_or("无效的逻辑删除记录，原清单未改动")?;
    if new.invalid || !removed.iter().all(|p| !new.rows.contains_key(p)) {
        return Err("归档列目录包含无法验证或冲突的路径，原清单未改动".into());
    }
    if let Some(need) = expected(&meta["archive"])
        && !totals_match(new.rows.len() as u64, new.bytes, need, if meta["archive"]["catalogTotals"].is_null() {removed.len()} else {0}) {
        let expected_bytes = need
            .1
            .map(|b| format!("/{b} 字节"))
            .unwrap_or_default();
        return Err(format!(
            "包内有效清单 {} 项/{} 字节，与归档头 {} 项{expected_bytes}不符，原清单未改动",
            new.rows.len(),
            new.bytes,
            need.0
        )
        .into());
    }
    let before = inventory(&meta["groups"]);
    if before.rows.keys().any(|k| !removed.contains(*k) && !new.rows.contains_key(*k)) {
        return Err("包内目录不能解释已知文件的缺失，原清单未改动；请先核对归档版本".into());
    }
    Ok(())
}

pub(crate) fn stamp_verified(meta: &mut Value, listing: &BTreeMap<String, super::engine::ListedArchiveEntry>) -> Result<()> {
    let new = inventory(&meta["groups"]);
    let excluded = removed(meta).ok_or("逻辑删除记录无效，未更新归档清单")?;
    if new.invalid || listing.iter().any(|(p, i)| !safe(p) ||
        (!excluded.contains(p.as_str())
            && !new.rows.get(p.as_str()).is_some_and(|v| v["size"].as_u64() == Some(i.size))
            && (new.rows.contains_key(p.as_str()) || !is_ignored_archive_cache(p)))) ||
        new.rows.iter().any(|(p, v)| excluded.contains(*p) ||
            !listing.get(*p).is_some_and(|i| Some(i.size) == v["size"].as_u64())) {
        return Err("最新归档的完整文件目录与待保存清单不一致，尚未更新清单".into());
    }
    let totals = json!({"version":1,"fileCount":new.rows.len(),"totalBytes":new.bytes});
    meta["archive"]["catalogTotals"] = totals;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugins::project_library::archive::{
        catalog::{read_catalog, reconcile_from_archive, store_catalog},
        engine::{self, ListedArchiveEntry},
        tx::execute_checkout,
    };
    use std::{fs, path::Path};

    fn row(i: usize, size: u64) -> Value {
        json!({"relPath":format!("资料/样本 {i:03}.dat"),"size":size,"mtimeMs":1_700_000_000_000u64})
    }
    fn partial(root: &Path, count: u64, bytes: u64, parts: u64, rows: Vec<Value>) -> Result<Value> {
        let data = json!({"archive":{"mode":"archived","archiveFileName":"sample.zpaq","versions":1,"volumeCount":parts,
            "archivedFileCount":count,"originalBytes":bytes}, "groups":[{"files":rows}]});
        store_catalog(root,&data)?;
        Ok(data)
    }

    #[test]
    fn catalog_integrity_557_header_three_rows_no_original_blocks_before_extraction() -> Result<()> {
        let d = tempfile::tempdir()?;
        let root = d.path();
        partial(root,557,25_287_206_773,2,vec![row(0,70),row(1,976),row(2,105)])?;
        let path = root.join(".filelane/archive.json");
        let before = fs::read(&path)?;
        let meta = read_catalog(root)?;
        assert_eq!(meta["catalogOutOfSync"],true);
        let bad = &meta["catalogIntegrity"];
        assert_eq!(bad["status"],"incomplete");
        assert_eq!(bad["expectedFileCount"],557);
        assert_eq!(bad["actualFileCount"],3);
        assert_eq!(bad["actualBytes"],1151);
        assert!(!root.join(".folio-meta").exists());
        assert!(execute_checkout(root,"sample.zpaq","restore","",false).unwrap_err().to_string().contains("557"));
        assert_eq!(fs::read(path)?,before);
        Ok(())
    }

    #[test]
    fn catalog_integrity_missing_tail_does_not_replace_catalog() -> Result<()> {
        let d=tempfile::tempdir()?;
        let root=d.path();
        fs::write(root.join("sample_00000001.zpaq"),b"synthetic, not an archive")?;
        partial(root,557,25_287_206_773,2,vec![row(0,70)])?;
        let path=root.join(".filelane/archive.json");
        let before=fs::read(&path)?;
        let err=reconcile_from_archive(root,"sample.zpaq",&read_catalog(root)?).unwrap_err().to_string();
        assert!(err.contains("分卷缺失") || err.contains("编号不连续"),"{err}");
        assert_eq!(fs::read(path)?,before);
        Ok(())
    }

    #[test]
    fn catalog_integrity_verified_active_totals_respect_tombstones_in_later_versions() -> Result<()> {
        let mut m=json!({"archive":{"mode":"archived","versions":2,"archivedFileCount":557,"originalBytes":99999},
            "groups":[{"files":[row(0,4096)]}],"removedPaths":["资料/已移除.dat"]});
        let mut real=BTreeMap::new();
        real.insert("资料/样本 000.dat".into(),ListedArchiveEntry {size:4096,mtime_ms:0});
        real.insert("资料/已移除.dat".into(),ListedArchiveEntry {size:2000,mtime_ms:0});
        stamp_verified(&mut m,&real)?;
        assert_eq!(m["archive"]["catalogTotals"],json!({"version":1,"fileCount":1,"totalBytes":4096}));
        assert_eq!(assess(&mut m),None);
        m["groups"][0]["files"][0]["size"]=json!(4097);
        assert!(assess(&mut m).is_some());
        real.insert("漏项".into(),ListedArchiveEntry {size:1,mtime_ms:0});
        assert!(stamp_verified(&mut m,&real).is_err());
        Ok(())
    }

    #[test]
    fn catalog_integrity_rejects_short_or_wrong_size_candidates() {
        let mut m=json!({"archive":{"mode":"archived","versions":1,"archivedFileCount":2,"originalBytes":2000},
            "groups":[{"files":[row(0,1000)]}]});
        assert!(assess(&mut m).is_some());
        assert!(check_rebuild(&m,&[row(0,1000)]).is_err());
        assert!(check_rebuild(&m,&[row(0,1000),row(1,999)]).is_err());
        assert!(check_rebuild(&m,&[row(1,1000),row(2,1000)]).is_err());
        assert!(check_rebuild(&m,&[row(0,1000),row(1,1000)]).is_ok());
        let msg = check_rebuild(&m,&[row(0,1000)]).unwrap_err().to_string();
        assert!(!msg.contains("Some("), "{msg}");
        assert!(msg.contains("2 项/2000 字节"), "{msg}");
    }

    #[test]
    fn ignored_archive_cache_matches_legacy_root_data_and_os_caches_only() -> Result<()> {
        assert!(is_ignored_archive_cache(".project_data/project.db"));
        assert!(is_ignored_archive_cache(".PROJECT_DATA/00536e1c.jpg"));
        assert!(is_ignored_archive_cache("资料/子目录/Thumbs.db"));
        assert!(is_ignored_archive_cache("desktop.ini"));
        assert!(is_ignored_archive_cache("xuan/.DS_Store"));
        assert!(!is_ignored_archive_cache("assets/.project_data/keep.psd"));
        assert!(!is_ignored_archive_cache("资料/样本 000.dat"));

        let mut m = json!({
            "archive": {"mode": "archived", "versions": 1, "archivedFileCount": 1, "originalBytes": 4096},
            "groups": [{"files": [row(0, 4096)]}],
        });
        let mut listing = BTreeMap::new();
        listing.insert("资料/样本 000.dat".into(), ListedArchiveEntry { size: 4096, mtime_ms: 0 });
        listing.insert(".project_data/project.db".into(), ListedArchiveEntry { size: 589824, mtime_ms: 0 });
        listing.insert(".project_data/thumb.jpg".into(), ListedArchiveEntry { size: 18521, mtime_ms: 0 });
        listing.insert("资料/Thumbs.db".into(), ListedArchiveEntry { size: 65024, mtime_ms: 0 });
        stamp_verified(&mut m, &listing)?;
        assert_eq!(m["archive"]["catalogTotals"], json!({"version": 1, "fileCount": 1, "totalBytes": 4096}));
        assert_eq!(assess(&mut m), None);

        // An unexpected non-cache file still fails verification.
        listing.insert("资料/漏算文件.psd".into(), ListedArchiveEntry { size: 10, mtime_ms: 0 });
        assert!(stamp_verified(&mut m, &listing).is_err());

        // If a cache-named path IS explicitly tracked, its exact size is still enforced.
        let mut tracked_cache = json!({
            "archive": {"mode": "archived", "versions": 1, "archivedFileCount": 1, "originalBytes": 100},
            "groups": [{"files": [{"relPath": "资料/Thumbs.db", "size": 100, "mtimeMs": 1}]}],
        });
        let mut mismatch = BTreeMap::new();
        mismatch.insert("资料/Thumbs.db".into(), ListedArchiveEntry { size: 101, mtime_ms: 0 });
        assert!(stamp_verified(&mut tracked_cache, &mismatch).is_err());
        Ok(())
    }

    #[test]
    #[ignore = "requires installed zpaqfranz, uses only disposable synthetic files"]
    fn catalog_integrity_native_rebuild_557_without_legacy_reopens_independently() -> Result<()> {
        let d = tempfile::tempdir()?;
        let root = d.path();
        let input = root.join("资料");
        fs::create_dir(&input)?;
        let mut sizes = vec![70,976,105];
        sizes.extend((3..557).map(|i| 1000+i));
        let sum = sizes.iter().sum::<u64>();
        for (i,&size) in sizes.iter().enumerate() {
            fs::write(root.join(row(i,size)["relPath"].as_str().unwrap()),vec![i as u8;size as usize])?;
        }
        assert!(engine::command(root)?.args(["a","sample.zpaq","资料","-m0"]).output()?.status.success());
        let three:Vec<_>=sizes.iter().take(3).enumerate().map(|(i,&n)|row(i,n)).collect();
        partial(root,557,sum+1,1,three.clone())?;
        let path=root.join(".filelane/archive.json");
        let before=fs::read(&path)?;
        assert!(reconcile_from_archive(root,"sample.zpaq",&read_catalog(root)?).is_err());
        assert_eq!(fs::read(&path)?,before);
        partial(root,557,sum,1,three)?;
        let r=reconcile_from_archive(root,"sample.zpaq",&read_catalog(root)?)?;
        assert_eq!(r["fileCount"],557);
        let persisted:Value=serde_json::from_slice(&fs::read(&path)?)?;
        assert_eq!(persisted["groups"][0]["files"].as_array().unwrap().len(),557);
        assert_eq!(persisted["archive"]["catalogTotals"]["totalBytes"],sum);
        assert!(read_catalog(root)?["catalogIntegrity"].is_null());
        assert!(!root.join(".folio-meta").exists());
        Ok(())
    }
}
