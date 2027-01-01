use super::*;
use crate::shared::protocol::AssetAiStartIndexRequest;

#[tokio::test]
async fn production_self_test_bridge_isolates_data_and_vault_scope() {
    let f = Fixture::create(AssetAiConfig::default(), false).unwrap();
    let id = f.db.vault_id.clone();
    let bridge = BridgeRegistry::new();
    let mut disposers = vec![];
    register_self_test(&bridge, &f.manager, &mut disposers);
    let req = |mode: &str| json!({"vaultId":id,"mode":mode});
    let count = || {
        f.db.connection()
            .unwrap()
            .query_row("SELECT count(*) FROM entries", [], |r| r.get::<_, u32>(0))
            .unwrap()
    };
    assert_eq!(count(), 4);
    assert!(
        bridge
            .invoke(
                commands::ASSET_VAULT_AI_SELF_TEST,
                json!({"vaultId":"wrong","mode":"baseline"})
            )
            .await
            .is_err()
    );
    {
        let mut st = f.manager.job_state.lock().unwrap();
        st.running = true;
    }
    assert!(
        bridge
            .invoke(commands::ASSET_VAULT_AI_SELF_TEST, req("baseline"))
            .await
            .is_err()
    );
    f.manager.job_state.lock().unwrap().running = false;
    f.manager.self_test_running.store(true, Ordering::Release);
    assert!(
        bridge
            .invoke(commands::ASSET_VAULT_AI_SELF_TEST, req("baseline"))
            .await
            .is_err()
    );
    assert!(
        f.manager
            .start_index(AssetAiStartIndexRequest {
                vault_id: Some(id.clone()),
                mode: "both".into(),
                ..Default::default()
            })
            .is_err()
    );
    f.manager.self_test_running.store(false, Ordering::Release);
    let r = bridge
        .invoke(commands::ASSET_VAULT_AI_SELF_TEST, req("baseline"))
        .await
        .unwrap();
    println!("SELF_TEST_BASELINE {}", r);
    assert_eq!(r["suiteVersion"], VERSION);
    assert_eq!(r["cases"].as_array().unwrap().len(), 10);
    assert_eq!(r["metrics"]["fail"], 0, "{r}");
    assert_eq!(count(), 4);
    assert_eq!(
        f.db.connection()
            .unwrap()
            .query_row("SELECT count(*) FROM entry_ai_index", [], |r| r
                .get::<_, u32>(0))
            .unwrap(),
        0
    );
    assert_eq!(f.manager.scoped_db(Some(&id)).unwrap().vault_id, id);
    assert!(!f.manager.self_test_running.load(Ordering::Acquire));
    for dispose in disposers {
        dispose();
    }
    assert!(
        bridge
            .invoke(commands::ASSET_VAULT_AI_SELF_TEST, req("baseline"))
            .await
            .is_err()
    );
}

#[tokio::test]
async fn model_self_test_no_models_and_remote_never_requested() {
    let mut cfg = AssetAiConfig::default();
    cfg.endpoint = "https://example.invalid/v1".into();
    cfg.api_key = "TEST_SECRET_KEY".into();
    let mut r = run(Mode::Model, cfg.clone()).await.unwrap();
    assert_eq!(r.metrics["skip"], 3);
    cfg.embedding_model = "dummy".into();
    r = run(Mode::Model, cfg).await.unwrap();
    let last = r.cases.last().unwrap();
    assert_eq!(last.id, "model-local-only");
    assert_eq!(last.status, "fail");
    let serialized = serde_json::to_string(&r).unwrap();
    assert!(!serialized.contains("example.invalid") && !serialized.contains("TEST_SECRET_KEY"));
}

/// Opt-in native end-to-end test of the user's configured local service. Never
/// reads an existing vault, persists configuration, or accesses external models.
#[tokio::test]
#[ignore = "requires an explicitly configured loopback service; prints synthetic-case report"]
async fn actual_configured_model_self_test() {
    let path = std::env::var_os("FILELANE_AI_SELF_TEST_CONFIG")
        .expect("set FILELANE_AI_SELF_TEST_CONFIG to local asset-vault-ai.json");
    let cfg: AssetAiConfig =
        serde_json::from_slice(&std::fs::read(path).expect("read model configuration"))
            .expect("parse model configuration");
    let f = Fixture::create(cfg, false).unwrap();
    let id = f.db.vault_id.clone();
    let bridge = BridgeRegistry::new();
    let mut disposers = vec![];
    register_self_test(&bridge, &f.manager, &mut disposers);
    let report = bridge
        .invoke(
            commands::ASSET_VAULT_AI_SELF_TEST,
            json!({"vaultId":id,"mode":"model"}),
        )
        .await
        .expect("self-test command");
    println!(
        "SELF_TEST_MODEL_REPORT={}",
        serde_json::to_string(&report).unwrap()
    );
    assert!(!report["cases"].as_array().unwrap().is_empty());
    if let Some(path) = std::env::var_os("FILELANE_AI_SELF_TEST_OUTPUT") {
        std::fs::write(path, serde_json::to_string_pretty(&report).unwrap())
            .expect("write synthetic-only report");
    }
    for dispose in disposers {
        dispose()
    }
}

#[tokio::test]
async fn mock_local_embedding_exercises_real_model_report_and_query_path() {
    use std::{
        io::{Read, Write},
        net::TcpListener,
        time::Duration,
    };
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let endpoint = format!("http://{}/v1", listener.local_addr().unwrap());
    let stop = Arc::new(AtomicBool::new(false));
    let server_stop = stop.clone();
    let server = std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(45);
        let mut served = 0;
        while !server_stop.load(Ordering::Acquire) && Instant::now() < deadline {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    stream.set_nonblocking(false).unwrap();
                    stream
                        .set_read_timeout(Some(Duration::from_secs(3)))
                        .unwrap();
                    let mut buf = Vec::new();
                    let mut chunk = [0; 2048];
                    while !buf.ends_with(b"}") {
                        let n = stream.read(&mut chunk).unwrap();
                        if n == 0 {
                            break;
                        }
                        buf.extend_from_slice(&chunk[..n]);
                    }
                    let request = String::from_utf8(buf).unwrap();
                    assert!(request.starts_with("POST /v1/embeddings "));
                    let body: Value =
                        serde_json::from_str(request.split_once("\r\n\r\n").unwrap().1).unwrap();
                    let data = body["input"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .enumerate()
                        .map(|(index, v)| {
                            let t = v.as_str().unwrap();
                            let embedding = if t.contains("红色") {
                                [0, 0, 1]
                            } else if t.contains("暖色") || t.contains("实木") {
                                [0, 1, 0]
                            } else {
                                [1, 0, 0]
                            };
                            json!({"index":index,"embedding":embedding})
                        })
                        .collect::<Vec<_>>();
                    let body = json!({"data":data}).to_string();
                    write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",body.len(),body).unwrap();
                    served += 1;
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(10))
                }
                Err(e) => panic!("mock service failed: {e}"),
            }
        }
        served
    });
    let report = run(
        Mode::Model,
        AssetAiConfig {
            endpoint,
            embedding_model: "mock".into(),
            ..Default::default()
        },
    )
    .await;
    stop.store(true, Ordering::Release);
    assert!(server.join().unwrap() >= 4);
    let report = report.unwrap();
    assert_eq!(report.metrics["textTop1"], 3);
    assert_eq!(report.metrics["textCorpus"], "固定人工真值描述");
    assert_eq!(report.metrics["textDimensions"], 3);
}
