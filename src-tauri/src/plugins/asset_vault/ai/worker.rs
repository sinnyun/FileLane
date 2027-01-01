//! Background Stage-4 AI indexing pipeline reusing `ThumbEngine`.

use super::db_ext::TagVocabulary;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
};
use std::time::Duration;

use tokio::sync::Semaphore;

use crate::core::EventBus;
use crate::shared::protocol::{
    AssetAiConfig, AssetAiProgressPayload, AssetVaultEntriesChangedPayload, events,
};

use super::super::db::VaultDb;
use super::super::thumbs::ThumbEngine;
use super::lmstudio;
use super::vector::{VaultVectorIndex, encode_f16_le};

#[derive(Default)]
pub struct JobState {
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
    pub cancel_flag: Option<Arc<AtomicBool>>,
    pub pause_flag: Option<Arc<AtomicBool>>,
}

#[allow(clippy::too_many_arguments)]
pub async fn run_index_job(
    db: Arc<VaultDb>,
    thumbs: Arc<ThumbEngine>,
    events: Arc<EventBus>,
    vector_index: Arc<Mutex<VaultVectorIndex>>,
    state: Arc<Mutex<JobState>>,
    cfg: AssetAiConfig,
    mode: String,
    run_id: String,
    entry_ids: Option<Vec<String>>,
    force: bool,
    cancel: Arc<AtomicBool>,
    pause: Arc<AtomicBool>,
) {
    let vault_id = db.vault_id.clone();

    if cfg.auto_start_lm_studio {
        let probe = lmstudio::probe_lmstudio(&cfg.endpoint, &cfg.api_key, true).await;
        if !probe.server_reachable {
            let msg = probe.error.unwrap_or_else(|| "无法连接 LM Studio 服务".into());
            finish_job(&state, &events, &vault_id, &run_id, &mode, "error", Some(msg));
            return;
        }
    }

    let targets = match db.list_entries_for_ai(&mode, entry_ids.as_deref(), force, 100_000) {
        Ok(list) => list,
        Err(e) => {
            finish_job(&state, &events, &vault_id, &run_id, &mode, "error", Some(e));
            return;
        }
    };

    let total = targets.len() as u64;
    {
        if let Ok(mut st) = state.lock() {
            st.total = total;
            st.processed = 0;
            st.succeeded = 0;
            st.failed = 0;
            st.skipped = 0;
        }
    }
    emit_progress(&events, &vault_id, &run_id, &mode, &state, "running", None);

    if total == 0 {
        finish_job(&state, &events, &vault_id, &run_id, &mode, "done", Some("没有需要索引的素材".into()));
        return;
    }

    let mut taxonomy = db.get_taxonomy_context().unwrap_or_default();
    let known_tags = Arc::new(Mutex::new(TagVocabulary::from_ranked(&mut taxonomy.tags)));
    taxonomy.tags.truncate(120);
    let concurrency = cfg.concurrency.clamp(1, 8) as usize;
    let sem = Arc::new(Semaphore::new(concurrency));
    let mut handles = Vec::new();

    for (entry_id, title, thumb_key) in targets {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        while pause.load(Ordering::Relaxed) && !cancel.load(Ordering::Relaxed) {
            emit_progress(&events, &vault_id, &run_id, &mode, &state, "paused", None);
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        if cancel.load(Ordering::Relaxed) {
            break;
        }

        let permit = match Arc::clone(&sem).acquire_owned().await {
            Ok(p) => p,
            Err(_) => break,
        };

        let db_c = Arc::clone(&db);
        let thumbs_c = Arc::clone(&thumbs);
        let events_c = Arc::clone(&events);
        let vec_c = Arc::clone(&vector_index);
        let state_c = Arc::clone(&state);
        let cfg_c = cfg.clone();
        let mode_c = mode.clone();
        let run_id_c = run_id.clone();
        let vault_id_c = vault_id.clone();
        let taxonomy_c = taxonomy.clone();
        let known_tags_c = known_tags.clone();
        let cancel_c = Arc::clone(&cancel);

        handles.push(tokio::spawn(async move {
            let _permit = permit;
            if cancel_c.load(Ordering::Relaxed) {
                return;
            }
            if let Ok(mut st) = state_c.lock() {
                st.current_entry_title = Some(title.clone());
            }

            let outcome = process_one(
                &db_c,
                &thumbs_c,
                &vec_c,
                &cfg_c,
                &mode_c,
                &run_id_c,
                &entry_id,
                &title,
                thumb_key.as_deref(),
                &taxonomy_c,
                &known_tags_c,
            )
            .await;

            let processed_now = if let Ok(mut st) = state_c.lock() {
                st.processed += 1;
                match outcome {
                    ProcessOutcome::Succeeded => st.succeeded += 1,
                    ProcessOutcome::Skipped => st.skipped += 1,
                    ProcessOutcome::Failed => st.failed += 1,
                }
                st.processed
            } else {
                0
            };

            if processed_now % 3 == 0 || processed_now == total {
                emit_progress(&events_c, &vault_id_c, &run_id_c, &mode_c, &state_c, "running", None);
            }
            if processed_now % 10 == 0 || processed_now == total {
                events_c.emit(
                    events::ASSET_VAULT_ENTRIES_CHANGED,
                    &AssetVaultEntriesChangedPayload {
                        vault_id: vault_id_c,
                        reason: "ai-index".into(),
                        ids: None,
                    },
                );
            }
        }));
    }

    for h in handles {
        let _ = h.await;
    }

    let phase = if cancel.load(Ordering::Relaxed) {
        "cancelled"
    } else {
        "done"
    };
    finish_job(&state, &events, &vault_id, &run_id, &mode, phase, None);
    events.emit(
        events::ASSET_VAULT_ENTRIES_CHANGED,
        &AssetVaultEntriesChangedPayload {
            vault_id,
            reason: "ai-index".into(),
            ids: None,
        },
    );
}

enum ProcessOutcome {
    Succeeded,
    Skipped,
    Failed,
}

#[allow(clippy::too_many_arguments)]
async fn process_one(
    db: &Arc<VaultDb>,
    thumbs: &Arc<ThumbEngine>,
    vector_index: &Arc<Mutex<VaultVectorIndex>>,
    cfg: &AssetAiConfig,
    mode: &str,
    run_id: &str,
    entry_id: &str,
    title: &str,
    thumb_key: Option<&str>,
    taxonomy: &super::db_ext::TaxonomyContext,
    known_tags: &Mutex<TagVocabulary>,
) -> ProcessOutcome {
    if mode == "reembed" {
        if cfg.embedding_model.trim().is_empty() {
            return ProcessOutcome::Skipped;
        }
        let text = db
            .get_entry_text_for_embedding(entry_id)
            .ok()
            .flatten()
            .unwrap_or_else(|| title.to_string());
        if text.trim().is_empty() {
            return ProcessOutcome::Skipped;
        }
        return match lmstudio::embed_texts(&cfg.endpoint, &cfg.api_key, &cfg.embedding_model, &[text]).await {
            Ok(mut vecs) if !vecs.is_empty() => {
                let v = vecs.remove(0);
                let blob = encode_f16_le(&v);
                let sig = format!("lmstudio:{}", cfg.embedding_model.trim());
                if db.upsert_embedding(entry_id, &sig, v.len(), &blob).is_ok() {
                    if let Ok(mut idx) = vector_index.lock() {
                        idx.upsert(entry_id.to_string(), &sig, &v);
                    }
                    ProcessOutcome::Succeeded
                } else {
                    ProcessOutcome::Failed
                }
            }
            Ok(_) => ProcessOutcome::Skipped,
            Err(_) => ProcessOutcome::Failed,
        };
    }

    // Decide which tier(s) to run
    let run_light = matches!(mode, "light" | "both") && !cfg.light_vision_model.trim().is_empty();
    let run_full = matches!(mode, "full" | "both") && !cfg.full_vision_model.trim().is_empty();
    let tiers: Vec<(&str, &str, u32)> = match (run_light, run_full) {
        (true, true) => vec![
            ("l1", cfg.light_vision_model.trim(), cfg.light_thumb_size.clamp(256, 1024)),
            ("l2", cfg.full_vision_model.trim(), cfg.full_thumb_size.clamp(256, 1024)),
        ],
        (true, false) => vec![("l1", cfg.light_vision_model.trim(), cfg.light_thumb_size.clamp(256, 1024))],
        (false, true) => vec![("l2", cfg.full_vision_model.trim(), cfg.full_thumb_size.clamp(256, 1024))],
        (false, false) => {
            // Fall back to whichever model is configured
            if !cfg.full_vision_model.trim().is_empty() {
                vec![("l2", cfg.full_vision_model.trim(), cfg.full_thumb_size.clamp(256, 1024))]
            } else if !cfg.light_vision_model.trim().is_empty() {
                vec![("l1", cfg.light_vision_model.trim(), cfg.light_thumb_size.clamp(256, 1024))]
            } else {
                return ProcessOutcome::Failed;
            }
        }
    };

    let mut embed_text_acc: Option<String> = None;
    for (tier, model, thumb_size) in tiers {
        // Reuse existing ThumbEngine cache / generator for ALL supported formats
        let webp_bytes = match thumbs.get_or_generate(Arc::clone(db), entry_id, thumb_size).await {
            Ok(b) => b,
            Err(err) => {
                if err.contains("无可用缩略图提供器") || err.contains("没有本地文件") || err.contains("没有文件信息") {
                    let _ = db.mark_ai_status(entry_id, tier, "skipped", model, Some(&err));
                    return ProcessOutcome::Skipped;
                }
                let _ = db.mark_ai_status(entry_id, tier, "failed", model, Some(&err));
                return ProcessOutcome::Failed;
            }
        };

        let jpeg_b64 = match lmstudio::webp_to_jpeg_base64(&webp_bytes) {
            Ok(s) => s,
            Err(err) => {
                let _ = db.mark_ai_status(entry_id, tier, "failed", model, Some(&err));
                return ProcessOutcome::Failed;
            }
        };

        let mut prompt_context = taxonomy.clone();
        if let Ok(vocabulary) = known_tags.lock() {
            prompt_context.tags.splice(..0, vocabulary.recent.iter().cloned());
        }
        let analysis = match lmstudio::analyze_thumbnail(
            &cfg.endpoint,
            &cfg.api_key,
            model,
            tier,
            &jpeg_b64,
            title,
            &prompt_context,
            cfg.allow_new_tags,
            cfg.max_tags_per_entry,
        )
        .await
        {
            Ok(a) => a,
            Err(err) => {
                let _ = db.mark_ai_status(entry_id, tier, "failed", model, Some(&err));
                return ProcessOutcome::Failed;
            }
        };

        let sig = format!("lmstudio:{model}");
        match db.save_ai_analysis(
            entry_id,
            thumb_key,
            tier,
            &sig,
            run_id,
            &analysis,
            cfg,
            &taxonomy.folders,
            known_tags,
        ) {
            Ok(txt) => embed_text_acc = Some(txt),
            Err(err) => {
                let _ = db.mark_ai_status(entry_id, tier, "failed", model, Some(&err));
                return ProcessOutcome::Failed;
            }
        }
    }

    if !cfg.embedding_model.trim().is_empty()
        && let Some(text) = embed_text_acc
        && !text.trim().is_empty()
        && let Ok(mut vecs) = lmstudio::embed_texts(&cfg.endpoint, &cfg.api_key, &cfg.embedding_model, &[text]).await
        && !vecs.is_empty()
    {
        let v = vecs.remove(0);
        let blob = encode_f16_le(&v);
        let sig = format!("lmstudio:{}", cfg.embedding_model.trim());
        if db.upsert_embedding(entry_id, &sig, v.len(), &blob).is_ok()
            && let Ok(mut idx) = vector_index.lock()
        {
            idx.upsert(entry_id.to_string(), &sig, &v);
        }
    }

    ProcessOutcome::Succeeded
}

fn emit_progress(
    events: &EventBus,
    vault_id: &str,
    run_id: &str,
    mode: &str,
    state: &Arc<Mutex<JobState>>,
    phase: &str,
    message: Option<String>,
) {
    let payload = if let Ok(st) = state.lock() {
        AssetAiProgressPayload {
            vault_id: vault_id.to_string(),
            run_id: run_id.to_string(),
            mode: mode.to_string(),
            phase: phase.to_string(),
            processed: st.processed,
            total: st.total,
            succeeded: st.succeeded,
            failed: st.failed,
            skipped: st.skipped,
            current_entry_title: st.current_entry_title.clone(),
            message,
        }
    } else {
        return;
    };
    events.emit(events::ASSET_VAULT_AI_PROGRESS, &payload);
}

fn finish_job(
    state: &Arc<Mutex<JobState>>,
    events: &EventBus,
    vault_id: &str,
    run_id: &str,
    mode: &str,
    phase: &str,
    message: Option<String>,
) {
    emit_progress(events, vault_id, run_id, mode, state, phase, message);
    if let Ok(mut st) = state.lock() {
        st.running = false;
        st.paused = false;
        st.current_entry_title = None;
        st.cancel_flag = None;
        st.pause_flag = None;
    }
}
