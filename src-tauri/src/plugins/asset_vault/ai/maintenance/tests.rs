use super::*;
use crate::core::{EventBus, services::AssetMediaRegistry};
use crate::plugins::asset_vault::{session::VaultManager, thumbs::ThumbEngine};
use std::{
    fs,
    io::{Read, Write},
    net::TcpListener,
    time::{Duration, Instant},
};

fn db_fixture() -> (tempfile::TempDir, VaultDb) {
    let temp = tempfile::tempdir().unwrap();
    let (db, _) = VaultDb::open_or_create(temp.path(), Some("folder-maintenance")).unwrap();
    seed(&db);
    (temp, db)
}

fn seed(db: &VaultDb) {
    let mut c = db.connection().unwrap();
    let tx = c.transaction().unwrap();
    tx.execute_batch(r#"
        INSERT INTO sources(id,mode,kind,name) VALUES('s1','indexed','watch_folder','source-one'),('s2','indexed','watch_folder','source-two');
        INSERT INTO virtual_folders(id,parent_id,name) VALUES
            ('p',NULL,'parent'),('child','p','child'),('outside',NULL,'outside'),('empty',NULL,'empty');
        INSERT INTO entries(id,title,source_id,storage_mode,kind,category,note,is_directory,trashed_at,created_at,updated_at)
        VALUES ('a','manualtoken a','s2','indexed','asset','ai-category','manualnote',0,NULL,'t','t'),
               ('b','manualtoken b','s2','indexed','asset','manual-category',NULL,0,NULL,'t','t'),
               ('c','manualtoken c','s1','indexed','asset','',NULL,0,NULL,'t','t'),
               ('d','manualtoken d','s2','indexed','asset','',NULL,0,NULL,'t','t'),
               ('e','clean asset','s2','indexed','asset','',NULL,0,NULL,'t','t'),
               ('dir','folder','s1','indexed','asset','',NULL,1,NULL,'t','t'),
               ('trashed','trash','s1','indexed','asset','',NULL,0,'t','t','t');
        INSERT INTO entry_folders(entry_id,folder_id) VALUES
            ('a','p'),('a','child'),('a','outside'),('b','child'),('d','outside'),('e','p'),('dir','p'),('trashed','child');
        INSERT INTO entry_tags(entry_id,tag) VALUES ('a','manual-tag'),('a','auto-tag'),('d','unrelated-tag');
        INSERT INTO entry_ai_provenance(entry_id,kind,value,source,run_id,created_at) VALUES
            ('a','tag','auto-tag','ai_l1','r','t'),
            ('a','category','ai-category','ai_l1','r','t'),
            ('a','folder','outside','ai_l2','r','t');
        INSERT INTO entry_ai_suppressed(entry_id,kind,value,created_at) VALUES('a','tag','reject-me','t');
        INSERT INTO ai_review_history(entry_id,kind,original,value,action,created_at) VALUES('a','tag','old','manual-tag','accept','t');
        INSERT INTO entry_ai_index(entry_id,l2_status,caption,ocr_text,structured_json,updated_at) VALUES
            ('a','ready','specialcaptiona','specialocra','{"style":"specialstylea"}','t'),
            ('b','ready','specialcaptionb',NULL,NULL,'t'),
            ('c','ready','specialcaptionc',NULL,NULL,'t'),
            ('d','ready','specialcaptiond',NULL,NULL,'t');
        INSERT INTO ai_vectors(entry_id,kind,model_sig,dim,vector_f16,input_version,updated_at) VALUES
            ('a','text','old',1,x'003c','v','t'),('a','image','old',1,x'003c','v','t'),
            ('b','text','old',1,x'003c','v','t'),('c','text','old',1,x'003c','v','t'),('d','text','old',1,x'003c','v','t');
        INSERT INTO entry_embeddings(entry_id,model_sig,dim,vector_f16,updated_at) VALUES('a','legacy',1,x'003c','t');
        INSERT INTO ai_stages(entry_id,stage,signature,status,updated_at)
            SELECT id,'l2','old','ready','t' FROM entries WHERE id IN ('a','b','c','d');
        INSERT INTO ai_suggestions(id,entry_id,kind,value,label,confidence) VALUES
            (10,'a','tag','replace-me','replace-me',0.8),(11,'a','tag','human-draft','human-draft',0.9);
        INSERT INTO ai_review_edits(suggestion_id,original_value) VALUES(11,'original-draft');
        INSERT INTO ai_suggestion_scores(suggestion_id,model_confidence) VALUES(10,0.8);
        INSERT INTO ai_jobs(id,mode,config,state,created_at) VALUES('old','both','cfg','interrupted','t'),('empty-job','both','cfg','interrupted','t');
        INSERT INTO ai_job_items(job_id,entry_id,stage,priority) VALUES('old','a','l2',0),('old','d','l2',0),('empty-job','b','l2',0);
        "#).unwrap();
    // Preserve derived image attributes and local file thumbnails even after AI reset.
    tx.execute("UPDATE entries SET dominant_colors_json='[]', palette_colors_json='[]',phash='p1',thumb_key='native-thumb',thumb_state='ready' WHERE id='a'",[]).unwrap();
    for id in ["a", "b", "c", "d", "e"] {
        refresh_fts_for_entry(&tx, id).unwrap();
    }
    tx.commit().unwrap();
}
fn request(
    db: &VaultDb,
    action: Action,
    token: Option<String>,
    include_subfolders: bool,
    remove_automatic: bool,
) -> FolderRequest {
    FolderRequest {
        vault_id: db.vault_id.clone(),
        action,
        folder_ids: vec!["p".into(), "child".into(), "p".into()],
        source_ids: vec!["s1".into()],
        include_subfolders,
        remove_automatic,
        token,
    }
}
fn cfg() -> AssetAiConfig {
    AssetAiConfig {
        embedding_model: "fixture".into(),
        auto_start_lm_studio: false,
        ..Default::default()
    }
}
fn count(db: &VaultDb, sql: &str) -> u64 {
    db.connection()
        .unwrap()
        .query_row(sql, [], |r| r.get(0))
        .unwrap()
}
fn val(db: &VaultDb, sql: &str) -> String {
    db.connection()
        .unwrap()
        .query_row(sql, [], |r| r.get(0))
        .unwrap()
}
fn change(db: &VaultDb, sql: &str) {
    db.connection().unwrap().execute_batch(sql).unwrap();
}
fn token(report: &Value) -> Option<String> {
    Some(report["token"].as_str().unwrap().to_owned())
}
fn selected(db: &VaultDb, job: &str) -> Vec<String> {
    let c = db.connection().unwrap();
    let mut st=c.prepare("SELECT DISTINCT entry_id FROM ai_job_items WHERE job_id=? AND status='pending' ORDER BY entry_id").unwrap();
    st.query_map([job], |r| r.get(0))
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap()
}

#[test]
fn folder_preview_is_deduplicated_exact_and_stale_on_real_data_change() {
    let (_tmp, db) = db_fixture();
    let cfg = cfg();
    let mut req = request(&db, Action::Preview, None, true, false);
    let (report, _) = db.reset_folders(&req, &cfg).unwrap();
    assert_eq!(report["matched"], 4);
    assert_eq!(report["affected"], 3);
    assert_eq!(report["suggestions"], 1);
    assert_eq!(report["automatic"], 3);
    assert_eq!(report["folderLinks"], 1);
    assert_eq!(report["outsideFolders"], 1);
    assert_eq!(count(&db, "SELECT count(*) FROM entry_ai_index"), 4);
    req.folder_ids = vec!["child".into(), "p".into()];
    assert_eq!(
        db.reset_folders(&req, &cfg).unwrap().0["token"],
        report["token"]
    );
    req.folder_ids = vec!["p".into()];
    req.source_ids.clear();
    req.include_subfolders = false;
    assert_eq!(db.reset_folders(&req, &cfg).unwrap().0["matched"], 2);
    req.include_subfolders = true;
    assert_eq!(db.reset_folders(&req, &cfg).unwrap().0["matched"], 3);
    req.folder_ids.push("no-longer-present".into());
    assert!(db.reset_folders(&req, &cfg).is_err());
    // Mutate a removable suggestion without changing counters or generation.
    change(
        &db,
        "UPDATE ai_suggestions SET value='different',label='different' WHERE id=10",
    );
    let old = request(&db, Action::Clear, token(&report), true, false);
    assert!(db.reset_folders(&old, &cfg).is_err());
    assert_eq!(count(&db, "SELECT count(*) FROM entry_ai_index"), 4);
    let mut req = request(&db, Action::Preview, None, true, false);
    let refreshed = db.reset_folders(&req, &cfg).unwrap().0;
    change(
        &db,
        "UPDATE entries SET note='new manual text' WHERE id='e'",
    );
    req.action = Action::Clear;
    req.token = token(&refreshed);
    assert!(db.reset_folders(&req, &cfg).is_err());
    let new = db
        .reset_folders(&request(&db, Action::Preview, None, true, false), &cfg)
        .unwrap()
        .0;
    assert!(
        db.reset_folders(&request(&db, Action::Clear, token(&new), true, true), &cfg)
            .is_err()
    );
    let mut changed_cfg = cfg.clone();
    changed_cfg.embedding_model = "other".into();
    assert!(
        db.reset_folders(
            &request(&db, Action::Clear, token(&new), true, false),
            &changed_cfg
        )
        .is_err()
    );
    change(
        &db,
        "INSERT INTO vault_meta(key,value_json) VALUES('aiTaxonomyV1','{}')",
    );
    assert!(
        db.reset_folders(&request(&db, Action::Clear, token(&new), true, false), &cfg)
            .is_err()
    );
    assert_eq!(count(&db, "SELECT count(*) FROM entry_ai_index"), 4);
}

#[test]
fn clear_preserves_manual_data_and_fts_blocks_late_writes_and_background_requeue() {
    let (_tmp, db) = db_fixture();
    let cfg = cfg();
    let preview = db
        .reset_folders(&request(&db, Action::Preview, None, true, false), &cfg)
        .unwrap()
        .0;
    let rev = val(&db, "SELECT ai_revision FROM entries WHERE id='a'");
    db.reset_folders(
        &request(&db, Action::Clear, token(&preview), true, false),
        &cfg,
    )
    .unwrap();
    for table in [
        "entry_ai_index",
        "ai_vectors",
        "entry_embeddings",
        "ai_stages",
    ] {
        assert_eq!(
            count(
                &db,
                &format!("SELECT count(*) FROM {table} WHERE entry_id IN ('a','b','c','e')")
            ),
            0,
            "{table}"
        );
    }
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM entry_ai_index WHERE entry_id='d'"
        ),
        1
    );
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM entry_ai_provenance WHERE entry_id='a'"
        ),
        3
    );
    assert_eq!(
        count(&db, "SELECT count(*) FROM entry_tags WHERE entry_id='a'"),
        2
    );
    assert_eq!(
        val(&db, "SELECT category FROM entries WHERE id='a'"),
        "ai-category"
    );
    assert_eq!(
        val(&db, "SELECT note FROM entries WHERE id='a'"),
        "manualnote"
    );
    assert_eq!(
        val(&db, "SELECT thumb_key FROM entries WHERE id='a'"),
        "native-thumb"
    );
    assert_eq!(val(&db, "SELECT phash FROM entries WHERE id='a'"), "p1");
    assert_eq!(
        val(&db, "SELECT palette_colors_json FROM entries WHERE id='a'"),
        "[]"
    );
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM ai_review_history WHERE entry_id='a'"
        ),
        1
    );
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM entry_ai_suppressed WHERE entry_id='a'"
        ),
        1
    );
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM ai_suggestions WHERE entry_id='a'"
        ),
        1
    );
    assert_eq!(
        val(&db, "SELECT value FROM ai_suggestions WHERE id=11"),
        "human-draft"
    );
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM ai_suggestion_scores WHERE suggestion_id=10"
        ),
        0
    );
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM entries_fts WHERE entries_fts MATCH 'manualtoken'"
        ),
        4
    );
    for word in ["specialcaptiona", "specialocra", "specialstylea"] {
        assert_eq!(
            db.connection()
                .unwrap()
                .query_row(
                    "SELECT count(*) FROM entries_ai_fts WHERE entries_ai_fts MATCH ?",
                    [word],
                    |r| r.get::<_, u64>(0)
                )
                .unwrap(),
            0
        );
    }
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM entries_ai_fts WHERE entries_ai_fts MATCH 'specialcaptiond'"
        ),
        1
    );
    assert_eq!(count(&db, "SELECT count(*) FROM ai_manual_clear"), 4);
    assert_eq!(
        val(&db, "SELECT state FROM ai_jobs WHERE id='empty-job'"),
        "cancelled"
    );
    assert_eq!(
        val(
            &db,
            "SELECT status FROM ai_job_items WHERE job_id='old' AND entry_id='a'"
        ),
        "skipped"
    );
    assert_eq!(selected(&db, "old"), vec!["d"]);
    assert!(
        db.save_vector("a", "text", "old", &rev, "old input", &[1., 0.])
            .is_err()
    );
    let stale = super::super::queue::Item {
        id: "a".into(),
        stage: "l2".into(),
        title: "a".into(),
        rev,
        path: None,
        ext: "".into(),
    };
    db.finish_item("old", &stale, &cfg, "failed", Some("old result"), 1)
        .unwrap();
    assert_eq!(
        val(
            &db,
            "SELECT status FROM ai_job_items WHERE job_id='old' AND entry_id='a'"
        ),
        "skipped"
    );
    let auto = db
        .prepare_job(&cfg, "incremental", None, false, -1)
        .unwrap();
    assert_eq!(selected(&db, &auto.id), vec!["d"]);
    let manual = db
        .prepare_job(&cfg, "both", Some(&["b".into()]), true, 0)
        .unwrap();
    assert_eq!(selected(&db, &manual.id), vec!["b"]);
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM ai_manual_clear WHERE entry_id='b'"
        ),
        0
    );
    change(&db, "UPDATE entries SET mtime_ms=mtime_ms+1 WHERE id='e'");
    let auto2 = db
        .prepare_job(&cfg, "incremental", None, false, -1)
        .unwrap();
    assert!(selected(&db, &auto2.id).contains(&"e".into()));
    assert!(!selected(&db, &auto2.id).contains(&"a".into()));
}

#[test]
fn rebuild_is_atomic_and_requeues_original_ids_after_optional_rollback() {
    let (_tmp, db) = db_fixture();
    let mut req = request(&db, Action::Preview, None, true, true);
    req.folder_ids = vec!["outside".into()];
    req.source_ids.clear();
    let no_model = AssetAiConfig::default();
    let report = db.reset_folders(&req, &no_model).unwrap().0;
    assert_eq!(report["matched"], 2);
    // With no configured model the clear+rebuild transaction must not clear any data.
    req.action = Action::Rebuild;
    req.token = token(&report);
    assert!(db.reset_folders(&req, &no_model).is_err());
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM entry_ai_provenance WHERE entry_id='a'"
        ),
        3
    );
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM entry_ai_index WHERE entry_id='a'"
        ),
        1
    );
    let cfg = cfg();
    req.action = Action::Preview;
    req.token = None;
    let report = db.reset_folders(&req, &cfg).unwrap().0;
    req.action = Action::Rebuild;
    req.token = token(&report);
    let (_, job) = db.reset_folders(&req, &cfg).unwrap();
    let job = job.unwrap();
    assert_eq!(selected(&db, &job.id), vec!["a", "d"]);
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM entry_folders WHERE entry_id='a' AND folder_id='outside'"
        ),
        0
    );
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM entry_folders WHERE entry_id='a' AND folder_id IN ('p','child')"
        ),
        2
    );
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM entry_ai_provenance WHERE entry_id='a'"
        ),
        0
    );
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM entry_tags WHERE entry_id='a' AND tag='manual-tag'"
        ),
        1
    );
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM entry_tags WHERE entry_id='a' AND tag='auto-tag'"
        ),
        0
    );
    assert_eq!(val(&db, "SELECT category FROM entries WHERE id='a'"), "");
    assert_eq!(
        val(&db, "SELECT category FROM entries WHERE id='b'"),
        "manual-category"
    );
    assert_eq!(count(&db, "SELECT count(*) FROM ai_review_history"), 1);
    assert_eq!(count(&db, "SELECT count(*) FROM ai_manual_clear"), 0);
    assert_eq!(count(&db, "SELECT count(*) FROM entry_ai_index"), 2);
}

#[tokio::test]
async fn real_bridge_preview_clear_rebuild_scoped_queue() {
    let temp = tempfile::tempdir().unwrap();
    let f = temp.path().join("external.txt");
    fs::write(&f, b"original-file").unwrap();
    let media = Arc::new(AssetMediaRegistry::new());
    let events = Arc::new(EventBus::new());
    let manager = Arc::new(VaultManager::new(
        temp.path().join("cfg"),
        media.clone(),
        events.clone(),
    ));
    let (vault, _, _) = manager
        .create_or_open(temp.path().join("vault").to_str().unwrap(), None)
        .unwrap();
    let db = manager.require_active_db().unwrap();
    seed(&db);
    db.connection()
        .unwrap()
        .execute(
            "UPDATE entries SET source_path=? WHERE id='a'",
            [f.to_string_lossy().as_ref()],
        )
        .unwrap();
    // Changing source path invalidates an old revision. Seed fresh AI content.
    change(
        &db,
        "UPDATE entry_ai_index SET caption='caption post path' WHERE entry_id='a'",
    );
    let ai = Arc::new(AiIndexManager::new(
        temp.path().join("cfg"),
        manager.clone(),
        Arc::new(ThumbEngine::new(media)),
        events,
    ));
    let bridge = BridgeRegistry::new();
    let mut disposers = vec![];
    register_folder_maintenance(&bridge, &ai, &mut disposers);
    let req = |action: &str, token: Option<String>| {
        json!({"vaultId":vault.id,"action":action,"folderIds":["p"],"sourceIds":[],
        "includeSubfolders":false,"removeAutomatic":false,"token":token})
    };
    let mut wrong = req("preview", None);
    wrong["vaultId"] = json!("another");
    assert!(
        bridge
            .invoke(commands::ASSET_VAULT_AI_FOLDERS, wrong)
            .await
            .is_err()
    );
    let before = bridge
        .invoke(commands::ASSET_VAULT_AI_FOLDERS, req("preview", None))
        .await
        .unwrap();
    assert_eq!(before["matched"], 2);
    assert!(
        bridge
            .invoke(commands::ASSET_VAULT_AI_FOLDERS, req("clear", None))
            .await
            .is_err()
    );
    {
        let mut st = ai.job_state.lock().unwrap();
        st.running = true;
        st.paused = true;
    }
    assert!(
        bridge
            .invoke(
                commands::ASSET_VAULT_AI_FOLDERS,
                req("clear", token(&before))
            )
            .await
            .is_err()
    );
    {
        let mut st = ai.job_state.lock().unwrap();
        st.running = false;
        st.paused = false;
    }
    let before = bridge
        .invoke(commands::ASSET_VAULT_AI_FOLDERS, req("preview", None))
        .await
        .unwrap();
    bridge
        .invoke(
            commands::ASSET_VAULT_AI_FOLDERS,
            req("clear", token(&before)),
        )
        .await
        .unwrap();
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM ai_manual_clear WHERE entry_id IN ('a','e')"
        ),
        2
    );
    assert_eq!(fs::read(&f).unwrap(), b"original-file");
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let endpoint = format!("http://{}/v1", listener.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        let now = Instant::now();
        let mut stream = loop {
            match listener.accept() {
                Ok((s, _)) => break s,
                Err(e)
                    if e.kind() == std::io::ErrorKind::WouldBlock
                        && now.elapsed() < Duration::from_secs(12) =>
                {
                    std::thread::sleep(Duration::from_millis(10))
                }
                Err(e) => panic!("mock embedding service: {e}"),
            }
        };
        stream.set_nonblocking(false).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut buf = vec![];
        loop {
            let mut chunk = [0u8; 1024];
            let n = stream.read(&mut chunk).unwrap();
            assert!(n > 0);
            buf.extend_from_slice(&chunk[..n]);
            if let Some(end) = buf.windows(4).position(|v| v == b"\r\n\r\n") {
                let header = String::from_utf8_lossy(&buf[..end]);
                let len = header
                    .lines()
                    .find_map(|l| {
                        l.to_ascii_lowercase()
                            .strip_prefix("content-length:")?
                            .trim()
                            .parse::<usize>()
                            .ok()
                    })
                    .unwrap();
                if buf.len() >= end + 4 + len {
                    let body: Value = serde_json::from_slice(&buf[end + 4..end + 4 + len]).unwrap();
                    let input = body["input"].as_array().unwrap();
                    assert_eq!(input.len(), 2);
                    assert!(
                        input
                            .iter()
                            .any(|x| x.as_str().unwrap().contains("manualtoken a"))
                    );
                    assert!(
                        input
                            .iter()
                            .any(|x| x.as_str().unwrap().contains("clean asset"))
                    );
                    break;
                }
            }
        }
        let out = r#"{"data":[{"index":0,"embedding":[1,0]},{"index":1,"embedding":[0,1]}]}"#;
        write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",out.len(),out).unwrap();
    });
    ai.set_config(AssetAiConfig { endpoint, ..cfg() }).unwrap();
    let before = bridge
        .invoke(commands::ASSET_VAULT_AI_FOLDERS, req("preview", None))
        .await
        .unwrap();
    bridge
        .invoke(
            commands::ASSET_VAULT_AI_FOLDERS,
            req("rebuild", token(&before)),
        )
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(12), async {
        while ai.status_snapshot(None).unwrap().running {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .unwrap();
    server.join().unwrap();
    let status = ai.status_snapshot(None).unwrap();
    assert_eq!(status.succeeded, 2);
    assert_eq!(status.failed, 0);
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM ai_vectors WHERE entry_id IN ('a','e')"
        ),
        2
    );
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM ai_manual_clear WHERE entry_id IN ('a','e')"
        ),
        0
    );
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM entry_ai_index WHERE entry_id='d'"
        ),
        1
    );
    assert_eq!(fs::read(&f).unwrap(), b"original-file");
    for d in disposers {
        d();
    }
    assert!(
        bridge
            .invoke(commands::ASSET_VAULT_AI_FOLDERS, req("preview", None))
            .await
            .is_err()
    );
}
