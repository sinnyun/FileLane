use super::super::db::{
    DEFAULT_MANAGED_SOURCE_ID, VaultDb, now_rfc3339, refresh_fts_for_entry, tokenize_path,
    upsert_entry_in_tx,
};
use super::{
    EagleReport, model,
    reader::{Inventory, R, checked, err},
};
use crate::core::services::AssetMediaRegistry;
use rusqlite::{OptionalExtension, Transaction, params};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::Path,
};

// All paths come from validated directory enumeration. Only brand-new unique managed item
// directories are written. TempDir cleans up all copied payloads if any step or commit fails.
pub(super) fn save(
    db: &VaultDb,
    media: &AssetMediaRegistry,
    inv: &Inventory,
    src: &Path,
    ns: &str,
    source: Option<String>,
    parent: Option<&str>,
    key: &str,
    descriptor: &Value,
    require_existing: bool,
) -> R<EagleReport> {
    let managed = source.is_none();
    let mut report = EagleReport {
        source_id: source.clone(),
        folders: inv.folders.len(),
        ..Default::default()
    };
    let mut stages = HashMap::new();
    if managed {
        let files = db.vault_dir.join("files");
        for item in &inv.items {
            let item_id = item.raw["id"].as_str().ok_or("缺少 Eagle ID")?;
            let Some(rel) = item.rel.as_ref() else {
                if !super::reader::bookmark(&item.raw) {
                    return Err(format!("素材包缺少原文件：{item_id}"));
                }
                continue;
            };
            let id = model::id(ns, "entry", item_id);
            let exists = {
                let conn = db.conn.lock().map_err(err)?;
                conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM entries WHERE id=?)",
                    [&id],
                    |r| r.get::<_, bool>(0),
                )
                .map_err(err)?
            };
            if exists {
                continue;
            }
            if !files.exists() {
                fs::create_dir(&files).map_err(err)?
            }
            checked(&files)?;
            let stage = tempfile::Builder::new()
                .prefix("item-")
                .tempdir_in(&files)
                .map_err(err)?;
            let source_file = inv.root.join(rel);
            let target = stage
                .path()
                .join(source_file.file_name().ok_or("缺少原文件名")?);
            let len = crate::core::public_archive::storage::copy_new(&source_file, &target)?;
            if len != fs::metadata(&source_file).map_err(err)?.len() {
                return Err("复制过程中源文件长度变化".into());
            }
            stages.insert(id, (stage, target));
        }
    }
    let mut published = vec![];
    let mut conn = db.conn.lock().map_err(err)?;
    let tx = conn.transaction().map_err(err)?;
    // Rescan/relink may finish enumeration after a user removes this source.
    // Never re-create its library, source descriptor, folder tree or rows.
    if require_existing && let Some(id)=source.as_ref()
        && !tx.query_row("SELECT EXISTS(SELECT 1 FROM sources WHERE id=? AND mode='indexed' AND kind='eagle_library')",[id],|r|r.get::<_,bool>(0)).map_err(err)? {
        return Err("Eagle 索引来源已移除".into());
    }

    if let Some(fid) = parent {
        if !tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM virtual_folders WHERE id=?1)",
                [fid],
                |r| r.get::<_, bool>(0),
            )
            .map_err(err)?
        {
            return Err("目标文件夹已不存在".into());
        }
    }
    let previous: Option<String> = tx
        .query_row(
            "SELECT value_json FROM vault_meta WHERE key=?",
            [key],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    let previous: Value = previous
        .map(|s| serde_json::from_str(&s))
        .transpose()
        .map_err(err)?
        .unwrap_or(Value::Null);
    // Re-importing an immutable package in another collection adds an independent virtual
    // tree without moving the old tree or copying any managed payload a second time.
    let folder_ns = if managed {
        model::id(ns, "destination", parent.unwrap_or(""))
    } else {
        ns.to_owned()
    };
    let folder_id = |fid: &str| model::id(&folder_ns, "folder", fid);
    for (fid, name, p, order) in &inv.folders {
        let pid = p
            .as_deref()
            .map(folder_id)
            .or_else(|| parent.map(String::from));
        tx.execute("INSERT INTO virtual_folders(id,parent_id,name,sort_order) VALUES (?1,?2,?3,?4) ON CONFLICT(id) DO NOTHING",params![folder_id(fid),pid,name,order]).map_err(err)?;
        if !managed && let Some(old) = previous["folderState"].get(fid) {
            let old_parent = old["parent"]
                .as_str()
                .map(folder_id)
                .or_else(|| previous["folderId"].as_str().map(String::from));
            tx.execute(
                "UPDATE virtual_folders SET name=CASE WHEN name=?2 THEN ?3 ELSE name END,
                 parent_id=CASE WHEN parent_id IS ?4 THEN ?5 ELSE parent_id END,
                 sort_order=CASE WHEN sort_order=?6 THEN ?7 ELSE sort_order END WHERE id=?1",
                params![
                    folder_id(fid),
                    old["name"].as_str(),
                    name,
                    old_parent,
                    pid,
                    old["order"].as_i64(),
                    order
                ],
            )
            .map_err(err)?;
        }
    }
    if let Some(s) = &source {
        tx.execute("INSERT INTO sources(id,mode,kind,name,root_path,volume_serial,watch_enabled) VALUES(?1,'indexed','eagle_library',?2,?3,?4,0) ON CONFLICT(id) DO UPDATE SET root_path=excluded.root_path, volume_serial=excluded.volume_serial",
            params![s,inv.header["name"].as_str().or_else(||src.file_stem()?.to_str()).unwrap_or("Eagle"),src.to_string_lossy(),super::super::healing::get_volume_serial(src)]).map_err(err)?;
    }
    let mut current = HashSet::new();
    let known: HashSet<_> = inv.folders.iter().map(|f| f.0.as_str()).collect();
    let mut existing_ids = HashSet::new();
    if let Some(s) = source.as_ref() {
        let mut q = tx
            .prepare("SELECT id FROM entries WHERE source_id=?")
            .map_err(err)?;
        for row in q.query_map([s], |r| r.get(0)).map_err(err)? {
            existing_ids.insert(row.map_err(err)?);
        }
    }
    for item in &inv.items {
        let raw = &item.raw;
        let eagle_id = raw["id"].as_str().ok_or("Eagle ID 缺失")?;
        let id = model::id(ns, "entry", eagle_id);
        current.insert(id.clone());
        let prior: Option<String> = tx
            .query_row(
                "SELECT extensions_json FROM entries WHERE id=?1",
                [&id],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?
            .flatten();
        let mut folders: Vec<_> = model::strings(&raw["folders"])
            .into_iter()
            .filter(|f| known.contains(f.as_str()))
            .map(|f| folder_id(&f))
            .collect();
        if let Some(p) = parent {
            folders.push(p.into())
        }
        if managed && prior.is_some() {
            // Same physical package, new destination: keep the managed payload and add membership only.
            for f in folders {
                tx.execute(
                    "INSERT OR IGNORE INTO entry_folders(entry_id,folder_id) VALUES(?,?)",
                    params![id, f],
                )
                .map_err(err)?;
            }
            report.existing += 1;
            continue;
        }
        let mut actual = item.rel.as_ref().map(|rel| inv.root.join(rel));
        if managed && actual.is_some() {
            let (stage, target) = stages.remove(&id).ok_or("收录期间目标发生更改，请重试")?;
            actual = Some(target);
            published.push(stage);
        }
        let accessible = actual.is_some() || super::reader::bookmark(raw);
        if !accessible {
            report.missing += 1;
        }
        let source_id = source.as_deref().unwrap_or(DEFAULT_MANAGED_SOURCE_ID);
        let entry = model::record(
            source_id,
            ns,
            item,
            actual.as_deref(),
            folders.clone(),
            managed,
            media,
        )?;
        if let Some(prev) = prior {
            let mut extensions: Value = serde_json::from_str(&prev).map_err(err)?;
            let old = &extensions["eagle"]["metadata"];
            // Three-way merge for user-editable annotations. Preserve FileLane edits and unrelated extensions.
            let old_tags = model::strings(&old["tags"]);
            let new_tags = &entry.tags;
            merge_links(&tx, "entry_tags", "tag", &id, &old_tags, new_tags)?;
            let old_folders = model::strings(&old["folders"])
                .into_iter()
                .map(|f| folder_id(&f))
                .collect::<Vec<_>>();
            let new_folders = model::strings(&raw["folders"])
                .into_iter()
                .filter(|f| known.contains(f.as_str()))
                .map(|f| folder_id(&f))
                .collect::<Vec<_>>();
            merge_links(
                &tx,
                "entry_folders",
                "folder_id",
                &id,
                &old_folders,
                &new_folders,
            )?;
            let m = entry.file_meta.as_ref().unwrap();
            tx.execute("UPDATE entries SET title=CASE WHEN title=?2 THEN ?3 ELSE title END,
                note=CASE WHEN COALESCE(note,'')=?4 THEN ?5 ELSE note END,
                rating=CASE WHEN rating=?6 THEN ?7 ELSE rating END,
                source_url=CASE WHEN COALESCE(source_url,'')=?8 THEN ?9 ELSE source_url END,
                source_path=?10,status=?11,ext=?12,
                thumb_state=CASE WHEN (mtime_ms!=?13 OR size_bytes!=?14) THEN ?15 ELSE thumb_state END,
                thumb_key=CASE WHEN (mtime_ms!=?13 OR size_bytes!=?14) THEN NULL ELSE thumb_key END,
                fast_hash=CASE WHEN (mtime_ms!=?13 OR size_bytes!=?14) THEN NULL ELSE fast_hash END,
                mtime_ms=?13,size_bytes=?14,width_px=?16,height_px=?17,aspect_ratio=?18,duration_ms=?19,
                volume_serial=?20,file_id=?21 WHERE id=?1",
                params![id,old["name"].as_str(),entry.title,old["annotation"].as_str().or_else(||old["note"].as_str()).unwrap_or(""),entry.note,
                    old["star"].as_i64().unwrap_or(0),entry.rating.unwrap_or(0),old["url"].as_str().unwrap_or(""),entry.source_url,entry.source_path,
                    if accessible{"online"}else{"missing"},m.ext,m.mtime_ms.unwrap_or(0) as i64,m.size_bytes.unwrap_or(0) as i64,
                    if m.thumb_provider_ver.is_some()&&actual.is_some(){"pending"}else{"none"},m.width_px,m.height_px,m.aspect_ratio,m.duration_ms,
                    actual.as_deref().and_then(super::super::healing::get_volume_serial),actual.as_deref().and_then(super::super::healing::get_file_id)]).map_err(err)?;
            if old["palettes"] != raw["palettes"] {
                let colors = entry.dominant_colors.as_deref().unwrap_or_default();
                tx.execute("DELETE FROM entry_colors WHERE entry_id=?", [&id])
                    .map_err(err)?;
                for c in colors {
                    tx.execute("INSERT INTO entry_colors(entry_id,bucket,l,a,b,weight) VALUES(?,?,?,?,?,?)",
                        params![id,c.bucket,c.lab[0],c.lab[1],c.lab[2],c.weight]).map_err(err)?;
                }
                tx.execute(
                    "UPDATE entries SET dominant_colors_json=? WHERE id=?",
                    params![serde_json::to_string(colors).map_err(err)?, id],
                )
                .map_err(err)?;
            }
            extensions["eagle"] = entry.extensions.as_ref().unwrap()["eagle"].clone();
            tx.execute(
                "UPDATE entries SET extensions_json=?2 WHERE id=?1",
                params![id, extensions.to_string()],
            )
            .map_err(err)?;
            refresh_fts_for_entry(&tx, &id)?;
            report.existing += 1;
        } else {
            upsert_entry_in_tx(
                &tx,
                &entry,
                &tokenize_path(entry.source_path.as_deref(), &entry.title),
            )?;
            report.imported += 1;
        }
    }
    // Keep user's local organization if an Eagle item was deleted, but never open its stale path.
    for missing in existing_ids.difference(&current) {
        tx.execute(
            "UPDATE entries SET status='missing',source_path=NULL WHERE id=?",
            [missing],
        )
        .map_err(err)?;
        report.missing += 1;
    }
    tx.execute(
        "INSERT OR REPLACE INTO vault_meta(key,value_json) VALUES(?,?)",
        params![key, descriptor.to_string()],
    )
    .map_err(err)?;
    tx.execute(
        "INSERT OR REPLACE INTO vault_meta(key,value_json) VALUES('updatedAt',?)",
        [json!(now_rfc3339()).to_string()],
    )
    .map_err(err)?;
    tx.commit().map_err(err)?;
    for stage in published {
        let _ = stage.keep();
    }
    Ok(report)
}
fn merge_links(
    tx: &Transaction<'_>,
    table: &str,
    col: &str,
    id: &str,
    old: &[String],
    new: &[String],
) -> R<()> {
    for v in new.iter().filter(|v| !old.contains(v)) {
        tx.execute(
            &format!("INSERT OR IGNORE INTO {table}(entry_id,{col}) VALUES(?,?)"),
            params![id, v],
        )
        .map_err(err)?;
    }
    for v in old.iter().filter(|v| !new.contains(v)) {
        tx.execute(
            &format!("DELETE FROM {table} WHERE entry_id=? AND {col}=?"),
            params![id, v],
        )
        .map_err(err)?;
    }
    Ok(())
}
