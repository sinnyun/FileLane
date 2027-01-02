//! Scoped taxonomy editor, read-only probes and local model comparisons.
use super::{
    AiIndexManager,
    db_ext::TaxonomyContext,
    lmstudio,
    storage::{check_revision, embedding_input, err, image_query_input, image_service, signature},
    taxonomy::{KEY, Policy},
    vector::{VaultVectorIndex, normalize_l2},
};
use crate::{plugins::asset_vault::db::VaultDb, shared::protocol::AssetAiConfig};
use rusqlite::params;
use serde_json::{Value, json};
use std::{collections::HashSet, sync::Arc, time::Instant};

#[derive(serde::Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Request {
    vault_id: String,
    action: String,
    policy: Option<Policy>,
    ids: Vec<String>,
    models: Vec<String>,
    query: String,
}

fn local(endpoint: &str) -> Result<(), String> {
    let url = lmstudio::validate_endpoint(endpoint)?;
    if !matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")) {
        return Err("预览、模型对比和重排仅支持本机服务".into());
    }
    Ok(())
}
pub(super) fn neighbors(
    db: &VaultDb,
    index: &VaultVectorIndex,
    id: &str,
    taxonomy: &TaxonomyContext,
) -> Result<Vec<String>, String> {
    if !taxonomy.policy.use_examples {
        return Ok(vec![]);
    }
    let hits = index.search_similar_to(id, 24, 0.65);
    let c = db.connection()?;
    let mut stmt=c.prepare("SELECT category,0 FROM entries e WHERE id=?1 AND trashed_at IS NULL AND category!=''
      AND NOT EXISTS(SELECT 1 FROM entry_ai_provenance p WHERE p.entry_id=e.id AND kind='category')
      UNION ALL SELECT tag,1 FROM entry_tags t JOIN entries e ON e.id=t.entry_id WHERE e.id=?1 AND e.trashed_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM entry_ai_provenance p WHERE p.entry_id=t.entry_id AND kind='tag' AND p.value=t.tag)").map_err(err)?;
    let mut examples = Vec::new();
    for (key, _) in hits {
        let mut row = Vec::new();
        for name in stmt
            .query_map([key], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?))
            })
            .map_err(err)?
        {
            let (name, tag) = name.map_err(err)?;
            if if tag {
                taxonomy.tags.contains(&name)
            } else {
                taxonomy.categories.contains(&name)
            } {
                row.push(name)
            }
            if row.len() == 8 {
                break;
            }
        }
        if !row.is_empty() {
            examples.push(row.join("、"))
        }
        if examples.len() == 3 {
            break;
        }
    }
    Ok(examples)
}

fn order(response: &Value, n: usize) -> Result<Vec<usize>, String> {
    let rows = response["results"].as_array().ok_or("缺少重排结果")?;
    let mut seen = HashSet::new();
    let mut scores = Vec::new();
    for row in rows {
        let i = row["index"].as_u64().ok_or("缺少索引")? as usize;
        if i >= n || !seen.insert(i) {
            return Err("重排索引重复或越界".into());
        }
        let score = row["relevance_score"].as_f64().ok_or("重排分数无效")?;
        scores.push((i, score));
    }
    if scores.len() != n {
        return Err("重排结果不完整".into());
    }
    scores.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    Ok(scores.into_iter().map(|x| x.0).collect())
}
pub(super) async fn rerank(
    db: &VaultDb,
    cfg: &AssetAiConfig,
    query: &str,
    ids: &[String],
) -> Result<Vec<usize>, String> {
    local(&cfg.endpoint)?;
    let docs = {
        let c = db.connection()?;
        ids.iter()
            .map(|id| embedding_input(&c, id, !super::ranking::query_intent(query).1))
            .collect::<Result<Vec<_>, _>>()?
    };
    let mut req = lmstudio::build_client(8, &cfg.endpoint)?
        .post(format!("{}/rerank", cfg.endpoint.trim_end_matches('/')))
        .json(&json!({"model":cfg.rerank_model,"query":query,"documents":docs,"top_n":ids.len()}));
    if !cfg.api_key.is_empty() {
        req = req.bearer_auth(&cfg.api_key)
    }
    let response = req
        .send()
        .await
        .map_err(|_| "本机服务未响应")?
        .error_for_status()
        .map_err(|_| "服务不支持该重排请求")?
        .json::<Value>()
        .await
        .map_err(|_| "重排响应无效")?;
    order(&response, ids.len())
}

fn summary(db: &VaultDb, cfg: &AssetAiConfig) -> Result<Value, String> {
    let policy = db.policy()?;
    let c = db.connection()?;
    let (captions,sparse,aligned,missing):(u64,u64,u64,u64)=c.query_row(
        "SELECT count(CASE WHEN trim(coalesce(a.caption,''))!='' THEN 1 END),
        count(CASE WHEN trim(coalesce(a.caption,''))='' AND trim(e.category)='' AND trim(coalesce(e.note,''))=''
          AND trim(coalesce(a.ocr_text,''))='' AND coalesce(a.structured_json,'{}') IN ('{}','{\"keywords\":[]}')
          AND NOT EXISTS (SELECT 1 FROM entry_tags t WHERE t.entry_id=e.id) THEN 1 END),
        count(CASE WHEN ?1 AND EXISTS(SELECT 1 FROM ai_vectors v WHERE v.entry_id=e.id AND v.model_sig=?2 AND kind='image') THEN 1 END),
        count(CASE WHEN trim(coalesce(a.caption,''))='' THEN 1 END)
        FROM entries e LEFT JOIN entry_ai_index a ON a.entry_id=e.id WHERE e.trashed_at IS NULL AND e.is_directory=0",
        params![cfg.image_text_search && !cfg.image_model.is_empty(),signature(cfg,"image")],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).map_err(err)?;
    let mut audit=c.prepare("SELECT e.title,h.kind,h.action,h.original,h.value,h.created_at FROM ai_review_history h
      JOIN entries e ON e.id=h.entry_id WHERE e.trashed_at IS NULL ORDER BY h.id DESC LIMIT 30").map_err(err)?;
    let history=audit.query_map([],|r| Ok(json!({"title":r.get::<_,String>(0)?,"kind":r.get::<_,String>(1)?,
      "action":r.get::<_,String>(2)?,"original":r.get::<_,String>(3)?,"value":r.get::<_,String>(4)?,"createdAt":r.get::<_,String>(5)?})))
      .map_err(err)?.collect::<Result<Vec<_>,_>>().map_err(err)?;
    let mut stmt=c.prepare("SELECT g.name,t.tag FROM tag_groups g JOIN tag_group_members t ON g.id=t.group_id ORDER BY g.sort_order,g.name,t.tag").map_err(err)?;
    let members = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(err)?;
    Ok(
        json!({"policy":policy,"captions":captions,"sparse":sparse,"aligned":aligned,"missing":missing,"members":members,"history":history}),
    )
}
/// Project the candidate set without mutating the database. Auto reanalysis removes
/// replaceable machine provenance before the tag quotas are counted; manual marks
/// still consume the same slots as in the actual save path.
fn project_candidates<'a>(
    c: &rusqlite::Connection,
    id: &str,
    tier: &str,
    taxonomy: &'a TaxonomyContext,
    analysis: &'a super::db_ext::AiAnalysisOutput,
    cfg: &AssetAiConfig,
) -> Result<(Vec<&'a str>, Option<&'a str>), String> {
    let auto = cfg.organize_mode == "auto";
    let review = cfg.organize_mode == "review";
    if (auto || review)
        && tier == "l1"
        && c.query_row(
            "SELECT EXISTS(SELECT 1 FROM entry_ai_index WHERE entry_id=? AND l2_status='ready')",
            [id],
            |r| r.get::<_, bool>(0),
        )
        .map_err(err)?
    {
        // The worker preserves a ready deep analysis rather than overwriting it.
        return Ok((vec![], None));
    }
    let suppressed = super::db_ext::suppressed_items(c, id)?;
    let tags = if !auto || cfg.auto_write_tags {
        super::db_ext::selected_tags(
            c,
            id,
            taxonomy,
            analysis,
            cfg,
            &suppressed,
            (auto && cfg.auto_write_tags).then_some(tier),
        )?
        .into_iter()
        .map(|(name, _)| name)
        .collect()
    } else {
        vec![]
    };
    let (existing, has_ai_category): (String, bool) = c.query_row(
        "SELECT e.category, EXISTS(SELECT 1 FROM entry_ai_provenance p WHERE p.entry_id=e.id AND p.kind='category')
         FROM entries e WHERE e.id=?1", [id],
        |r| Ok((r.get(0)?,r.get(1)?)),
    ).map_err(err)?;
    let category = analysis.category.as_deref().map(str::trim).filter(|cat| {
        (!auto || (cfg.auto_write_category && super::db_ext::category_supported(cat, analysis, cfg.min_confidence, &taxonomy.categories)))
            && (existing.trim().is_empty() || ((review || auto) && has_ai_category))
            && (!review || existing != *cat)
            && taxonomy.categories.iter().any(|known| known == cat)
            && !suppressed.contains(&("category".to_string(), (*cat).to_string()))
    });
    Ok((tags, category))
}

fn cosine(mut a: Vec<f32>, mut b: Vec<f32>) -> Result<f32, String> {
    if a.len() != b.len() || !normalize_l2(&mut a) || !normalize_l2(&mut b) {
        return Err("向量无效或图文维度不同".into());
    }
    Ok(a.iter().zip(b).map(|(x, y)| x * y).sum())
}
impl AiIndexManager {
    pub async fn tools(self: &Arc<Self>, req: Request) -> Result<Value, String> {
        let db = self.scoped_db(Some(&req.vault_id))?;
        let cfg = self.get_config();
        let current = || {
            self.scoped_db(Some(&req.vault_id)).and_then(|live| {
                if Arc::ptr_eq(&live, &db) {
                    Ok(())
                } else {
                    Err("资产库已切换".into())
                }
            })
        };
        if req.action == "read" {
            return tokio::task::spawn_blocking(move || summary(&db, &cfg))
                .await
                .map_err(|e| e.to_string())?;
        }
        if req.action == "save" {
            let policy = req.policy.ok_or("缺少分类规则")?;
            policy.validate()?;
            let state = self.job_state.lock().map_err(|e| e.to_string())?;
            if state.running {
                return Err("请在索引任务结束后保存分类规则".into());
            }
            db.set_meta(KEY, &json!(policy))?;
            return Ok(json!({"policy":policy}));
        }
        let preview = req.action == "preview";
        if !matches!(req.action.as_str(), "compare" | "preview")
            || req.ids.is_empty()
            || req.ids.len() > 12
            || req.ids.iter().collect::<HashSet<_>>().len() != req.ids.len()
        {
            return Err("请选中 1–12 张不同的素材".into());
        }
        let (ep, key) = image_service(&cfg);
        if preview {
            if cfg.full_vision_model.is_empty() && cfg.light_vision_model.is_empty() {
                return Err("请先在高级设置保存视觉模型".into());
            }
            req.policy.as_ref().ok_or("缺少规则")?.validate()?;
            local(&cfg.endpoint)?
        } else {
            if req.query.trim().is_empty()
                || req.query.len() > 1000
                || req.models.len() > 4
                || req
                    .models
                    .iter()
                    .any(|s| s.trim().is_empty() || s.len() > 256)
            {
                return Err("请输入查询和最多 4 个候选模型".into());
            }
            if !req.models.is_empty() {
                local(ep)?
            }
            if req.models.is_empty() {
                local(&cfg.endpoint)?
            }
        }
        let mut samples = Vec::new();
        for id in &req.ids {
            current()?;
            let (title,rev):(String,String)=db.connection()?.query_row("SELECT title,ai_revision FROM entries WHERE id=? AND trashed_at IS NULL AND is_directory=0",[id],|r|Ok((r.get(0)?,r.get(1)?))).map_err(err)?;
            let jpeg = if preview || !req.models.is_empty() {
                let raw = self.thumbs.get_or_generate(db.clone(), id, 512).await?;
                lmstudio::webp_to_jpeg_base64(&raw)?
            } else {
                String::new()
            };
            let label = if preview {
                title
            } else {
                format!("{}. {}", samples.len() + 1, title)
            };
            samples.push((id, label, rev, jpeg));
        }
        let mut rows = vec![];
        if preview {
            let policy = req.policy.ok_or("缺少规则")?;
            let taxonomy = db.taxonomy_with(policy)?;
            let index = self
                .index(
                    &db,
                    "image",
                    &cfg,
                    taxonomy.policy.use_examples && !cfg.image_model.is_empty(),
                )
                .await?;
            let (model, tier) = if cfg.full_vision_model.is_empty() {
                (&cfg.light_vision_model, "l1")
            } else {
                (&cfg.full_vision_model, "l2")
            };
            for (id, title, rev, jpeg) in &samples {
                current()?;
                check_revision(&*db.connection()?, id, rev)?;
                let refs = neighbors(&db, &index, id, &taxonomy)?;
                let a = lmstudio::analyze_thumbnail(
                    &cfg.endpoint,
                    &cfg.api_key,
                    model,
                    tier,
                    jpeg,
                    title,
                    &refs,
                    &taxonomy,
                    cfg.organize_mode == "review" && cfg.allow_new_tags,
                    cfg.max_tags_per_entry,
                )
                .await?;
                let c = db.connection()?;
                let (tags, category) = project_candidates(&c, id, tier, &taxonomy, &a, &cfg)?;
                rows.push(json!({"title":title,"tags":tags,"category":category,"examples":refs}))
            }
        } else {
            let mut full = Vec::new();
            if !cfg.embedding_model.is_empty() && local(&cfg.endpoint).is_err() {
                rows.push(json!({"model":"文字向量","error":"已跳过非本机文字服务"}));
            } else if !cfg.embedding_model.is_empty() {
                for compact in [false, true] {
                    current()?;
                    let start = Instant::now();
                    let mut inputs = vec![req.query.clone()];
                    for id in &req.ids {
                        inputs.push(embedding_input(&*db.connection()?, id, compact)?)
                    }
                    let response = lmstudio::embed_texts(
                        &cfg.endpoint,
                        &cfg.api_key,
                        &cfg.embedding_model,
                        &inputs,
                    )
                    .await;
                    let mut vecs = match response {
                        Ok(v) => v,
                        Err(e) => {
                            rows.push(
                                json!({"model":if compact{"短描述"}else{"完整文本"},"error":e}),
                            );
                            continue;
                        }
                    };
                    let q = vecs.remove(0);
                    let mut hits = Vec::new();
                    for (i, v) in vecs.into_iter().enumerate() {
                        hits.push((samples[i].1.clone(), v))
                    }
                    let mut scores = Vec::new();
                    for (title, v) in hits {
                        scores.push((title, cosine(q.clone(), v)?))
                    }
                    scores.sort_by(|a, b| b.1.total_cmp(&a.1));
                    if !compact {
                        full = scores.iter().map(|p| p.0.clone()).collect()
                    }
                    rows.push(json!({"model":if compact{"短描述"}else{"完整文本"},"hits":scores,"elapsed":start.elapsed().as_millis()}))
                }
            }
            for model in &req.models {
                let start = Instant::now();
                let result: Result<Vec<(String, f32)>, String> = async {
                    current()?;
                    let q = lmstudio::embed_texts(ep, key, model, &[image_query_input(&cfg, &req.query)])
                        .await?
                        .remove(0);
                    let mut hits = vec![];
                    for (_, title, _, jpeg) in &samples {
                        current()?;
                        let v = lmstudio::embed_image(ep, key, model, jpeg, cfg.image_embedding_protocol).await?;
                        hits.push((title.clone(), cosine(q.clone(), v)?))
                    }
                    hits.sort_by(|a, b| b.1.total_cmp(&a.1));
                    Ok(hits)
                }
                .await;
                match result {
                    Ok(hits) => {
                        rows.push(json!({"model":model,"hits":hits,"elapsed":start.elapsed().as_millis()}));
                        if !full.is_empty() {
                            let images = hits.iter().map(|p| p.0.clone()).collect::<Vec<_>>();
                            rows.push(json!({"model":format!("融合 · {model}"),"ranking":super::vector::rrf_merge(&full,&images,60.)}))
                        }
                    }
                    Err(error) => rows.push(json!({"model":model,"error":error})),
                }
            }
            if rows.is_empty() {
                return Err("请配置文本向量或指定图文模型".into());
            }
        }
        current()?;
        for (id, _, rev, _) in &samples {
            check_revision(&*db.connection()?, id, rev)?
        }
        Ok(json!({"rows":rows}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn diagnostics_and_examples_use_only_approved_labels() {
        let tmp = tempfile::tempdir().unwrap();
        let (db, _) = VaultDb::open_or_create(tmp.path(), None).unwrap();
        db.connection().unwrap().execute_batch("INSERT INTO entries(id,source_id,storage_mode,kind,title,ext,created_at,updated_at)
               VALUES ('a','','indexed','asset','图','png','',''),('b','','indexed','asset','图','png','','');
               INSERT INTO entry_tags(entry_id,tag) VALUES ('b','手工'),('b','自动');
               INSERT INTO entry_ai_provenance(entry_id,kind,value,source,run_id,created_at) VALUES('b','tag','自动','ai_l1','r','');
               INSERT INTO ai_suggestions(entry_id,kind,value,label,confidence) VALUES('b','tag','待审核','待审核',0.9);").unwrap();
        let cfg = AssetAiConfig::default();
        let info = summary(&db, &cfg).unwrap();
        assert_eq!(info["missing"], 2);
        assert_eq!(info["sparse"], 1);
        let mut index = VaultVectorIndex::new("m".into(), 2);
        for key in ["a", "b"] {
            index.upsert(key.into(), "m", &[1., 0.]);
        }
        let mut taxonomy = db.get_taxonomy_context().unwrap();
        taxonomy
            .tags
            .extend(["自动".to_string(), "待审核".to_string()]);
        assert!(neighbors(&db, &index, "a", &taxonomy).unwrap().is_empty());
        taxonomy.policy.use_examples = true;
        assert_eq!(neighbors(&db, &index, "a", &taxonomy).unwrap(), ["手工"]);
        assert!(local("https://example.org/v1").is_err());
        assert!(cosine(vec![1.], vec![1., 0.]).is_err());
    }

    #[test]
    fn taxonomy_preview_projects_auto_replacements_without_writing_manual_marks() {
        let tmp = tempfile::tempdir().unwrap();
        let (db, _) = VaultDb::open_or_create(tmp.path(), None).unwrap();
        db.connection().unwrap().execute_batch("INSERT INTO entries(id,source_id,storage_mode,kind,title,ext,category,created_at,updated_at)
            VALUES ('a','','indexed','asset','image','png','old','','');
            INSERT INTO entry_tags(entry_id,tag) VALUES ('a','chair'),('a','wood'),('a','glass');
            INSERT INTO entry_ai_provenance(entry_id,kind,value,source,run_id,created_at) VALUES
                ('a','tag','wood','ai_l1','r',''),('a','tag','glass','ai_l2','r',''),
                ('a','category','old','ai_l1','r','');").unwrap();
        let policy: Policy = serde_json::from_value(json!({"categories":["old","new"],"groups":[
            {"name":"subject","description":"","limit":1,"minimum":0.8,"terms":["chair","table"]},
            {"name":"material","description":"","limit":2,"minimum":0.8,"terms":["wood","glass","metal","plastic"]}
        ]})).unwrap();
        let taxonomy = db.taxonomy_with(policy).unwrap();
        let analysis = lmstudio::parse_ai_json_response(r#"{"caption":"new material","category":"new","category_confidence":0.95,"tags":[
            {"name":"table","confidence":1.0},{"name":"metal","confidence":0.95},{"name":"plastic","confidence":0.90}]}"#).unwrap();
        let mut cfg = AssetAiConfig {
            organize_mode: "auto".into(),
            auto_write_tags: true,
            auto_write_category: true,
            ..Default::default()
        };
        let c = db.connection().unwrap();
        // l1 replaces only l1-managed labels; retained l2 glass occupies a material slot.
        assert_eq!(
            project_candidates(&c, "a", "l1", &taxonomy, &analysis, &cfg).unwrap(),
            (vec!["metal"], Some("new"))
        );
        // l2 replaces both machine labels. The manual chair still blocks table.
        assert_eq!(
            project_candidates(&c, "a", "l2", &taxonomy, &analysis, &cfg).unwrap(),
            (vec!["metal", "plastic"], Some("new"))
        );
        cfg.auto_write_tags = false;
        cfg.auto_write_category = false;
        assert_eq!(
            project_candidates(&c, "a", "l2", &taxonomy, &analysis, &cfg).unwrap(),
            (vec![], None)
        );
        cfg.organize_mode = "review".into();
        assert_eq!(
            project_candidates(&c, "a", "l2", &taxonomy, &analysis, &cfg).unwrap(),
            (vec![], Some("new"))
        );
        // Preview must never remove old provenance or values, even for a replacement.
        assert_eq!(
            c.query_row("SELECT count(*) FROM entry_ai_provenance", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            3
        );
        assert_eq!(
            c.query_row("SELECT category FROM entries WHERE id='a'", [], |r| r
                .get::<_, String>(0))
                .unwrap(),
            "old"
        );
        assert_eq!(
            c.query_row(
                "SELECT count(*) FROM entry_tags WHERE entry_id='a'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            3
        );
        drop(c);
        cfg.organize_mode = "auto".into();
        cfg.auto_write_tags = true;
        cfg.auto_write_category = true;
        db.save_ai_analysis(
            "a", "", None, "l2", "model", "new-run", &analysis, &cfg, &taxonomy,
        )
        .unwrap();
        let c = db.connection().unwrap();
        let mut s = c
            .prepare("SELECT tag FROM entry_tags WHERE entry_id='a' ORDER BY tag")
            .unwrap();
        let values = s
            .query_map([], |r| r.get::<_, String>(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(values, ["chair", "metal", "plastic"]);
        assert_eq!(
            c.query_row("SELECT category FROM entries WHERE id='a'", [], |r| r
                .get::<_, String>(0))
                .unwrap(),
            "new"
        );
    }

    #[test]
    fn rejects_partial_or_duplicate_reranks() {
        let a = json!({"index":0,"relevance_score":0.5});
        assert!(order(&json!({"results":[a]}), 2).is_err());
        assert!(order(&json!({"results":[a,a]}), 2).is_err());
        assert_eq!(
            order(&json!({"results":[a,{"index":1,"relevance_score":0.8}]}), 2).unwrap(),
            [1, 0]
        );
        assert!(local("https://models.example.org/v1").is_err());
        assert!(cosine(vec![0.], vec![1.]).is_err());
    }
}
