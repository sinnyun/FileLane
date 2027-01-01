//! Extended Asset Vault database operations: tag groups, tag merging/pruning,
//! duplicate detection & merging, batch rename, and trash emptying.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use rusqlite::{OptionalExtension, params};

use crate::shared::domain::{AssetStorageMode, TagGroup};
use crate::shared::protocol::{
    BatchRenameRequest, BatchRenameResultItem, DuplicateGroup, ManageTagGroupsRequest,
    MergeDuplicatesRequest,
};

use super::db::{VaultDb, now_rfc3339, refresh_fts_for_entry};

// A bulk rename, merge or removal is a manual decision just like editing one entry.
fn retire_ai_tag(tx: &rusqlite::Transaction<'_>, tag: &str) -> Result<(), String> {
    tx.execute("INSERT OR IGNORE INTO entry_ai_suppressed(entry_id,kind,value,created_at)
        SELECT entry_id,kind,value,?2 FROM entry_ai_provenance WHERE kind='tag' AND value=?1",
        params![tag, now_rfc3339()]).map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM entry_ai_provenance WHERE kind='tag' AND value=?", [tag])
        .map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM ai_suggestions WHERE kind='tag' AND value=?", [tag])
        .map_err(|e| e.to_string())?;
    Ok(())
}

impl VaultDb {
    pub fn list_tag_groups(&self) -> Result<Vec<TagGroup>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare("SELECT id, name, color, sort_order FROM tag_groups ORDER BY sort_order ASC, name COLLATE NOCASE ASC")
            .map_err(|e| e.to_string())?;
        let mut groups: Vec<TagGroup> = stmt
            .query_map([], |r| {
                Ok(TagGroup {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    color: r.get(2)?,
                    order: r.get(3)?,
                    tags: Vec::new(),
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        drop(stmt);

        let mut map: HashMap<String, Vec<String>> = HashMap::new();
        let mut mstmt = conn
            .prepare("SELECT group_id, tag FROM tag_group_members ORDER BY tag COLLATE NOCASE ASC")
            .map_err(|e| e.to_string())?;
        let rows = mstmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (gid, tag) = row.map_err(|e| e.to_string())?;
            map.entry(gid).or_default().push(tag);
        }
        for g in &mut groups {
            if let Some(tags) = map.remove(&g.id) {
                g.tags = tags;
            }
        }
        Ok(groups)
    }

    pub fn manage_tag_groups(&self, req: &ManageTagGroupsRequest) -> Result<(Vec<TagGroup>, u64), String> {
        let mut affected = 0u64;
        {
            let mut conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
            let tx = conn.transaction().map_err(|e| e.to_string())?;
            match req.action.as_str() {
                "create" => {
                    let name = req
                        .name
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .ok_or("标签群组名称不能为空")?;
                    let id = req
                        .id
                        .clone()
                        .filter(|s| !s.trim().is_empty())
                        .unwrap_or_else(|| format!("tg-{}", uuid::Uuid::new_v4().simple()));
                    let order = req.order.unwrap_or(0);
                    tx.execute(
                        "INSERT INTO tag_groups (id, name, color, sort_order) VALUES (?1, ?2, ?3, ?4)",
                        params![id, name, req.color, order],
                    )
                    .map_err(|e| e.to_string())?;
                    for t in req.tags.iter().map(|s| s.trim()).filter(|s| !s.is_empty()) {
                        tx.execute(
                            "INSERT OR IGNORE INTO tag_group_members (group_id, tag) VALUES (?1, ?2)",
                            params![id, t],
                        )
                        .map_err(|e| e.to_string())?;
                    }
                    affected = 1;
                }
                "update" => {
                    let id = req.id.as_deref().ok_or("缺少标签群组 ID")?;
                    if let Some(name) = req.name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                        tx.execute(
                            "UPDATE tag_groups SET name = ?1 WHERE id = ?2",
                            params![name, id],
                        )
                        .map_err(|e| e.to_string())?;
                    }
                    if let Some(color) = &req.color {
                        let val = if color.trim().is_empty() { None } else { Some(color.trim()) };
                        tx.execute(
                            "UPDATE tag_groups SET color = ?1 WHERE id = ?2",
                            params![val, id],
                        )
                        .map_err(|e| e.to_string())?;
                    }
                    if let Some(order) = req.order {
                        tx.execute(
                            "UPDATE tag_groups SET sort_order = ?1 WHERE id = ?2",
                            params![order, id],
                        )
                        .map_err(|e| e.to_string())?;
                    }
                    affected = 1;
                }
                "delete" => {
                    let id = req.id.as_deref().ok_or("缺少标签群组 ID")?;
                    tx.execute("DELETE FROM tag_group_members WHERE group_id = ?1", params![id])
                        .map_err(|e| e.to_string())?;
                    affected = tx
                        .execute("DELETE FROM tag_groups WHERE id = ?1", params![id])
                        .map_err(|e| e.to_string())? as u64;
                }
                "assign" => {
                    let id = req.id.as_deref().ok_or("缺少标签群组 ID")?;
                    for t in req.tags.iter().map(|s| s.trim()).filter(|s| !s.is_empty()) {
                        affected += tx
                            .execute(
                                "INSERT OR IGNORE INTO tag_group_members (group_id, tag) VALUES (?1, ?2)",
                                params![id, t],
                            )
                            .map_err(|e| e.to_string())? as u64;
                    }
                }
                "unassign" => {
                    let id = req.id.as_deref().ok_or("缺少标签群组 ID")?;
                    for t in &req.tags {
                        affected += tx
                            .execute(
                                "DELETE FROM tag_group_members WHERE group_id = ?1 AND tag = ?2",
                                params![id, t],
                            )
                            .map_err(|e| e.to_string())? as u64;
                    }
                }
                "merge_tags" => {
                    let target = req
                        .target_tag
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .ok_or("缺少目标标签名")?;
                    let mut touched_entries: HashSet<String> = HashSet::new();
                    for src in req.tags.iter().map(|s| s.trim()).filter(|s| !s.is_empty() && *s != target) {
                        let eids: Vec<String> = {
                            let mut stmt = tx
                                .prepare("SELECT entry_id FROM entry_tags WHERE tag = ?1")
                                .map_err(|e| e.to_string())?;
                            stmt.query_map(params![src], |r| r.get::<_, String>(0))
                                .map_err(|e| e.to_string())?
                                .collect::<Result<Vec<_>, _>>()
                                .map_err(|e| e.to_string())?
                        };
                        for eid in eids {
                            tx.execute(
                                "INSERT OR IGNORE INTO entry_tags (entry_id, tag) VALUES (?1, ?2)",
                                params![eid, target],
                            )
                            .map_err(|e| e.to_string())?;
                            touched_entries.insert(eid);
                        }
                        retire_ai_tag(&tx, src)?;
                        tx.execute("DELETE FROM entry_tags WHERE tag = ?1", params![src])
                            .map_err(|e| e.to_string())?;
                        // Move group memberships over as well
                        let gids: Vec<String> = {
                            let mut stmt = tx
                                .prepare("SELECT group_id FROM tag_group_members WHERE tag = ?1")
                                .map_err(|e| e.to_string())?;
                            stmt.query_map(params![src], |r| r.get::<_, String>(0))
                                .map_err(|e| e.to_string())?
                                .collect::<Result<Vec<_>, _>>()
                                .map_err(|e| e.to_string())?
                        };
                        for gid in gids {
                            tx.execute(
                                "INSERT OR IGNORE INTO tag_group_members (group_id, tag) VALUES (?1, ?2)",
                                params![gid, target],
                            )
                            .map_err(|e| e.to_string())?;
                        }
                        tx.execute("DELETE FROM tag_group_members WHERE tag = ?1", params![src])
                            .map_err(|e| e.to_string())?;
                        affected += 1;
                    }
                    for eid in touched_entries {
                        refresh_fts_for_entry(&tx, &eid)?;
                    }
                }
                "prune_unused" => {
                    affected += tx
                        .execute(
                            "DELETE FROM tag_group_members WHERE tag NOT IN (SELECT DISTINCT tag FROM entry_tags)",
                            [],
                        )
                        .map_err(|e| e.to_string())? as u64;
                }
                "rename_tag" => {
                    let old_tag = req
                        .tags
                        .first()
                        .map(|s| s.trim())
                        .filter(|s| !s.is_empty())
                        .ok_or("缺少原标签名")?;
                    let new_tag = req
                        .target_tag
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .ok_or("缺少新标签名")?;
                    if old_tag == new_tag {
                        return Ok((self.list_tag_groups()?, 0));
                    }
                    let eids: Vec<String> = {
                        let mut stmt = tx
                            .prepare("SELECT entry_id FROM entry_tags WHERE tag = ?1")
                            .map_err(|e| e.to_string())?;
                        stmt.query_map(params![old_tag], |r| r.get::<_, String>(0))
                            .map_err(|e| e.to_string())?
                            .collect::<Result<Vec<_>, _>>()
                            .map_err(|e| e.to_string())?
                    };
                    for eid in &eids {
                        tx.execute(
                            "INSERT OR IGNORE INTO entry_tags (entry_id, tag) VALUES (?1, ?2)",
                            params![eid, new_tag],
                        )
                        .map_err(|e| e.to_string())?;
                    }
                    retire_ai_tag(&tx, old_tag)?;
                    tx.execute("DELETE FROM entry_tags WHERE tag = ?1", params![old_tag])
                        .map_err(|e| e.to_string())?;

                    let gids: Vec<String> = {
                        let mut stmt = tx
                            .prepare("SELECT group_id FROM tag_group_members WHERE tag = ?1")
                            .map_err(|e| e.to_string())?;
                        stmt.query_map(params![old_tag], |r| r.get::<_, String>(0))
                            .map_err(|e| e.to_string())?
                            .collect::<Result<Vec<_>, _>>()
                            .map_err(|e| e.to_string())?
                    };
                    for gid in &gids {
                        tx.execute(
                            "INSERT OR IGNORE INTO tag_group_members (group_id, tag) VALUES (?1, ?2)",
                            params![gid, new_tag],
                        )
                        .map_err(|e| e.to_string())?;
                    }
                    tx.execute("DELETE FROM tag_group_members WHERE tag = ?1", params![old_tag])
                        .map_err(|e| e.to_string())?;

                    for eid in &eids {
                        refresh_fts_for_entry(&tx, eid)?;
                    }
                    affected = eids.len() as u64;
                }
                "delete_tag" => {
                    let mut touched_entries: HashSet<String> = HashSet::new();
                    for raw_tag in req.tags.iter().map(|s| s.trim()).filter(|s| !s.is_empty()) {
                        let eids: Vec<String> = {
                            let mut stmt = tx
                                .prepare("SELECT entry_id FROM entry_tags WHERE tag = ?1")
                                .map_err(|e| e.to_string())?;
                            stmt.query_map(params![raw_tag], |r| r.get::<_, String>(0))
                                .map_err(|e| e.to_string())?
                                .collect::<Result<Vec<_>, _>>()
                                .map_err(|e| e.to_string())?
                        };
                        for eid in eids {
                            touched_entries.insert(eid);
                        }
                        retire_ai_tag(&tx, raw_tag)?;
                        affected += tx
                            .execute("DELETE FROM entry_tags WHERE tag = ?1", params![raw_tag])
                            .map_err(|e| e.to_string())? as u64;
                        tx.execute("DELETE FROM tag_group_members WHERE tag = ?1", params![raw_tag])
                            .map_err(|e| e.to_string())?;
                    }
                    for eid in touched_entries {
                        refresh_fts_for_entry(&tx, &eid)?;
                    }
                }
                "set_group" => {
                    let target_group = req.id.as_deref().map(str::trim).filter(|s| !s.is_empty());
                    for raw_tag in req.tags.iter().map(|s| s.trim()).filter(|s| !s.is_empty()) {
                        tx.execute("DELETE FROM tag_group_members WHERE tag = ?1", params![raw_tag])
                            .map_err(|e| e.to_string())?;
                        if let Some(gid) = target_group {
                            affected += tx
                                .execute(
                                    "INSERT OR IGNORE INTO tag_group_members (group_id, tag) VALUES (?1, ?2)",
                                    params![gid, raw_tag],
                                )
                                .map_err(|e| e.to_string())? as u64;
                        } else {
                            affected += 1;
                        }
                    }
                }
                other => return Err(format!("不支持的标签群组操作：{other}")),
            }
            tx.commit().map_err(|e| e.to_string())?;
        }
        Ok((self.list_tag_groups()?, affected))
    }

    pub fn find_duplicates(&self) -> Result<Vec<DuplicateGroup>, String> {
        let groups_raw: Vec<(i64, String, Vec<String>)> = {
            let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
            let mut stmt = conn
                .prepare(
                    "SELECT size_bytes, fast_hash FROM entries
                     WHERE trashed_at IS NULL AND is_directory = 0 AND size_bytes > 0
                       AND fast_hash IS NOT NULL AND fast_hash != ''
                     GROUP BY size_bytes, fast_hash
                     HAVING COUNT(*) > 1
                     ORDER BY size_bytes DESC
                     LIMIT 200",
                )
                .map_err(|e| e.to_string())?;
            let pairs: Vec<(i64, String)> = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;
            drop(stmt);

            let mut out = Vec::with_capacity(pairs.len());
            for (sz, hash) in pairs {
                let mut estmt = conn
                    .prepare(
                        "SELECT id FROM entries WHERE trashed_at IS NULL AND size_bytes = ?1 AND fast_hash = ?2
                         ORDER BY rating DESC, CASE WHEN storage_mode = 'managed' THEN 0 ELSE 1 END, created_at ASC",
                    )
                    .map_err(|e| e.to_string())?;
                let ids: Vec<String> = estmt
                    .query_map(params![sz, hash], |r| r.get::<_, String>(0))
                    .map_err(|e| e.to_string())?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|e| e.to_string())?;
                if ids.len() > 1 {
                    out.push((sz, hash, ids));
                }
            }
            out
        };

        let mut result = Vec::with_capacity(groups_raw.len());
        for (sz, hash, ids) in groups_raw {
            let entries = self.fetch_window(&ids)?;
            if entries.len() > 1 {
                result.push(DuplicateGroup {
                    key: format!("{sz}:{hash}"),
                    size_bytes: sz.max(0) as u64,
                    fast_hash: hash,
                    entries,
                });
            }
        }
        Ok(result)
    }

    pub fn merge_duplicates(&self, req: &MergeDuplicatesRequest) -> Result<(u64, u64), String> {
        let remove_ids: Vec<String> = req
            .remove_ids
            .iter()
            .filter(|id| id.as_str() != req.keeper_id.as_str())
            .cloned()
            .collect();
        if remove_ids.is_empty() {
            return Ok((0, 0));
        }

        let keeper = self
            .get_entry(&req.keeper_id)?
            .ok_or_else(|| "保留项不存在".to_string())?;
        let others = self.fetch_window(&remove_ids)?;
        if others.is_empty() {
            return Ok((0, 0));
        }

        let mut best_rating = keeper.rating.unwrap_or(0);
        let mut union_tags: HashSet<String> = keeper.tags.iter().cloned().collect();
        let mut union_folders: HashSet<String> =
            keeper.folder_ids.clone().unwrap_or_default().into_iter().collect();
        let mut notes: Vec<String> = keeper
            .note
            .clone()
            .filter(|s| !s.trim().is_empty())
            .into_iter()
            .collect();
        let mut source_url = keeper.source_url.clone().filter(|s| !s.trim().is_empty());

        for o in &others {
            if let Some(r) = o.rating
                && r > best_rating
            {
                best_rating = r;
            }
            for t in &o.tags {
                union_tags.insert(t.clone());
            }
            if let Some(fids) = &o.folder_ids {
                for f in fids {
                    union_folders.insert(f.clone());
                }
            }
            if let Some(n) = o.note.as_ref().filter(|s| !s.trim().is_empty())
                && !notes.contains(n)
            {
                notes.push(n.clone());
            }
            if source_url.is_none()
                && let Some(u) = o.source_url.as_ref().filter(|s| !s.trim().is_empty())
            {
                source_url = Some(u.clone());
            }
        }

        let now = now_rfc3339();
        let trash = req.trash_removed.unwrap_or(true);
        let mut conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        tx.execute(
            "UPDATE entries SET rating = ?1, note = ?2, source_url = COALESCE(?3, source_url), updated_at = ?4 WHERE id = ?5",
            params![
                best_rating as i64,
                if notes.is_empty() { None } else { Some(notes.join("\n---\n")) },
                source_url,
                now,
                req.keeper_id,
            ],
        )
        .map_err(|e| e.to_string())?;

        for t in &union_tags {
            tx.execute(
                "INSERT OR IGNORE INTO entry_tags (entry_id, tag) VALUES (?1, ?2)",
                params![req.keeper_id, t],
            )
            .map_err(|e| e.to_string())?;
        }
        for fid in &union_folders {
            tx.execute(
                "INSERT OR IGNORE INTO entry_folders (entry_id, folder_id) VALUES (?1, ?2)",
                params![req.keeper_id, fid],
            )
            .map_err(|e| e.to_string())?;
        }
        refresh_fts_for_entry(&tx, &req.keeper_id)?;

        let mut removed = 0u64;
        for id in &remove_ids {
            if trash {
                removed += tx
                    .execute(
                        "UPDATE entries SET trashed_at = ?1, updated_at = ?1 WHERE id = ?2",
                        params![now, id],
                    )
                    .map_err(|e| e.to_string())? as u64;
            } else {
                tx.execute("DELETE FROM entries_fts WHERE entry_id = ?1", params![id])
                    .map_err(|e| e.to_string())?;
                removed += tx
                    .execute("DELETE FROM entries WHERE id = ?1", params![id])
                    .map_err(|e| e.to_string())? as u64;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok((1, removed))
    }

    pub fn batch_rename(&self, req: &BatchRenameRequest) -> Result<Vec<BatchRenameResultItem>, String> {
        if req.ids.is_empty() || req.template.trim().is_empty() {
            return Ok(Vec::new());
        }
        let entries = self.fetch_window(&req.ids)?;
        let start = req.start_index.unwrap_or(1);
        let pad = req.pad_width.unwrap_or(3).min(8) as usize;
        let date_str = now_rfc3339().chars().take(10).collect::<String>();
        let now = now_rfc3339();
        let rename_files = req.rename_managed_files.unwrap_or(false);

        let mut results = Vec::with_capacity(entries.len());
        let mut conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        for (idx, entry) in entries.iter().enumerate() {
            let seq = format!("{:0width$}", start + idx as u32, width = pad);
            let ext = entry.file_meta.as_ref().map(|m| m.ext.as_str()).unwrap_or("");
            let rendered = req
                .template
                .replace("{title}", &entry.title)
                .replace("{seq}", &seq)
                .replace("{date}", &date_str)
                .replace("{ext}", ext)
                .replace("{category}", &entry.category);
            let new_title = rendered.trim().to_string();
            if new_title.is_empty() {
                results.push(BatchRenameResultItem {
                    id: entry.id.clone(),
                    old_title: entry.title.clone(),
                    new_title: entry.title.clone(),
                    new_path: None,
                    error: Some("重命名结果为空".into()),
                });
                continue;
            }

            let mut new_path_opt: Option<String> = None;
            let mut err_opt: Option<String> = None;
            if rename_files
                && entry.storage_mode == Some(AssetStorageMode::Managed)
                && let Some(src_str) = entry.source_path.as_deref()
            {
                let src = Path::new(src_str);
                if src.exists()
                    && let Some(parent) = src.parent()
                {
                    let safe_stem: String = new_title
                        .chars()
                        .map(|c| match c {
                            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
                            _ => c,
                        })
                        .collect();
                    let file_name = if !ext.is_empty() && !safe_stem.to_ascii_lowercase().ends_with(&format!(".{}", ext.to_ascii_lowercase())) {
                        format!("{safe_stem}.{ext}")
                    } else {
                        safe_stem
                    };
                    let dest = parent.join(&file_name);
                    if dest != src {
                        if dest.exists() {
                            err_opt = Some(format!("目标文件已存在：{}", file_name));
                        } else if let Err(e) = std::fs::rename(src, &dest) {
                            err_opt = Some(format!("文件重命名失败：{e}"));
                        } else {
                            new_path_opt = Some(dest.to_string_lossy().into_owned());
                        }
                    }
                }
            }

            if let Some(ref np) = new_path_opt {
                tx.execute(
                    "UPDATE entries SET title = ?1, source_path = ?2, updated_at = ?3 WHERE id = ?4",
                    params![new_title, np, now, entry.id],
                )
                .map_err(|e| e.to_string())?;
            } else {
                tx.execute(
                    "UPDATE entries SET title = ?1, updated_at = ?2 WHERE id = ?3",
                    params![new_title, now, entry.id],
                )
                .map_err(|e| e.to_string())?;
            }
            refresh_fts_for_entry(&tx, &entry.id)?;

            results.push(BatchRenameResultItem {
                id: entry.id.clone(),
                old_title: entry.title.clone(),
                new_title,
                new_path: new_path_opt,
                error: err_opt,
            });
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(results)
    }

    pub fn empty_trash(&self) -> Result<u64, String> {
        let mut conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let ids: Vec<String> = {
            let mut stmt = tx
                .prepare("SELECT id FROM entries WHERE trashed_at IS NOT NULL")
                .map_err(|e| e.to_string())?;
            stmt.query_map([], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };
        let mut removed = 0u64;
        for id in &ids {
            tx.execute("DELETE FROM entries_fts WHERE entry_id = ?1", params![id])
                .map_err(|e| e.to_string())?;
            let exists: Option<i64> = tx
                .query_row("SELECT 1 FROM entries WHERE id = ?1", params![id], |r| r.get(0))
                .optional()
                .map_err(|e| e.to_string())?;
            if exists.is_some() {
                removed += tx
                    .execute("DELETE FROM entries WHERE id = ?1", params![id])
                    .map_err(|e| e.to_string())? as u64;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(removed)
    }
}
