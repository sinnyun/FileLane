//! Transactional, folder-scoped AI cleanup. No filesystem operations.
use super::{AiIndexManager, queue, storage::err, worker::JobState};
use crate::core::BridgeRegistry;
use crate::plugins::asset_vault::db::{VaultDb, refresh_fts_for_entry};
use crate::shared::protocol::{AssetAiConfig, AssetVaultEntriesChangedPayload, commands, events};
use rusqlite::{OptionalExtension, Transaction, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::sync::Arc;

#[derive(Deserialize, PartialEq, Debug, Clone, Copy)]
#[serde(rename_all = "camelCase")]
enum Action {
    Preview,
    Clear,
    Rebuild,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FolderRequest {
    vault_id: String,
    action: Action,
    folder_ids: Vec<String>,
    source_ids: Vec<String>,
    include_subfolders: bool,
    remove_automatic: bool,
    token: Option<String>,
}

struct Selection {
    ids: Vec<String>,
    report: Value,
}

const SCOPE: &str = "WITH RECURSIVE folders(id) AS (
    SELECT value FROM json_each(?1)
    UNION SELECT f.id FROM virtual_folders f JOIN folders p ON f.parent_id=p.id WHERE ?3
), selected(id) AS (
    SELECT entry_id FROM entry_folders WHERE folder_id IN folders
    UNION SELECT id FROM entries WHERE source_id IN (SELECT value FROM json_each(?2)) AND storage_mode='indexed'
) ";

fn selection(
    tx: &Transaction<'_>,
    req: &FolderRequest,
    cfg: &AssetAiConfig,
) -> Result<Selection, String> {
    let canonical = |values: &[String]| {
        let mut values = values.to_vec();
        values.sort_unstable();
        values.dedup();
        json!(values).to_string()
    };
    let folders = canonical(&req.folder_ids);
    let sources = canonical(&req.source_ids);
    if req.folder_ids.is_empty() && req.source_ids.is_empty() {
        return Err("请至少选择一个文件夹或索引目录".into());
    }
    let valid:bool=tx.query_row(
        "SELECT (SELECT count(*) FROM virtual_folders WHERE id IN (SELECT value FROM json_each(?1)))=json_array_length(?1)
         AND (SELECT count(*) FROM sources WHERE mode='indexed' AND id IN (SELECT value FROM json_each(?2)))=json_array_length(?2)",
         params![folders,sources],|r|r.get(0)).map_err(err)?;
    if !valid {
        return Err("文件夹或索引目录已变更，请重新选择".into());
    }
    // Bind the selected tree, sources, rule revision, and model settings as well as each
    // asset's actual removable data. Equal counts alone cannot validate a stale preview.
    // Global vector generation intentionally invalidates previews after any vector edit;
    // no tensor blobs need to be materialized or hashed.
    let generation: i64 = tx
        .query_row("SELECT generation FROM ai_versions WHERE id=1", [], |r| {
            r.get(0)
        })
        .map_err(err)?;
    let policy: Option<String> = tx
        .query_row(
            "SELECT value_json FROM vault_meta WHERE key=?",
            [super::taxonomy::KEY],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    let scope:String=tx.query_row(
        &format!("{SCOPE} SELECT json_array(
            (SELECT json_group_array(json_array(id,parent_id,name) ORDER BY id) FROM virtual_folders WHERE id IN folders),
            (SELECT json_group_array(json_array(id,name,root_path,kind) ORDER BY id) FROM sources WHERE id IN (SELECT value FROM json_each(?2)))
        )"),params![folders,sources,req.include_subfolders],|r|r.get(0)).map_err(err)?;
    let mut snapshot = Sha256::new();
    snapshot.update(
        serde_json::to_vec(&json!([
            req.vault_id,
            folders,
            sources,
            req.include_subfolders,
            req.remove_automatic,
            queue::config_key(cfg),
            generation,
            policy,
            scope
        ]))
        .map_err(|e| e.to_string())?,
    );
    // UNION deduplicates shared files, nested selections and even malformed folder cycles.
    let mut stmt=tx.prepare(&format!("{SCOPE}
       SELECT e.id,e.ai_revision,
         EXISTS(SELECT 1 FROM entry_ai_index a WHERE a.entry_id=e.id)
         OR EXISTS(SELECT 1 FROM ai_stages a WHERE a.entry_id=e.id)
         OR EXISTS(SELECT 1 FROM ai_vectors a WHERE a.entry_id=e.id)
         OR EXISTS(SELECT 1 FROM entry_embeddings a WHERE a.entry_id=e.id)
         OR EXISTS(SELECT 1 FROM ai_job_items i WHERE i.entry_id=e.id AND i.status='pending'
            AND i.job_id IN (SELECT id FROM ai_jobs WHERE state IN ('running','paused','interrupted'))),
         (SELECT count(*) FROM ai_suggestions s WHERE s.entry_id=e.id AND NOT EXISTS(
            SELECT 1 FROM ai_review_edits x WHERE x.suggestion_id=s.id)),
         (SELECT count(*) FROM entry_ai_provenance p WHERE p.entry_id=e.id),
         (SELECT count(*) FROM entry_ai_provenance p WHERE p.entry_id=e.id AND p.kind='folder'),
         EXISTS(SELECT 1 FROM entry_folders f WHERE f.entry_id=e.id AND f.folder_id NOT IN folders),
         json_array(e.title,e.note,e.rating,e.category,e.source_id,e.source_path,
           (SELECT json_group_array(tag ORDER BY tag) FROM entry_tags WHERE entry_id=e.id),
           (SELECT json_group_array(folder_id ORDER BY folder_id) FROM entry_folders WHERE entry_id=e.id),
           (SELECT json_array(l1_status,l2_status,l1_model_sig,l2_model_sig,caption,ocr_text,structured_json,thumb_key,error_msg,updated_at)
             FROM entry_ai_index WHERE entry_id=e.id),
           (SELECT json_group_array(json_array(stage,signature,status,error,updated_at) ORDER BY stage) FROM ai_stages WHERE entry_id=e.id),
           (SELECT json_group_array(json_array(model_sig,dim,updated_at) ORDER BY model_sig) FROM entry_embeddings WHERE entry_id=e.id),
           (SELECT json_group_array(json_array(s.id,s.kind,s.value,s.label,s.confidence,x.original_value,c.model_confidence) ORDER BY s.id)
             FROM ai_suggestions s LEFT JOIN ai_review_edits x ON x.suggestion_id=s.id LEFT JOIN ai_suggestion_scores c ON c.suggestion_id=s.id WHERE s.entry_id=e.id),
           (SELECT json_group_array(json_array(kind,value,source,confidence,run_id,created_at) ORDER BY kind,value) FROM entry_ai_provenance WHERE entry_id=e.id),
           (SELECT json_group_array(json_array(i.job_id,i.stage,i.status,j.state) ORDER BY i.job_id,i.stage)
             FROM ai_job_items i JOIN ai_jobs j ON j.id=i.job_id WHERE i.entry_id=e.id AND i.status='pending' AND j.state IN ('running','paused','interrupted')),
           (SELECT revision FROM ai_manual_clear WHERE entry_id=e.id))
       FROM selected JOIN entries e ON e.id=selected.id WHERE e.trashed_at IS NULL AND e.is_directory=0 ORDER BY e.id")).map_err(err)?;
    let mut rows = stmt
        .query(params![folders, sources, req.include_subfolders])
        .map_err(err)?;
    let mut ids = vec![];
    let (mut affected, mut suggestions, mut automatic, mut links, mut shared) =
        (0u64, 0u64, 0u64, 0u64, 0u64);
    while let Some(row) = rows.next().map_err(err)? {
        let id: String = row.get(0).map_err(err)?;
        let rev: String = row.get(1).map_err(err)?;
        let indexed: bool = row.get(2).map_err(err)?;
        let pending: u64 = row.get(3).map_err(err)?;
        let writes: u64 = row.get(4).map_err(err)?;
        let folders: u64 = row.get(5).map_err(err)?;
        let outside: bool = row.get(6).map_err(err)?;
        let details: String = row.get(7).map_err(err)?;
        if indexed || pending > 0 || (req.remove_automatic && writes > 0) {
            affected += 1;
        }
        suggestions += pending;
        automatic += writes;
        links += folders;
        shared += outside as u64;
        snapshot.update(
            serde_json::to_vec(&(
                &id, rev, indexed, pending, writes, folders, outside, details,
            ))
            .map_err(|e| e.to_string())?,
        );
        ids.push(id);
    }
    let token = format!("{:x}", snapshot.finalize());
    let report = json!({"matched":ids.len(),"affected":affected,"suggestions":suggestions,
        "automatic":automatic,"folderLinks":links,"outsideFolders":shared,"token":token});
    Ok(Selection { ids, report })
}

fn clear_entry(tx: &Transaction<'_>, id: &str, remove_automatic: bool) -> Result<(), String> {
    if remove_automatic {
        for sql in [
            "DELETE FROM entry_tags WHERE entry_id=?1 AND tag IN (SELECT value FROM entry_ai_provenance WHERE entry_id=?1 AND kind='tag')",
            "DELETE FROM entry_folders WHERE entry_id=?1 AND folder_id IN (SELECT value FROM entry_ai_provenance WHERE entry_id=?1 AND kind='folder')",
            "UPDATE entries SET category='' WHERE id=?1 AND category IN (SELECT value FROM entry_ai_provenance WHERE entry_id=?1 AND kind='category')",
            "DELETE FROM entry_ai_provenance WHERE entry_id=?1",
        ] {
            tx.prepare_cached(sql)
                .map_err(err)?
                .execute([id])
                .map_err(err)?;
        }
    }
    // Human edits, decisions, suppressions, thumbnails and colour palettes survive a reset.
    for sql in [
        "DELETE FROM ai_suggestions WHERE entry_id=? AND NOT EXISTS (SELECT 1 FROM ai_review_edits x WHERE x.suggestion_id=ai_suggestions.id)",
        "DELETE FROM ai_vectors WHERE entry_id=?",
        "DELETE FROM entry_embeddings WHERE entry_id=?",
        "DELETE FROM entry_ai_index WHERE entry_id=?",
        "DELETE FROM ai_stages WHERE entry_id=?",
        "UPDATE ai_job_items SET status='skipped',error=NULL WHERE entry_id=? AND status='pending' AND job_id IN (SELECT id FROM ai_jobs WHERE state IN ('running','paused','interrupted'))",
        "UPDATE entries SET ai_revision=hex(randomblob(16)) WHERE id=?",
    ] {
        tx.prepare_cached(sql)
            .map_err(err)?
            .execute([id])
            .map_err(err)?;
    }
    // Keep ordinary title/path/manual metadata search, while rebuilding the CJK FTS row
    // without the removed AI caption/OCR/structured attributes.
    refresh_fts_for_entry(tx, id)
}

impl VaultDb {
    fn reset_folders(
        &self,
        req: &FolderRequest,
        cfg: &AssetAiConfig,
    ) -> Result<(Value, Option<queue::Job>), String> {
        if req.vault_id != self.vault_id {
            return Err("资产库已切换".into());
        }
        let mut conn = self.connection()?;
        let tx = conn
            .transaction_with_behavior(if req.action == Action::Preview {
                TransactionBehavior::Deferred
            } else {
                TransactionBehavior::Immediate
            })
            .map_err(err)?;
        let Selection { ids, report } = selection(&tx, req, cfg)?;
        if req.action == Action::Preview {
            return Ok((report, None));
        }
        if ids.is_empty() || req.token.is_none() || req.token.as_deref() != report["token"].as_str()
        {
            return Err("所选范围、索引或配置已变化，请重新预览".into());
        }
        // Every matched entry gets a new revision so a previously dispatched late
        // inference cannot write a result back, even if no stored AI data existed.
        for id in &ids {
            clear_entry(&tx, id, req.remove_automatic)?;
        }
        // Interrupted tasks remain resumable for unrelated pending entries only.
        tx.execute(
            "UPDATE ai_jobs SET state='cancelled',message='选中素材已清除 AI 数据'
            WHERE state IN ('running','paused','interrupted') AND NOT EXISTS(
                SELECT 1 FROM ai_job_items WHERE job_id=ai_jobs.id AND status='pending')",
            [],
        )
        .map_err(err)?;
        let job = if req.action == Action::Rebuild {
            // Queue the original IDs even when clearing automatic folder memberships.
            // If models are not configured, queue preparation fails and rolls back the reset.
            Some(Self::prepare_job_tx(&tx, cfg, "both", Some(&ids), true, 0)?)
        } else {
            let mut hold=tx.prepare("INSERT OR REPLACE INTO ai_manual_clear(entry_id,revision) SELECT id,ai_revision FROM entries WHERE id=?").map_err(err)?;
            for id in &ids {
                hold.execute([id]).map_err(err)?;
            }
            None
        };
        tx.commit().map_err(err)?;
        Ok((report, job))
    }
}

impl AiIndexManager {
    pub fn folder_maintenance(self: &Arc<Self>, req: FolderRequest) -> Result<Value, String> {
        let mut state = self.job_state.lock().map_err(|e| e.to_string())?;
        if req.action != Action::Preview && self.self_test_running.load(std::sync::atomic::Ordering::Acquire) {
            return Err("AI 自测正在运行，请稍后维护索引".into());
        }
        if req.action != Action::Preview && state.running {
            return Err("请先结束正在运行或暂停的 AI 索引任务".into());
        }
        // Serialize configuration and vault changes with validation+commit. The existing
        // config writer releases config before touching job_state (same lock order).
        let cfg_guard = self.config.lock().map_err(|e| e.to_string())?;
        let cfg = cfg_guard.clone();
        let (report, job) = self.vaults.with_active_db(&req.vault_id, |db| {
            let (report, job) = db.reset_folders(&req, &cfg)?;
            Ok((report, job.map(|job| (db.clone(), job))))
        })?;
        drop(cfg_guard);
        if req.action == Action::Preview {
            return Ok(report);
        }
        if let Some((db, job)) = job {
            self.start_prepared(&mut state, db, cfg, job, false);
        } else {
            *state = JobState {
                vault_id: req.vault_id.clone(),
                message: Some(format!("已清除 {} 项素材的 AI 数据", report["affected"])),
                ..Default::default()
            };
        }
        drop(state);
        self.events.emit(
            events::ASSET_VAULT_ENTRIES_CHANGED,
            &AssetVaultEntriesChangedPayload {
                vault_id: req.vault_id,
                reason: "ai-index".into(),
                ids: None,
            },
        );
        Ok(report)
    }
}

pub(crate) fn register_folder_maintenance(
    bridge: &BridgeRegistry,
    ai_manager: &Arc<AiIndexManager>,
    disposers: &mut Vec<Box<dyn FnOnce() + Send>>,
) {
    let mgr = ai_manager.clone();
    disposers.push(Box::new(bridge.register_typed(
        commands::ASSET_VAULT_AI_FOLDERS,
        move |req: FolderRequest| {
            let mgr = mgr.clone();
            async move {
                tokio::task::spawn_blocking(move || mgr.folder_maintenance(req))
                    .await
                    .map_err(|e| e.to_string())?
            }
        },
    )));
}

#[cfg(test)]
mod tests;
