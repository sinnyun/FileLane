use super::super::db::{VaultDb, now_rfc3339};
use super::storage::{check_revision, digest, err, mark_stage, signature};
use crate::shared::protocol::AssetAiConfig;
use rusqlite::{OptionalExtension, params};

#[derive(Clone, Debug)]
pub(super) struct Item {
    pub id: String,
    pub stage: String,
    pub title: String,
    pub rev: String,
    pub path: Option<String>,
    pub ext: String,
}
pub(super) struct Job {
    pub id: String,
    pub mode: String,
    pub total: u64,
    pub succeeded: u64,
    pub failed: u64,
    pub skipped: u64,
}
pub(super) fn config_key(cfg: &AssetAiConfig) -> String {
    let mut copy = cfg.clone();
    copy.api_key.clear();
    copy.image_api_key.clear();
    copy.concurrency = 0;
    copy.resource_mode.clear();
    copy.auto_index = false;
    copy.auto_index_vault_id = None;
    // The query-only prefix must not invalidate an already running image-index job.
    copy.image_query_prefix.clear();
    digest(serde_json::to_vec(&copy).unwrap_or_default())
}
fn stages(cfg: &AssetAiConfig, mode: &str) -> Result<Vec<&'static str>, String> {
    let mut out = Vec::new();
    let light = !cfg.light_vision_model.is_empty();
    let full = !cfg.full_vision_model.is_empty();
    let image = !cfg.image_model.is_empty();
    let text = !cfg.embedding_model.is_empty();
    match mode {
        "reembed" if text => return Ok(vec!["text"]),
        "image" if image => return Ok(vec!["image"]),
        "light" if light => out.push("l1"),
        "full" | "favorites" if full => out.push("l2"),
        "ocr" if full || light => out.push("ocr"),
        "incremental" | "retry" | "both" => {
            if image {
                out.push("image")
            }
            if light && (!image || mode != "incremental") {
                out.push("l1")
            }
            if full && (mode != "incremental" || cfg.deep_favorites || (!image && !light)) {
                out.push("l2")
            }
            if (full || light) && (cfg.ocr_detail || mode == "retry") {
                out.push("ocr")
            }
        }
        _ => return Err("请先配置所选索引阶段的模型".into()),
    }
    if text {
        out.push("text")
    }
    if out.is_empty() {
        return Err("请至少设置一种索引模型".into());
    }
    Ok(out)
}
impl VaultDb {
    pub(super) fn prepare_job(
        &self,
        cfg: &AssetAiConfig,
        mode: &str,
        ids: Option<&[String]>,
        force: bool,
        priority: i32,
    ) -> Result<Job, String> {
        let mut conn = self.connection()?;
        let tx = conn.transaction().map_err(err)?;
        let job = Self::prepare_job_tx(&tx, cfg, mode, ids, force, priority)?;
        tx.commit().map_err(err)?;
        Ok(job)
    }

    pub(super) fn prepare_job_tx(
        tx: &rusqlite::Transaction<'_>,
        cfg: &AssetAiConfig,
        mode: &str,
        ids: Option<&[String]>,
        force: bool,
        priority: i32,
    ) -> Result<Job, String> {
        let key = config_key(cfg);
        let resume = mode == "resume";
        let (id, mode) = if resume {
            let (id,mode,saved):(String,String,String)=tx.query_row("SELECT id,mode,config FROM ai_jobs WHERE state IN ('running','paused','interrupted')
                 ORDER BY created_at DESC LIMIT 1",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional().map_err(err)?.ok_or("没有待恢复的索引任务")?;
            if saved != key {
                return Err("索引配置已改变，请使用增量索引或恢复原配置".into());
            }
            tx.execute(
                "UPDATE ai_jobs SET state='running',message=NULL WHERE id=?",
                [&id],
            )
            .map_err(err)?;
            (id, mode)
        } else {
            if priority >= 0 && mode == "incremental" && ids.is_none() {
                tx.execute("UPDATE ai_jobs SET state='cancelled' WHERE state IN ('paused','interrupted','running') AND config!=?",[&key]).map_err(err)?;
            }
            let id = format!("ai-{}", uuid::Uuid::new_v4().simple());
            tx.execute("INSERT INTO ai_jobs(id,mode,config,state,created_at,priority) VALUES(?,?,?,'running',?,?)",params![id,mode,key,now_rfc3339(),priority]).map_err(err)?;
            tx.execute_batch("CREATE TEMP TABLE IF NOT EXISTS ai_selection(id TEXT PRIMARY KEY);DELETE FROM ai_selection;").map_err(err)?;
            if let Some(ids) = ids {
                let mut add = tx
                    .prepare("INSERT OR IGNORE INTO ai_selection VALUES(?)")
                    .map_err(err)?;
                for id in ids {
                    add.execute([id]).map_err(err)?;
                }
            }
            let mut order = 0;
            for stage in stages(cfg, mode)? {
                order += 1;
                let sig = signature(cfg, stage);
                let fav = mode == "favorites"
                    || (mode == "incremental"
                        && cfg.deep_favorites
                        && stage == "l2"
                        && (!cfg.image_model.is_empty() || !cfg.light_vision_model.is_empty()));
                let missing = if mode == "retry" {
                    "s.status='failed'"
                } else if force {
                    "1"
                } else if matches!(stage, "image" | "text") {
                    "(NOT EXISTS(SELECT 1 FROM ai_vectors v WHERE v.entry_id=e.id AND v.kind=?2 AND v.model_sig=?3)
                      AND (s.signature IS NOT ?3 OR s.status!='skipped'))"
                } else {
                    "(s.signature IS NOT ?3 OR s.status NOT IN ('ready','skipped'))"
                };
                // Stage order is global: finish the quick pass across the vault before deep analysis.
                // Text must also be refreshed for assets whose pending analysis will change it.
                tx.execute(&format!("INSERT OR IGNORE INTO ai_job_items(job_id,entry_id,stage,priority)
                    SELECT ?1,e.id,?2,?4 FROM entries e LEFT JOIN ai_stages s ON s.entry_id=e.id AND s.stage=?2
                    WHERE e.trashed_at IS NULL AND e.is_directory=0 AND (?5=0 OR e.id IN (SELECT id FROM ai_selection))
                    AND (?6=0 OR e.rating>=4) AND (?7=0 OR s.status IS NOT 'failed' OR s.signature IS NOT ?3)
                    AND (?7=0 OR NOT EXISTS (SELECT 1 FROM ai_manual_clear m WHERE m.entry_id=e.id AND m.revision=e.ai_revision))
                    AND (({missing}) OR (?2='text' AND EXISTS(SELECT 1 FROM ai_job_items i WHERE i.job_id=?1 AND i.entry_id=e.id AND i.stage IN ('l1','l2','ocr'))))
                    AND (?2!='l1' OR ?8='' OR NOT EXISTS(SELECT 1 FROM ai_stages d WHERE d.entry_id=e.id AND d.stage='l2' AND d.status='ready' AND d.signature=?8))"),
                    params![id,stage,sig,order,ids.is_some(),fav,priority<0,if !force && mode!="retry" {signature(cfg,"l2")} else {String::new()}]).map_err(err)?;
            }
            (id, mode.to_string())
        };
        let job=tx.query_row("SELECT count(*),count(CASE WHEN status='ready' THEN 1 END),count(CASE WHEN status='failed' THEN 1 END),
            count(CASE WHEN status IN ('skipped','stale') THEN 1 END) FROM ai_job_items WHERE job_id=?",[&id],|r|Ok(Job{id:id.clone(),mode,total:r.get(0)?,succeeded:r.get(1)?,failed:r.get(2)?,skipped:r.get(3)?})).map_err(err)?;
        if job.total == 0 {
            tx.execute("DELETE FROM ai_jobs WHERE id=?", [&id])
                .map_err(err)?;
        }
        tx.execute("DELETE FROM ai_jobs WHERE id IN (SELECT id FROM ai_jobs WHERE state IN ('done','cancelled') ORDER BY created_at DESC LIMIT -1 OFFSET 30)",[]).map_err(err)?;
        if priority >= 0 && !resume {
            tx.execute("DELETE FROM ai_manual_clear WHERE entry_id IN (SELECT entry_id FROM ai_job_items WHERE job_id=?)",[&job.id]).map_err(err)?;
        }
        Ok(job)
    }
    pub(super) fn next_items(&self, job: &str, n: usize) -> Result<Vec<Item>, String> {
        let c = self.connection()?;
        let mut st=c.prepare("SELECT i.entry_id,i.stage,e.title,e.ai_revision,e.source_path,e.ext
          FROM ai_job_items i JOIN entries e ON e.id=i.entry_id WHERE i.job_id=? AND i.status='pending' ORDER BY i.priority,i.stage LIMIT ?").map_err(err)?;
        let mut items = st
            .query_map(params![job, n.max(16)], |r| {
                Ok(Item {
                    id: r.get(0)?,
                    stage: r.get(1)?,
                    title: r.get(2)?,
                    rev: r.get(3)?,
                    path: r.get(4)?,
                    ext: r.get(5)?,
                })
            })
            .map_err(err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(err)?;
        if let Some(first) = items.first() {
            let s = first.stage.clone();
            items.truncate(if s == "text" { 16 } else { n });
            items.retain(|i| i.stage == s);
        }
        Ok(items)
    }
    pub(super) fn finish_item(
        &self,
        job: &str,
        i: &Item,
        cfg: &AssetAiConfig,
        state: &str,
        error: Option<&str>,
        attempts: u32,
    ) -> Result<(), String> {
        let mut c = self.connection()?;
        let tx = c.transaction().map_err(err)?;
        if state != "ready" && check_revision(&tx, &i.id, &i.rev).is_ok() {
            let sig = signature(cfg, &i.stage);
            mark_stage(&tx, &i.id, &i.stage, &sig, state, error)?;
            if matches!(i.stage.as_str(), "l1" | "l2") {
                let col = if i.stage == "l1" {
                    "l1_status"
                } else {
                    "l2_status"
                };
                tx.execute(&format!("INSERT INTO entry_ai_index(entry_id,{col},error_msg,updated_at) VALUES(?,?,?,?)
                  ON CONFLICT(entry_id) DO UPDATE SET {col}=excluded.{col},error_msg=excluded.error_msg,updated_at=excluded.updated_at"),params![i.id,state,error,now_rfc3339()]).map_err(err)?;
            }
        }
        tx.execute("UPDATE ai_job_items SET attempts=attempts+?,status=?,error=? WHERE job_id=? AND entry_id=? AND stage=? AND status='pending'",params![attempts,state,error,job,i.id,i.stage]).map_err(err)?;
        tx.commit().map_err(err)
    }
    pub(super) fn job_phase(
        &self,
        job: &str,
        phase: &str,
        msg: Option<&str>,
    ) -> Result<(), String> {
        self.connection()?
            .execute(
                "UPDATE ai_jobs SET state=?,message=? WHERE id=?",
                params![phase, msg, job],
            )
            .map_err(err)?;
        Ok(())
    }
}

impl VaultDb {
    pub(super) fn prioritize(
        &self,
        job: &str,
        ids: &[String],
        mode: &str,
        cfg: &AssetAiConfig,
    ) -> Result<u64, String> {
        let mut c = self.connection()?;
        let tx = c.transaction().map_err(err)?;
        let mut count = 0;
        for (pos, stage) in stages(cfg, mode)?.into_iter().enumerate() {
            for id in ids {
                count+=tx.execute("INSERT OR IGNORE INTO ai_job_items(job_id,entry_id,stage,priority)
                  SELECT ?1,id,?2,?3 FROM entries WHERE id=?4 AND trashed_at IS NULL AND is_directory=0",params![job,stage,pos as i32-10,id]).map_err(err)?;
                count+=tx.execute("UPDATE ai_job_items SET status='pending',error=NULL WHERE job_id=? AND entry_id=? AND stage=? AND status!='pending'",params![job,id,stage]).map_err(err)?;
                tx.execute("UPDATE ai_job_items SET priority=? WHERE job_id=? AND entry_id=? AND stage=? AND status='pending'",params![pos as i32-10,job,id,stage]).map_err(err)?;
            }
        }
        // Explicit priority indexing releases a manual-clear hold for those exact assets.
        for id in ids {
            tx.execute(
                "DELETE FROM ai_manual_clear WHERE entry_id=?1 AND EXISTS(
                SELECT 1 FROM ai_job_items WHERE entry_id=?1 AND job_id=?2 AND status='pending')",
                params![id, job],
            )
            .map_err(err)?;
        }
        tx.commit().map_err(err)?;
        Ok(count as u64)
    }
}
