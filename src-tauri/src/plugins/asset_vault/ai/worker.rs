//! The DB owns the queue. Only the current batch and its cancellation flags live in memory.
use super::super::db::VaultDb;
use super::{
    AiIndexManager,
    db_ext::TaxonomyContext,
    lmstudio,
    queue::{Item, Job},
    storage::{check_revision, digest, embedding_input, image_service, signature},
};
use crate::shared::protocol::{
    AssetAiConfig, AssetAiProgressPayload, AssetVaultEntriesChangedPayload, events,
};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tokio::{task::JoinSet, time::sleep};

#[derive(Default)]
pub(super) struct JobState {
    pub vault_id: String,
    pub running: bool,
    pub paused: bool,
    pub mode: Option<String>,
    pub run_id: Option<String>,
    pub processed: u64,
    pub total: u64,
    pub succeeded: u64,
    pub failed: u64,
    pub skipped: u64,
    pub current_entry_title: Option<String>,
    pub message: Option<String>,
    pub cancel: Arc<AtomicBool>,
    pub automatic: bool,
    pub config_key: String,
}
impl JobState {
    pub fn new(vault_id: String, job: &Job, config_key: String) -> Self {
        Self {
            vault_id,
            running: job.total > 0,
            mode: Some(job.mode.clone()),
            run_id: Some(job.id.clone()),
            total: job.total,
            succeeded: job.succeeded,
            failed: job.failed,
            skipped: job.skipped,
            config_key,
            processed: job.succeeded + job.failed + job.skipped,
            message: (job.total == 0).then(|| "没有待处理素材".into()),
            ..Default::default()
        }
    }
}
struct Context {
    manager: Arc<AiIndexManager>,
    db: Arc<VaultDb>,
    cfg: AssetAiConfig,
    job: Job,
    cancel: Arc<AtomicBool>,
    taxonomy: TaxonomyContext,
    neighbors: tokio::sync::OnceCell<Arc<super::vector::VaultVectorIndex>>,
}
impl Context {
    fn active(&self) -> bool {
        !self.cancel.load(Ordering::Acquire)
            && self
                .manager
                .vaults
                .active_db()
                .is_some_and(|db| Arc::ptr_eq(&db, &self.db))
    }
    fn emit(&self, phase: &str, ids: Vec<String>) {
        let Ok(st) = self.manager.job_state.lock() else {
            return;
        };
        if st.run_id.as_deref() != Some(self.job.id.as_str()) {
            return;
        }
        let p = AssetAiProgressPayload {
            vault_id: self.db.vault_id.clone(),
            mode: self.job.mode.clone(),
            run_id: self.job.id.clone(),
            processed: st.processed,
            total: st.total,
            succeeded: st.succeeded,
            failed: st.failed,
            skipped: st.skipped,
            phase: phase.into(),
            current_entry_title: st.current_entry_title.clone(),
            message: st.message.clone(),
        };
        drop(st);
        self.manager
            .events
            .emit(events::ASSET_VAULT_AI_PROGRESS, &p);
        if !ids.is_empty() || matches!(phase, "done" | "error" | "cancelled") {
            self.manager.events.emit(
                events::ASSET_VAULT_ENTRIES_CHANGED,
                &AssetVaultEntriesChangedPayload {
                    vault_id: self.db.vault_id.clone(),
                    reason: "ai-index".into(),
                    ids: (!ids.is_empty()).then_some(ids),
                },
            );
        }
    }
    async fn one(&self, i: &Item) -> Result<(), String> {
        check_revision(&*self.db.connection()?, &i.id, &i.rev)?;
        let cfg = &self.cfg;
        let tier = &i.stage;
        let (model, size) = match tier.as_str() {
            "image" => (&cfg.image_model, 512),
            "l1" => (&cfg.light_vision_model, cfg.light_thumb_size),
            _ => (
                if cfg.full_vision_model.is_empty() {
                    &cfg.light_vision_model
                } else {
                    &cfg.full_vision_model
                },
                if tier == "ocr" || cfg.ocr_detail {
                    1024
                } else {
                    cfg.full_thumb_size
                },
            ),
        };
        let mut previews = Vec::new();
        let primary = self
            .manager
            .thumbs
            .get_or_generate(self.db.clone(), &i.id, size)
            .await;
        if let Ok(raw) = &primary {
            previews.push((String::new(), lmstudio::webp_to_jpeg_base64(raw)?));
        }
        if (matches!(tier.as_str(), "l2" | "ocr") || previews.is_empty())
            && let Some(path) = &i.path
        {
            check_revision(&*self.db.connection()?, &i.id, &i.rev)?;
            previews.extend(
                lmstudio::extra_previews(std::path::Path::new(path), &i.ext, previews.is_empty())
                    .await,
            );
        }
        let Some((_, first)) = previews.first() else {
            return Err(primary.err().unwrap_or_else(|| "没有可用预览".into()));
        };
        let sig = signature(cfg, tier);
        if tier == "image" {
            check_revision(&*self.db.connection()?, &i.id, &i.rev)?;
            let (ep, key) = image_service(cfg);
            let v =
                lmstudio::embed_image(ep, key, model, first, cfg.image_embedding_protocol).await?;
            if !self.active() {
                return Err("任务已停止".into());
            }
            return self.db.save_vector(&i.id, tier, &sig, &i.rev, first, &v);
        }
        let title = if i
            .title
            .to_lowercase()
            .ends_with(&format!(".{}", i.ext.to_lowercase()))
        {
            i.title.clone()
        } else {
            format!("{}.{}", i.title, i.ext)
        };
        let examples =
            if self.taxonomy.policy.use_examples && tier != "ocr" && !cfg.image_model.is_empty() {
                let index = self
                    .neighbors
                    .get_or_try_init(|| self.manager.index(&self.db, "image", cfg, true))
                    .await?;
                super::tools::neighbors(&self.db, index, &i.id, &self.taxonomy)?
            } else {
                Vec::new()
            };
        let mut merged: Option<super::db_ext::AiAnalysisOutput> = None;
        for (label, jpeg) in &previews {
            if !self.active() {
                return Err("任务已停止".into());
            }
            check_revision(&*self.db.connection()?, &i.id, &i.rev)?;
            let analysis = lmstudio::analyze_thumbnail(
                &cfg.endpoint,
                &cfg.api_key,
                model,
                tier,
                jpeg,
                &title,
                &examples,
                &self.taxonomy,
                cfg.organize_mode == "review" && cfg.allow_new_tags,
                cfg.max_tags_per_entry,
            )
            .await?;
            if let Some(out) = &mut merged {
                if !analysis.caption.is_empty() {
                    out.caption
                        .push_str(&format!("\n{label} {}", analysis.caption));
                }
                if !analysis.ocr_text.is_empty() {
                    out.ocr_text
                        .push_str(&format!("\n{label} {}", analysis.ocr_text));
                }
                if let Some(words) = analysis.structured["keywords"].as_array() {
                    if let Some(existing) = out.structured["keywords"].as_array_mut() {
                        existing.extend(words.iter().cloned());
                    } else {
                        out.structured["keywords"] = analysis.structured["keywords"].clone();
                    }
                }
                out.tags.extend(analysis.tags);
            } else {
                merged = Some(analysis)
            }
        }
        if !self.active() {
            return Err("任务已停止".into());
        }
        self.db.save_ai_analysis(
            &i.id,
            &i.rev,
            Some(&digest(first)),
            tier,
            &sig,
            &self.job.id,
            &merged.ok_or("识别为空")?,
            cfg,
            &self.taxonomy,
        )?;
        Ok(())
    }
    async fn text_batch(&self, items: &[Item]) -> Result<Vec<Result<(), String>>, String> {
        // A removed indexed source can disappear after this batch is reserved.
        // Filter stale items independently so unrelated sources still complete.
        let mut positions = Vec::new();
        let mut inputs = Vec::new();
        let mut results = Vec::with_capacity(items.len());
        {
            let conn = self.db.connection()?;
            for (index, item) in items.iter().enumerate() {
                match check_revision(&conn, &item.id, &item.rev)
                    .and_then(|_| embedding_input(&conn, &item.id, self.cfg.compact_text))
                {
                    Ok(input) => {
                        positions.push(index);
                        inputs.push(input);
                        results.push(Ok(()));
                    }
                    Err(e) => results.push(Err(e)),
                }
            }
        }
        if inputs.is_empty() {
            return Ok(results);
        }
        let cfg = &self.cfg;
        let vectors =
            lmstudio::embed_texts(&cfg.endpoint, &cfg.api_key, &cfg.embedding_model, &inputs)
                .await?;
        if !self.active() {
            return Err("任务已停止".into());
        }
        let sig = signature(cfg, "text");
        for ((index, text), v) in positions.into_iter().zip(inputs).zip(vectors) {
            let item = &items[index];
            results[index] = self
                .db
                .save_vector(&item.id, "text", &sig, &item.rev, &text, &v);
        }
        Ok(results)
    }
    async fn batch(
        self: Arc<Self>,
        items: Vec<Item>,
    ) -> Result<Vec<(Item, String, Option<String>)>, String> {
        let mut attempts = 0;
        let results = loop {
            attempts += 1;
            let res = if items[0].stage == "text" {
                self.text_batch(&items).await
            } else {
                self.one(&items[0]).await.map(|_| vec![Ok(())])
            };
            match res {
                Ok(v) => break v,
                Err(e) if attempts < 3 && transient(&e) => {
                    sleep(Duration::from_millis(400 * 4u64.pow(attempts - 1))).await
                }
                Err(e) => break vec![Err(e); items.len()],
            }
        };
        let mut done = Vec::new();
        for (i, result) in items.into_iter().zip(results) {
            let status = match &result {
                Ok(_) => "ready",
                Err(e)
                    if [
                        "无可用缩略图提供器",
                        "没有本地文件",
                        "没有文件信息",
                        "没有可用预览",
                    ]
                    .iter()
                    .any(|v| e.contains(v)) =>
                {
                    "skipped"
                }
                Err(e) if e.contains("忽略过期") => "stale",
                Err(_) => "failed",
            };
            let error = result.err();
            self.db.finish_item(
                &self.job.id,
                &i,
                &self.cfg,
                status,
                error.as_deref(),
                attempts,
            )?;
            done.push((i, status.to_string(), error));
        }
        Ok(done)
    }
    async fn run(self: &Arc<Self>) -> Result<&'static str, String> {
        let cfg = &self.cfg;
        let n = match cfg.resource_mode.as_str() {
            "eco" | "idle" => 1,
            "fast" => cfg.concurrency.max(4),
            _ => cfg.concurrency,
        }
        .clamp(1, 8) as usize;
        let mut consecutive = 0;
        self.emit("running", vec![]);
        if cfg.auto_start_lm_studio
            && cfg.endpoint.starts_with("http://127.0.0.1:1234/")
            && (cfg.image_endpoint.is_empty() || self.db.connection()?.query_row(
                "SELECT EXISTS(SELECT 1 FROM ai_job_items WHERE job_id=? AND status='pending' AND stage!='image')",
                [&self.job.id],|r|r.get::<_,bool>(0)).map_err(|e|e.to_string())?)
        {
            let probe = lmstudio::probe_lmstudio(&cfg.endpoint, &cfg.api_key, true).await;
            if !probe.server_reachable {
                return Err(probe
                    .error
                    .unwrap_or_else(|| "模型服务离线，任务可以恢复".into()));
            }
        }
        let mut ids = Vec::new();
        let mut last_refresh = std::time::Instant::now();
        while self.active() {
            let paused = self
                .manager
                .job_state
                .lock()
                .map_err(|e| e.to_string())?
                .paused;
            let busy = self
                .manager
                .last_search
                .lock()
                .is_ok_and(|t| t.elapsed() < Duration::from_millis(400));
            if paused || busy || (cfg.resource_mode == "idle" && !self.manager.idle()) {
                sleep(Duration::from_millis(300)).await;
                continue;
            }
            // Fetch one bounded page of a single stage. Keep GPU slots occupied
            // independently, but never cross the analysis -> embedding barrier.
            let items = self
                .db
                .next_items(&self.job.id, if n == 1 { 1 } else { n * 4 })?;
            if items.is_empty() {
                return Ok("done");
            }
            if let Ok(mut state) = self.manager.job_state.lock() {
                state.current_entry_title =
                    Some(format!("{} · {}", items[0].stage, items[0].title));
            }
            let mut tasks = JoinSet::new();
            let mut pending = items.into_iter().peekable();
            if pending.peek().is_some_and(|item| item.stage == "text") {
                tasks.spawn(self.clone().batch(pending.by_ref().collect()));
            } else {
                for item in pending.by_ref().take(n) {
                    tasks.spawn(self.clone().batch(vec![item]));
                }
            }
            while !tasks.is_empty() {
                if !self.active() {
                    tasks.abort_all();
                    break;
                }
                let Ok(Some(res)) =
                    tokio::time::timeout(Duration::from_millis(150), tasks.join_next()).await
                else {
                    continue;
                };
                let done = res.map_err(|e| e.to_string())??;
                let mut st = self.manager.job_state.lock().map_err(|e| e.to_string())?;
                for (i, state, error) in done {
                    st.processed += 1;
                    match state.as_str() {
                        "ready" => {
                            st.succeeded += 1;
                            consecutive = 0;
                            ids.push(i.id)
                        }
                        "failed" => {
                            st.failed += 1;
                            consecutive += 1;
                            st.message = error;
                        }
                        _ => st.skipped += 1,
                    }
                }
                let can_refill = !st.paused && consecutive < 8;
                drop(st);
                if can_refill
                    && pending.peek().is_some()
                    && self
                        .manager
                        .last_search
                        .lock()
                        .is_ok_and(|t| t.elapsed() >= Duration::from_millis(400))
                    && (cfg.resource_mode != "idle" || self.manager.idle())
                    && let Some(item) = pending.next()
                {
                    tasks.spawn(self.clone().batch(vec![item]));
                }
                if last_refresh.elapsed() >= Duration::from_millis(750) {
                    self.emit("running", std::mem::take(&mut ids));
                    last_refresh = std::time::Instant::now();
                }
            }
            let paused = self
                .manager
                .job_state
                .lock()
                .map_err(|e| e.to_string())?
                .paused;
            if paused || last_refresh.elapsed() >= Duration::from_millis(750) || ids.len() >= 512 {
                self.emit(
                    if paused { "paused" } else { "running" },
                    std::mem::take(&mut ids),
                );
                last_refresh = std::time::Instant::now();
            }
            if consecutive >= 8 && !self.db.next_items(&self.job.id, 1)?.is_empty() {
                return Err("连续失败，已停止自动请求。检查模型后恢复任务并重试失败项".into());
            }
            if cfg.resource_mode == "eco" {
                sleep(Duration::from_millis(500)).await
            }
        }
        Ok(if self.cancel.load(Ordering::Acquire) {
            "cancelled"
        } else {
            "interrupted"
        })
    }
}
fn transient(s: &str) -> bool {
    [
        "429",
        "502",
        "503",
        "504",
        "timeout",
        "timed out",
        "请求失败",
        "连接失败",
    ]
    .iter()
    .any(|v| s.contains(v))
}
pub(super) async fn run_index_job(
    manager: Arc<AiIndexManager>,
    db: Arc<VaultDb>,
    cfg: AssetAiConfig,
    job: Job,
    cancel: Arc<AtomicBool>,
) {
    let taxonomy = db.get_taxonomy_context();
    let taxonomy_error = taxonomy.as_ref().err().cloned();
    let ctx = Arc::new(Context {
        manager,
        db,
        cfg,
        job,
        cancel,
        taxonomy: taxonomy.unwrap_or_default(),
        neighbors: Default::default(),
    });
    let mut run = Box::pin(async {
        if let Some(error) = taxonomy_error {
            return Err(format!("无法读取资产库分组和标签：{error}"));
        }
        ctx.run().await
    });
    let result = loop {
        if !ctx.active() {
            break Ok(if ctx.cancel.load(Ordering::Acquire) {
                "cancelled"
            } else {
                "interrupted"
            });
        }
        if let Ok(v) = tokio::time::timeout(Duration::from_millis(200), &mut run).await {
            break v;
        }
    };
    drop(run);
    let (phase, msg) = match result {
        Ok(p) => (p, None),
        Err(e) => ("interrupted", Some(e)),
    };
    let persisted = ctx.db.job_phase(&ctx.job.id, phase, msg.as_deref());
    if let Ok(mut st) = ctx.manager.job_state.lock() {
        if st.run_id.as_deref() != Some(ctx.job.id.as_str()) {
            return;
        }
        if phase == "done" && st.processed < st.total {
            // Trashed and permanently deleted entries disappear from the pending cursor.
            st.skipped += st.total - st.processed;
            st.processed = st.total;
        }
        st.running = false;
        st.paused = false;
        st.current_entry_title = None;
        if let Some(m) = persisted.err().or(msg) {
            st.message = Some(m)
        }
    }
    ctx.emit(
        if phase == "interrupted" {
            "error"
        } else {
            phase
        },
        vec![],
    );
}
