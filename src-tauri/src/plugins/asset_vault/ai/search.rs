use super::super::db::{QueryLayoutResult, VaultDb, escape_fts_query};
use super::{
    AiIndexManager, lmstudio,
    storage::{digest, err, image_query_input, image_service, signature},
    vector::{VaultVectorIndex, escape_ai_fts_query, rrf_merge},
};
use crate::shared::protocol::{AssetAiConfig, AssetVaultQuery};
use base64::Engine;
use rusqlite::{OptionalExtension, params};
use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Weak},
    time::Instant,
};

pub(super) struct CachedIndex {
    db: Weak<VaultDb>,
    generation: i64,
    index: Arc<VaultVectorIndex>,
}
impl CachedIndex {
    pub fn belongs_to(&self, db: &Arc<VaultDb>) -> bool {
        self.db.ptr_eq(&Arc::downgrade(db))
    }
}
type Reasons = HashMap<String, Vec<String>>;
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedFilter {
    pub kind: &'static str,
    pub label: String,
    // UTF-16 ranges point into the unmodified input, even with repeated tokens or emoji.
    pub ranges: Vec<(usize, usize)>,
}
type SearchResult = (
    QueryLayoutResult,
    Option<String>,
    Reasons,
    Vec<ParsedFilter>,
    Option<serde_json::Value>,
);

// Scores are sorted and already restricted to the user's scope. Estimate the
// background separately in each embedding space, keeping close neighbours even
// in small or tightly clustered result sets.
fn semantic_ids(hits: Vec<(String, f32)>, margin: f32) -> Vec<String> {
    let Some((_, best)) = hits.first() else {
        return Vec::new();
    };
    let median = hits[hits.len() / 2].1;
    let cutoff = (median + (best - median) * 0.25).min(best - margin);
    hits.into_iter()
        .take_while(|(_, score)| *score >= cutoff)
        .map(|(id, _)| id)
        .collect()
}

// Cosine scales are model-specific. Never apply these floors to custom
// models, image-to-image searches, or explicit similarity requests.
fn calibrated_ids(hits: Vec<(String, f32)>, signature: &str, image: bool) -> Vec<String> {
    let Some((_, best)) = hits.first() else {
        return Vec::new();
    };
    let margin = if image { 0.03 } else { 0.08 };
    let floor: f32 = if image && signature.ends_with(":embeddinggemma-2-q8-local") {
        let separated = hits.get(1).is_some_and(|h| best - h.1 >= 0.015);
        if separated { 0.64 } else { 0.675 }
    } else if !image && signature.ends_with(":text-embedding-qwen3-embedding-0.6b") {
        0.46
    } else {
        return semantic_ids(hits, margin);
    };
    let cutoff = floor.max(best - margin);
    hits.into_iter()
        .take_while(|h| h.1 >= cutoff)
        .map(|h| h.0)
        .collect()
}

// A narrow visual match should not lose a tie to an arbitrary ID from
// a diffuse text list (especially when captions are in another language).
fn fuse_modalities(text: &[String], visual: &[String]) -> Vec<String> {
    if !visual.is_empty() && text.len() >= 4 * visual.len() {
        let mut ranked = visual.to_vec();
        ranked.extend(
            text.iter()
                .filter(|id| !visual.contains(id))
                .take(8)
                .cloned(),
        );
        return ranked;
    }
    rrf_merge(text, visual, 3.)
}

// Preserve a small, scoped reserve before either channel discards its tail.
// Short object names often have multiple plausible visual interpretations.
fn recover_objects(
    ranked: &mut Vec<String>,
    text: &[String],
    visual: &[(String, f32)],
) -> Vec<String> {
    let mut rescued = Vec::new();
    let Some((_, peak)) = visual.first() else {
        return rescued;
    };
    for (rank, (id, score)) in visual.iter().take(24).enumerate() {
        let agreement = text.contains(id);
        if (rank < 5 || agreement) && *score >= 0.62 && peak - score <= 0.05 && !ranked.contains(id)
        {
            // Retain the original scoped rank rather than forcing a recovered
            // image below every text-only candidate. Do not displace the
            // leading high-confidence result for a single-channel match.
            let position = if agreement { rank } else { rank.max(1) };
            ranked.insert(position.min(ranked.len()), id.clone());
            rescued.push(id.clone());
        }
    }
    rescued
}

fn reasons(map: &mut Reasons, ids: &[String], why: &str) {
    for id in ids {
        map.entry(id.clone()).or_default().push(why.into())
    }
}
fn query_filters(q: &mut AssetVaultQuery) -> Vec<ParsedFilter> {
    let mut labels = Vec::new();
    if q.search_mode.as_deref() != Some("hybrid") {
        return labels;
    }
    let original = q.query.clone().unwrap_or_default();
    let mut text = original.clone();
    let as_range = |pos: usize, word: &str| {
        let start = original[..pos].encode_utf16().count();
        (start, start + word.encode_utf16().count())
    };
    if q.aspect_filter.as_deref().is_none_or(|s| s == "any") {
        for (word, v) in [
            ("横版", "landscape"),
            ("竖版", "portrait"),
            ("横向构图", "landscape"),
            ("竖向构图", "portrait"),
            ("正方形", "square"),
        ] {
            if text.contains(word) {
                q.aspect_filter = Some(v.into());
                let ranges = text
                    .match_indices(word)
                    .map(|(i, w)| as_range(i, w))
                    .collect();
                // Equal byte length keeps offsets valid after masking consumed Chinese phrases.
                text = text.replace(word, &" ".repeat(word.len()));
                labels.push(ParsedFilter {
                    kind: "aspect",
                    label: word.into(),
                    ranges,
                });
                break;
            }
        }
    }
    // A color mentioned in a phrase may describe a small subject or background.
    for (word, _) in super::ranking::COLORS {
        if text.contains(word) {
            let ranges = text
                .match_indices(word)
                .map(|(i, w)| as_range(i, w))
                .collect();
            labels.push(ParsedFilter {
                kind: "color",
                label: word.into(),
                ranges,
            });
        }
    }
    let mut terms = Vec::new();
    for word in text.split_whitespace() {
        let w = word.to_lowercase();
        let format = w.trim_start_matches('.');
        let offset = word.as_ptr() as usize - text.as_ptr() as usize;
        if let Some(existing) = labels
            .iter_mut()
            .find(|f| f.kind == "format" && f.label == format)
        {
            existing.ranges.push(as_range(offset, word));
            continue;
        }
        if q.ext.is_none()
            && matches!(
                format,
                "psd"
                    | "jpg"
                    | "png"
                    | "jpeg"
                    | "pdf"
                    | "svg"
                    | "webp"
                    | "mp4"
                    | "obj"
                    | "stl"
                    | "blend"
                    | "cdr"
                    | "tiff"
            )
        {
            q.ext = Some(format.into());
            labels.push(ParsedFilter {
                kind: "format",
                label: format.into(),
                ranges: vec![as_range(offset, word)],
            });
            continue;
        }
        if let Some((a, b)) = w.split_once(['x', '×'])
            && let (Ok(width), Ok(height)) = (a.parse(), b.parse())
            && width > 0
            && height > 0
        {
            q.min_width_px = Some(width);
            q.max_width_px = Some(width);
            q.min_height_px = Some(height);
            q.max_height_px = Some(height);
            if let Some(existing) = labels.iter_mut().find(|f| f.kind == "size") {
                existing.label = word.into();
                existing.ranges.push(as_range(offset, word));
            } else {
                labels.push(ParsedFilter {
                    kind: "size",
                    label: word.into(),
                    ranges: vec![as_range(offset, word)],
                });
            }
            continue;
        }
        terms.push(word);
    }
    if q.query.is_some() {
        q.query = Some(terms.join(" "));
    }
    labels
}
impl VaultDb {
    // This independent candidate source survives vector cutoffs. The three
    // expression indexes also track edits, deletion and reanalysis atomically.
    fn subject_hits(&self, text: &str, scope: &HashSet<String>) -> Result<Vec<String>, String> {
        let c = self.connection()?;
        let mut stmt = c
            .prepare(
                "SELECT entry_id FROM entry_ai_index WHERE json_valid(structured_json)
             AND lower(json_extract(structured_json,'$.subject'))=lower(?1)
             UNION SELECT entry_id FROM entry_ai_index WHERE json_valid(structured_json)
             AND lower(json_extract(structured_json,'$.subjectEn'))=lower(?1)
             UNION SELECT entry_id FROM entry_ai_index WHERE json_valid(structured_json)
             AND lower(json_extract(structured_json,'$.contentClass'))=lower(?1)",
            )
            .map_err(err)?;
        let mut ids = Vec::new();
        for row in stmt
            .query_map([text], |r| r.get::<_, String>(0))
            .map_err(err)?
        {
            let id = row.map_err(err)?;
            if scope.contains(&id) {
                ids.push(id);
            }
        }
        Ok(ids)
    }

    pub(super) fn ranked_keywords(
        &self,
        text: &str,
        scope: &HashSet<String>,
    ) -> Result<Vec<String>, String> {
        let c = self.connection()?;
        let search = |table: &str, query: Option<String>| -> Result<Vec<String>, String> {
            let Some(q) = query else {
                return Ok(Vec::new());
            };
            let mut stmt = c
                .prepare(&format!(
                    "SELECT entry_id FROM {table} WHERE {table} MATCH ? ORDER BY rank,entry_id"
                ))
                .map_err(err)?;
            let mut ids = Vec::new();
            for row in stmt
                .query_map([q], |r| r.get::<_, String>(0))
                .map_err(err)?
            {
                let id = row.map_err(err)?;
                if scope.contains(&id) {
                    ids.push(id)
                }
                if ids.len() == 1000 {
                    break;
                }
            }
            Ok(ids)
        };
        Ok(rrf_merge(
            &search("entries_fts", escape_fts_query(text))?,
            &search("entries_ai_fts", escape_ai_fts_query(text))?,
            60.,
        ))
    }
}
impl AiIndexManager {
    fn vector_index_for(
        &self,
        db: &Arc<VaultDb>,
        kind: &str,
        cfg: &AssetAiConfig,
    ) -> Result<Arc<VaultVectorIndex>, String> {
        let requested = signature(cfg, kind);
        let conn = db.connection()?;
        let generation = conn
            .query_row("SELECT generation FROM ai_versions", [], |r| {
                r.get::<_, i64>(0)
            })
            .map_err(err)?;
        if let Some(c) = self
            .vectors
            .lock()
            .map_err(|e| e.to_string())?
            .get(&requested)
            && c.belongs_to(db)
            && generation == c.generation
        {
            return Ok(c.index.clone());
        }
        // Never compare different spaces. Keep the model with the best coverage active during a rebuild,
        // but never route a query to a different service or use pre-versioned vectors.
        let prefix = requested
            .splitn(3, ':')
            .take(2)
            .collect::<Vec<_>>()
            .join(":")
            + ":";
        let sig=conn.query_row("SELECT model_sig FROM ai_vectors WHERE kind=?1 AND substr(model_sig,1,length(?2))=?2
            GROUP BY model_sig ORDER BY count(*) DESC,(model_sig=?3) DESC,model_sig LIMIT 1",params![kind,prefix,requested],|r|r.get::<_,String>(0)).optional().map_err(err)?.unwrap_or(requested.clone());
        let rows = {
            let mut st=conn.prepare("SELECT entry_id,model_sig,dim,vector_f16 FROM ai_vectors WHERE kind=? AND model_sig=?").map_err(err)?;
            st.query_map(params![kind, sig], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })
            .map_err(err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(err)?
        };
        drop(conn);
        let index = Arc::new(VaultVectorIndex::from_rows(rows));
        let mut map = self.vectors.lock().map_err(|e| e.to_string())?;
        map.retain(|key, v| v.belongs_to(db) && !key.starts_with(&format!("{kind}-")));
        map.insert(
            requested,
            CachedIndex {
                db: Arc::downgrade(db),
                generation,
                index: index.clone(),
            },
        );
        Ok(index)
    }
    async fn query_vector(
        &self,
        cfg: &AssetAiConfig,
        idx: &VaultVectorIndex,
        input: &str,
        image: bool,
    ) -> Result<Vec<f32>, String> {
        let prepared = if !image && idx.model_sig.starts_with("image-") {
            image_query_input(cfg, input)
        } else {
            input.to_owned()
        };
        let cache_key = digest(format!("{}:{image}:{}", idx.model_sig, prepared));
        let cell = {
            let mut cache = self.queries.lock().await;
            if cache.len() >= 96 && !cache.contains_key(&cache_key) {
                cache.clear()
            }
            cache.entry(cache_key).or_default().clone()
        };
        cell.get_or_try_init(|| async {
            let model = idx
                .model_sig
                .splitn(3, ':')
                .nth(2)
                .ok_or("无效的模型版本")?;
            let v = if image {
                if input.len() > 2 * 1024 * 1024 {
                    return Err("参考图过大".into());
                }
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(input)
                    .map_err(|_| "无效的图片编码")?;
                if image::guess_format(&bytes).ok() != Some(image::ImageFormat::Jpeg) {
                    return Err("参考图片必须为 JPEG".into());
                }
                let (ep, key) = image_service(cfg);
                lmstudio::embed_image(ep, key, model, input, cfg.image_embedding_protocol).await?
            } else {
                let (endpoint, key) = if idx.model_sig.starts_with("image-") {
                    image_service(cfg)
                } else {
                    (cfg.endpoint.as_str(), cfg.api_key.as_str())
                };
                lmstudio::embed_texts(endpoint, key, model, &[prepared])
                    .await?
                    .pop()
                    .ok_or("向量服务无结果")?
            };
            if v.len() != idx.dim {
                return Err("查询向量维度与当前索引不符".into());
            }
            Ok(v)
        })
        .await
        .cloned()
    }
    pub(super) async fn index(
        self: &Arc<Self>,
        db: &Arc<VaultDb>,
        kind: &'static str,
        cfg: &AssetAiConfig,
        enabled: bool,
    ) -> Result<Arc<VaultVectorIndex>, String> {
        if !enabled {
            return Ok(Arc::new(VaultVectorIndex::default()));
        }
        let m = self.clone();
        let d = db.clone();
        let c = cfg.clone();
        tokio::task::spawn_blocking(move || m.vector_index_for(&d, kind, &c))
            .await
            .map_err(|e| e.to_string())?
    }
    pub async fn search(
        self: &Arc<Self>,
        db: Arc<VaultDb>,
        mut q: AssetVaultQuery,
    ) -> Result<SearchResult, String> {
        let start = Instant::now();
        let parsed_filters = query_filters(&mut q);
        let labels: Vec<String> = parsed_filters
            .iter()
            .filter(|f| f.kind != "color")
            .map(|f| f.label.clone())
            .collect();
        let cfg = self.get_config();
        let image = q.reference_image_base64.take();
        let style = q.style_similar_to_entry_id.take();
        let facet = q.similarity_facet.take().unwrap_or_else(|| "style".into());
        if !matches!(
            facet.as_str(),
            "style" | "subject" | "composition" | "materials" | "palette"
        ) {
            return Err("不支持的相似度维度".into());
        }
        let facet_only = style.is_some() && facet != "style";
        let visual = image.is_some() || q.image_similar_to_entry_id.is_some() || style.is_some();
        let reference = q
            .image_similar_to_entry_id
            .take()
            .or(q.semantic_similar_to_entry_id.take())
            .or_else(|| style.clone());
        let explicit = reference.is_some() || image.is_some();
        let semantic = q.search_mode.as_deref() == Some("semantic");
        let text = q.query.as_deref().unwrap_or_default().trim().to_string();
        let use_ai = explicit
            || (!text.is_empty() && (semantic || q.search_mode.as_deref() == Some("hybrid")));
        let kind = if visual { "image" } else { "text" };
        let enabled = if visual {
            !cfg.image_model.is_empty()
        } else {
            !cfg.embedding_model.is_empty()
        };
        if use_ai && let Ok(mut last) = self.last_search.lock() {
            *last = Instant::now()
        }
        let mut notice = None;
        let cross = use_ai && !explicit && cfg.image_text_search && !cfg.image_model.is_empty();
        let idx = self
            .index(&db, kind, &cfg, use_ai && enabled && !facet_only)
            .await?;
        let images = self.index(&db, "image", &cfg, cross).await?;
        if !use_ai {
            let mut res = tokio::task::spawn_blocking(move || db.query_layout(&q))
                .await
                .map_err(|e| e.to_string())??;
            res.elapsed_ms = start.elapsed().as_millis() as u64;
            let map = if labels.is_empty() {
                HashMap::new()
            } else {
                res.items
                    .iter()
                    .map(|i| (i.id.clone(), labels.clone()))
                    .collect()
            };
            return Ok((res, notice, map, parsed_filters, None));
        }
        if !idx.is_empty() && idx.model_sig != signature(&cfg, kind) {
            notice = Some("新模型索引尚未覆盖原有数量，正在使用原模型检索".into())
        }
        let primary = async {
            if facet_only {
                return Ok(Vec::new());
            }
            if idx.is_empty() && !explicit {
                return Err("文本索引尚未建立".to_string());
            }
            if let Some(id) = &reference {
                idx.vector_for(id)
                    .ok_or("参考素材暂无对应向量，请先建立索引".to_string())
            } else if idx.is_empty() {
                Err("请先配置图像向量模型并建立图像索引".into())
            } else {
                let input = image.as_deref().unwrap_or(&text);
                tokio::time::timeout(
                    std::time::Duration::from_secs(if visual { 30 } else { 8 }),
                    self.query_vector(&cfg, &idx, input, visual),
                )
                .await
                .unwrap_or_else(|_| Err("向量请求超时".into()))
            }
        };
        let secondary = async {
            if images.is_empty() {
                return None;
            }
            Some(
                tokio::time::timeout(
                    std::time::Duration::from_secs(8),
                    self.query_vector(&cfg, &images, &text, false),
                )
                .await
                .unwrap_or_else(|_| Err("图文模型请求超时".into())),
            )
        };
        let (vector, aligned) = tokio::join!(primary, secondary);
        if let Some(Err(e)) = &aligned {
            notice = Some(format!("图文召回不可用：{e}"))
        }
        let aligned = aligned.and_then(Result::ok);
        if let Err(e) = &vector
            && aligned.is_none()
        {
            notice = Some(if explicit {
                e.clone()
            } else {
                format!("{e}，已使用本地全文搜索")
            });
            if !explicit && semantic {
                let mut res = tokio::task::spawn_blocking(move || db.query_layout(&q))
                    .await
                    .map_err(|e| e.to_string())??;
                res.elapsed_ms = start.elapsed().as_millis() as u64;
                return Ok((res, notice, HashMap::new(), parsed_filters, None));
            }
        }
        q.query = None;
        let db_id = db.vault_id.clone();
        let rerank = !explicit && !semantic && !cfg.rerank_model.trim().is_empty();
        let query_text = text.clone();
        let (mut result,mut notice,mut why,filters,mut diagnostics)=tokio::task::spawn_blocking(move || -> Result<SearchResult,String> {
            let scope = db.search_scope(&q)?;
            let mut why = HashMap::new();
            let mut weak=0;
            let descriptive = text.chars().filter(|c| ('\u{4e00}'..='\u{9fff}').contains(c)).count() >= 6;
            let calibrated_pair = aligned.is_some()
                && images.model_sig.ends_with(":embeddinggemma-2-q8-local")
                && idx.model_sig.ends_with(":text-embedding-qwen3-embedding-0.6b");
            let object_query = calibrated_pair && text.chars().count() <= 24
                && text.split_whitespace().count() <= 2
                && (text.is_ascii() || text.chars().count() <= 4);
            let mut text_reserve = Vec::new();
            let mut text_peak = 0.0;
            let vec_ids = vector
                .map(|v| {
                    let hits = idx.search_filtered(
                        &v,
                        if explicit { 500 } else { 1000 },
                        if explicit { 0.25 } else { 0.22 },
                        Some(&scope),
                        reference.as_deref(),
                    );
                    if visual {
                        hits.into_iter().map(|(id, _)| id).collect()
                    } else {
                        let n=hits.len();
                        if object_query {
                            text_reserve.extend(hits.iter().take(32).map(|h| h.0.clone()));
                        }
                        text_peak = hits.first().map_or(0.0, |hit| hit.1);
                        let ids = if explicit {
                            semantic_ids(hits, 0.08)
                        } else {
                            calibrated_ids(hits, &idx.model_sig, false)
                        };
                        weak+=n-ids.len();
                        ids
                    }
                })
                .unwrap_or_default();
            reasons(
                &mut why,
                &vec_ids,
                if visual {
                    "视觉相似"
                } else {
                    "内容语义"
                },
            );
            let mut vector_count=vec_ids.len();
            let mut aligned_count=0;
            let vec_ids = if let Some(aligned) = aligned {
                let hits=images.search_filtered(&aligned, 1000, 0.15, Some(&scope), None);
                let n=hits.len();
                let mut reserve = Vec::new();
                if object_query && text_peak >= 0.48 {
                    reserve.extend(hits.iter().take(24).cloned());
                }
                let image_peak = hits.first().map_or(0.0, |hit| hit.1);
                let ids=calibrated_ids(hits, &images.model_sig, true);
                weak+=n-ids.len();
                aligned_count=ids.len();
                reasons(&mut why, &ids, "图文相似");
                if calibrated_pair && descriptive && text_peak > 0.0 && text_peak < 0.54 && image_peak < 0.68 {
                    // Weak matches to only part of a sentence are not evidence
                    // for the scene. Hybrid search can still use exact fields.
                    weak += ids.len() + vec_ids.len();
                    vector_count = 0;
                    aligned_count = 0;
                    why.clear();
                    Vec::new()
                } else if calibrated_pair {
                    let mut ranked = fuse_modalities(&vec_ids, &ids);
                    let rescued = recover_objects(&mut ranked, &text_reserve, &reserve);
                    reasons(&mut why, &rescued, "主体候选");
                    weak = weak.saturating_sub(rescued.len());
                    ranked
                } else {
                    rrf_merge(&vec_ids, &ids, 60.)
                }
            } else {
                vec_ids
            };
            let mut vec_ids = vec_ids;
            if !explicit && !text.is_empty() {
                let exact = db.subject_hits(&text, &scope)?;
                if !exact.is_empty() {
                    reasons(&mut why, &exact, "主体或内容分类");
                    let set: HashSet<_> = exact.iter().collect();
                    let existing: HashSet<_> = vec_ids.iter().cloned().collect();
                    vec_ids.sort_by_key(|id| !set.contains(id));
                    let offset = vec_ids.iter().take_while(|id| set.contains(id)).count();
                    vec_ids.splice(offset..offset, exact.into_iter().filter(|id| !existing.contains(id)));
                }
            }
            let ranked = if let Some(id) = style {
                let style_ids = db.facet_hits(&id, &scope,&facet)?;
                let label=match facet.as_str(){"subject"=>"相似主体","composition"=>"相似构图","materials"=>"相似材质","palette"=>"相似配色",_=>"风格属性"};
                reasons(&mut why, &style_ids, label);
                if style_ids.is_empty() && vec_ids.is_empty(){notice=Some("该维度暂无匹配，请检查参考素材与候选的识别属性".into())}
                rrf_merge(&style_ids, &vec_ids, 60.)
            } else if !explicit && !semantic {
                db.rank_hybrid(&text, &scope, &vec_ids, &mut why)?
            } else {
                vec_ids
            };
            let mut res = db.query_layout_with_ranked_ids(&q, Some(&ranked))?;
            for it in &res.items {
                why.entry(it.id.clone()).or_default().extend(labels.clone())
            }
            res.total_count = res.items.len() as u64;
            res.elapsed_ms = start.elapsed().as_millis() as u64;
            let lexical_count=why.values().filter(|row|row.iter().any(|s|matches!(s.as_str(),"关键词 / OCR"|"分词 / 同义词"|"待审核建议"|"分组匹配"))).count();
            let diag=serde_json::json!({"scope":scope.len(),"weak":weak,"filtered":ranked.len().saturating_sub(res.items.len()),"vector":vector_count,"aligned":aligned_count,"lexical":lexical_count,"candidates":ranked.len(),"reranked":false});
            Ok((res, notice, why, parsed_filters,Some(diag)))
        }).await.map_err(|e| e.to_string())??;
        if rerank && result.items.len() > 1 {
            let ids = result
                .items
                .iter()
                .take(50)
                .map(|x| x.id.clone())
                .collect::<Vec<_>>();
            match super::tools::rerank(
                self.scoped_db(Some(&db_id))?.as_ref(),
                &cfg,
                &query_text,
                &ids,
            )
            .await
            {
                Ok(order) => {
                    let mut head = result.items[..ids.len()].to_vec();
                    for (slot, i) in order.into_iter().enumerate() {
                        head[slot] = result.items[i].clone();
                        why.entry(head[slot].id.clone())
                            .or_default()
                            .push("本机模型重排".into());
                    }
                    result.items[..ids.len()].clone_from_slice(&head);
                    if let Some(d) = diagnostics.as_mut() {
                        d["reranked"] = true.into()
                    }
                }
                Err(e) => notice = Some(format!("本机重排不可用，沿用字段排序。{e}")),
            }
        }
        result.elapsed_ms = start.elapsed().as_millis() as u64;
        Ok((result, notice, why, filters, diagnostics))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn subject_lookup_is_scoped_bilingual_and_handles_legacy_json() {
        let tmp = tempfile::tempdir().unwrap();
        let (db, _) = VaultDb::open_or_create(tmp.path(), None).unwrap();
        db.connection().unwrap().execute_batch(r#"
            INSERT INTO entries(id,source_id,storage_mode,kind,title,ext,created_at,updated_at)
            VALUES ('a','','indexed','asset','1','png','',''),('b','','indexed','asset','2','png','','');
            INSERT INTO entry_ai_index(entry_id,structured_json,updated_at) VALUES
            ('a','{"subject":"帆船","subjectEn":"Sailboat","contentClass":"交通"}',''),
            ('b','invalid','');
        "#).unwrap();
        let scope = HashSet::from(["a".to_string(), "b".to_string()]);
        for term in ["帆船", "SAILBOAT", "交通"] {
            assert_eq!(db.subject_hits(term, &scope).unwrap(), ["a"]);
            assert!(db.subject_hits(term, &HashSet::new()).unwrap().is_empty());
        }
        assert!(db.subject_hits("船", &scope).unwrap().is_empty());
    }

    #[test]
    fn segmented_design_terms_isolate_ocr_colors_and_facets() {
        let tmp = tempfile::tempdir().unwrap();
        let (db, _) = VaultDb::open_or_create(tmp.path(), None).unwrap();
        db.connection()
            .unwrap()
            .execute_batch(
                r#"
            INSERT INTO entries(id,source_id,storage_mode,kind,title,ext,created_at,updated_at)
               VALUES ('a','','indexed','asset','室内','png','',''),
                      ('b','','indexed','asset','文档','png','',''),
                      ('c','','indexed','asset','海报','png','','');
            INSERT INTO entry_ai_index(entry_id,caption,ocr_text,structured_json,updated_at) VALUES
                ('a','客厅 实木 sofa','','{"materials":["木质"],"subject":"沙发"}',''),
                ('b','','木质客厅','{"subject":"沙发"}',''),
                ('c','沙发','','{"materials":"木质"}','');
            INSERT INTO entries_ai_fts(entry_id,cjk_tokens) VALUES
                ('a','客厅 实木 sofa'),('b','木质 质客 客厅'),('c','沙发');
            INSERT INTO entry_colors VALUES('b',0,0.99,0,0,1),('c',0,0.98,0,0,1),('a',0,0.11,0,0,1);
            "#,
            )
            .unwrap();
        let scope = HashSet::from(["a".into(), "b".into(), "c".into()]);
        let search = |q| db.rank_hybrid(q, &scope, &[], &mut HashMap::new()).unwrap();
        assert_eq!(search("木质客厅")[0], "a");
        assert_eq!(search("文字包含木质客厅"), ["b"]);
        assert!(search("沙发").contains(&"a".to_string()));
        assert!(search("白色沙发").contains(&"a".to_string()));
        assert_eq!(search("白色").len(), 2);
        assert_eq!(db.facet_hits("a", &scope, "subject").unwrap(), ["b"]);
        assert_eq!(db.facet_hits("a", &scope, "materials").unwrap(), ["c"]);
        assert_eq!(db.facet_hits("b", &scope, "palette").unwrap(), ["c"]);
        assert!(
            db.facet_hits("a", &scope, "composition")
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn recovery_requires_a_close_visual_or_cross_channel_hit() {
        let mut ids = vec!["0".into()];
        let hits: Vec<_> = (0..8)
            .map(|n| (n.to_string(), if n == 7 { 0.3 } else { 0.66 }))
            .collect();
        recover_objects(&mut ids, &["6".into(), "7".into()], &hits);
        assert_eq!(ids, ["0", "1", "2", "3", "4", "6"]);
    }

    #[test]
    fn focused_visual_hits_outrank_diffuse_text_without_duplicates() {
        let text = ["a", "b", "c", "d"].map(String::from);
        assert_eq!(fuse_modalities(&text, &["d".into()]), ["d", "a", "b", "c"]);
        assert_eq!(fuse_modalities(&text, &[]), text);
    }

    #[test]
    fn calibrated_search_rejects_weak_clusters_but_preserves_custom_scales() {
        let hits = vec![("a".into(), 0.65), ("b".into(), 0.649)];
        assert!(calibrated_ids(hits.clone(), "x:embeddinggemma-2-q8-local", true).is_empty());
        assert_eq!(calibrated_ids(hits, "custom", true).len(), 2);
        assert!(
            calibrated_ids(
                vec![("a".into(), 0.41)],
                "x:text-embedding-qwen3-embedding-0.6b",
                false
            )
            .is_empty()
        );
    }

    #[test]
    fn semantic_cutoff_keeps_close_neighbors_and_drops_the_weak_tail() {
        let ids = |scores: &[f32]| {
            semantic_ids(
                scores
                    .iter()
                    .enumerate()
                    .map(|(i, &s)| (i.to_string(), s))
                    .collect(),
                0.08,
            )
        };
        assert!(ids(&[]).is_empty());
        assert_eq!(ids(&[0.6]), ["0"]);
        assert_eq!(ids(&[0.82, 0.81, 0.78, 0.77]), ["0", "1", "2", "3"]);
        assert_eq!(ids(&[0.82, 0.75, 0.46, 0.44, 0.39]), ["0", "1"]);
        assert_eq!(ids(&[0.66, 0.45]), ["0"]);
    }

    #[test]
    fn hybrid_promotes_exact_metadata_over_a_shared_ocr_and_vector_hit() {
        let tmp = tempfile::tempdir().unwrap();
        let (db, _) = VaultDb::open_or_create(tmp.path(), None).unwrap();
        db.connection().unwrap().execute_batch(
            "INSERT INTO entries(id,source_id,storage_mode,kind,title,ext,created_at,updated_at)
               VALUES ('a','','indexed','asset','截图','png','',''),
                      ('b','','indexed','asset','海报.png','png','',''),
                      ('c','','indexed','asset','宣传','png','',''),
                      ('d','','indexed','asset','海报','png','','');
             INSERT INTO entry_tags(entry_id,tag) VALUES ('c','海报');
             INSERT INTO entries_ai_fts(entry_id,cjk_tokens)
               VALUES ('a','海报'),('b','海报'),('c','海报'),('d','海报');"
        ).unwrap();
        let scope = HashSet::from(["a".into(), "b".into(), "c".into()]);
        let mut why = HashMap::new();
        let ids = db
            .rank_hybrid("海报", &scope, &["a".into()], &mut why)
            .unwrap();
        assert_eq!(ids, ["c", "b", "a"]);
        assert_eq!(why["b"].len(), 2);
        assert_eq!(why["a"], ["关键词 / OCR"]);
        assert!(!why.contains_key("d"));
    }

    #[test]
    fn scope_precedes_both_top_k_limits() {
        let tmp = tempfile::tempdir().unwrap();
        let (db, _) = VaultDb::open_or_create(tmp.path(), None).unwrap();
        let mut idx = VaultVectorIndex::new("model".into(), 2);
        {
            let mut c = db.connection().unwrap();
            let tx = c.transaction().unwrap();
            for i in 0..1001 {
                tx.execute(
                    "INSERT INTO entries_ai_fts(entry_id,cjk_tokens) VALUES(?,'logo')",
                    [i.to_string()],
                )
                .unwrap();
                idx.upsert(i.to_string(), "model", &[1., 0.]);
            }
            tx.execute(
                "INSERT INTO entries_fts(entry_id,path_tokens) VALUES('file','logo')",
                [],
            )
            .unwrap();
            tx.commit().unwrap();
        }
        let scope = HashSet::from(["1000".to_string(), "file".to_string()]);
        let r = db.ranked_keywords("logo", &scope).unwrap();
        assert_eq!(r, ["1000", "file"]);
        assert_eq!(
            idx.search_filtered(&[1., 0.], 1, 0.2, Some(&scope), None)[0].0,
            "1000"
        );
    }
    #[test]
    fn chips_identify_only_consumed_utf16_ranges_and_respect_manual_facets() {
        let source = "📁PSD攻略/蓝色横版  .PSD psd 1920×1080";
        let mut q = AssetVaultQuery {
            query: Some(source.into()),
            search_mode: Some("hybrid".into()),
            aspect_filter: Some("square".into()),
            ..Default::default()
        };
        let chips = query_filters(&mut q);
        let utf16: Vec<u16> = source.encode_utf16().collect();
        assert_eq!(chips.len(), 3);
        let ranges = &chips.iter().find(|p| p.kind == "format").unwrap().ranges;
        let matched: Vec<_> = ranges
            .iter()
            .map(|&(a, b)| String::from_utf16(&utf16[a..b]).unwrap())
            .collect();
        assert_eq!(matched, [".PSD", "psd"]);
        assert_eq!(q.query.as_deref(), Some("📁PSD攻略/蓝色横版"));
        assert_eq!(q.aspect_filter.as_deref(), Some("square"));
    }
    #[test]
    fn hybrid_parses_design_filters_while_keyword_keeps_literal_text() {
        let mut q = AssetVaultQuery {
            query: Some("蓝色横版 海报 PSD 1920x1080".into()),
            ..Default::default()
        };
        assert!(query_filters(&mut q).is_empty());
        q.search_mode = Some("hybrid".into());
        assert_eq!(query_filters(&mut q).len(), 4);
        assert_eq!(q.query.as_deref(), Some("蓝色 海报"));
        assert_eq!(q.min_height_px, Some(1080));
        assert_eq!(q.aspect_filter.as_deref(), Some("landscape"));
    }
}
