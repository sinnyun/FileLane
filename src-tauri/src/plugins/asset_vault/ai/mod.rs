//! Unified Asset Vault AI indexing manager:
//! - Config persistence in `config_dir/asset-vault-ai.json` (never exported with vault folders)
//! - Lazy per-vault in-memory `VaultVectorIndex`
//! - Single active background Stage-4 indexing job with pause/resume/cancel
//! - Hybrid RRF & semantic similarity search helpers

pub mod db_ext;
#[cfg(test)]
mod embedding_protocol_tests;
mod facets;
pub mod lmstudio;
pub mod maintenance;
mod queue;
mod ranking;
mod search;
pub mod self_test;
mod storage;
mod taxonomy;
pub mod tools;
pub mod vector;
mod worker;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, atomic::Ordering};

use crate::core::EventBus;
use crate::shared::protocol::{
    AssetAiConfig, AssetAiProbeResponse, AssetAiStartIndexRequest, AssetAiStatusSnapshot,
};

use super::db::VaultDb;
use super::session::VaultManager;
use super::thumbs::ThumbEngine;
use std::time::{Duration, Instant};
use worker::JobState;

const AI_CONFIG_FILENAME: &str = "asset-vault-ai.json";

pub struct AiIndexManager {
    config_path: PathBuf,
    vaults: Arc<VaultManager>,
    thumbs: Arc<ThumbEngine>,
    events: Arc<EventBus>,
    config: Mutex<AssetAiConfig>,
    job_state: Arc<Mutex<JobState>>,
    self_test_running: std::sync::atomic::AtomicBool,
    vectors: Mutex<HashMap<String, search::CachedIndex>>,
    queries: tokio::sync::Mutex<HashMap<String, Arc<tokio::sync::OnceCell<Vec<f32>>>>>,
    last_search: Mutex<Instant>,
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
            .and_then(|b| {
                let mut v = serde_json::from_slice::<serde_json::Value>(&b).ok()?;
                if let Some(map) = v.as_object_mut() {
                    map.entry("organizeMode")
                        .or_insert(serde_json::json!("auto"));
                }
                serde_json::from_value::<AssetAiConfig>(v).ok()
            })
            .unwrap_or_default();
        Self {
            config_path,
            vaults,
            thumbs,
            events,
            config: Mutex::new(initial),
            job_state: Arc::new(Mutex::new(JobState::default())),
            self_test_running: std::sync::atomic::AtomicBool::new(false),
            vectors: Mutex::new(HashMap::new()),
            queries: tokio::sync::Mutex::new(HashMap::new()),
            last_search: Mutex::new(Instant::now()),
        }
    }

    pub fn get_config(&self) -> AssetAiConfig {
        let mut cfg = self.config.lock().map(|c| c.clone()).unwrap_or_default();
        // Never carry consent for background transfer over to a newly opened library.
        cfg.auto_index &= self
            .vaults
            .active_db()
            .is_some_and(|db| cfg.auto_index_vault_id.as_deref() == Some(db.vault_id.as_str()));
        cfg
    }

    pub fn set_config(&self, mut cfg: AssetAiConfig) -> Result<AssetAiConfig, String> {
        if cfg.auto_index {
            let db = self.scoped_db(cfg.auto_index_vault_id.as_deref())?;
            if cfg.auto_index_vault_id.as_deref() != Some(db.vault_id.as_str()) {
                return Err("请在当前资产库确认自动索引".into());
            }
        } else {
            cfg.auto_index_vault_id = None;
        }
        cfg.endpoint = cfg.endpoint.trim().trim_end_matches('/').to_string();
        if cfg.endpoint.is_empty() {
            cfg.endpoint = "http://127.0.0.1:1234/v1".to_string();
        }
        let _ = lmstudio::validate_endpoint(&cfg.endpoint)?;
        cfg.image_endpoint = cfg.image_endpoint.trim().trim_end_matches('/').to_string();
        if !cfg.image_endpoint.is_empty() {
            lmstudio::validate_endpoint(&cfg.image_endpoint)?;
        }
        for model in [
            &mut cfg.rerank_model,
            &mut cfg.embedding_model,
            &mut cfg.light_vision_model,
            &mut cfg.full_vision_model,
            &mut cfg.image_model,
        ] {
            *model = model.trim().to_owned();
        }
        // Preserve literal spacing: some multimodal models require a trailing space.
        if cfg.image_query_prefix.chars().count() > 512 || cfg.image_query_prefix.chars().any(char::is_control) {
            return Err("图文搜索前缀必须不超过 512 字且不含控制符".into());
        }
        if !matches!(cfg.organize_mode.as_str(), "search" | "review" | "auto") {
            return Err("无效的整理模式".into());
        }
        cfg.concurrency = cfg.concurrency.clamp(1, 8);
        cfg.min_confidence = cfg.min_confidence.clamp(0.1, 0.99);
        cfg.max_tags_per_entry = cfg.max_tags_per_entry.clamp(1, 30);
        cfg.light_thumb_size = cfg.light_thumb_size.clamp(256, 1024);
        cfg.full_thumb_size = cfg.full_thumb_size.clamp(256, 1024);

        // Background consent belongs to the library AND the destination. Saving an
        // unrelated library's settings cannot silently revoke, transfer or broaden it.
        let mut latest = self.config.lock().map_err(|e| e.to_string())?;
        if latest.auto_index {
            let same_destination =
                cfg.endpoint == latest.endpoint && cfg.image_endpoint == latest.image_endpoint;
            if !same_destination {
                cfg.auto_index = false;
                cfg.auto_index_vault_id = None;
            } else if !cfg.auto_index
                && latest.auto_index_vault_id.as_deref().is_some_and(|owner| {
                    self.vaults
                        .active_db()
                        .is_none_or(|active| active.vault_id != owner)
                })
            {
                cfg.auto_index = true;
                cfg.auto_index_vault_id = latest.auto_index_vault_id.clone();
            }
        }
        if let Some(parent) = self.config_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let json = serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?;
        std::fs::write(&self.config_path, json).map_err(|e| e.to_string())?;

        *latest = cfg.clone();
        drop(latest);
        if let Ok(st) = self.job_state.lock()
            && st.running
            && st.automatic
            && (!cfg.auto_index
                || cfg.auto_index_vault_id.as_deref() != Some(st.vault_id.as_str())
                || st.config_key != queue::config_key(&cfg))
        {
            st.cancel.store(true, std::sync::atomic::Ordering::Release);
        }
        Ok(self.get_config())
    }

    pub async fn probe_lmstudio(
        &self,
        endpoint: Option<String>,
        api_key: Option<String>,
        auto_start: bool,
    ) -> AssetAiProbeResponse {
        let cfg = self.get_config();
        let ep = endpoint
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(cfg.endpoint);
        let key = api_key.unwrap_or(cfg.api_key);
        lmstudio::probe_lmstudio(&ep, &key, auto_start).await
    }

    fn scoped_db(&self, id: Option<&str>) -> Result<Arc<VaultDb>, String> {
        let db = self.vaults.require_active_db()?;
        if id.is_some_and(|id| id != db.vault_id) {
            return Err("资产库已切换".into());
        }
        Ok(db)
    }
    pub fn entry_status(
        &self,
        req: crate::shared::protocol::AssetAiGetEntryRequest,
    ) -> Result<serde_json::Value, String> {
        let db = self.scoped_db(req.vault_id.as_deref())?;
        let cfg = self.get_config();
        let mut detail = db.get_ai_entry_detail(&req.entry_id)?;
        let c = db.connection()?;
        let mut stmt=c.prepare("SELECT stage,signature,status,error FROM ai_stages WHERE entry_id=? ORDER BY stage").map_err(storage::err)?;
        let stages=stmt.query_map([&req.entry_id],|r|{
            let stage:String=r.get(0)?;
            let current=r.get::<_,String>(1)?==storage::signature(&cfg,&stage);
            let state=if current {r.get::<_,String>(2)?}else{"stale".to_string()};
            if let Some(d)=&mut detail{
                if stage=="l1"{d.l1_status=Some(state.clone())}
                if stage=="l2"{d.l2_status=Some(state.clone())}
            }
            Ok(serde_json::json!({"stage":stage,"status":state,"error":r.get::<_,Option<String>>(3)?}))
        }).map_err(storage::err)?.collect::<Result<Vec<_>,_>>().map_err(storage::err)?;
        Ok(serde_json::json!({"detail":detail,"stages":stages}))
    }
    pub fn status_snapshot(&self, id: Option<&str>) -> Result<AssetAiStatusSnapshot, String> {
        let db = self.scoped_db(id)?;
        let (counts, recent_runs, resumable) = db.ai_stats(&self.get_config())?;
        let state = self.job_state.lock().map_err(|e| e.to_string())?;
        let empty = JobState::default();
        let st = if state.vault_id == db.vault_id {
            &*state
        } else {
            &empty
        };
        Ok(AssetAiStatusSnapshot {
            vault_id: Some(db.vault_id.clone()),
            resumable: resumable && !st.running,
            message: st.message.clone(),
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
    pub fn control(
        &self,
        req: &crate::shared::protocol::AssetAiControlRequest,
    ) -> Result<AssetAiStatusSnapshot, String> {
        let db = self.scoped_db(req.vault_id.as_deref())?;
        {
            let mut st = self.job_state.lock().map_err(|e| e.to_string())?;
            if !st.running || st.vault_id != db.vault_id || st.run_id != req.run_id {
                return Err("该任务已结束或资产库已切换".into());
            }
            match req.action.as_str() {
                "pause" => st.paused = true,
                "resume" => st.paused = false,
                "cancel" => st.cancel.store(true, Ordering::Release),
                _ => return Err("未知控制指令".into()),
            }
            db.job_phase(
                st.run_id.as_deref().unwrap_or_default(),
                if st.paused { "paused" } else { "running" },
                None,
            )?;
        }
        self.status_snapshot(Some(&db.vault_id))
    }
    pub fn start_index(
        self: &Arc<Self>,
        req: AssetAiStartIndexRequest,
    ) -> Result<AssetAiStatusSnapshot, String> {
        let db = self.scoped_db(req.vault_id.as_deref())?;
        self.launch(db.clone(), req, false)?;
        self.status_snapshot(Some(&db.vault_id))
    }
    fn launch(
        self: &Arc<Self>,
        db: Arc<VaultDb>,
        req: AssetAiStartIndexRequest,
        auto: bool,
    ) -> Result<(), String> {
        let cfg = self.get_config();
        let mut st = self.job_state.lock().map_err(|e| e.to_string())?;
        if self.self_test_running.load(Ordering::Acquire) {
            if auto { return Ok(()); }
            return Err("AI 自测正在运行，请稍后启动索引".into());
        }
        if auto
            && (!cfg.auto_index || cfg.auto_index_vault_id.as_deref() != Some(db.vault_id.as_str()))
        {
            return Ok(());
        }
        if st.running {
            if let Some(ids) = &req.entry_ids
                && !ids.is_empty()
                && st.vault_id == db.vault_id
                && st.config_key == queue::config_key(&cfg)
                && matches!(req.mode.as_str(), "light" | "full")
            {
                st.total += db.prioritize(
                    st.run_id.as_deref().unwrap_or_default(),
                    ids,
                    &req.mode,
                    &cfg,
                )?;
                return Ok(());
            }
            return Err("已有索引任务正在运行，请先取消或等待完成".into());
        }
        if req.mode == "cleanup" {
            if cfg.embedding_model.is_empty() && cfg.image_model.is_empty() {
                return Err("请先配置正在使用的向量模型".into());
            }
            let n=db.connection()?.execute("DELETE FROM ai_vectors WHERE (kind='text' AND ?1!='' AND model_sig!=?2) OR (kind='image' AND ?3!='' AND model_sig!=?4)",
                rusqlite::params![cfg.embedding_model,storage::signature(&cfg,"text"),cfg.image_model,storage::signature(&cfg,"image")]).map_err(storage::err)?;
            *st = JobState {
                vault_id: db.vault_id.clone(),
                message: Some(format!("已清理 {n} 条旧模型向量")),
                ..Default::default()
            };
            return Ok(());
        }
        let job = db.prepare_job(
            &cfg,
            &req.mode,
            req.entry_ids.as_deref(),
            req.force.unwrap_or(false),
            if auto { -1 } else { 0 },
        )?;
        if auto && job.total == 0 {
            return Ok(());
        }
        self.start_prepared(&mut st,db,cfg,job,auto);
        Ok(())
    }

    fn start_prepared(self:&Arc<Self>,st:&mut JobState,db:Arc<VaultDb>,cfg:AssetAiConfig,job:queue::Job,auto:bool){
        *st = JobState::new(db.vault_id.clone(), &job, queue::config_key(&cfg));
        st.automatic = auto;
        if job.total > 0 {
            tokio::spawn(worker::run_index_job(
                self.clone(),
                db,
                cfg,
                job,
                st.cancel.clone(),
            ));
        }
    }
    fn idle(&self) -> bool {
        #[cfg(windows)]
        {
            #[repr(C)]
            struct Input {
                size: u32,
                tick: u32,
            }
            #[link(name = "user32")]
            unsafe extern "system" {
                fn GetLastInputInfo(p: *mut Input) -> i32;
            }
            #[link(name = "kernel32")]
            unsafe extern "system" {
                fn GetTickCount() -> u32;
            }
            let mut info = Input {
                size: std::mem::size_of::<Input>() as u32,
                tick: 0,
            };
            // SAFETY: LASTINPUTINFO uses two DWORD fields, valid for this synchronous call.
            unsafe {
                GetLastInputInfo(&mut info) != 0 && GetTickCount().wrapping_sub(info.tick) > 60_000
            }
        }
        #[cfg(not(windows))]
        self.last_search
            .lock()
            .is_ok_and(|t| t.elapsed() > Duration::from_secs(60))
    }
    pub fn schedule(self: &Arc<Self>) -> tokio::task::JoinHandle<()> {
        let weak = Arc::downgrade(self);
        tokio::spawn(async move {
            let mut checked = None;
            loop {
                tokio::time::sleep(Duration::from_secs(30)).await;
                let Some(m) = weak.upgrade() else { break };
                let db = m.vaults.active_db();
                if let Ok(mut map) = m.vectors.lock() {
                    map.retain(|_, v| db.as_ref().is_some_and(|d| v.belongs_to(d)));
                }
                let Some(db) = db else { continue };
                let cfg = m.get_config();
                if !cfg.auto_index
                    || (cfg.resource_mode == "idle" && !m.idle())
                    || m.job_state.lock().is_ok_and(|st| st.running)
                {
                    continue;
                }
                let stamp = (
                    Arc::as_ptr(&db) as usize,
                    db.vault_id.clone(),
                    queue::config_key(&cfg),
                );
                let changes = db.connection().ok().map(|c| c.total_changes());
                if checked.as_ref() == Some(&(stamp.clone(), changes)) {
                    continue;
                }
                let database = db.clone();
                let _=tokio::task::spawn_blocking(move||{
                    if !m.vaults.active_db().is_some_and(|d|Arc::ptr_eq(&db,&d)){return}
                    let mode={
                        let Ok(c)=db.connection() else{return};
                        let pending=c.query_row("SELECT CASE WHEN priority<0 THEN state ELSE 'manual' END FROM ai_jobs WHERE state IN ('running','paused','interrupted') ORDER BY created_at DESC LIMIT 1",[],|r|r.get::<_,String>(0)).ok();
                        match pending.as_deref(){Some("running")=>"resume",Some(_)=>return,None=>"incremental"}
                    };
                    let _=m.launch(db,AssetAiStartIndexRequest{mode:mode.into(),..Default::default()},true);
                }).await;
                checked = Some((stamp, database.connection().ok().map(|c| c.total_changes())));
            }
        })
    }
}

#[cfg(test)]
mod integration {
    use super::*;
    use crate::core::services::AssetMediaRegistry;
    use crate::shared::protocol::AssetVaultQuery;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    #[tokio::test]
    async fn batch_embedding_query_cache_and_failure_recovery() {
        let config = tempfile::tempdir().unwrap();
        let vault = tempfile::tempdir().unwrap();
        let media = Arc::new(AssetMediaRegistry::new());
        let events = Arc::new(EventBus::new());
        let manager = Arc::new(VaultManager::new(
            config.path().into(),
            media.clone(),
            events.clone(),
        ));
        manager
            .create_or_open(vault.path().to_str().unwrap(), None)
            .unwrap();
        let ai = Arc::new(AiIndexManager::new(
            config.path().into(),
            manager.clone(),
            Arc::new(ThumbEngine::new(media)),
            events,
        ));
        let db = manager.require_active_db().unwrap();
        db.connection().unwrap().execute_batch("INSERT INTO entries(id,title,source_id,storage_mode,kind,created_at,updated_at) VALUES
            ('a','first','s','indexed','asset','t','t'),('b','second','s','indexed','asset','t','t');").unwrap();
        let mut consent = AssetAiConfig {
            auto_index: true,
            ..Default::default()
        };
        assert!(ai.set_config(consent.clone()).is_err());
        consent.auto_index_vault_id = Some(db.vault_id.clone());
        ai.set_config(consent).unwrap();
        assert!(ai.get_config().auto_index);
        let other = tempfile::tempdir().unwrap();
        manager
            .create_or_open(other.path().to_str().unwrap(), None)
            .unwrap();
        assert!(!ai.get_config().auto_index);
        // Ordinary save in B still returns disabled in B and retains A's consent.
        let mut other_prefs = ai.get_config();
        other_prefs.auto_index_vault_id = None;
        other_prefs.max_tags_per_entry = 7;
        assert!(!ai.set_config(other_prefs).unwrap().auto_index);
        manager.switch_vault(&db.vault_id).unwrap();
        assert!(ai.get_config().auto_index);
        let db = manager.require_active_db().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}/v1", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            for (j, response) in [
                r#"{"data":[]}"#,
                // The weak neighbour clears the old fixed 0.22 cosine threshold.
                r#"{"data":[{"index":1,"embedding":[0.4,1]},{"index":0,"embedding":[1,0]}]}"#,
                r#"{"data":[{"index":0,"embedding":[1,0]}]}"#,
                r#"{"data":[{"index":0,"embedding":[0,1]}]}"#,
                r#"{"data":[{"index":0,"embedding":[1,0]},{"index":1,"embedding":[0,1]},{"index":2,"embedding":[1,0]}]}"#,
                r#"{"data":[{"index":0,"embedding":[1,0]},{"index":1,"embedding":[1,0]},{"index":2,"embedding":[0,1]}]}"#,
                r#"{"results":[{"index":1,"relevance_score":0.95},{"index":0,"relevance_score":0.1}]}"#,
            ]
            .iter()
            .enumerate()
            {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let mut buf = Vec::new();
                let mut chunk = [0; 2048];
                while !buf.ends_with(b"}") {
                    let n = stream.read(&mut chunk).unwrap();
                    assert_ne!(n, 0);
                    buf.extend_from_slice(&chunk[..n]);
                }
                let request = String::from_utf8(buf).unwrap();
                let body: serde_json::Value =
                    serde_json::from_str(request.split_once("\r\n\r\n").unwrap().1).unwrap();
                if j==6 {
                    assert!(request.starts_with("POST /v1/rerank "));
                    assert_eq!(body["documents"].as_array().unwrap().len(),2);
                } else {
                    assert_eq!(body["input"].as_array().unwrap().len(), match j {0|1=>2,2|3=>1,_=>3});
                }
                if j == 3 {
                    assert_eq!(body["model"], "vision-test");
                    assert!(
                        body["input"][0]
                            .as_str()
                            .unwrap()
                            .starts_with("data:image/jpeg;base64,")
                    );
                }
                write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",response.len(),response).unwrap();
            }
        });
        ai.set_config(AssetAiConfig {
            embedding_model: "fixture".into(),
            auto_start_lm_studio: false,
            endpoint,
            ..Default::default()
        })
        .unwrap();
        for mode in ["reembed", "retry"] {
            ai.start_index(AssetAiStartIndexRequest {
                mode: mode.into(),
                ..Default::default()
            })
            .unwrap();
            tokio::time::timeout(Duration::from_secs(10), async {
                while ai.status_snapshot(None).unwrap().running {
                    tokio::time::sleep(Duration::from_millis(25)).await
                }
            })
            .await
            .unwrap();
            let st = ai.status_snapshot(None).unwrap();
            if mode == "reembed" {
                assert_eq!((st.failed, st.counts.embedding_failed), (2, 2));
            } else {
                assert_eq!((st.succeeded, st.counts.embedding_ready), (2, 2));
            }
        }
        for _ in 0..2 {
            let q = AssetVaultQuery {
                search_mode: Some("semantic".into()),
                query: Some("my query".into()),
                ..Default::default()
            };
            let (res, msg, _, _, _) = ai.search(db.clone(), q).await.unwrap();
            assert!(msg.is_none(), "{msg:?}");
            assert_eq!(res.items.len(), 1);
        }
        let cfg = ai
            .set_config(AssetAiConfig {
                image_model: "vision-test".into(),
                ..ai.get_config()
            })
            .unwrap();
        let sig = storage::signature(&cfg, "image");
        let mut encoded = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(8, 8)
            .write_to(&mut encoded, image::ImageFormat::Jpeg)
            .unwrap();
        let jpeg = lmstudio::webp_to_jpeg_base64(encoded.get_ref()).unwrap();
        db.save_vector("a", "image", &sig, "", &jpeg, &[1., 0.])
            .unwrap();
        db.save_vector("b", "image", &sig, "", &jpeg, &[0., 1.])
            .unwrap();
        let (res, notice, reasons, _, _) = ai
            .search(
                db.clone(),
                AssetVaultQuery {
                    reference_image_base64: Some(jpeg),
                    ai_status: Some("image_ready".into()),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        assert!(notice.is_none(), "{notice:?}");
        assert_eq!(res.items.len(), 1);
        assert_eq!(res.items[0].id, "b");
        assert_eq!(reasons["b"], ["视觉相似"]);
        let tools_request = |data| serde_json::from_value::<tools::Request>(data).unwrap();
        let rules = serde_json::json!({"categories":["插画"]});
        ai.tools(tools_request(
            serde_json::json!({"vaultId":db.vault_id,"action":"save","policy":rules}),
        ))
        .await
        .unwrap();
        let read = ai
            .tools(tools_request(
                serde_json::json!({"vaultId":db.vault_id,"action":"read"}),
            ))
            .await
            .unwrap();
        assert_eq!(read["policy"]["categories"], rules["categories"]);
        let report=ai.tools(tools_request(serde_json::json!({"vaultId":db.vault_id,"action":"compare","query":"客厅","ids":["a","b"]}))).await.unwrap();
        assert_eq!(report["rows"][0]["hits"][0][0], "2. second");
        assert_eq!(report["rows"][1]["hits"][0][0], "1. first");
        let order = tools::rerank(
            &db,
            &AssetAiConfig {
                rerank_model: "rank".into(),
                ..cfg
            },
            "客厅",
            &["a".into(), "b".into()],
        )
        .await
        .unwrap();
        assert_eq!(order, [1, 0]);
        assert_eq!(
            db.connection()
                .unwrap()
                .query_row("SELECT count(*) FROM ai_vectors", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            4
        );
        server.join().unwrap();
    }
}
