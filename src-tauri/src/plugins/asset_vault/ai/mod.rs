//! Unified Asset Vault AI indexing manager:
//! - Config persistence in `config_dir/asset-vault-ai.json` (never exported with vault folders)
//! - Lazy per-vault in-memory `VaultVectorIndex`
//! - Single active background Stage-4 indexing job with pause/resume/cancel
//! - Hybrid RRF & semantic similarity search helpers

pub mod db_ext;
pub mod lmstudio;
pub mod vector;
pub mod worker;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
};

use crate::core::EventBus;
use crate::shared::protocol::{
    AssetAiConfig, AssetAiProbeResponse, AssetAiStartIndexRequest, AssetAiStatusSnapshot,
};

use super::db::VaultDb;
use super::session::VaultManager;
use super::thumbs::ThumbEngine;
use vector::{VaultVectorIndex, rrf_merge};
use worker::JobState;

const AI_CONFIG_FILENAME: &str = "asset-vault-ai.json";

pub struct AiIndexManager {
    config_path: PathBuf,
    vaults: Arc<VaultManager>,
    thumbs: Arc<ThumbEngine>,
    events: Arc<EventBus>,
    config: Mutex<AssetAiConfig>,
    job_state: Arc<Mutex<JobState>>,
    vector_caches: Mutex<HashMap<String, Arc<Mutex<VaultVectorIndex>>>>,
}

impl AiIndexManager {
    pub fn new(
        config_dir: PathBuf,
        vaults: Arc<VaultManager>,
        thumbs: Arc<ThumbEngine>,
        events: Arc<EventBus>,
    ) -> Self {
        let config_path = config_dir.join(AI_CONFIG_FILENAME);
        let initial = std::fs::read(&config_path)
            .ok()
            .and_then(|b| serde_json::from_slice::<AssetAiConfig>(&b).ok())
            .unwrap_or_default();
        Self {
            config_path,
            vaults,
            thumbs,
            events,
            config: Mutex::new(initial),
            job_state: Arc::new(Mutex::new(JobState::default())),
            vector_caches: Mutex::new(HashMap::new()),
        }
    }

    pub fn get_config(&self) -> AssetAiConfig {
        self.config.lock().map(|c| c.clone()).unwrap_or_default()
    }

    pub fn set_config(&self, mut cfg: AssetAiConfig) -> Result<AssetAiConfig, String> {
        cfg.endpoint = cfg.endpoint.trim().trim_end_matches('/').to_string();
        if cfg.endpoint.is_empty() {
            cfg.endpoint = "http://127.0.0.1:1234/v1".to_string();
        }
        let _ = lmstudio::validate_endpoint(&cfg.endpoint)?;
        cfg.concurrency = cfg.concurrency.clamp(1, 8);
        cfg.min_confidence = cfg.min_confidence.clamp(0.1, 0.99);
        cfg.max_tags_per_entry = cfg.max_tags_per_entry.clamp(1, 30);
        cfg.light_thumb_size = cfg.light_thumb_size.clamp(256, 1024);
        cfg.full_thumb_size = cfg.full_thumb_size.clamp(256, 1024);

        if let Some(parent) = self.config_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let json = serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?;
        std::fs::write(&self.config_path, json).map_err(|e| e.to_string())?;

        if let Ok(mut guard) = self.config.lock() {
            *guard = cfg.clone();
        }
        Ok(cfg)
    }

    pub async fn probe_lmstudio(
        &self,
        endpoint: Option<String>,
        api_key: Option<String>,
        auto_start: bool,
    ) -> AssetAiProbeResponse {
        let cfg = self.get_config();
        let ep = endpoint.filter(|s| !s.trim().is_empty()).unwrap_or(cfg.endpoint);
        let key = api_key.unwrap_or(cfg.api_key);
        lmstudio::probe_lmstudio(&ep, &key, auto_start).await
    }

    pub fn vector_index_for(&self, db: &VaultDb) -> Arc<Mutex<VaultVectorIndex>> {
        let vault_id = db.vault_id.clone();
        if let Ok(mut map) = self.vector_caches.lock() {
            if let Some(existing) = map.get(&vault_id) {
                return Arc::clone(existing);
            }
            let rows = db.load_all_embeddings().unwrap_or_default();
            let idx = Arc::new(Mutex::new(VaultVectorIndex::from_rows(rows)));
            map.insert(vault_id, Arc::clone(&idx));
            idx
        } else {
            Arc::new(Mutex::new(VaultVectorIndex::default()))
        }
    }

    pub fn status_snapshot(&self) -> Result<AssetAiStatusSnapshot, String> {
        let (counts, recent_runs) = match self.vaults.require_active_db() {
            Ok(db) => db.get_ai_stats().unwrap_or_default(),
            Err(_) => Default::default(),
        };
        let st = self.job_state.lock().map_err(|_| "AI state lock poisoned".to_string())?;
        Ok(AssetAiStatusSnapshot {
            running: st.running,
            paused: st.paused,
            mode: st.mode.clone(),
            run_id: st.run_id.clone(),
            processed: st.processed,
            total: st.total,
            succeeded: st.succeeded,
            failed: st.failed,
            skipped: st.skipped,
            current_entry_title: st.current_entry_title.clone(),
            counts,
            recent_runs,
        })
    }

    pub fn start_index(&self, req: AssetAiStartIndexRequest) -> Result<AssetAiStatusSnapshot, String> {
        let db = self.vaults.require_active_db()?;
        let cfg = self.get_config();
        let mode = match req.mode.as_str() {
            "light" | "full" | "both" | "reembed" => req.mode.clone(),
            _ => "both".to_string(),
        };

        if mode == "reembed" && cfg.embedding_model.trim().is_empty() {
            return Err("请先在 AI 设置中选择 Embedding 向量模型".into());
        }
        if mode != "reembed"
            && cfg.light_vision_model.trim().is_empty()
            && cfg.full_vision_model.trim().is_empty()
        {
            return Err("请先在 AI 设置中探测并选择 LM Studio 视觉模型".into());
        }

        let run_id = format!("ai-{}", uuid::Uuid::new_v4().simple());
        let cancel = Arc::new(AtomicBool::new(false));
        let pause = Arc::new(AtomicBool::new(false));

        {
            let mut st = self.job_state.lock().map_err(|_| "AI state lock poisoned".to_string())?;
            if st.running {
                return Err("已有 AI 索引任务正在运行，请先暂停或取消".into());
            }
            st.running = true;
            st.paused = false;
            st.mode = Some(mode.clone());
            st.run_id = Some(run_id.clone());
            st.processed = 0;
            st.total = 0;
            st.succeeded = 0;
            st.failed = 0;
            st.skipped = 0;
            st.current_entry_title = None;
            st.cancel_flag = Some(Arc::clone(&cancel));
            st.pause_flag = Some(Arc::clone(&pause));
        }

        let vec_idx = self.vector_index_for(&db);
        let thumbs = Arc::clone(&self.thumbs);
        let events = Arc::clone(&self.events);
        let state = Arc::clone(&self.job_state);
        let force = req.force.unwrap_or(false);
        let entry_ids = req.entry_ids;

        tokio::spawn(async move {
            worker::run_index_job(
                db, thumbs, events, vec_idx, state, cfg, mode, run_id, entry_ids, force, cancel, pause,
            )
            .await;
        });

        self.status_snapshot()
    }

    pub fn control(&self, action: &str) -> Result<AssetAiStatusSnapshot, String> {
        {
            let mut st = self.job_state.lock().map_err(|_| "AI state lock poisoned".to_string())?;
            match action {
                "pause" => {
                    st.paused = true;
                    if let Some(flag) = &st.pause_flag {
                        flag.store(true, Ordering::Relaxed);
                    }
                }
                "resume" => {
                    st.paused = false;
                    if let Some(flag) = &st.pause_flag {
                        flag.store(false, Ordering::Relaxed);
                    }
                }
                "cancel" => {
                    st.paused = false;
                    if let Some(flag) = &st.pause_flag {
                        flag.store(false, Ordering::Relaxed);
                    }
                    if let Some(flag) = &st.cancel_flag {
                        flag.store(true, Ordering::Relaxed);
                    }
                }
                _ => return Err(format!("未知控制指令：{action}")),
            }
        }
        self.status_snapshot()
    }

    /// Compute ranked entry IDs for semantic similarity or hybrid RRF search.
    /// Returns `Ok(None)` when the caller should fall back to standard keyword FTS5.
    pub async fn compute_ranked_ids(
        &self,
        db: &VaultDb,
        query_text: Option<&str>,
        search_mode: Option<&str>,
        semantic_similar_id: Option<&str>,
    ) -> Result<Option<Vec<String>>, String> {
        if let Some(ref_id) = semantic_similar_id.filter(|s| !s.is_empty()) {
            let idx = self.vector_index_for(db);
            let hits: Vec<String> = idx
                .lock()
                .map_err(|_| "Vector lock poisoned".to_string())?
                .search_similar_to(ref_id, 500, 0.25)
                .into_iter()
                .map(|(id, _)| id)
                .collect();
            return Ok(Some(hits));
        }

        let mode = search_mode.unwrap_or("keyword");
        if mode == "keyword" {
            return Ok(None);
        }
        let Some(text) = query_text.map(str::trim).filter(|s| !s.is_empty()) else {
            return Ok(None);
        };
        let cfg = self.get_config();
        if cfg.embedding_model.trim().is_empty() {
            return Ok(None);
        }

        let idx = self.vector_index_for(db);
        let has_vecs = idx.lock().map(|g| !g.is_empty()).unwrap_or(false);
        if !has_vecs {
            return Ok(None);
        }

        let vec_res = lmstudio::embed_texts(&cfg.endpoint, &cfg.api_key, &cfg.embedding_model, &[text.to_string()]).await;
        let Ok(mut vecs) = vec_res else {
            // Gracefully fall back to FTS5 if LM Studio is offline
            return Ok(None);
        };
        if vecs.is_empty() {
            return Ok(None);
        }
        let q_vec = vecs.remove(0);
        let vec_ids: Vec<String> = idx
            .lock()
            .map_err(|_| "Vector lock poisoned".to_string())?
            .search_by_vector(&q_vec, 1000, 0.22)
            .into_iter()
            .map(|(id, _)| id)
            .collect();

        if mode == "semantic" {
            return Ok(Some(vec_ids));
        }
        // hybrid RRF
        let fts_ids = db.search_ai_fts_ids(text, 1000).unwrap_or_default();
        Ok(Some(rrf_merge(&fts_ids, &vec_ids, 60.0)))
    }
}
