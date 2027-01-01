//! Real model checks use only fixed synthetic test images and allowlisted loopback endpoints.
use super::super::{
    lmstudio,
    storage::{embedding_input, image_service, signature},
};
use super::fixtures::{MODEL_IDS, TEXT_QUERIES, VISION_TERMS, image_jpeg, revision};
use super::{Fixture, Report, ranked, save, show};
use crate::shared::protocol::{AssetAiConfig, AssetVaultQuery};
use serde_json::json;
use std::time::{Duration, Instant};

fn safe_text(text: &str, cfg: &AssetAiConfig, max: usize) -> String {
    let mut s = text.to_owned();
    for sensitive in [
        &cfg.api_key,
        &cfg.image_api_key,
        &cfg.endpoint,
        &cfg.image_endpoint,
    ] {
        if !sensitive.is_empty() {
            s = s.replace(sensitive, "[已隐藏]");
        }
    }
    s.chars().filter(|c| !c.is_control()).take(max).collect()
}
fn error(reason: &str) -> String {
    // Raw transport/server errors may contain configured host paths or tokens.
    if reason.contains("超时") || reason.to_lowercase().contains("timeout") {
        "本机请求超时".into()
    } else if reason.contains("错误") || reason.contains("返回") || reason.contains("JSON") {
        "本机模型返回无效结果".into()
    } else {
        "模型请求或保存失败；请检查本机服务和模型".into()
    }
}
fn skip(report: &mut Report, id: &str, title: &str, why: &str) {
    report.push(
        id,
        "真实模型",
        title,
        Instant::now(),
        "已配置对应能力",
        "skip",
        why.into(),
        None,
    );
}

pub(super) async fn run_live(report: &mut Report, mut cfg: AssetAiConfig) -> Result<(), String> {
    cfg.organize_mode = "search".into();
    cfg.auto_index = false;
    cfg.auto_index_vault_id = None;
    cfg.auto_start_lm_studio = false;
    let f = Fixture::create(cfg.clone(), true).map_err(|_| "无法创建临时模型测试库")?;
    // Prefer the normal lightweight model for a bounded test; otherwise use the full model.
    let (vision, tier) = if !cfg.light_vision_model.is_empty() {
        (cfg.light_vision_model.clone(), "l1")
    } else {
        (cfg.full_vision_model.clone(), "l2")
    };
    report.metrics["visionModel"] = json!(safe_text(&vision, &cfg, 120));
    report.metrics["textModel"] = json!(safe_text(&cfg.embedding_model, &cfg, 120));
    report.metrics["imageModel"] = json!(safe_text(&cfg.image_model, &cfg, 120));
    report.metrics["imageEmbeddingProtocol"] = json!(cfg.image_embedding_protocol);
    report.metrics["imageQueryPrefixApplied"] = json!(if cfg.image_query_prefix.is_empty() {"未配置"} else {"已配置"});
    let mut vision_ok = 0usize;
    if vision.is_empty() {
        skip(report, "vision-config", "视觉识别", "未配置视觉模型");
    } else {
        let taxonomy =
            f.db.get_taxonomy_context()
                .map_err(|_| "临时词表读取失败")?;
        let mut service_failed = false;
        for (i, id) in MODEL_IDS.iter().enumerate() {
            let start = Instant::now();
            let (expected, terms) = VISION_TERMS[i];
            let cid = format!("vision-{id}");
            let title = format!("合成素材视觉识别：{id}");
            if service_failed {
                report.push(
                    &cid,
                    "真实模型",
                    &title,
                    start,
                    expected,
                    "fail",
                    "前一项请求失败，为避免连续阻塞未继续调用".into(),
                    None,
                );
                continue;
            }
            let jpg = image_jpeg(id).map_err(|_| "合成图片生成失败")?;
            let neutral = format!("素材{:02}.png", i + 1);
            let result = tokio::time::timeout(
                Duration::from_secs(35),
                lmstudio::analyze_thumbnail(
                    &cfg.endpoint,
                    &cfg.api_key,
                    &vision,
                    tier,
                    &jpg,
                    &neutral,
                    &[],
                    &taxonomy,
                    false,
                    cfg.max_tags_per_entry,
                ),
            )
            .await;
            match result {
                Ok(Ok(a)) => {
                    let summary = format!("{} {}", a.caption, a.structured).to_lowercase();
                    let passed =
                        !a.caption.trim().is_empty() && terms.iter().any(|s| summary.contains(s));
                    let cap = safe_text(&a.caption, &cfg, 400);
                    let stored = save(&f.db, id, &a, &cfg, tier).is_ok();
                    if stored {
                        vision_ok += 1;
                    }
                    report.push(
                        &cid,
                        "真实模型",
                        &title,
                        start,
                        expected,
                        if passed && stored { "pass" } else { "fail" },
                        cap,
                        Some(if stored {
                            "已通过实际 AI 持久化入口保存识别结果到临时库".into()
                        } else {
                            "临时库识别结果保存失败".into()
                        }),
                    );
                }
                Ok(Err(e)) => {
                    service_failed = true;
                    report.push(
                        &cid,
                        "真实模型",
                        &title,
                        start,
                        expected,
                        "fail",
                        error(&e),
                        None,
                    );
                }
                Err(_) => {
                    service_failed = true;
                    report.push(
                        &cid,
                        "真实模型",
                        &title,
                        start,
                        expected,
                        "fail",
                        "本机请求超过 35 秒".into(),
                        None,
                    );
                }
            }
        }
    }
    report.metrics["visionStored"] = json!(vision_ok);
    // Distinguish end-to-end generated descriptions from fixed ground truth. If any
    // vision call failed, testing on partially missing captions is not comparable.
    let generated = vision_ok == MODEL_IDS.len();
    if !generated {
        let truth = [
            "深蓝色背景与金色细飘带，超宽会议主视觉",
            "暖色实木椅子，米色客厅家具设计",
            "红色圆形图案，抽象极简海报",
        ];
        // Save via the same persistence path; this is explicit ground-truth fallback,
        // not a fabricated model result, and it never changes vision case failures.
        for (id, caption) in MODEL_IDS.iter().zip(truth) {
            let a = lmstudio::parse_ai_json_response(&json!({"caption":caption}).to_string())
                .map_err(|_| "固定描述无效")?;
            save(&f.db, id, &a, &cfg, tier).map_err(|_| "固定描述保存失败")?;
        }
    }
    report.metrics["textCorpus"] = json!(if generated {
        "真实视觉描述"
    } else {
        "固定人工真值描述"
    });
    if cfg.embedding_model.is_empty() {
        skip(report, "text-config", "文本语义检索", "未配置文本向量模型");
    } else {
        let start = Instant::now();
        let inputs = {
            let c = f.db.connection().map_err(|_| "临时库读取失败")?;
            MODEL_IDS
                .iter()
                .map(|id| embedding_input(&c, id, cfg.compact_text))
                .collect::<Result<Vec<_>, _>>()
                .map_err(|_| "临时文本准备失败")?
        };
        let embedded = tokio::time::timeout(
            Duration::from_secs(25),
            lmstudio::embed_texts(&cfg.endpoint, &cfg.api_key, &cfg.embedding_model, &inputs),
        )
        .await;
        let written = match embedded {
            Ok(Ok(vecs)) => {
                let dims = vecs.first().map_or(0, Vec::len);
                report.metrics["textDimensions"] = json!(dims);
                let result = if vecs.len() == MODEL_IDS.len() {
                    MODEL_IDS
                        .iter()
                        .zip(inputs.iter())
                        .zip(vecs.iter())
                        .try_for_each(|((id, input), v)| {
                            f.db.save_vector(
                                id,
                                "text",
                                &signature(&cfg, "text"),
                                &revision(&f.db, id)?,
                                input,
                                v,
                            )
                        })
                } else {
                    Err("向量数量不符".into())
                };
                match result {
                    Ok(()) => {
                        report.push(
                            "text-index",
                            "真实模型",
                            "实际文本嵌入并写入索引",
                            start,
                            "3 项、非零维向量",
                            "pass",
                            format!("3 项 {dims} 维"),
                            None,
                        );
                        true
                    }
                    Err(_) => {
                        report.push(
                            "text-index",
                            "真实模型",
                            "实际文本嵌入并写入索引",
                            start,
                            "3 项有效向量",
                            "fail",
                            "索引保存或向量数量无效".into(),
                            None,
                        );
                        false
                    }
                }
            }
            Ok(Err(e)) => {
                report.push(
                    "text-index",
                    "真实模型",
                    "实际文本嵌入并写入索引",
                    start,
                    "3 项有效向量",
                    "fail",
                    error(&e),
                    None,
                );
                false
            }
            Err(_) => {
                report.push(
                    "text-index",
                    "真实模型",
                    "实际文本嵌入并写入索引",
                    start,
                    "3 项有效向量",
                    "fail",
                    "本机请求超过 25 秒".into(),
                    None,
                );
                false
            }
        };
        let mut top = 0usize;
        let mut failures = 0usize;
        for (i, (query, expected)) in TEXT_QUERIES.iter().enumerate() {
            let start = Instant::now();
            let id = format!("text-rank-{}", i + 1);
            let title = format!("纯语义检索：{query}");
            if !written {
                report.push(
                    &id,
                    "真实模型",
                    &title,
                    start,
                    expected,
                    "fail",
                    "索引未成功，无法验证检索".into(),
                    None,
                );
                continue;
            }
            if failures > 0 {
                report.push(
                    &id,
                    "真实模型",
                    &title,
                    start,
                    expected,
                    "fail",
                    "前一项查询服务失败，未继续调用".into(),
                    None,
                );
                continue;
            }
            match ranked(&f, query, "semantic").await {
                Ok((ids, diag, notice)) => {
                    let has_vector = diag
                        .as_ref()
                        .and_then(|d| d["vector"].as_u64())
                        .unwrap_or_default()
                        > 0;
                    // If the ranking fell back to ordinary keywords, it is not a semantic pass.
                    let passed = has_vector && ids.first().is_some_and(|r| r == expected);
                    if passed {
                        top += 1;
                    }
                    if !has_vector && notice.is_some() {
                        failures += 1;
                    }
                    report.push(
                        &id,
                        "真实模型",
                        &title,
                        start,
                        expected,
                        if passed { "pass" } else { "fail" },
                        show(&ids),
                        Some(format!(
                            "向量实际参与：{}；描述来源：{}",
                            has_vector,
                            if generated {
                                "真实视觉模型"
                            } else {
                                "固定真值"
                            }
                        )),
                    );
                }
                Err(_) => {
                    failures += 1;
                    report.push(
                        &id,
                        "真实模型",
                        &title,
                        start,
                        expected,
                        "fail",
                        "实际语义检索调用失败".into(),
                        None,
                    );
                }
            }
        }
        report.metrics["textTop1"] = json!(top);
        report.metrics["textQueries"] = json!(TEXT_QUERIES.len());
        // One real hybrid query combining exact known dimensions and model output.
        let start = Instant::now();
        if written {
            match ranked(&f, "3840x960 png 蓝色", "hybrid").await {
                Ok((ids, d, _)) => {
                    let filtered = ids.len() == 1 && ids[0] == "banner-wide";
                    report.push(
                        "text-size-hybrid",
                        "真实模型",
                        "智能混合：精确尺寸与色彩",
                        start,
                        "只有 3840×960 蓝色会议背景",
                        if filtered { "pass" } else { "fail" },
                        show(&ids),
                        Some(format!(
                            "向量候选 {}",
                            d.as_ref()
                                .and_then(|x| x["vector"].as_u64())
                                .unwrap_or_default()
                        )),
                    );
                }
                Err(_) => report.push(
                    "text-size-hybrid",
                    "真实模型",
                    "智能混合：精确尺寸与色彩",
                    start,
                    "只有 3840×960 蓝色会议背景",
                    "fail",
                    "实际查询失败".into(),
                    None,
                ),
            }
        } else {
            report.push(
                "text-size-hybrid",
                "真实模型",
                "智能混合：精确尺寸与色彩",
                start,
                "只有 3840×960 蓝色会议背景",
                "fail",
                "索引未成功，无法验证检索".into(),
                None,
            );
        }
    }
    if cfg.image_model.is_empty() {
        skip(
            report,
            "image-config",
            "图片向量与图文检索",
            "未配置图片向量模型；不把文本向量当作图片向量",
        );
    } else {
        let start = Instant::now();
        let (ep, key) = image_service(&cfg);
        let mut written = 0;
        for id in MODEL_IDS {
            let jpg = image_jpeg(id).map_err(|_| "合成图片生成失败")?;
            match tokio::time::timeout(
                Duration::from_secs(25),
                lmstudio::embed_image(ep, key, &cfg.image_model, &jpg, cfg.image_embedding_protocol),
            )
            .await
            {
                Ok(Ok(v)) => {
                    if f.db
                        .save_vector(
                            id,
                            "image",
                            &signature(&cfg, "image"),
                            &revision(&f.db, id).map_err(|_| "临时素材不存在")?,
                            &jpg,
                            &v,
                        )
                        .is_ok()
                    {
                        written += 1;
                    } else {
                        break;
                    }
                }
                _ => break,
            }
        }
        report.push(
            "image-index",
            "真实模型",
            "图片嵌入与索引",
            start,
            "3 项图片向量",
            if written == 3 { "pass" } else { "fail" },
            format!("实际完成 {written} 项"),
            None,
        );
        let start = Instant::now();
        if written == 3 {
            let q = AssetVaultQuery {
                reference_image_base64: Some(
                    image_jpeg("banner-wide").map_err(|_| "图片生成失败")?,
                ),
                ..Default::default()
            };
            match f.manager.search(f.db.clone(), q).await {
                Ok((res, _, _, _, diag)) => {
                    let ids = res.items.into_iter().map(|x| x.id).collect::<Vec<_>>();
                    let passed = ids.first().is_some_and(|id| id == "banner-wide")
                        && diag
                            .as_ref()
                            .and_then(|v| v["vector"].as_u64())
                            .unwrap_or_default()
                            > 0;
                    report.push(
                        "image-rank",
                        "真实模型",
                        "以图检索同一合成素材",
                        start,
                        "banner-wide 位于第一",
                        if passed { "pass" } else { "fail" },
                        show(&ids),
                        None,
                    );
                }
                Err(_) => report.push(
                    "image-rank",
                    "真实模型",
                    "以图检索同一合成素材",
                    start,
                    "banner-wide 位于第一",
                    "fail",
                    "以图检索失败".into(),
                    None,
                ),
            }
            if cfg.image_text_search {
                let start = Instant::now();
                match ranked(&f, "蓝色背景金色飘带", "semantic").await {
                    Ok((ids, d, _)) => {
                        let has = d
                            .as_ref()
                            .and_then(|v| v["aligned"].as_u64())
                            .unwrap_or_default()
                            > 0;
                        report.push(
                            "cross-rank",
                            "真实模型",
                            "图文跨模态实际参与",
                            start,
                            "图文向量参与且 banner-wide 第一",
                            if has && ids.first().is_some_and(|id| id == "banner-wide") {
                                "pass"
                            } else {
                                "fail"
                            },
                            show(&ids),
                            Some(format!("图文候选实际参与：{has}")),
                        );
                    }
                    Err(_) => report.push(
                        "cross-rank",
                        "真实模型",
                        "图文跨模态实际参与",
                        start,
                        "图文向量参与且 banner-wide 第一",
                        "fail",
                        "图文检索失败".into(),
                        None,
                    ),
                }
            } else {
                skip(
                    report,
                    "cross-config",
                    "图文跨模态检索",
                    "未启用图片模型图文对齐",
                );
            }
        } else {
            report.push(
                "image-rank",
                "真实模型",
                "以图检索同一合成素材",
                start,
                "banner-wide 位于第一",
                "fail",
                "图片索引不完整".into(),
                None,
            );
        }
    }
    Ok(())
}
