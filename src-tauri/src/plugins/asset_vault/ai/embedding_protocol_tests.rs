//! Regression tests for two explicitly selected image embedding wire protocols.
use super::{
    AiIndexManager, lmstudio,
    queue::config_key,
    storage::{image_query_input, signature},
};
use crate::core::{EventBus, services::AssetMediaRegistry};
use crate::plugins::asset_vault::{session::VaultManager, thumbs::ThumbEngine};
use crate::shared::protocol::{
    AssetAiConfig, AssetImageEmbeddingProtocol as Protocol, AssetVaultQuery,
};
use base64::Engine as _;
use serde_json::{Value, json};
use std::{
    io::{Cursor, Read, Write},
    net::TcpListener,
    sync::Arc,
    time::{Duration, Instant},
};

/// The transport tests exercise real HTTP to a deterministic, private loopback server.
fn loopback(expected: Vec<(Value, Value)>) -> (String, std::thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let endpoint = format!("http://{}/v1", listener.local_addr().unwrap());
    let handle = std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(25);
        for (input, response) in expected {
            let mut stream = loop {
                match listener.accept() {
                    Ok((stream, _)) => break stream,
                    Err(e)
                        if e.kind() == std::io::ErrorKind::WouldBlock
                            && Instant::now() < deadline =>
                    {
                        std::thread::sleep(Duration::from_millis(10))
                    }
                    Err(e) => panic!("embedding fixture never received expected request: {e}"),
                }
            };
            stream.set_nonblocking(false).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut data = Vec::new();
            let mut chunk = [0; 2048];
            while !data.ends_with(b"}") {
                let n = stream.read(&mut chunk).unwrap();
                assert_ne!(n, 0);
                data.extend_from_slice(&chunk[..n]);
            }
            let request = String::from_utf8(data).unwrap();
            assert!(request.starts_with("POST /v1/embeddings "));
            let body: Value =
                serde_json::from_str(request.split_once("\r\n\r\n").unwrap().1).unwrap();
            assert_eq!(body["model"], "test-image");
            assert_eq!(body["input"], input);
            let response = response.to_string();
            write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",response.len(),response).unwrap();
        }
    });
    (endpoint, handle)
}
fn encoded_jpeg() -> String {
    let mut bytes = Cursor::new(Vec::new());
    image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(4, 4, image::Rgb([15, 26, 137])))
        .write_to(&mut bytes, image::ImageFormat::Jpeg)
        .unwrap();
    base64::engine::general_purpose::STANDARD.encode(bytes.into_inner())
}
fn embedding(v: [f32; 2]) -> Value {
    json!({"data":[{"index":0,"embedding":v}]})
}
fn content(jpeg: &str) -> Value {
    json!([{"content":[{"type":"image_url","image_url":{"url":format!("data:image/jpeg;base64,{jpeg}")}}]}])
}

#[test]
fn legacy_config_keeps_signature_and_job_key_but_new_protocol_isolated() {
    let old: AssetAiConfig = serde_json::from_value(
        json!({"imageModel":"test-image","imageEndpoint":"http://127.0.0.1:7777/v1"}),
    )
    .unwrap();
    assert_eq!(old.image_embedding_protocol, Protocol::DataUrl);
    assert!(old.image_query_prefix.is_empty());
    let serialized = serde_json::to_value(&old).unwrap();
    assert!(
        serialized.get("imageEmbeddingProtocol").is_none()
            && serialized.get("imageQueryPrefix").is_none()
    );
    let sig = signature(&old, "image");
    assert!(sig.starts_with("image-v1-512:"));
    let key = config_key(&old);
    let mut prefixed = old.clone();
    prefixed.image_query_prefix = "task: search result | query: ".into();
    assert_eq!(
        image_query_input(&prefixed, "红色"),
        "task: search result | query: 红色"
    );
    assert_eq!(signature(&prefixed, "image"), sig);
    assert_eq!(config_key(&prefixed), key);
    let mut new = prefixed.clone();
    new.image_embedding_protocol = Protocol::OpenaiContent;
    let serialized = serde_json::to_value(&new).unwrap();
    assert_eq!(serialized["imageEmbeddingProtocol"], "openai-content");
    assert_eq!(
        serialized["imageQueryPrefix"],
        "task: search result | query: "
    );
    assert_ne!(signature(&new, "image"), sig);
    assert_ne!(config_key(&new), key);
    assert_eq!(signature(&new, "text"), signature(&old, "text"));
    assert!(
        serde_json::from_value::<AssetAiConfig>(json!({"imageEmbeddingProtocol":"unknown"}))
            .is_err()
    );
}

#[tokio::test]
async fn both_image_embedding_protocols_send_exact_json_and_reject_bad_response() {
    let jpeg = encoded_jpeg();
    let (endpoint, server) = loopback(vec![
        (
            json!([format!("data:image/jpeg;base64,{jpeg}")]),
            embedding([1., 0.]),
        ),
        (content(&jpeg), embedding([0., 1.])),
        (
            content(&jpeg),
            json!({"data":[{"index":0,"embedding":[0,0]}]}),
        ),
    ]);
    assert_eq!(
        lmstudio::embed_image(&endpoint, "", "test-image", &jpeg, Protocol::DataUrl)
            .await
            .unwrap(),
        vec![1., 0.]
    );
    assert_eq!(
        lmstudio::embed_image(&endpoint, "", "test-image", &jpeg, Protocol::OpenaiContent)
            .await
            .unwrap(),
        vec![0., 1.]
    );
    assert!(
        lmstudio::embed_image(&endpoint, "", "test-image", &jpeg, Protocol::OpenaiContent)
            .await
            .is_err()
    );
    server.join().unwrap();
}

#[tokio::test]
async fn cross_modal_query_prefix_changes_cache_not_image_vectors_and_reference_uses_new_protocol()
{
    let jpeg = encoded_jpeg();
    let (endpoint, server) = loopback(vec![
        (
            json!(["task: search result | query: 蓝金"]),
            embedding([1., 0.]),
        ),
        (json!(["alternate 蓝金"]), embedding([0., 1.])),
        (content(&jpeg), embedding([1., 0.])),
    ]);
    let temp = tempfile::tempdir().unwrap();
    let media = Arc::new(AssetMediaRegistry::new());
    let events = Arc::new(EventBus::new());
    let vaults = Arc::new(VaultManager::new(
        temp.path().join("cfg"),
        media.clone(),
        events.clone(),
    ));
    vaults
        .create_or_open(
            temp.path().join("vault").to_str().unwrap(),
            Some("protocol fixture"),
        )
        .unwrap();
    let db = vaults.require_active_db().unwrap();
    let ai = Arc::new(AiIndexManager::new(
        temp.path().join("cfg"),
        vaults,
        Arc::new(ThumbEngine::new(media)),
        events,
    ));
    db.connection().unwrap().execute_batch("INSERT INTO entries(id,source_id,storage_mode,kind,title,created_at,updated_at) VALUES('a','s','indexed','asset','a','',''),('b','s','indexed','asset','b','','');").unwrap();
    let mut cfg = AssetAiConfig {
        image_model: "test-image".into(),
        image_endpoint: endpoint,
        image_text_search: true,
        ..Default::default()
    };
    let old = signature(&cfg, "image");
    db.save_vector("a", "image", &old, "", "legacy", &[0., 1.])
        .unwrap();
    cfg.image_embedding_protocol = Protocol::OpenaiContent;
    cfg.image_query_prefix = "task: search result | query: ".into();
    ai.set_config(cfg.clone()).unwrap();
    // Old data-url vectors are not silently reused under a different media contract.
    assert!(ai.index(&db, "image", &cfg, true).await.unwrap().is_empty());
    let sig = signature(&cfg, "image");
    db.save_vector("a", "image", &sig, "", "new-a", &[1., 0.])
        .unwrap();
    db.save_vector("b", "image", &sig, "", "new-b", &[0., 1.])
        .unwrap();
    let q = || AssetVaultQuery {
        query: Some("蓝金".into()),
        search_mode: Some("semantic".into()),
        ..Default::default()
    };
    let first = ai.search(db.clone(), q()).await.unwrap();
    assert_eq!(first.0.items.first().unwrap().id, "a");
    assert!(first.4.unwrap()["aligned"].as_u64().unwrap() > 0);
    cfg.image_query_prefix = "alternate ".into();
    ai.set_config(cfg.clone()).unwrap();
    assert_eq!(signature(&cfg, "image"), sig);
    let second = ai.search(db.clone(), q()).await.unwrap();
    assert_eq!(second.0.items.first().unwrap().id, "b");
    // Prefix affects only text-to-image search, never the JPEG input itself.
    let reference = ai
        .search(
            db.clone(),
            AssetVaultQuery {
                reference_image_base64: Some(jpeg),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(reference.0.items.first().unwrap().id, "a");
    server.join().unwrap();
}
