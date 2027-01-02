use super::super::db::{VaultDb, now_rfc3339};
use super::{db_ext::attribute_text, vector};
use crate::shared::protocol::{AssetAiConfig, AssetAiCounts, AssetAiRunSummary, AssetImageEmbeddingProtocol};
use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};

pub(super) fn err(e: rusqlite::Error) -> String {
    e.to_string()
}
pub(super) fn digest(bytes: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
pub(super) fn image_service(cfg: &AssetAiConfig) -> (&str, &str) {
    if cfg.image_endpoint.is_empty() {
        (&cfg.endpoint, &cfg.api_key)
    } else {
        (&cfg.image_endpoint, &cfg.image_api_key)
    }
}
/// Prefix only text encoded in the image embedding space. Literal trailing
/// spaces are retained. Image vectors themselves do not depend on this prefix.
pub(super) fn image_query_input(cfg: &AssetAiConfig, text: &str) -> String {
    format!("{}{}", cfg.image_query_prefix, text)
}
// Version the prompt and preprocessing independently from the embedding space.
// Do not persist credentials or URLs in portable vaults.
pub(super) fn signature(cfg: &AssetAiConfig, stage: &str) -> String {
    let (model, endpoint, version) = match stage {
        "image" => (
            &cfg.image_model,
            image_service(cfg).0,
            match cfg.image_embedding_protocol {
                // Retain the embedding space and existing vectors across preview changes.
                AssetImageEmbeddingProtocol::DataUrl => "image-v1-512",
                AssetImageEmbeddingProtocol::OpenaiContent => "image-v2-openai-content-512",
            }.to_string(),
        ),
        "text" => (
            &cfg.embedding_model,
            cfg.endpoint.as_str(),
            if cfg.compact_text {
                "text-v3-compact".to_string()
            } else {
                "text-v2".to_string()
            },
        ),
        "l1" => (
            &cfg.light_vision_model,
            cfg.endpoint.as_str(),
            format!("light-v5-{}", cfg.light_thumb_size),
        ),
        _ => (
            if cfg.full_vision_model.is_empty() {
                &cfg.light_vision_model
            } else {
                &cfg.full_vision_model
            },
            cfg.endpoint.as_str(),
            format!("{stage}-v{}-{}-{}", if stage == "l2" { 5 } else { 4 }, cfg.full_thumb_size, cfg.ocr_detail),
        ),
    };
    format!("{version}:{}:{}", digest(endpoint), model.trim())
}
pub(super) fn check_revision(conn: &Connection, id: &str, rev: &str) -> Result<(), String> {
    if !conn.query_row("SELECT EXISTS(SELECT 1 FROM entries WHERE id=? AND ai_revision=? AND trashed_at IS NULL)",params![id,rev],|r|r.get::<_,bool>(0)).map_err(err)? {
        return Err("素材已变化，忽略过期结果".into())
    }
    Ok(())
}
pub(super) fn mark_stage(
    conn: &Connection,
    id: &str,
    stage: &str,
    sig: &str,
    state: &str,
    error: Option<&str>,
) -> Result<(), String> {
    conn.execute("INSERT INTO ai_stages(entry_id,stage,signature,status,error,updated_at) VALUES(?,?,?,?,?,?)
     ON CONFLICT(entry_id,stage) DO UPDATE SET signature=excluded.signature,status=excluded.status,error=excluded.error,updated_at=excluded.updated_at",
        params![id,stage,sig,state,error,now_rfc3339()]).map_err(err)?;
    Ok(())
}
pub(super) fn embedding_input(
    conn: &Connection,
    id: &str,
    compact: bool,
) -> Result<String, String> {
    if !compact {
        return text_input(conn, id);
    }
    conn.query_row("SELECT e.title,e.category,a.caption,a.structured_json,
        (SELECT group_concat(tag,' ' ORDER BY tag) FROM entry_tags WHERE entry_id=e.id)
        FROM entries e LEFT JOIN entry_ai_index a ON a.entry_id=e.id WHERE e.id=? AND e.trashed_at IS NULL",[id],|r|{
        let mut words=Vec::new();
        for i in [2,3,0,1,4]{
            if let Some(text)=r.get::<_,Option<String>>(i)?{
                if i==3{
                    let v:serde_json::Value=serde_json::from_str(&text).unwrap_or_default();
                    for key in ["subject","subjects","subjectEn","contentClass","style","composition","materials","layout","keywords"]{
                        let part=attribute_text(Some(&v[key].to_string()));
                        if !part.is_empty(){words.push(part)}
                    }
                }else if !text.trim().is_empty(){words.push(text)}
            }
        }
        Ok(words.join("\n").chars().take(1200).collect())
    }).map_err(err)
}
pub(super) fn text_input(conn: &Connection, id: &str) -> Result<String, String> {
    conn.query_row("SELECT e.title,e.category,e.note,a.caption,a.ocr_text,a.structured_json,
       (SELECT group_concat(tag,' ' ORDER BY tag) FROM entry_tags WHERE entry_id=e.id)
       FROM entries e LEFT JOIN entry_ai_index a ON a.entry_id=e.id WHERE e.id=? AND e.trashed_at IS NULL",
       [id],|r|{
          let mut fields=Vec::new();
          for i in [0,1,6,3,5,2,4] {
              if let Some(s)=r.get::<_,Option<String>>(i)? {
                  let s=if i==5{attribute_text(Some(&s))}else{s};
                  if !s.trim().is_empty(){fields.push(s)}
              }
          }
          Ok(fields.join("\n").chars().take(6000).collect())
       }).map_err(err)
}
impl VaultDb {
    pub(super) fn connection(&self) -> Result<std::sync::MutexGuard<'_, Connection>, String> {
        self.conn.lock().map_err(|e| e.to_string())
    }
    pub(super) fn save_vector(
        &self,
        id: &str,
        stage: &str,
        sig: &str,
        rev: &str,
        input: &str,
        values: &[f32],
    ) -> Result<(), String> {
        let mut norm = values.to_vec();
        if norm.is_empty() || !vector::normalize_l2(&mut norm) {
            return Err("模型返回无效向量".into());
        }
        let data = vector::encode_f16_le(&norm);
        let mut c = self.connection()?;
        let tx = c.transaction().map_err(err)?;
        check_revision(&tx, id, rev)?;
        if stage == "text"
            && embedding_input(&tx, id, sig.starts_with("text-v3-compact:"))? != input
        {
            return Err("素材文字已变化，忽略过期结果".into());
        }
        let dim: Option<usize> = tx
            .query_row(
                "SELECT dim FROM ai_vectors WHERE kind=? AND model_sig=? LIMIT 1",
                params![stage, sig],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?;
        if dim.is_some_and(|d| d != norm.len()) {
            return Err("同一模型返回了不同维度，请使用带版本的模型名称".into());
        }
        tx.execute("INSERT INTO ai_vectors(entry_id,kind,model_sig,dim,vector_f16,input_version,updated_at) VALUES(?,?,?,?,?,?,?)
           ON CONFLICT(entry_id,kind,model_sig) DO UPDATE SET vector_f16=excluded.vector_f16,input_version=excluded.input_version,updated_at=excluded.updated_at",
           params![id,stage,sig,norm.len(),data,digest(input),now_rfc3339()]).map_err(err)?;
        mark_stage(&tx, id, stage, sig, "ready", None)?;
        tx.commit().map_err(err)
    }
    pub(super) fn ai_stats(
        &self,
        cfg: &AssetAiConfig,
    ) -> Result<(AssetAiCounts, Vec<AssetAiRunSummary>, bool), String> {
        let c = self.connection()?;
        let count = |sql: &str| c.query_row(sql, [], |r| r.get::<_, u64>(0)).map_err(err);
        let total_entries =
            count("SELECT count(*) FROM entries WHERE trashed_at IS NULL AND is_directory=0")?;
        let (l1_ready,l2_ready,ocr_ready,embedding_failed,image_failed,failed,any_ready,stale)=c.query_row(
          "SELECT count(DISTINCT CASE WHEN stage='l1' AND ai_stages.status='ready' AND signature=?1 THEN entry_id END),
           count(DISTINCT CASE WHEN stage='l2' AND ai_stages.status='ready' AND signature=?2 THEN entry_id END),
           count(DISTINCT CASE WHEN stage='ocr' AND ai_stages.status='ready' AND signature=?3 THEN entry_id END),
           count(CASE WHEN stage='text' AND ai_stages.status='failed' THEN 1 END),
           count(CASE WHEN stage='image' AND ai_stages.status='failed' THEN 1 END),
           count(DISTINCT CASE WHEN ai_stages.status='failed' THEN entry_id END),
           count(DISTINCT CASE WHEN ai_stages.status='ready' AND ((stage='l1' AND signature=?1) OR (stage='l2' AND signature=?2)) THEN entry_id END),
           count(DISTINCT CASE WHEN ai_stages.status='stale' OR signature<>CASE stage WHEN 'l1' THEN ?1 WHEN 'l2' THEN ?2 WHEN 'ocr' THEN ?3 WHEN 'text' THEN ?4 ELSE ?5 END THEN entry_id END)
           FROM ai_stages JOIN entries ON id=entry_id WHERE trashed_at IS NULL AND is_directory=0",
           params![signature(cfg,"l1"),signature(cfg,"l2"),signature(cfg,"ocr"),signature(cfg,"text"),signature(cfg,"image")],
           |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get::<_,u64>(6)?,r.get(7)?))).map_err(err)?;
        let (embedding_ready,image_ready,previous_ready)=c.query_row("SELECT count(CASE WHEN ai_vectors.kind='text' AND model_sig=?1 THEN 1 END),
           count(CASE WHEN ai_vectors.kind='image' AND model_sig=?2 THEN 1 END), count(CASE WHEN model_sig NOT IN (?1,?2) THEN 1 END)
           FROM ai_vectors JOIN entries ON entry_id=id WHERE trashed_at IS NULL AND is_directory=0",params![signature(cfg,"text"),signature(cfg,"image")],
           |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(err)?;
        let pending_suggestions = count(
            "SELECT count(*) FROM ai_suggestions s JOIN entries e ON e.id=s.entry_id WHERE e.trashed_at IS NULL",
        )?;
        let resumable = count(
            "SELECT EXISTS(SELECT 1 FROM ai_jobs WHERE state IN ('running','paused','interrupted'))",
        )? > 0;
        let mut stmt = c
            .prepare(
                "SELECT run_id, CASE WHEN count(DISTINCT source)>1 THEN 'L1 + L2'
            WHEN min(source)='ai_l2' THEN 'L2' ELSE 'L1' END, max(created_at), count(*)
          FROM entry_ai_provenance GROUP BY run_id ORDER BY max(created_at) DESC LIMIT 20",
            )
            .map_err(err)?;
        let runs = stmt
            .query_map([], |r| {
                Ok(AssetAiRunSummary {
                    run_id: r.get(0)?,
                    source: r.get(1)?,
                    created_at: r.get(2)?,
                    count: r.get(3)?,
                })
            })
            .map_err(err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(err)?;
        Ok((
            AssetAiCounts {
                total_entries,
                l1_ready,
                l2_ready,
                image_ready,
                ocr_ready,
                embedding_ready,
                embedding_failed,
                image_failed,
                failed,
                unindexed: total_entries.saturating_sub(any_ready),
                stale,
                pending_suggestions,
                previous_ready,
            },
            runs,
            resumable,
        ))
    }
}
