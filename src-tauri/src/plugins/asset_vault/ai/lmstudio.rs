//! OpenAI-compatible LM Studio HTTP client for vision tagging, OCR, and embeddings.
//! Reuses `managed_apps` for executable/CLI discovery and optional local server startup.

use std::io::Cursor;
use std::process::Command;
use std::time::Duration;

use base64::Engine as _;
use serde_json::{Value, json};

use crate::core::managed_apps;
use crate::shared::protocol::AssetAiProbeResponse;

use super::db_ext::{AiAnalysisOutput, AiTagSuggestion, TaxonomyContext};

pub fn validate_endpoint(endpoint: &str) -> Result<reqwest::Url, String> {
    let trimmed = endpoint.trim().trim_end_matches('/');
    let url = reqwest::Url::parse(trimmed).map_err(|_| "模型服务地址无效".to_string())?;
    let local_http = url.scheme() == "http"
        && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if url.scheme() == "https" || local_http {
        Ok(url)
    } else {
        Err("请使用 HTTPS 或本机地址（localhost / 127.0.0.1）".into())
    }
}

fn build_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| e.to_string())
}

fn is_embedding_model_name(id: &str) -> bool {
    let l = id.to_ascii_lowercase();
    ["embed", "bge", "nomic", "e5-", "m3e", "gte-", "jina", "text-embedding"]
        .iter()
        .any(|k| l.contains(k))
}

fn is_vision_model_name(id: &str) -> bool {
    let l = id.to_ascii_lowercase();
    [
        "vl", "vision", "llava", "minicpm", "gemma-3", "gemma3", "internvl",
        "smolvlm", "pixtral", "moondream", "idefics", "qwen2.5-vl", "qwen3-vl",
    ]
    .iter()
    .any(|k| l.contains(k))
}

/// Attempt to start LM Studio local server via `lms server start` or launching the app.
pub async fn try_start_lmstudio_server() -> Result<(), String> {
    if let Some(cli) = managed_apps::resolve_lmstudio_cli() {
        let cli_clone = cli.clone();
        let status = tokio::task::spawn_blocking(move || {
            let mut cmd = Command::new(cli_clone);
            cmd.args(["server", "start"]);
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
            }
            cmd.status()
        })
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("无法执行 lms CLI：{e}"))?;
        if status.success() {
            return Ok(());
        }
    }
    if let Some(exe) = managed_apps::resolve_lmstudio_executable() {
        tokio::task::spawn_blocking(move || {
            let mut cmd = Command::new(exe);
            let _ = cmd.spawn();
        })
        .await
        .map_err(|e| e.to_string())?;
        return Ok(());
    }
    Err("未检测到已安装的 LM Studio，请在「应用与工具管理」中安装或关联路径".into())
}

pub async fn probe_lmstudio(
    endpoint: &str,
    api_key: &str,
    auto_start: bool,
) -> AssetAiProbeResponse {
    let summary = managed_apps::lmstudio_status_summary();
    let lmstudio_installed = summary
        .get("installed")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let exe_path = summary
        .get("exePath")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);
    let cli_path = summary
        .get("cliPath")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);

    let base = match validate_endpoint(endpoint) {
        Ok(u) => u.as_str().trim_end_matches('/').to_string(),
        Err(e) => {
            return AssetAiProbeResponse {
                lmstudio_installed,
                exe_path,
                cli_path,
                server_reachable: false,
                models: Vec::new(),
                vision_candidates: Vec::new(),
                embedding_candidates: Vec::new(),
                error: Some(e),
            };
        }
    };

    if auto_start && fetch_models(&base, api_key).await.is_err() {
        if try_start_lmstudio_server().await.is_ok() {
            for _ in 0..10 {
                tokio::time::sleep(Duration::from_millis(400)).await;
                if fetch_models(&base, api_key).await.is_ok() {
                    break;
                }
            }
        }
    }

    match fetch_models(&base, api_key).await {
        Ok(models) => {
            let embedding_candidates: Vec<String> = models
                .iter()
                .filter(|m| is_embedding_model_name(m))
                .cloned()
                .collect();
            let mut vision_candidates: Vec<String> = models
                .iter()
                .filter(|m| is_vision_model_name(m))
                .cloned()
                .collect();
            if vision_candidates.is_empty() {
                vision_candidates = models
                    .iter()
                    .filter(|m| !is_embedding_model_name(m))
                    .cloned()
                    .collect();
            }
            AssetAiProbeResponse {
                lmstudio_installed,
                exe_path,
                cli_path,
                server_reachable: true,
                models,
                vision_candidates,
                embedding_candidates,
                error: None,
            }
        }
        Err(e) => AssetAiProbeResponse {
            lmstudio_installed,
            exe_path,
            cli_path,
            server_reachable: false,
            models: Vec::new(),
            vision_candidates: Vec::new(),
            embedding_candidates: Vec::new(),
            error: Some(e),
        },
    }
}

async fn fetch_models(base_url: &str, api_key: &str) -> Result<Vec<String>, String> {
    let client = build_client(8)?;
    let url = format!("{base_url}/models");
    let mut req = client.get(&url);
    if !api_key.trim().is_empty() {
        req = req.bearer_auth(api_key.trim());
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("无法连接 LM Studio 服务：{e}"))?
        .error_for_status()
        .map_err(|e| format!("LM Studio 服务返回错误：{e}"))?
        .json::<Value>()
        .await
        .map_err(|e| format!("解析模型列表失败：{e}"))?;

    let mut out = Vec::new();
    if let Some(arr) = resp.get("data").and_then(Value::as_array) {
        for item in arr {
            if let Some(id) = item.get("id").and_then(Value::as_str) {
                out.push(id.to_string());
            }
        }
    }
    Ok(out)
}

/// Transcode cached WebP thumbnail bytes into JPEG base64 for universal VLM compatibility.
pub fn webp_to_jpeg_base64(webp_bytes: &[u8]) -> Result<String, String> {
    let img = image::load_from_memory(webp_bytes)
        .map_err(|e| format!("解码缩略图 WebP 失败：{e}"))?;
    let rgb = img.to_rgb8();
    let mut buf = Cursor::new(Vec::new());
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 85);
    enc.encode_image(&image::DynamicImage::ImageRgb8(rgb))
        .map_err(|e| format!("编码 JPEG 失败：{e}"))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(buf.into_inner()))
}

fn build_system_prompt(tier: &str, taxonomy: &TaxonomyContext, allow_new_tags: bool, max_tags: u32) -> String {
    let tags_hint = if taxonomy.tags.is_empty() {
        "（暂无）".to_string()
    } else {
        taxonomy.tags.iter().take(120).cloned().collect::<Vec<_>>().join("、")
    };
    let folders_hint = if taxonomy.folders.is_empty() {
        "（暂无）".to_string()
    } else {
        taxonomy
            .folders
            .iter()
            .take(60)
            .map(|(_, n)| n.as_str())
            .collect::<Vec<_>>()
            .join("、")
    };
    let cat_hint = if taxonomy.categories.is_empty() {
        "（暂无）".to_string()
    } else {
        taxonomy.categories.join("、")
    };
    let new_tag_rule = if allow_new_tags {
        "优先原样复用现有标签，同义词、近义词及不同语言的同一概念只保留一个。只选最有检索价值的核心特征，不必凑满数量。现有标签无法表达时最多新增两个简洁中文标签。"
    } else {
        "只能从下方提供的现有标签中选择，不要发明新标签。"
    };

    if tier == "l2" {
        format!(
            "你是专业的设计素材与图片资产管理助手。请仔细分析图片内容，严格只输出一个 JSON 对象，不要输出任何额外解释。\n\
             现有分类：{cat_hint}\n\
             现有文件夹：{folders_hint}\n\
             现有高频标签：{tags_hint}\n\
             要求：\n\
             1. caption：用简洁准确的中文详细描述画面主体、场景、色调、排版与用途（40~120字）。\n\
             2. ocr_text：完整提取图中清晰可见的文字，保留语义，没有文字则返回空字符串。\n\
             3. category：给出最合适的资产分类名称（优先复用现有分类）。\n\
             4. folder：仅当高度匹配现有文件夹时填写文件夹名称，否则留空字符串。\n\
             5. tags：最多 {max_tags} 个标签对象数组，每项为 {{\"name\":\"标签\",\"confidence\":0.0~1.0}}。{new_tag_rule}\n\
             6. attributes：对象 {{\"subject\":\"\",\"style\":\"\",\"mood\":\"\",\"composition\":\"\",\"useCase\":\"\"}}。\n\
             JSON 格式：{{\"caption\":\"\",\"ocr_text\":\"\",\"category\":\"\",\"folder\":\"\",\"tags\":[],\"attributes\":{{}}}}"
        )
    } else {
        format!(
            "你是快速图片资产索引助手。请严格只输出一个 JSON 对象，不要输出任何额外解释。\n\
             现有分类：{cat_hint}\n\
             现有文件夹：{folders_hint}\n\
             现有高频标签：{tags_hint}\n\
             要求：\n\
             1. caption：一句话中文描述图片核心内容（15~40字）。\n\
             2. ocr_text：提取图中最显眼的文字，没有则为空字符串。\n\
             3. category：最合适的分类（优先复用现有分类）。\n\
             4. folder：仅在明确匹配现有文件夹时填写名称，否则为空字符串。\n\
             5. tags：最多 {max_tags} 个标签对象数组，每项为 {{\"name\":\"标签\",\"confidence\":0.0~1.0}}。{new_tag_rule}\n\
             JSON 格式：{{\"caption\":\"\",\"ocr_text\":\"\",\"category\":\"\",\"folder\":\"\",\"tags\":[]}}"
        )
    }
}

/// Strip optional `<think>...</think>` blocks and markdown code fences before JSON parsing.
pub fn parse_ai_json_response(raw: &str) -> Result<AiAnalysisOutput, String> {
    let mut text = raw.trim();
    while let Some(start) = text.find("<think>") {
        if let Some(end_rel) = text[start..].find("</think>") {
            let after = &text[start + end_rel + "</think>".len()..];
            text = after.trim();
        } else {
            break;
        }
    }
    if let Some(fenced) = text.strip_prefix("```json").or_else(|| text.strip_prefix("```")) {
        text = fenced.trim();
        if let Some(end) = text.rfind("```") {
            text = text[..end].trim();
        }
    }
    let slice = if let (Some(l), Some(r)) = (text.find('{'), text.rfind('}')) {
        if r >= l { &text[l..=r] } else { text }
    } else {
        text
    };

    let val: Value = serde_json::from_str(slice)
        .map_err(|e| format!("模型返回的 JSON 无法解析：{e}"))?;

    let caption = val
        .get("caption")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let ocr_text = val
        .get("ocr_text")
        .or_else(|| val.get("ocrText"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let category = val
        .get("category")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    let folder_name = val
        .get("folder")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);

    let mut tags = Vec::new();
    if let Some(arr) = val.get("tags").and_then(Value::as_array) {
        for item in arr {
            if let Some(name) = item.as_str() {
                let n = name.trim();
                if !n.is_empty() {
                    tags.push(AiTagSuggestion {
                        name: n.to_string(),
                        confidence: 0.78,
                    });
                }
            } else if let Some(obj) = item.as_object()
                && let Some(name) = obj.get("name").and_then(Value::as_str)
            {
                let n = name.trim();
                if !n.is_empty() {
                    let conf = obj
                        .get("confidence")
                        .and_then(Value::as_f64)
                        .unwrap_or(0.75) as f32;
                    tags.push(AiTagSuggestion {
                        name: n.to_string(),
                        confidence: conf.clamp(0.0, 1.0),
                    });
                }
            }
        }
    }

    let structured = val
        .get("attributes")
        .cloned()
        .unwrap_or_else(|| json!({}));

    Ok(AiAnalysisOutput {
        caption,
        ocr_text,
        category,
        folder_name,
        tags,
        structured,
    })
}

pub async fn analyze_thumbnail(
    endpoint: &str,
    api_key: &str,
    model: &str,
    tier: &str,
    jpeg_base64: &str,
    title: &str,
    taxonomy: &TaxonomyContext,
    allow_new_tags: bool,
    max_tags: u32,
) -> Result<AiAnalysisOutput, String> {
    let base = validate_endpoint(endpoint)?.as_str().trim_end_matches('/').to_string();
    let client = build_client(120)?;
    let url = format!("{base}/chat/completions");
    let sys_prompt = build_system_prompt(tier, taxonomy, allow_new_tags, max_tags);
    let data_url = format!("data:image/jpeg;base64,{jpeg_base64}");

    let body = json!({
        "model": model,
        "temperature": 0.1,
        "max_tokens": if tier == "l2" { 768 } else { 320 },
        "messages": [
            { "role": "system", "content": sys_prompt },
            {
                "role": "user",
                "content": [
                    { "type": "text", "text": format!("文件名：{title}。请识别图片并输出 JSON。") },
                    { "type": "image_url", "image_url": { "url": data_url } }
                ]
            }
        ]
    });

    let mut req = client.post(&url).json(&body);
    if !api_key.trim().is_empty() {
        req = req.bearer_auth(api_key.trim());
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("视觉模型请求失败：{e}"))?
        .error_for_status()
        .map_err(|e| format!("视觉模型返回错误：{e}"))?
        .json::<Value>()
        .await
        .map_err(|e| format!("解析视觉模型响应失败：{e}"))?;

    let content = resp
        .pointer("/choices/0/message/content")
        .and_then(Value::as_str)
        .ok_or_else(|| "视觉模型未返回文本内容".to_string())?;

    parse_ai_json_response(content)
}

pub async fn embed_texts(
    endpoint: &str,
    api_key: &str,
    model: &str,
    texts: &[String],
) -> Result<Vec<Vec<f32>>, String> {
    if texts.is_empty() {
        return Ok(Vec::new());
    }
    let base = validate_endpoint(endpoint)?.as_str().trim_end_matches('/').to_string();
    let client = build_client(60)?;
    let url = format!("{base}/embeddings");

    let mut req = client.post(&url).json(&json!({
        "model": model,
        "input": texts,
    }));
    if !api_key.trim().is_empty() {
        req = req.bearer_auth(api_key.trim());
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("向量模型请求失败：{e}"))?
        .error_for_status()
        .map_err(|e| format!("向量模型返回错误：{e}"))?
        .json::<Value>()
        .await
        .map_err(|e| format!("解析向量响应失败：{e}"))?;

    let arr = resp
        .get("data")
        .and_then(Value::as_array)
        .ok_or_else(|| "向量响应缺少 data 数组".to_string())?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let vec = item
            .get("embedding")
            .and_then(Value::as_array)
            .ok_or_else(|| "向量条目缺少 embedding".to_string())?
            .iter()
            .map(|v| v.as_f64().unwrap_or(0.0) as f32)
            .collect::<Vec<f32>>();
        out.push(vec);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_json_with_think_block_and_markdown_fence() {
        let raw = r#"<think>先观察一下画面</think>
```json
{
  "caption": "极简风木质客厅室内效果图",
  "ocr_text": "MODERN HOME",
  "category": "室内设计",
  "folder": "客厅灵感",
  "tags": [{"name": "客厅", "confidence": 0.95}, "木质"],
  "attributes": {"style": "极简", "mood": "温暖"}
}
```"#;
        let parsed = parse_ai_json_response(raw).unwrap();
        assert_eq!(parsed.caption, "极简风木质客厅室内效果图");
        assert_eq!(parsed.ocr_text, "MODERN HOME");
        assert_eq!(parsed.category.as_deref(), Some("室内设计"));
        assert_eq!(parsed.folder_name.as_deref(), Some("客厅灵感"));
        assert_eq!(parsed.tags.len(), 2);
        assert_eq!(parsed.tags[0].name, "客厅");
        assert!((parsed.tags[0].confidence - 0.95).abs() < 0.001);
        assert_eq!(parsed.tags[1].name, "木质");
        assert_eq!(parsed.structured["style"], "极简");
    }
}
