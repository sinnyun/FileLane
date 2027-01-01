//! AI indexing persistence extensions for `VaultDb`.

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

use rusqlite::{OptionalExtension, params};
use serde_json::Value;

use crate::shared::protocol::{
    AssetAiConfig, AssetAiCounts, AssetAiEntryDetail, AssetAiProvenanceItem, AssetAiRunSummary,
};

use super::super::db::{VaultDb, now_rfc3339, refresh_fts_for_entry};
use super::vector::escape_ai_fts_query;

#[derive(Debug, Clone)]
pub struct AiTagSuggestion {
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
    let key = tag.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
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
            if let std::collections::hash_map::Entry::Vacant(slot) = vocabulary.names.entry(tag_key(tag)) {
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
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut ctx = TaxonomyContext::default();

        if let Ok(mut stmt) = conn.prepare("SELECT id, name FROM virtual_folders ORDER BY sort_order, name") {
            let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)));
            if let Ok(iter) = rows {
                for row in iter.flatten() {
                    ctx.folders.push(row);
                }
            }
        }
        if let Ok(mut stmt) = conn.prepare(
            "SELECT tag FROM entry_tags GROUP BY tag ORDER BY COUNT(*) DESC, tag ASC",
        ) {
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

    pub fn list_entries_for_ai(
        &self,
        mode: &str,
        entry_ids: Option<&[String]>,
        force: bool,
        limit: usize,
    ) -> Result<Vec<(String, String, Option<String>)>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        if let Some(ids) = entry_ids.filter(|s| !s.is_empty()) {
            let mut out = Vec::new();
            let mut stmt = conn
                .prepare("SELECT id, title, thumb_key FROM entries WHERE id = ?1 AND trashed_at IS NULL")
                .map_err(|e| e.to_string())?;
            for id in ids {
                if let Some(row) = stmt
                    .query_row(params![id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                    .optional()
                    .map_err(|e| e.to_string())?
                {
                    out.push(row);
                }
            }
            return Ok(out);
        }

        let sql = match (mode, force) {
            ("reembed", false) => {
                "SELECT e.id, e.title, e.thumb_key FROM entries e
                 LEFT JOIN entry_embeddings emb ON emb.entry_id = e.id
                 WHERE e.trashed_at IS NULL AND e.is_directory = 0 AND emb.entry_id IS NULL
                 ORDER BY e.updated_at DESC LIMIT ?1"
            }
            ("reembed", true) => {
                "SELECT e.id, e.title, e.thumb_key FROM entries e
                 WHERE e.trashed_at IS NULL AND e.is_directory = 0
                 ORDER BY e.updated_at DESC LIMIT ?1"
            }
            ("full", false) => {
                "SELECT e.id, e.title, e.thumb_key FROM entries e
                 LEFT JOIN entry_ai_index ai ON ai.entry_id = e.id
                 WHERE e.trashed_at IS NULL AND e.is_directory = 0
                   AND COALESCE(ai.l2_status, '') NOT IN ('ready', 'skipped')
                 ORDER BY e.updated_at DESC LIMIT ?1"
            }
            ("light", false) => {
                "SELECT e.id, e.title, e.thumb_key FROM entries e
                 LEFT JOIN entry_ai_index ai ON ai.entry_id = e.id
                 WHERE e.trashed_at IS NULL AND e.is_directory = 0
                   AND COALESCE(ai.l1_status, '') NOT IN ('ready', 'skipped')
                   AND COALESCE(ai.l2_status, '') != 'ready'
                 ORDER BY e.updated_at DESC LIMIT ?1"
            }
            (_, false) => {
                "SELECT e.id, e.title, e.thumb_key FROM entries e
                 LEFT JOIN entry_ai_index ai ON ai.entry_id = e.id
                 WHERE e.trashed_at IS NULL AND e.is_directory = 0
                   AND COALESCE(ai.l2_status, '') NOT IN ('ready', 'skipped')
                 ORDER BY e.updated_at DESC LIMIT ?1"
            }
            (_, true) => {
                "SELECT e.id, e.title, e.thumb_key FROM entries e
                 WHERE e.trashed_at IS NULL AND e.is_directory = 0
                 ORDER BY e.updated_at DESC LIMIT ?1"
            }
        };

        let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![limit as i64], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }

    pub fn mark_ai_status(
        &self,
        entry_id: &str,
        tier: &str,
        status: &str,
        model_sig: &str,
        error_msg: Option<&str>,
    ) -> Result<(), String> {
        let now = now_rfc3339();
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        if tier == "l2" {
            conn.execute(
                "INSERT INTO entry_ai_index (entry_id, l2_model_sig, l2_status, error_msg, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(entry_id) DO UPDATE SET
                   l2_model_sig = excluded.l2_model_sig,
                   l2_status = excluded.l2_status,
                   error_msg = excluded.error_msg,
                   updated_at = excluded.updated_at",
                params![entry_id, model_sig, status, error_msg, now],
            )
            .map_err(|e| e.to_string())?;
        } else {
            conn.execute(
                "INSERT INTO entry_ai_index (entry_id, l1_model_sig, l1_status, error_msg, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(entry_id) DO UPDATE SET
                   l1_model_sig = excluded.l1_model_sig,
                   l1_status = excluded.l1_status,
                   error_msg = excluded.error_msg,
                   updated_at = excluded.updated_at",
                params![entry_id, model_sig, status, error_msg, now],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// Persist AI analysis and auto-write tags/category/folders while respecting
    /// manual tags and user-suppressed AI suggestions.
    pub(super) fn save_ai_analysis(
        &self,
        entry_id: &str,
        thumb_key: Option<&str>,
        tier: &str,
        model_sig: &str,
        run_id: &str,
        analysis: &AiAnalysisOutput,
        cfg: &AssetAiConfig,
        known_folders: &[(String, String)],
        known_tags: &Mutex<TagVocabulary>,
    ) -> Result<String, String> {
        let now = now_rfc3339();
        let source = if tier == "l2" { "ai_l2" } else { "ai_l1" };
        let structured_json = serde_json::to_string(&analysis.structured).unwrap_or_else(|_| "{}".into());

        let mut conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        if tier == "l2" {
            tx.execute(
                "INSERT INTO entry_ai_index (entry_id, thumb_key, l2_model_sig, l2_status, caption, ocr_text, structured_json, error_msg, updated_at)
                 VALUES (?1, ?2, ?3, 'ready', ?4, ?5, ?6, NULL, ?7)
                 ON CONFLICT(entry_id) DO UPDATE SET
                   thumb_key = COALESCE(excluded.thumb_key, entry_ai_index.thumb_key),
                   l2_model_sig = excluded.l2_model_sig,
                   l2_status = 'ready',
                   caption = excluded.caption,
                   ocr_text = excluded.ocr_text,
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
                   ocr_text = CASE WHEN COALESCE(entry_ai_index.l2_status, '') = 'ready' THEN entry_ai_index.ocr_text ELSE excluded.ocr_text END,
                   structured_json = CASE WHEN COALESCE(entry_ai_index.l2_status, '') = 'ready' THEN entry_ai_index.structured_json ELSE excluded.structured_json END,
                   error_msg = NULL,
                   updated_at = excluded.updated_at",
                params![entry_id, thumb_key, model_sig, analysis.caption, analysis.ocr_text, structured_json, now],
            )
            .map_err(|e| e.to_string())?;
        }

        // Load user-suppressed AI writes for this entry
        let mut suppressed: HashSet<(String, String)> = HashSet::new();
        {
            let mut stmt = tx
                .prepare("SELECT kind, value FROM entry_ai_suppressed WHERE entry_id = ?1")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![entry_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(|e| e.to_string())?;
            for row in rows.flatten() {
                suppressed.insert(row);
            }
        }

        // L2 smoothly replaces prior L1 provenance writes on this entry (never touches manual items)
        if tier == "l2" {
            let old_l1: Vec<(String, String)> = {
                let mut stmt = tx
                    .prepare("SELECT kind, value FROM entry_ai_provenance WHERE entry_id = ?1 AND source = 'ai_l1'")
                    .map_err(|e| e.to_string())?;
                stmt.query_map(params![entry_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                    .map_err(|e| e.to_string())?
                    .filter_map(Result::ok)
                    .collect()
            };
            for (kind, val) in old_l1 {
                if kind == "tag" {
                    tx.execute("DELETE FROM entry_tags WHERE entry_id = ?1 AND tag = ?2", params![entry_id, val])
                        .map_err(|e| e.to_string())?;
                } else if kind == "folder" {
                    tx.execute("DELETE FROM entry_folders WHERE entry_id = ?1 AND folder_id = ?2", params![entry_id, val])
                        .map_err(|e| e.to_string())?;
                } else if kind == "category" {
                    tx.execute("UPDATE entries SET category = '' WHERE id = ?1 AND category = ?2", params![entry_id, val])
                        .map_err(|e| e.to_string())?;
                }
                tx.execute(
                    "DELETE FROM entry_ai_provenance WHERE entry_id = ?1 AND kind = ?2 AND value = ?3 AND source = 'ai_l1'",
                    params![entry_id, kind, val],
                )
                .map_err(|e| e.to_string())?;
            }
        }

        // Auto-write tags
        let mut applied_tags: Vec<String> = Vec::new();
        let mut vocabulary = known_tags.lock().map_err(|_| "Tag vocabulary lock poisoned".to_string())?;
        let mut new_tags = Vec::new();
        if cfg.auto_write_tags {
            let mut seen = HashSet::new();
            for (kind, value) in &suppressed {
                if kind == "tag" {
                    seen.insert(tag_key(value));
                }
            }
            let mut stmt = tx.prepare("SELECT tag FROM entry_tags WHERE entry_id = ?1")
                .map_err(|e| e.to_string())?;
            let rows = stmt.query_map([entry_id], |row| row.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            for row in rows {
                seen.insert(tag_key(&row.map_err(|e| e.to_string())?));
            }
            let max_tags = cfg.max_tags_per_entry.clamp(1, 30) as usize;
            let mut candidates: Vec<_> = analysis.tags.iter()
                .map(|tag| (tag_key(&tag.name), tag))
                .collect();
            candidates.sort_by(|(a, x), (b, y)| {
                vocabulary.names.contains_key(b).cmp(&vocabulary.names.contains_key(a))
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
        if cfg.auto_write_category
            && let Some(cat) = analysis.category.as_deref().map(str::trim).filter(|s| !s.is_empty())
            && !suppressed.contains(&("category".to_string(), cat.to_string()))
        {
            let current_cat: String = tx
                .query_row("SELECT category FROM entries WHERE id = ?1", params![entry_id], |r| r.get(0))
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
            if current_cat.trim().is_empty() || has_ai_cat {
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
        if cfg.auto_write_folders
            && let Some(fname) = analysis.folder_name.as_deref().map(str::trim).filter(|s| !s.is_empty())
            && let Some((fid, _)) = known_folders.iter().find(|(_, name)| name.eq_ignore_ascii_case(fname) || name == fname)
            && !suppressed.contains(&("folder".to_string(), fid.clone()))
        {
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

        refresh_fts_for_entry(&tx, entry_id)?;

        let title: String = tx
            .query_row("SELECT title FROM entries WHERE id = ?1", params![entry_id], |r| r.get(0))
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_default();
        tx.commit().map_err(|e| e.to_string())?;

        for (key, name) in new_tags {
            vocabulary.recent.insert(0, name.clone());
            vocabulary.recent.truncate(24);
            vocabulary.names.insert(key, name);
        }
        Ok(format!(
            "{title} {} {} {}",
            analysis.caption,
            analysis.ocr_text,
            applied_tags.join(" ")
        ))
    }

    pub fn upsert_embedding(
        &self,
        entry_id: &str,
        model_sig: &str,
        dim: usize,
        blob_f16_le: &[u8],
    ) -> Result<(), String> {
        let now = now_rfc3339();
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        conn.execute(
            "INSERT INTO entry_embeddings (entry_id, model_sig, dim, vector_f16, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(entry_id) DO UPDATE SET
               model_sig = excluded.model_sig,
               dim = excluded.dim,
               vector_f16 = excluded.vector_f16,
               updated_at = excluded.updated_at",
            params![entry_id, model_sig, dim as i64, blob_f16_le, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn load_all_embeddings(&self) -> Result<Vec<(String, String, usize, Vec<u8>)>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare("SELECT entry_id, model_sig, dim, vector_f16 FROM entry_embeddings")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let id: String = r.get(0)?;
                let model: String = r.get(1)?;
                let dim: i64 = r.get(2)?;
                let blob: Vec<u8> = r.get(3)?;
                Ok((id, model, dim.max(0) as usize, blob))
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }

    pub fn search_ai_fts_ids(&self, raw_query: &str, limit: usize) -> Result<Vec<String>, String> {
        let Some(aq) = escape_ai_fts_query(raw_query) else {
            return Ok(Vec::new());
        };
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT entry_id FROM entries_ai_fts WHERE entries_ai_fts MATCH ?1 LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![aq, limit as i64], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }

    pub fn get_ai_entry_detail(&self, entry_id: &str) -> Result<Option<AssetAiEntryDetail>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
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
                "SELECT 1 FROM entry_embeddings WHERE entry_id = ?1 LIMIT 1",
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

    pub fn get_ai_stats(&self) -> Result<(AssetAiCounts, Vec<AssetAiRunSummary>), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let total_entries: u64 = conn
            .query_row(
                "SELECT COUNT(*) FROM entries WHERE trashed_at IS NULL AND is_directory = 0",
                [],
                |r| r.get::<_, i64>(0),
            )
            .unwrap_or(0)
            .max(0) as u64;
        let l1_ready: u64 = conn
            .query_row(
                "SELECT COUNT(*) FROM entry_ai_index WHERE l1_status = 'ready'",
                [],
                |r| r.get::<_, i64>(0),
            )
            .unwrap_or(0)
            .max(0) as u64;
        let l2_ready: u64 = conn
            .query_row(
                "SELECT COUNT(*) FROM entry_ai_index WHERE l2_status = 'ready'",
                [],
                |r| r.get::<_, i64>(0),
            )
            .unwrap_or(0)
            .max(0) as u64;
        let embedding_ready: u64 = conn
            .query_row("SELECT COUNT(*) FROM entry_embeddings", [], |r| r.get::<_, i64>(0))
            .unwrap_or(0)
            .max(0) as u64;
        let failed: u64 = conn
            .query_row(
                "SELECT COUNT(*) FROM entry_ai_index WHERE l1_status = 'failed' OR l2_status = 'failed'",
                [],
                |r| r.get::<_, i64>(0),
            )
            .unwrap_or(0)
            .max(0) as u64;
        let any_ready: u64 = conn
            .query_row(
                "SELECT COUNT(*) FROM entry_ai_index WHERE l1_status = 'ready' OR l2_status = 'ready'",
                [],
                |r| r.get::<_, i64>(0),
            )
            .unwrap_or(0)
            .max(0) as u64;
        let unindexed = total_entries.saturating_sub(any_ready);

        let mut stmt = conn
            .prepare(
                "SELECT run_id, source, MAX(created_at), COUNT(*)
                 FROM entry_ai_provenance
                 GROUP BY run_id, source
                 ORDER BY MAX(created_at) DESC
                 LIMIT 20",
            )
            .map_err(|e| e.to_string())?;
        let recent_runs = stmt
            .query_map([], |r| {
                Ok(AssetAiRunSummary {
                    run_id: r.get(0)?,
                    source: r.get(1)?,
                    created_at: r.get(2)?,
                    count: r.get::<_, i64>(3)?.max(0) as u64,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        Ok((
            AssetAiCounts {
                total_entries,
                l1_ready,
                l2_ready,
                embedding_ready,
                failed,
                unindexed,
            },
            recent_runs,
        ))
    }

    pub fn rollback_ai_writes(
        &self,
        run_id: Option<&str>,
        source: Option<&str>,
    ) -> Result<u64, String> {
        let mut conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        let rows: Vec<(String, String, String)> = if let Some(rid) = run_id.filter(|s| !s.is_empty()) {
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
        } else {
            let mut stmt = tx
                .prepare("SELECT entry_id, kind, value FROM entry_ai_provenance")
                .map_err(|e| e.to_string())?;
            stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect()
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

    pub fn get_entry_text_for_embedding(&self, entry_id: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let row: Option<(String, Option<String>, Option<String>)> = conn
            .query_row(
                "SELECT e.title, ai.caption, ai.ocr_text
                 FROM entries e
                 LEFT JOIN entry_ai_index ai ON ai.entry_id = e.id
                 WHERE e.id = ?1",
                params![entry_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((title, caption, ocr)) = row else {
            return Ok(None);
        };
        let mut stmt = conn
            .prepare("SELECT tag FROM entry_tags WHERE entry_id = ?1")
            .map_err(|e| e.to_string())?;
        let tags: Vec<String> = stmt
            .query_map(params![entry_id], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect();
        let text = format!(
            "{title}\n{}\n{}\n{}",
            tags.join(", "),
            caption.unwrap_or_default(),
            ocr.unwrap_or_default()
        )
        .trim()
        .to_string();
        Ok(Some(text))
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

    fn seed_db() -> (tempfile::TempDir, VaultDb, String) {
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
        let cfg = AssetAiConfig { max_tags_per_entry: 1, ..Default::default() };
        let known = Mutex::new(TagVocabulary::from_ranked(&mut vec!["北欧风格".into()]));
        let analysis = AiAnalysisOutput {
            caption: String::new(),
            ocr_text: String::new(),
            category: None,
            folder_name: None,
            tags: vec![
                AiTagSuggestion { name: "新标签".into(), confidence: 0.99 },
                AiTagSuggestion { name: "北欧风".into(), confidence: 0.92 },
            ],
            structured: serde_json::json!({}),
        };
        db.save_ai_analysis(&id, None, "l1", "model", "run", &analysis, &cfg, &[], &known).unwrap();
        let entry = db.get_entry(&id).unwrap().unwrap();
        assert!(entry.tags.contains(&"北欧风格".to_string()));
        assert!(!entry.tags.contains(&"新标签".to_string()));
    }

    #[test]
    fn ai_autowrite_suppress_upgrade_rollback_and_cjk_fts() {
        let (_tmp, db, id) = seed_db();
        let cfg = AssetAiConfig::default();
        let known_tags = Mutex::new(TagVocabulary::default());

        // 1. L1 auto-write
        let l1 = AiAnalysisOutput {
            caption: "暖色调极简木质客厅室内效果图".into(),
            ocr_text: "限时优惠活动海报".into(),
            category: Some("室内设计".into()),
            folder_name: None,
            tags: vec![
                AiTagSuggestion { name: "客厅".into(), confidence: 0.9 },
                AiTagSuggestion { name: "极简".into(), confidence: 0.85 },
                AiTagSuggestion { name: "极简风格".into(), confidence: 0.84 },
                AiTagSuggestion { name: "低优先级".into(), confidence: 0.81 },
            ],
            structured: serde_json::json!({"style": "极简"}),
        };
        db.save_ai_analysis(&id, None, "l1", "lmstudio:mini", "run-1", &l1, &cfg, &[], &known_tags)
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
                AiTagSuggestion { name: "极简风格".into(), confidence: 0.95 }, // suppressed
                AiTagSuggestion { name: "北欧风".into(), confidence: 0.92 },
            ],
            structured: serde_json::json!({"style": "北欧"}),
        };
        db.save_ai_analysis(&id, None, "l2", "lmstudio:7b", "run-2", &l2, &cfg, &[], &known_tags)
            .unwrap();

        let entry2 = db.get_entry(&id).unwrap().unwrap();
        assert!(entry2.tags.contains(&"手工标签".to_string()));
        assert!(entry2.tags.contains(&"北欧风".to_string()));
        assert!(!entry2.tags.contains(&"客厅".to_string()), "L1 tag should be replaced by L2");
        assert!(!entry2.tags.contains(&"极简".to_string()), "suppressed tag must not come back");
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
