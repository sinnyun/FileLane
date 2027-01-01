//! Capability discovery is read-only: no inference, downloads or asset data.
//! LM Studio GET /api/v1/models exposes type, key, loaded_instances[].id and
//! capabilities.vision. A bare OpenAI /v1/models ID does not imply any capability.
use super::{build_client, validate_endpoint};
use serde_json::Value;

#[derive(Default)]
struct Caps {
    vision: bool,
    text: bool,
    image: bool,
}
pub(super) struct Catalog(Vec<(String, Caps)>);

pub(super) fn local_standard_api(base: &str) -> Option<reqwest::Url> {
    let mut url = validate_endpoint(base).ok()?;
    if !matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
        || url.path().trim_end_matches('/') != "/v1"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    url.set_path("/api/v1/models");
    Some(url)
}

fn capabilities(v: &Value) -> Caps {
    let kind = v.get("type").and_then(Value::as_str);
    let embedding = matches!(kind, Some("embedding" | "embeddings"));
    let input = v
        .get("input_modalities")
        .or_else(|| v.pointer("/architecture/input_modalities"))
        .and_then(Value::as_array);
    let has = |s: &str| input.is_some_and(|m| m.iter().any(|x| x.as_str() == Some(s)));
    Caps {
        vision: matches!(kind, Some("llm" | "vlm" | "chat"))
            && (v.pointer("/capabilities/vision").and_then(Value::as_bool) == Some(true)
                || has("image")),
        // LM Studio embedding is a text-embedding model unless the serving
        // endpoint reports a different input modality. Never infer joint space.
        text: embedding && (has("text") || input.is_none()),
        image: embedding && has("image"),
    }
}

impl Catalog {
    fn parse(v: &Value) -> Result<Self, String> {
        let records = v["data"]
            .as_array()
            .ok_or("模型服务没有返回有效的模型列表")?;
        let mut result = Vec::with_capacity(records.len());
        for m in records {
            if let Some(id) = m["id"].as_str().filter(|s| !s.is_empty()) {
                if !result.iter().any(|(s, _)| s == id) {
                    result.push((id.to_owned(), capabilities(m)));
                }
            }
        }
        Ok(Self(result))
    }
    fn enrich(&mut self, v: &Value) {
        let Some(models) = v["models"].as_array() else {
            return;
        };
        for m in models {
            let caps = capabilities(m);
            for (id, known) in &mut self.0 {
                if m["key"].as_str() == Some(id.as_str())
                    || m["loaded_instances"]
                        .as_array()
                        .is_some_and(|a| a.iter().any(|i| i["id"].as_str() == Some(id.as_str())))
                {
                    known.vision |= caps.vision;
                    known.text |= caps.text;
                    known.image |= caps.image;
                }
            }
        }
    }
    pub(super) fn lists(self) -> (Vec<String>, Vec<String>, Vec<String>, Vec<String>) {
        let (mut all, mut visual, mut text, mut image) = (vec![], vec![], vec![], vec![]);
        for (id, c) in self.0 {
            if c.vision {
                visual.push(id.clone())
            }
            if c.text {
                text.push(id.clone())
            }
            if c.image {
                image.push(id.clone())
            }
            all.push(id)
        }
        (all, visual, text, image)
    }
}

async fn get(url: &str, key: &str) -> Result<Value, String> {
    let mut req = build_client(8, url)?.get(url);
    if !key.trim().is_empty() {
        req = req.bearer_auth(key.trim());
    }
    req.send()
        .await
        .map_err(|e| format!("无法连接模型服务：{e}"))?
        .error_for_status()
        .map_err(|e| format!("模型服务返回错误：{e}"))?
        .json()
        .await
        .map_err(|e| format!("解析模型列表失败：{e}"))
}

pub(super) async fn fetch(base: &str, key: &str) -> Result<Catalog, String> {
    let mut catalog = Catalog::parse(&get(&format!("{base}/models"), key).await?)?;
    // Optional local metadata on the same origin only. Remote and custom
    // gateways receive exactly the configured OpenAI-compatible request.
    if !catalog.0.is_empty()
        && let Some(native) = local_standard_api(base)
        && let Ok(v) = get(native.as_str(), key).await
    {
        catalog.enrich(&v);
    }
    Ok(catalog)
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[tokio::test]
    async fn loopback_metadata_discovery_only_reads_apis_and_uses_serving_ids() {
        use std::{
            io::{Read, Write},
            net::TcpListener,
        };
        let socket = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/v1", socket.local_addr().unwrap());
        let s = std::thread::spawn(move || {
            for (expected, body) in [
                (
                    "/v1/models",
                    r#"{"data":[{"id":"alias"},{"id":"ordinary-vision"}]}"#,
                ),
                (
                    "/api/v1/models",
                    r#"{"models":[{"type":"llm","key":"k","loaded_instances":[{"id":"alias"}],"capabilities":{"vision":true}}]}"#,
                ),
            ] {
                let (mut c, _) = socket.accept().unwrap();
                let mut msg = Vec::new();
                let mut b = [0u8; 1024];
                while !msg.windows(4).any(|w| w == b"\r\n\r\n") {
                    let n = c.read(&mut b).unwrap();
                    if n == 0 {
                        break;
                    }
                    msg.extend_from_slice(&b[..n]);
                }
                assert!(
                    String::from_utf8(msg)
                        .unwrap()
                        .starts_with(&format!("GET {expected} HTTP/"))
                );
                write!(c,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",body.len()).unwrap();
            }
        });
        let (all, vision, text, image) = fetch(&base, "").await.unwrap().lists();
        s.join().unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(vision, ["alias"]);
        assert!(text.is_empty() && image.is_empty());
    }
    #[test]
    fn model_names_never_establish_capability() {
        let mut c=Catalog::parse(&json!({"data":[{"id":"looks-like-vision-VL-embed"},{"id":"loaded-alias"},{"id":"text"},{"id":"joint","type":"embedding","input_modalities":["image","text"]},{"id":"only-image","type":"embedding","input_modalities":["image"]}]})).unwrap();
        c.enrich(&json!({"models":[{"key":"not-in-api","type":"llm","capabilities":{"vision":true}},{"key":"base","loaded_instances":[{"id":"loaded-alias"}],"type":"llm","capabilities":{"vision":true}},{"key":"text","type":"embedding"}]}));
        let (all, v, t, i) = c.lists();
        assert_eq!(all.len(), 5);
        assert_eq!(v, ["loaded-alias"]);
        assert_eq!(t, ["text", "joint"]);
        assert_eq!(i, ["joint", "only-image"]);
        assert!(Catalog::parse(&json!({"error":"not a catalog"})).is_err());
        assert!(local_standard_api("https://example.org/v1").is_none());
        assert!(local_standard_api("http://localhost:1234/gateway/v1").is_none());
        assert_eq!(
            local_standard_api("http://127.0.0.1:1234/v1/")
                .unwrap()
                .path(),
            "/api/v1/models"
        );
    }
}
