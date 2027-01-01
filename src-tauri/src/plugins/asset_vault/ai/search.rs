use super::super::db::{QueryLayoutResult, VaultDb, escape_fts_query};
use super::{
    AiIndexManager, lmstudio,
    storage::{digest, err, image_service, signature},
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
type SearchResult = (QueryLayoutResult, Option<String>, Reasons, Vec<ParsedFilter>);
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
                let ranges = text.match_indices(word).map(|(i, w)| as_range(i, w)).collect();
                // Equal byte length keeps offsets valid after masking consumed Chinese phrases.
                text = text.replace(word, &" ".repeat(word.len()));
                labels.push(ParsedFilter { kind: "aspect", label: word.into(), ranges });
                break;
            }
        }
    }
    if q.color_hex.is_none() {
        for (word, hex) in [
            ("蓝色", "#3275cf"),
            ("红色", "#df3939"),
            ("绿色", "#40a456"),
            ("黄色", "#f3d24c"),
            ("橙色", "#ed862d"),
            ("紫色", "#8e52c3"),
            ("粉色", "#f7a8ba"),
            ("黑色", "#111111"),
            ("白色", "#fafafa"),
            ("米白", "#f5efdb"),
            ("灰色", "#909090"),
        ] {
            if text.contains(word) {
                q.color_hex = Some(hex.into());
                let ranges = text.match_indices(word).map(|(i, w)| as_range(i, w)).collect();
                // Equal byte length keeps offsets valid after masking consumed Chinese phrases.
                text = text.replace(word, &" ".repeat(word.len()));
                labels.push(ParsedFilter { kind: "color", label: word.into(), ranges });
                break;
            }
        }
    }
    let mut terms = Vec::new();
    for word in text.split_whitespace() {
        let w = word.to_lowercase();
        let format = w.trim_start_matches('.');
        let offset = word.as_ptr() as usize - text.as_ptr() as usize;
        if let Some(existing) = labels.iter_mut().find(|f| f.kind == "format" && f.label == format) {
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
            labels.push(ParsedFilter { kind: "format", label: format.into(), ranges: vec![as_range(offset, word)] });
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
                labels.push(ParsedFilter { kind: "size", label: word.into(), ranges: vec![as_range(offset, word)] });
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
    fn style_hits(&self, id: &str, scope: &HashSet<String>) -> Result<Vec<String>, String> {
        let c = self.connection()?;
        let mut stmt=c.prepare("WITH features AS (
            SELECT a.entry_id,j.key,j.value FROM entry_ai_index a, json_each(CASE WHEN json_valid(a.structured_json) THEN a.structured_json ELSE '{}' END) j
            WHERE j.key IN ('style','styles','mood','materials','composition','lighting','typography') AND j.value NOT IN ('','[]','{}'))
          SELECT b.entry_id FROM features a JOIN features b ON a.key=b.key AND a.value=b.value
          WHERE a.entry_id=?1 AND b.entry_id!=?1 GROUP BY b.entry_id ORDER BY sum(CASE WHEN a.key='style' THEN 3 ELSE 1 END) DESC,b.entry_id").map_err(err)?;
        let mut ids = Vec::new();
        for id in stmt
            .query_map([id], |r| r.get::<_, String>(0))
            .map_err(err)?
        {
            let id = id.map_err(err)?;
            if scope.contains(&id) {
                ids.push(id)
            }
            if ids.len() == 500 {
                break;
            }
        }
        Ok(ids)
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
        let cache_key = digest(format!("{}:{image}:{}", idx.model_sig, input));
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
                lmstudio::embed_image(ep, key, model, input).await?
            } else {
                let (endpoint, key) = if idx.model_sig.starts_with("image-") {
                    image_service(cfg)
                } else {
                    (cfg.endpoint.as_str(), cfg.api_key.as_str())
                };
                lmstudio::embed_texts(endpoint, key, model, &[input.to_owned()])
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
    async fn index(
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
        let labels: Vec<String> = parsed_filters.iter().map(|f| f.label.clone()).collect();
        let cfg = self.get_config();
        let image = q.reference_image_base64.take();
        let style = q.style_similar_to_entry_id.take();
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
        let idx = self.index(&db, kind, &cfg, use_ai && enabled).await?;
        let images = self.index(&db, "image", &cfg, cross).await?;
        if !use_ai || (!explicit && idx.is_empty() && images.is_empty()) {
            if use_ai {
                notice = Some(if !enabled && !cross {
                    "未配置搜索模型，已使用本地全文搜索".into()
                } else {
                    "当前模型暂无向量，已使用本地全文搜索".into()
                })
            }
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
            return Ok((res, notice, map, parsed_filters));
        }
        if !idx.is_empty() && idx.model_sig != signature(&cfg, kind) {
            notice = Some("新模型索引尚未覆盖原有数量，正在使用原模型检索".into())
        }
        let primary = async {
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
            if !explicit {
                let mut res = tokio::task::spawn_blocking(move || db.query_layout(&q))
                    .await
                    .map_err(|e| e.to_string())??;
                res.elapsed_ms = start.elapsed().as_millis() as u64;
                return Ok((res, notice, HashMap::new(), parsed_filters));
            }
        }
        q.query = None;
        tokio::task::spawn_blocking(move || {
            let scope = db.search_scope(&q)?;
            let mut why = HashMap::new();
            let vec_ids = vector
                .map(|v| {
                    idx.search_filtered(
                        &v,
                        if explicit { 500 } else { 1000 },
                        if explicit { 0.25 } else { 0.22 },
                        Some(&scope),
                        reference.as_deref(),
                    )
                    .into_iter()
                    .map(|(id, _)| id)
                    .collect::<Vec<_>>()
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
            let vec_ids = if let Some(aligned) = aligned {
                let ids = images
                    .search_filtered(&aligned, 1000, 0.15, Some(&scope), None)
                    .into_iter()
                    .map(|(id, _)| id)
                    .collect::<Vec<_>>();
                reasons(&mut why, &ids, "图文相似");
                rrf_merge(&vec_ids, &ids, 60.)
            } else {
                vec_ids
            };
            let ranked = if let Some(id) = style {
                let style_ids = db.style_hits(&id, &scope)?;
                reasons(&mut why, &style_ids, "风格属性");
                rrf_merge(&style_ids, &vec_ids, 60.)
            } else if !explicit && !semantic {
                let words = db.ranked_keywords(&text, &scope)?;
                reasons(&mut why, &words, "关键词 / OCR");
                rrf_merge(&words, &vec_ids, 60.)
            } else {
                vec_ids
            };
            let mut res = db.query_layout_with_ranked_ids(&q, Some(&ranked))?;
            for it in &res.items {
                why.entry(it.id.clone()).or_default().extend(labels.clone())
            }
            res.total_count = res.items.len() as u64;
            res.elapsed_ms = start.elapsed().as_millis() as u64;
            Ok((res, notice, why, parsed_filters))
        })
        .await
        .map_err(|e| e.to_string())?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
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
            query: Some(source.into()), search_mode: Some("hybrid".into()),
            aspect_filter: Some("square".into()), ..Default::default()
        };
        let chips = query_filters(&mut q);
        let utf16: Vec<u16> = source.encode_utf16().collect();
        assert_eq!(chips.len(), 3);
        let ranges = &chips.iter().find(|p| p.kind == "format").unwrap().ranges;
        let matched: Vec<_> = ranges.iter().map(|&(a,b)| String::from_utf16(&utf16[a..b]).unwrap()).collect();
        assert_eq!(matched, [".PSD", "psd"]);
        assert_eq!(q.query.as_deref(), Some("📁PSD攻略/ 横版"));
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
        assert_eq!(q.query.as_deref(), Some("海报"));
        assert_eq!(q.min_height_px, Some(1080));
        assert_eq!(q.aspect_filter.as_deref(), Some("landscape"));
    }
}
