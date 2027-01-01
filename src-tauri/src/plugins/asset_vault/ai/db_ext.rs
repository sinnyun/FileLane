//! AI indexing persistence extensions for `VaultDb`.

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

use rusqlite::{OptionalExtension, params};
use serde_json::Value;

use crate::shared::protocol::{AssetAiConfig, AssetAiEntryDetail, AssetAiProvenanceItem};

use super::super::db::{VaultDb, now_rfc3339, refresh_fts_for_entry};
use super::storage::{check_revision, mark_stage};

#[derive(Debug, Clone)]
pub struct AiTagSuggestion {
    pub model_reported: bool,
    pub name: String,
    pub confidence: f32,
}

#[derive(Debug, Clone)]
pub struct AiAnalysisOutput {
    pub caption: String,
    pub ocr_text: String,
    pub category: Option<String>,
    pub folder_name: Option<String>,
    pub tags: Vec<AiTagSuggestion>,
    pub structured: Value,
}

#[derive(Debug, Clone, Default)]
pub struct TaxonomyContext {
    pub folders: Vec<(String, String)>,
    pub tags: Vec<String>,
    pub categories: Vec<String>,
}

// Only merge explicit equivalents. Preserve punctuation and meaningful qualifiers.
fn tag_key(tag: &str) -> String {
    let key = tag
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    match key.as_str() {
        "极简风" | "极简风格" | "极简主义风格" => "极简".into(),
        "北欧风格" | "北欧式风格" => "北欧风".into(),
        "现代简约风" | "现代简约风格" => "现代简约".into(),
        "扁平化风格" | "扁平风格" => "扁平风".into(),
        "黑白照片" | "黑白相片" => "黑白摄影".into(),
        "3d渲染" | "三维渲染图" | "3d渲染图" => "三维渲染".into(),
        _ => key,
    }
}

#[derive(Default)]
pub(super) struct TagVocabulary {
    names: HashMap<String, String>,
    pub(super) recent: Vec<String>,
}

impl TagVocabulary {
    pub(super) fn from_ranked(tags: &mut Vec<String>) -> Self {
        let mut vocabulary = Self::default();
        tags.retain(|tag| {
            if let std::collections::hash_map::Entry::Vacant(slot) =
                vocabulary.names.entry(tag_key(tag))
            {
                slot.insert(tag.clone());
                true
            } else {
                false
            }
        });
        vocabulary
    }
}

impl VaultDb {
    pub fn get_taxonomy_context(&self) -> Result<TaxonomyContext, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "DB lock poisoned".to_string())?;
        let mut ctx = TaxonomyContext::default();

        if let Ok(mut stmt) =
            conn.prepare("SELECT id, name FROM virtual_folders ORDER BY sort_order, name")
        {
            let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)));
            if let Ok(iter) = rows {
                for row in iter.flatten() {
                    ctx.folders.push(row);
                }
            }
        }
        if let Ok(mut stmt) =
            conn.prepare("SELECT tag FROM entry_tags GROUP BY tag ORDER BY COUNT(*) DESC, tag ASC")
        {
            let rows = stmt.query_map([], |r| r.get::<_, String>(0));
            if let Ok(iter) = rows {
                for row in iter.flatten() {
                    ctx.tags.push(row);
                }
            }
        }
        if let Ok(mut stmt) = conn.prepare(
            "SELECT DISTINCT category FROM entries WHERE TRIM(category) != '' ORDER BY category LIMIT 60",
        ) {
            let rows = stmt.query_map([], |r| r.get::<_, String>(0));
            if let Ok(iter) = rows {
                for row in iter.flatten() {
                    ctx.categories.push(row);
                }
            }
        }
        Ok(ctx)
    }

    /// Persist AI analysis and auto-write tags/category/folders while respecting
    /// manual tags and user-suppressed AI suggestions.
    pub(super) fn save_ai_analysis(
        &self,
        entry_id: &str,
        revision: &str,
        thumb_key: Option<&str>,
        tier: &str,
        model_sig: &str,
        run_id: &str,
        analysis: &AiAnalysisOutput,
        cfg: &AssetAiConfig,
        known_folders: &[(String, String)],
        known_tags: &Mutex<TagVocabulary>,
    ) -> Result<(), String> {
        let now = now_rfc3339();
        let source = if tier == "l2" { "ai_l2" } else { "ai_l1" };
        let mut structured = analysis.structured.clone();
        if !structured.is_object() {
            structured = serde_json::json!({})
        }
        structured["keywords"] = serde_json::json!(
            analysis
                .tags
                .iter()
                .take(30)
                .map(|v| &v.name)
                .collect::<Vec<_>>()
        );
        if let Some(category) = &analysis.category {
            structured["category"] = Value::String(category.clone());
        }
        let structured_json = structured.to_string();

        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "DB lock poisoned".to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        check_revision(&tx, entry_id, revision)?;
        mark_stage(&tx, entry_id, tier, model_sig, "ready", None)?;
        let keep_deep=tier=="l1" && tx.query_row("SELECT EXISTS(SELECT 1 FROM entry_ai_index WHERE entry_id=? AND l2_status='ready')",[entry_id],|r|r.get::<_,bool>(0)).map_err(|e|e.to_string())?;
        if tier == "ocr" {
            tx.execute("INSERT INTO entry_ai_index(entry_id,ocr_text,updated_at) VALUES(?1,?2,?3)
            ON CONFLICT(entry_id) DO UPDATE SET ocr_text=excluded.ocr_text,updated_at=excluded.updated_at",
            params![entry_id,analysis.ocr_text,now]).map_err(|e|e.to_string())?;
        } else if tier == "l2" {
            tx.execute(
                "INSERT INTO entry_ai_index (entry_id, thumb_key, l2_model_sig, l2_status, caption, ocr_text, structured_json, error_msg, updated_at)
                 VALUES (?1, ?2, ?3, 'ready', ?4, ?5, ?6, NULL, ?7)
                 ON CONFLICT(entry_id) DO UPDATE SET
                   thumb_key = COALESCE(excluded.thumb_key, entry_ai_index.thumb_key),
                   l2_model_sig = excluded.l2_model_sig,
                   l2_status = 'ready',
                   caption = excluded.caption,
                   ocr_text = CASE WHEN EXISTS(SELECT 1 FROM ai_stages WHERE entry_id=?1 AND stage='ocr' AND status='ready')
                       THEN entry_ai_index.ocr_text ELSE excluded.ocr_text END,
                   structured_json = excluded.structured_json,
                   error_msg = NULL,
                   updated_at = excluded.updated_at",
                params![entry_id, thumb_key, model_sig, analysis.caption, analysis.ocr_text, structured_json, now],
            )
            .map_err(|e| e.to_string())?;
        } else {
            tx.execute(
                "INSERT INTO entry_ai_index (entry_id, thumb_key, l1_model_sig, l1_status, caption, ocr_text, structured_json, error_msg, updated_at)
                 VALUES (?1, ?2, ?3, 'ready', ?4, ?5, ?6, NULL, ?7)
                 ON CONFLICT(entry_id) DO UPDATE SET
                   thumb_key = COALESCE(excluded.thumb_key, entry_ai_index.thumb_key),
                   l1_model_sig = excluded.l1_model_sig,
                   l1_status = 'ready',
                   caption = CASE WHEN COALESCE(entry_ai_index.l2_status, '') = 'ready' THEN entry_ai_index.caption ELSE excluded.caption END,
                   ocr_text = CASE WHEN COALESCE(entry_ai_index.l2_status, '') = 'ready' OR EXISTS(SELECT 1 FROM ai_stages WHERE entry_id=?1 AND stage='ocr' AND status='ready') THEN entry_ai_index.ocr_text ELSE excluded.ocr_text END,
                   structured_json = CASE WHEN COALESCE(entry_ai_index.l2_status, '') = 'ready' THEN entry_ai_index.structured_json ELSE excluded.structured_json END,
                   error_msg = NULL,
                   updated_at = excluded.updated_at",
                params![entry_id, thumb_key, model_sig, analysis.caption, analysis.ocr_text, structured_json, now],
            )
            .map_err(|e| e.to_string())?;
        }

        if keep_deep {
            tx.commit().map_err(|e| e.to_string())?;
            return Ok(());
        }
        tx.execute(
            "UPDATE ai_stages SET status='stale' WHERE entry_id=? AND stage='text'",
            [entry_id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM ai_vectors WHERE entry_id=? AND kind='text'",
            [entry_id],
        )
        .map_err(|e| e.to_string())?;
        if tier == "ocr" {
            refresh_fts_for_entry(&tx, entry_id)?;
            tx.commit().map_err(|e| e.to_string())?;
            return Ok(());
        }
        tx.execute("DELETE FROM ai_suggestions WHERE entry_id=?1 AND NOT EXISTS (SELECT 1 FROM ai_review_edits WHERE suggestion_id=ai_suggestions.id)", params![entry_id])
            .map_err(|e| e.to_string())?;
        if cfg.organize_mode == "search" {
            refresh_fts_for_entry(&tx, entry_id)?;
            tx.commit().map_err(|e| e.to_string())?;
            return Ok(());
        }
        let review = cfg.organize_mode == "review";
        // Load user-suppressed AI writes for this entry
        let mut suppressed: HashSet<(String, String)> = HashSet::new();
        {
            let mut stmt = tx
                .prepare("SELECT kind, value FROM entry_ai_suppressed WHERE entry_id = ?1
                    UNION ALL SELECT s.kind,s.value FROM ai_suggestions s JOIN ai_review_edits x ON x.suggestion_id=s.id WHERE s.entry_id=?1
                    UNION ALL SELECT s.kind,x.original_value FROM ai_suggestions s JOIN ai_review_edits x ON x.suggestion_id=s.id WHERE s.entry_id=?1")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![entry_id], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                })
                .map_err(|e| e.to_string())?;
            for row in rows.flatten() {
                suppressed.insert(row);
            }
        }

        // L2 smoothly replaces prior L1 provenance writes on this entry (never touches manual items)
        if !review {
            let old_l1: Vec<(String, String)> = {
                let mut stmt = tx
                    .prepare("SELECT kind, value FROM entry_ai_provenance WHERE entry_id = ?1 AND (source = 'ai_l1' OR ?2='l2')")
                    .map_err(|e| e.to_string())?;
                stmt.query_map(params![entry_id, tier], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                })
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect()
            };
            for (kind, val) in old_l1 {
                if (kind == "tag" && !cfg.auto_write_tags)
                    || (kind == "category" && !cfg.auto_write_category)
                    || (kind == "folder" && !cfg.auto_write_folders)
                {
                    continue;
                }
                if kind == "tag" {
                    tx.execute(
                        "DELETE FROM entry_tags WHERE entry_id = ?1 AND tag = ?2",
                        params![entry_id, val],
                    )
                    .map_err(|e| e.to_string())?;
                } else if kind == "folder" {
                    tx.execute(
                        "DELETE FROM entry_folders WHERE entry_id = ?1 AND folder_id = ?2",
                        params![entry_id, val],
                    )
                    .map_err(|e| e.to_string())?;
                } else if kind == "category" {
                    tx.execute(
                        "UPDATE entries SET category = '' WHERE id = ?1 AND category = ?2",
                        params![entry_id, val],
                    )
                    .map_err(|e| e.to_string())?;
                }
                tx.execute(
                    "DELETE FROM entry_ai_provenance WHERE entry_id = ?1 AND kind = ?2 AND value = ?3 ",
                    params![entry_id, kind, val],
                )
                .map_err(|e| e.to_string())?;
            }
        }

        // Auto-write tags
        let mut applied_tags: Vec<String> = Vec::new();
        let mut vocabulary = known_tags
            .lock()
            .map_err(|_| "Tag vocabulary lock poisoned".to_string())?;
        let mut new_tags = Vec::new();
        if cfg.auto_write_tags || review {
            let mut seen = HashSet::new();
            for (kind, value) in &suppressed {
                if kind == "tag" {
                    seen.insert(tag_key(value));
                }
            }
            let mut stmt = tx
                .prepare("SELECT tag FROM entry_tags WHERE entry_id = ?1")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([entry_id], |row| row.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            for row in rows {
                seen.insert(tag_key(&row.map_err(|e| e.to_string())?));
            }
            let max_tags = cfg.max_tags_per_entry.clamp(1, 30) as usize;
            let mut candidates: Vec<_> = analysis
                .tags
                .iter()
                .map(|tag| (tag_key(&tag.name), tag))
                .collect();
            candidates.sort_by(|(a, x), (b, y)| {
                vocabulary
                    .names
                    .contains_key(b)
                    .cmp(&vocabulary.names.contains_key(a))
                    .then_with(|| y.confidence.total_cmp(&x.confidence))
            });
            for (key, tag_sug) in candidates {
                if applied_tags.len() >= max_tags {
                    break;
                }
                let t = tag_sug.name.trim();
                if t.is_empty() || tag_sug.confidence < cfg.min_confidence {
                    continue;
                }
                if !seen.insert(key.clone()) {
                    continue;
                }
                let known = vocabulary.names.get(&key);
                if known.is_none() && (!cfg.allow_new_tags || new_tags.len() >= 2) {
                    continue;
                }
                let t = known.map(String::as_str).unwrap_or(t);
                if review {
                    suggest(
                        &tx,
                        entry_id,
                        "tag",
                        t,
                        t,
                        tag_sug.confidence,
                        tag_sug.model_reported,
                    )?;
                    applied_tags.push(t.to_string());
                    if known.is_none() {
                        new_tags.push((key, t.to_string()));
                    }
                    continue;
                }
                let inserted = tx
                    .execute(
                        "INSERT OR IGNORE INTO entry_tags (entry_id, tag) VALUES (?1, ?2)",
                        params![entry_id, t],
                    )
                    .map_err(|e| e.to_string())?;
                if inserted > 0 {
                    tx.execute(
                        "INSERT OR REPLACE INTO entry_ai_provenance (entry_id, kind, value, source, confidence, run_id, created_at)
                         VALUES (?1, 'tag', ?2, ?3, ?4, ?5, ?6)",
                        params![entry_id, t, source, tag_sug.confidence, run_id, now],
                    )
                    .map_err(|e| e.to_string())?;
                    applied_tags.push(t.to_string());
                    if known.is_none() {
                        new_tags.push((key, t.to_string()));
                    }
                }
            }
        }

        // Auto-write category only if currently empty or previously AI-written
        if (cfg.auto_write_category || review)
            && let Some(cat) = analysis
                .category
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            && !suppressed.contains(&("category".to_string(), cat.to_string()))
        {
            let current_cat: String = tx
                .query_row(
                    "SELECT category FROM entries WHERE id = ?1",
                    params![entry_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?
                .unwrap_or_default();
            let has_ai_cat: bool = tx
                .query_row(
                    "SELECT 1 FROM entry_ai_provenance WHERE entry_id = ?1 AND kind = 'category' LIMIT 1",
                    params![entry_id],
                    |_| Ok(true),
                )
                .optional()
                .map_err(|e| e.to_string())?
                .unwrap_or(false);
            if review && (current_cat.trim().is_empty() || has_ai_cat) && current_cat != cat {
                suggest(
                    &tx,
                    entry_id,
                    "category",
                    cat,
                    cat,
                    cfg.min_confidence,
                    false,
                )?;
            } else if !review && (current_cat.trim().is_empty() || has_ai_cat) {
                tx.execute(
                    "UPDATE entries SET category = ?1 WHERE id = ?2",
                    params![cat, entry_id],
                )
                .map_err(|e| e.to_string())?;
                tx.execute(
                    "DELETE FROM entry_ai_provenance WHERE entry_id = ?1 AND kind = 'category'",
                    params![entry_id],
                )
                .map_err(|e| e.to_string())?;
                tx.execute(
                    "INSERT INTO entry_ai_provenance (entry_id, kind, value, source, confidence, run_id, created_at)
                     VALUES (?1, 'category', ?2, ?3, ?4, ?5, ?6)",
                    params![entry_id, cat, source, cfg.min_confidence, run_id, now],
                )
                .map_err(|e| e.to_string())?;
            }
        }

        // Auto-write virtual folder match (only matches existing folders to prevent folder sprawl)
        if (cfg.auto_write_folders || review)
            && let Some(fname) = analysis
                .folder_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            && let Some((fid, _)) = {
                // The model knows names rather than folder IDs. Never guess from two
                // equal leaves under different parents, especially in automatic mode.
                let mut matches = known_folders
                    .iter()
                    .filter(|(_, name)| name.eq_ignore_ascii_case(fname));
                matches.next().filter(|_| matches.next().is_none())
            }
            && !suppressed.contains(&("folder".to_string(), fid.clone()))
        {
            if review {
                if !tx.query_row("SELECT EXISTS(SELECT 1 FROM entry_folders WHERE entry_id=? AND folder_id=?)",params![entry_id,fid],|r|r.get::<_,bool>(0)).map_err(|e|e.to_string())? {
                    suggest(&tx,entry_id,"folder",fid,fname,cfg.min_confidence,false)?;
                }
            } else {
                let inserted = tx
                    .execute(
                        "INSERT OR IGNORE INTO entry_folders (entry_id, folder_id) VALUES (?1, ?2)",
                        params![entry_id, fid],
                    )
                    .map_err(|e| e.to_string())?;
                if inserted > 0 {
                    tx.execute(
                    "INSERT OR REPLACE INTO entry_ai_provenance (entry_id, kind, value, source, confidence, run_id, created_at)
                     VALUES (?1, 'folder', ?2, ?3, ?4, ?5, ?6)",
                    params![entry_id, fid, source, cfg.min_confidence, run_id, now],
                )
                .map_err(|e| e.to_string())?;
                }
            }
        }
        refresh_fts_for_entry(&tx, entry_id)?;

        tx.commit().map_err(|e| e.to_string())?;

        for (key, name) in new_tags {
            vocabulary.recent.insert(0, name.clone());
            vocabulary.recent.truncate(24);
            vocabulary.names.insert(key, name);
        }
        Ok(())
    }

    pub fn get_ai_entry_detail(
        &self,
        entry_id: &str,
    ) -> Result<Option<AssetAiEntryDetail>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "DB lock poisoned".to_string())?;
        let row: Option<(
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
            String,
        )> = conn
            .query_row(
                "SELECT l1_status, l2_status, l1_model_sig, l2_model_sig, caption, ocr_text, structured_json, error_msg, updated_at
                 FROM entry_ai_index WHERE entry_id = ?1",
                params![entry_id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                        r.get(8)?,
                    ))
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let has_embedding: bool = conn
            .query_row(
                "SELECT 1 FROM ai_vectors WHERE entry_id = ?1 AND kind='text' AND input_version!='legacy' LIMIT 1",
                params![entry_id],
                |_| Ok(true),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or(false);

        let mut stmt = conn
            .prepare(
                "SELECT kind, value, source, confidence, run_id FROM entry_ai_provenance WHERE entry_id = ?1 ORDER BY kind, value",
            )
            .map_err(|e| e.to_string())?;
        let provenance = stmt
            .query_map(params![entry_id], |r| {
                Ok(AssetAiProvenanceItem {
                    kind: r.get(0)?,
                    value: r.get(1)?,
                    source: r.get(2)?,
                    confidence: r.get(3)?,
                    run_id: r.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        match row {
            Some((l1_s, l2_s, l1_m, l2_m, caption, ocr_text, sjson, err, updated_at)) => {
                let structured = sjson
                    .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                    .unwrap_or_else(|| serde_json::json!({}));
                Ok(Some(AssetAiEntryDetail {
                    entry_id: entry_id.to_string(),
                    l1_status: l1_s,
                    l2_status: l2_s,
                    l1_model: l1_m,
                    l2_model: l2_m,
                    caption,
                    ocr_text,
                    structured,
                    has_embedding,
                    error_msg: err,
                    updated_at: Some(updated_at),
                    provenance,
                }))
            }
            None if has_embedding || !provenance.is_empty() => Ok(Some(AssetAiEntryDetail {
                entry_id: entry_id.to_string(),
                l1_status: None,
                l2_status: None,
                l1_model: None,
                l2_model: None,
                caption: None,
                ocr_text: None,
                structured: serde_json::json!({}),
                has_embedding,
                error_msg: None,
                updated_at: None,
                provenance,
            })),
            None => Ok(None),
        }
    }

    pub fn rollback_ai_writes(
        &self,
        run_id: Option<&str>,
        source: Option<&str>,
    ) -> Result<u64, String> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "DB lock poisoned".to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        let rows: Vec<(String, String, String)> = if let Some(rid) =
            run_id.filter(|s| !s.is_empty())
        {
            let mut stmt = tx
                .prepare("SELECT entry_id, kind, value FROM entry_ai_provenance WHERE run_id = ?1")
                .map_err(|e| e.to_string())?;
            stmt.query_map(params![rid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect()
        } else if let Some(src) = source.filter(|s| *s == "ai_l1" || *s == "ai_l2") {
            let mut stmt = tx
                .prepare("SELECT entry_id, kind, value FROM entry_ai_provenance WHERE source = ?1")
                .map_err(|e| e.to_string())?;
            stmt.query_map(params![src], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect()
        } else if source == Some("all") {
            let mut stmt = tx
                .prepare("SELECT entry_id, kind, value FROM entry_ai_provenance")
                .map_err(|e| e.to_string())?;
            stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect()
        } else {
            return Err("必须指定撤销批次或来源".into());
        };

        let mut affected_entries: HashSet<String> = HashSet::new();
        let mut removed = 0u64;
        for (entry_id, kind, value) in rows {
            match kind.as_str() {
                "tag" => {
                    removed += tx
                        .execute(
                            "DELETE FROM entry_tags WHERE entry_id = ?1 AND tag = ?2",
                            params![entry_id, value],
                        )
                        .map_err(|e| e.to_string())? as u64;
                }
                "folder" => {
                    removed += tx
                        .execute(
                            "DELETE FROM entry_folders WHERE entry_id = ?1 AND folder_id = ?2",
                            params![entry_id, value],
                        )
                        .map_err(|e| e.to_string())? as u64;
                }
                "category" => {
                    removed += tx
                        .execute(
                            "UPDATE entries SET category = '' WHERE id = ?1 AND category = ?2",
                            params![entry_id, value],
                        )
                        .map_err(|e| e.to_string())? as u64;
                }
                _ => {}
            }
            tx.execute(
                "DELETE FROM entry_ai_provenance WHERE entry_id = ?1 AND kind = ?2 AND value = ?3",
                params![entry_id, kind, value],
            )
            .map_err(|e| e.to_string())?;
            affected_entries.insert(entry_id);
        }

        for entry_id in affected_entries {
            refresh_fts_for_entry(&tx, &entry_id)?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(removed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::public_archive::PUBLIC_ARCHIVE_FILENAME;
    use crate::plugins::asset_vault::db::{NewEntryRecord, VaultDb};
    use crate::shared::domain::{
        AssetStorageMode, PublicArchiveEntry, PublicArchiveFileMeta, PublicArchiveKind,
    };
    use crate::shared::protocol::{AssetBatchMutation, AssetVaultQuery};

    pub(super) fn seed_db() -> (tempfile::TempDir, VaultDb, String) {
        let tmp = tempfile::tempdir().unwrap();
        let _ = PUBLIC_ARCHIVE_FILENAME;
        let (db, _) = VaultDb::open_or_create(tmp.path(), Some("ai-test")).unwrap();
        let entry_id = "e-test-1".to_string();
        let entry = PublicArchiveEntry {
            id: entry_id.clone(),
            collection: None,
            collection_path: None,
            kind: PublicArchiveKind::Asset,
            title: "living_room.png".into(),
            category: String::new(),
            tags: vec!["手工标签".into()],
            source_path: Some("C:/assets/living_room.png".into()),
            note: None,
            file_meta: Some(PublicArchiveFileMeta {
                ext: "png".into(),
                is_directory: Some(false),
                size_bytes: Some(1024),
                mtime_ms: Some(100),
                width_mm: None,
                height_mm: None,
                page_count: None,
                width_px: Some(800),
                height_px: Some(600),
                aspect_ratio: Some(1.33),
                duration_ms: None,
                thumb_state: None,
                thumb_key: None,
                thumb_provider_ver: None,
            }),
            template_slots: None,
            template_scanned_at: None,
            palette_colors: None,
            origin_project: None,
            storage_mode: Some(AssetStorageMode::Indexed),
            source_id: Some("src-1".into()),
            folder_ids: None,
            rating: None,
            source_url: None,
            dominant_colors: None,
            disk_identity: None,
            trashed_at: None,
            phash: None,
            annotations: None,
            usage_projects: None,
            extensions: None,
            created_at: "2026-01-01T00:00:00Z".into(),
            updated_at: "2026-01-01T00:00:00Z".into(),
        };
        db.batch_upsert_entries(&[NewEntryRecord {
            entry,
            path_tokens: "living room png".into(),
        }])
        .unwrap();
        (tmp, db, entry_id)
    }

    #[test]
    fn tag_vocabulary_prefers_frequent_names_and_keeps_distinct_styles() {
        let mut tags = vec!["北欧风格".into(), "北欧风".into(), "3D渲染".into()];
        let vocabulary = TagVocabulary::from_ranked(&mut tags);
        assert_eq!(tags, ["北欧风格", "3D渲染"]);
        assert_eq!(vocabulary.names[&tag_key("北欧风")], "北欧风格");
        assert_eq!(vocabulary.names[&tag_key("三维渲染图")], "3D渲染");
        assert_eq!(tag_key(" UI  Design "), tag_key("ui design"));
        assert_ne!(tag_key("现代简约"), tag_key("极简"));
    }

    #[test]
    fn known_alias_wins_over_a_higher_confidence_new_tag() {
        let (_tmp, db, id) = seed_db();
        let cfg = AssetAiConfig {
            organize_mode: "auto".into(),
            max_tags_per_entry: 1,
            ..Default::default()
        };
        let known = Mutex::new(TagVocabulary::from_ranked(&mut vec!["北欧风格".into()]));
        let analysis = AiAnalysisOutput {
            caption: String::new(),
            ocr_text: String::new(),
            category: None,
            folder_name: None,
            tags: vec![
                AiTagSuggestion {
                    model_reported: true,
                    name: "新标签".into(),
                    confidence: 0.99,
                },
                AiTagSuggestion {
                    model_reported: true,
                    name: "北欧风".into(),
                    confidence: 0.92,
                },
            ],
            structured: serde_json::json!({}),
        };
        db.save_ai_analysis(
            &id,
            "",
            None,
            "l1",
            "model",
            "run",
            &analysis,
            &cfg,
            &[],
            &known,
        )
        .unwrap();
        let entry = db.get_entry(&id).unwrap().unwrap();
        assert!(entry.tags.contains(&"北欧风格".to_string()));
        assert!(!entry.tags.contains(&"新标签".to_string()));
    }

    #[test]
    fn ai_autowrite_suppress_upgrade_rollback_and_cjk_fts() {
        let (_tmp, db, id) = seed_db();
        let cfg = AssetAiConfig {
            organize_mode: "auto".into(),
            ..Default::default()
        };
        let known_tags = Mutex::new(TagVocabulary::default());

        // 1. L1 auto-write
        let l1 = AiAnalysisOutput {
            caption: "暖色调极简木质客厅室内效果图".into(),
            ocr_text: "限时优惠活动海报".into(),
            category: Some("室内设计".into()),
            folder_name: None,
            tags: vec![
                AiTagSuggestion {
                    model_reported: true,
                    name: "客厅".into(),
                    confidence: 0.9,
                },
                AiTagSuggestion {
                    model_reported: true,
                    name: "极简".into(),
                    confidence: 0.85,
                },
                AiTagSuggestion {
                    model_reported: true,
                    name: "极简风格".into(),
                    confidence: 0.84,
                },
                AiTagSuggestion {
                    model_reported: true,
                    name: "低优先级".into(),
                    confidence: 0.81,
                },
            ],
            structured: serde_json::json!({"style": "极简"}),
        };
        db.save_ai_analysis(
            &id,
            "",
            None,
            "l1",
            "lmstudio:mini",
            "run-1",
            &l1,
            &cfg,
            &[],
            &known_tags,
        )
        .unwrap();

        let entry = db.get_entry(&id).unwrap().unwrap();
        assert!(entry.tags.contains(&"手工标签".to_string()));
        assert!(entry.tags.contains(&"客厅".to_string()));
        assert!(entry.tags.contains(&"极简".to_string()));
        assert_eq!(entry.tags.len(), 3);
        assert_eq!(entry.category, "室内设计");

        // 2. Chinese caption & OCR substring search via entries_ai_fts
        let q_cap = AssetVaultQuery {
            query: Some("木质客厅".into()),
            ..Default::default()
        };
        assert_eq!(db.query_layout(&q_cap).unwrap().total_count, 1);

        let q_ocr = AssetVaultQuery {
            query: Some("优惠活动".into()),
            ..Default::default()
        };
        assert_eq!(db.query_layout(&q_ocr).unwrap().total_count, 1);

        // 3. Removing an AI tag suppresses it permanently
        db.batch_mutate(&AssetBatchMutation {
            ids: vec![id.clone()],
            remove_tags: Some(vec!["极简".into()]),
            ..Default::default()
        })
        .unwrap();

        // 4. L2 upgrade replaces L1 AI tag ("客厅") but preserves manual tag and respects suppressed "极简"
        let l2 = AiAnalysisOutput {
            caption: "阳光明媚的北欧木质客厅空间".into(),
            ocr_text: "限时优惠活动海报".into(),
            category: Some("家居摄影".into()),
            folder_name: None,
            tags: vec![
                AiTagSuggestion {
                    model_reported: true,
                    name: "极简风格".into(),
                    confidence: 0.95,
                }, // suppressed
                AiTagSuggestion {
                    model_reported: true,
                    name: "北欧风".into(),
                    confidence: 0.92,
                },
            ],
            structured: serde_json::json!({"style": "北欧"}),
        };
        db.save_ai_analysis(
            &id,
            "",
            None,
            "l2",
            "lmstudio:7b",
            "run-2",
            &l2,
            &cfg,
            &[],
            &known_tags,
        )
        .unwrap();

        let entry2 = db.get_entry(&id).unwrap().unwrap();
        assert!(entry2.tags.contains(&"手工标签".to_string()));
        assert!(entry2.tags.contains(&"北欧风".to_string()));
        assert!(
            !entry2.tags.contains(&"客厅".to_string()),
            "L1 tag should be replaced by L2"
        );
        assert!(
            !entry2.tags.contains(&"极简".to_string()),
            "suppressed tag must not come back"
        );
        assert!(!entry2.tags.contains(&"极简风格".to_string()));
        assert_eq!(entry2.category, "家居摄影");

        // 5. Rollback run-2 removes only AI writes, preserving manual tag
        let removed = db.rollback_ai_writes(Some("run-2"), None).unwrap();
        assert!(removed >= 1);
        let entry3 = db.get_entry(&id).unwrap().unwrap();
        assert!(entry3.tags.contains(&"手工标签".to_string()));
        assert!(!entry3.tags.contains(&"北欧风".to_string()));
    }
}

pub(crate) fn attribute_text(json: Option<&str>) -> String {
    fn collect(v: &Value, out: &mut Vec<String>) {
        match v {
            Value::String(s) if !s.is_empty() => out.push(s.clone()),
            Value::Array(a) => {
                for v in a {
                    collect(v, out)
                }
            }
            Value::Object(o) => {
                for v in o.values() {
                    collect(v, out)
                }
            }
            _ => {}
        }
    }
    let mut words = Vec::new();
    if let Some(v) = json.and_then(|s| serde_json::from_str(s).ok()) {
        collect(&v, &mut words)
    }
    words.join(" ")
}
fn suggest(
    tx: &rusqlite::Transaction,
    id: &str,
    kind: &str,
    value: &str,
    label: &str,
    confidence: f32,
    model_reported: bool,
) -> Result<(), String> {
    let inserted=tx.execute("INSERT OR IGNORE INTO ai_suggestions(entry_id,kind,value,label,confidence) SELECT ?1,?2,?3,?4,?5
        WHERE NOT EXISTS (SELECT 1 FROM ai_review_edits x JOIN ai_suggestions s ON s.id=x.suggestion_id WHERE s.entry_id=?1 AND s.kind=?2 AND x.original_value=?3)",
        params![id,kind,value,label,confidence]).map_err(|e|e.to_string())?;
    if inserted > 0 && model_reported {
        tx.execute(
            "INSERT INTO ai_suggestion_scores(suggestion_id,model_confidence) VALUES(?,?)",
            params![tx.last_insert_rowid(), confidence],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

mod review;
pub use review::Review;

#[cfg(test)]
mod lifecycle_tests {
    use super::super::storage::{signature, text_input};
    use super::{tests::seed_db, *};
    use crate::shared::protocol::{AssetBatchMutation, AssetVaultQuery};
    fn cfg() -> AssetAiConfig {
        AssetAiConfig {
            light_vision_model: "light".into(),
            full_vision_model: "full".into(),
            embedding_model: "text".into(),
            image_model: "image".into(),
            ..Default::default()
        }
    }
    fn analyze(db: &VaultDb, id: &str, cfg: &AssetAiConfig) -> Result<(), String> {
        let a = AiAnalysisOutput {
            caption: "设计原稿".into(),
            ocr_text: "商品海报".into(),
            category: Some("包装".into()),
            folder_name: None,
            tags: vec![AiTagSuggestion {
                model_reported: true,
                name: "网格排版".into(),
                confidence: 0.93,
            }],
            structured: serde_json::json!({"style":"极简","lighting":"柔光"}),
        };
        db.save_ai_analysis(
            id,
            "",
            Some("original"),
            "l2",
            &signature(cfg, "l2"),
            "run",
            &a,
            cfg,
            &[],
            &Mutex::new(TagVocabulary::default()),
        )
    }
    #[test]
    fn search_only_keeps_manual_fields_and_invalidates_exact_stages() {
        let (_tmp, db, id) = seed_db();
        let cfg = cfg();
        analyze(&db, &id, &cfg).unwrap();
        assert_eq!(db.get_entry(&id).unwrap().unwrap().tags, ["手工标签"]);
        let input = text_input(&db.connection().unwrap(), &id).unwrap();
        for word in ["手工标签", "网格排版", "柔光", "设计原稿", "商品海报"] {
            assert!(input.contains(word));
            assert_eq!(
                db.query_layout(&AssetVaultQuery {
                    query: Some(word.into()),
                    ..Default::default()
                })
                .unwrap()
                .total_count,
                1
            );
        }
        assert_eq!(
            db.query_layout(&AssetVaultQuery {
                ai_attribute: Some("风格: 极简".into()),
                ..Default::default()
            })
            .unwrap()
            .total_count,
            1
        );
        for stage in ["image", "text"] {
            db.save_vector(&id, stage, &signature(&cfg, stage), "", &input, &[0., 1.])
                .unwrap();
        }
        assert_eq!(
            db.prepare_job(&cfg, "reembed", None, false, 0)
                .unwrap()
                .total,
            0
        );
        assert_eq!(
            db.prepare_job(&cfg, "reembed", None, true, 0)
                .unwrap()
                .total,
            1
        );
        db.batch_mutate(&AssetBatchMutation {
            ids: vec![id.clone()],
            add_tags: Some(vec!["人工".into()]),
            ..Default::default()
        })
        .unwrap();
        let (counts, _, _) = db.ai_stats(&cfg).unwrap();
        assert_eq!(
            (counts.embedding_ready, counts.image_ready, counts.l2_ready),
            (0, 1, 1)
        );
        assert!(
            db.save_vector(&id, "text", &signature(&cfg, "text"), "", &input, &[1., 0.])
                .is_err()
        );
        db.connection()
            .unwrap()
            .execute(
                "UPDATE entries SET size_bytes=31,mtime_ms=33 WHERE id=?",
                [&id],
            )
            .unwrap();
        assert!(analyze(&db, &id, &cfg).is_err());
        assert_eq!(db.ai_stats(&cfg).unwrap().0.image_ready, 0);
        assert_eq!(
            db.query_layout(&AssetVaultQuery {
                query: Some("设计原稿".into()),
                ..Default::default()
            })
            .unwrap()
            .total_count,
            0
        );
        assert_eq!(
            db.prepare_job(&cfg, "full", None, false, 0).unwrap().total,
            2
        );
    }
    #[test]
    fn pending_review_is_scoped_and_accepted_values_survive_rollback() {
        let (_tmp, db, id) = seed_db();
        let mut cfg = cfg();
        cfg.organize_mode = "review".into();
        analyze(&db, &id, &cfg).unwrap();
        let mut req = Review {
            vault_id: "wrong".into(),
            action: "list".into(),
            ..Default::default()
        };
        assert!(db.review_ai(&req).is_err());
        req.vault_id = db.vault_id.clone();
        let list = db.review_ai(&req).unwrap();
        assert_eq!(list["total"], 2);
        for item in list["items"].as_array().unwrap() {
            req.ids = vec![item["id"].as_i64().unwrap()];
            req.action = if item["kind"] == "tag" {
                "accept"
            } else {
                "reject"
            }
            .into();
            db.review_ai(&req).unwrap();
        }
        cfg.organize_mode = "auto".into();
        analyze(&db, &id, &cfg).unwrap();
        db.rollback_ai_writes(Some("run"), None).unwrap();
        let entry = db.get_entry(&id).unwrap().unwrap();
        assert!(entry.tags.contains(&"网格排版".to_owned()));
        assert!(entry.category.is_empty());
        assert!(db.rollback_ai_writes(None, Some("unknown")).is_err());
    }
    #[test]
    fn review_page_edit_reindex_and_manual_ownership() {
        let (_tmp, db, id) = seed_db();
        let mut cfg = cfg();
        cfg.organize_mode = "review".into();
        analyze(&db, &id, &cfg).unwrap();
        let mut r = Review {
            vault_id: db.vault_id.clone(),
            action: "list".into(),
            kind: Some("tag".into()),
            limit: Some(1),
            entry_id: Some(id.clone()),
            ..Default::default()
        };
        let p = db.review_ai(&r).unwrap();
        assert_eq!(p["total"], 1);
        assert!(
            p["items"][0]["currentTags"]
                .as_array()
                .unwrap()
                .contains(&serde_json::json!("手工标签"))
        );
        assert!((p["items"][0]["modelConfidence"].as_f64().unwrap() - 0.93).abs() < 0.001);
        let tag = p["items"][0]["id"].as_i64().unwrap();
        r.offset = Some(4);
        let p = db.review_ai(&r).unwrap();
        assert_eq!(p["total"], 1);
        assert_eq!(p["items"].as_array().unwrap().len(), 0);
        r.offset = None;
        r.min_confidence = Some(0.99);
        assert_eq!(db.review_ai(&r).unwrap()["total"], 0);
        r.min_confidence = None;
        r.action = "edit".into();
        r.ids = vec![tag];
        r.edited_value = Some("  人工改稿  ".into());
        let p = db.review_ai(&r).unwrap();
        assert_eq!(p["items"][0]["value"], "人工改稿");
        assert!(p["items"][0]["modelConfidence"].is_null());
        assert!(
            !db.get_entry(&id)
                .unwrap()
                .unwrap()
                .tags
                .contains(&"人工改稿".into())
        );
        analyze(&db, &id, &cfg).unwrap();
        r.action = "list".into();
        let p = db.review_ai(&r).unwrap();
        assert_eq!(p["total"], 1);
        assert_eq!(p["items"][0]["id"], tag);
        // Other indexing modes must not discard a human draft or silently accept its original.
        cfg.organize_mode = "search".into();
        analyze(&db, &id, &cfg).unwrap();
        assert_eq!(db.review_ai(&r).unwrap()["items"][0]["id"], tag);
        cfg.organize_mode = "auto".into();
        cfg.auto_write_category = false;
        analyze(&db, &id, &cfg).unwrap();
        let tags = db.get_entry(&id).unwrap().unwrap().tags;
        assert!(!tags.contains(&"网格排版".to_owned()) && !tags.contains(&"人工改稿".to_owned()));
        cfg.organize_mode = "review".into();
        r.action = "accept".into();
        db.review_ai(&r).unwrap();
        analyze(&db, &id, &cfg).unwrap();
        r.action = "list".into();
        assert_eq!(db.review_ai(&r).unwrap()["total"], 0);
        db.rollback_ai_writes(Some("run"), None).unwrap();
        assert!(
            db.get_entry(&id)
                .unwrap()
                .unwrap()
                .tags
                .contains(&"人工改稿".into())
        );
        r.kind = Some("category".into());
        let p = db.review_ai(&r).unwrap();
        r.ids = vec![p["items"][0]["id"].as_i64().unwrap()];
        db.connection()
            .unwrap()
            .execute("UPDATE entries SET category='人工分类' WHERE id=?", [&id])
            .unwrap();
        r.action = "accept".into();
        assert!(db.review_ai(&r).is_err());
        assert_eq!(db.get_entry(&id).unwrap().unwrap().category, "人工分类");
    }
    #[test]
    fn folder_review_edit_only_allows_known_ids_and_reject_does_not_write() {
        let (_tmp, db, id) = seed_db();
        db.connection()
            .unwrap()
            .execute_batch(
                "INSERT INTO virtual_folders(id,parent_id,name) VALUES ('a',NULL,'客户素材'),('b','a','成品');",
            )
            .unwrap();
        db.connection().unwrap().execute("INSERT INTO ai_suggestions(entry_id,kind,value,label,confidence) VALUES(?,'folder','a','客户素材',0.9)",[&id]).unwrap();
        let mut r = Review {
            vault_id: db.vault_id.clone(),
            action: "list".into(),
            ..Default::default()
        };
        let p = db.review_ai(&r).unwrap();
        assert!(
            p["folderChoices"]
                .as_array()
                .unwrap()
                .contains(&serde_json::json!({"id":"b","label":"客户素材 / 成品"}))
        );
        let sid = p["items"][0]["id"].as_i64().unwrap();
        r.ids = vec![sid];
        r.action = "edit".into();
        r.edited_value = Some("不存在".into());
        assert!(db.review_ai(&r).is_err());
        r.edited_value = Some("b".into());
        r.entry_id = Some("wrong".into());
        assert!(db.review_ai(&r).is_err());
        r.entry_id = Some(id.clone());
        let p = db.review_ai(&r).unwrap();
        assert_eq!(p["items"][0]["label"], "成品");
        r.action = "reject".into();
        assert_eq!(db.review_ai(&r).unwrap()["total"], 0);
        let c = db.connection().unwrap();
        assert_eq!(
            c.query_row(
                "SELECT COUNT(*) FROM entry_folders WHERE entry_id=? AND folder_id IN ('a','b')",
                [&id],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        assert_eq!(
            c.query_row(
                "SELECT COUNT(*) FROM entry_ai_suppressed WHERE entry_id=? AND kind='folder'",
                [&id],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            2
        );
    }
    #[test]
    fn trash_skips_pending_work_and_restore_allows_requeue() {
        let (_tmp, db, id) = seed_db();
        let cfg = cfg();
        let job = db.prepare_job(&cfg, "both", None, false, 0).unwrap();
        db.connection()
            .unwrap()
            .execute("UPDATE entries SET trashed_at='t' WHERE id=?", [&id])
            .unwrap();
        assert!(db.next_items(&job.id, 1).unwrap().is_empty());
        assert_eq!(
            db.prepare_job(&cfg, "resume", None, false, 0)
                .unwrap()
                .skipped,
            job.total
        );
        db.connection()
            .unwrap()
            .execute("UPDATE entries SET trashed_at=NULL WHERE id=?", [&id])
            .unwrap();
        assert_eq!(
            db.prepare_job(&cfg, "both", None, false, 0).unwrap().total,
            job.total
        );
    }
    #[test]
    fn legacy_fts_and_vectors_migrate_once_and_stay_editable() {
        let (tmp, db, id) = seed_db();
        db.connection()
            .unwrap()
            .execute_batch(
                "DELETE FROM vault_meta WHERE key IN ('ai_fts_links_v1','ai_migrated_v2');
            DELETE FROM ai_fts_links;
            INSERT INTO entry_embeddings VALUES('e-test-1','legacy-model',2,x'003C0000','t');",
            )
            .unwrap();
        drop(db);
        for _ in 0..2 {
            let (db, _) = VaultDb::open_or_create(tmp.path(), None).unwrap();
            let mut c = db.connection().unwrap();
            let tx = c.transaction().unwrap();
            assert_eq!(
                tx.query_row(
                    "SELECT count(*) FROM ai_vectors WHERE input_version='legacy'",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
                1
            );
            for _ in 0..2 {
                refresh_fts_for_entry(&tx, &id).unwrap();
            }
            assert_eq!(
                tx.query_row(
                    "SELECT count(*) FROM entries_fts WHERE entry_id=?",
                    [&id],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
                1
            );
            tx.commit().unwrap();
        }
    }
    #[test]
    fn queue_survives_reopen_and_isolates_models_and_failed_stages() {
        let (tmp, db, id) = seed_db();
        let mut cfg = cfg();
        let job = db.prepare_job(&cfg, "both", None, false, 0).unwrap();
        assert_eq!(job.total, 4);
        let i = db.next_items(&job.id, 2).unwrap().remove(0);
        assert_eq!(i.stage, "image");
        db.finish_item(&job.id, &i, &cfg, "failed", Some("offline"), 3)
            .unwrap();
        drop(db);
        let (db, _) = VaultDb::open_or_create(tmp.path(), None).unwrap();
        assert_eq!(db.ai_stats(&cfg).unwrap().0.image_failed, 1);
        let resumed = db.prepare_job(&cfg, "resume", None, false, 0).unwrap();
        assert_eq!(job.id, resumed.id);
        assert_eq!(resumed.failed, 1);
        assert_eq!(db.next_items(&job.id, 2).unwrap()[0].stage, "l1");
        assert_eq!(
            db.prepare_job(&cfg, "retry", None, false, 0).unwrap().total,
            1
        );
        let input = text_input(&db.connection().unwrap(), &id).unwrap();
        for model in ["text", "other"] {
            cfg.embedding_model = model.into();
            assert_eq!(
                db.prepare_job(&cfg, "reembed", None, false, 0)
                    .unwrap()
                    .total,
                1
            );
            let sig = signature(&cfg, "text");
            db.save_vector(&id, "text", &sig, "", &input, &[0., 1.])
                .unwrap();
            assert!(
                db.save_vector(&id, "text", &sig, "", &input, &[1., 2., 3.])
                    .is_err()
            );
        }
        let (counts, _, _) = db.ai_stats(&cfg).unwrap();
        assert_eq!((counts.embedding_ready, counts.previous_ready), (1, 1));
        cfg.embedding_model = "third".into();
        assert!(db.prepare_job(&cfg, "resume", None, false, 0).is_err());
        assert_eq!(
            db.prepare_job(&cfg, "full", Some(&[]), true, 0)
                .unwrap()
                .total,
            0
        );
    }
}
