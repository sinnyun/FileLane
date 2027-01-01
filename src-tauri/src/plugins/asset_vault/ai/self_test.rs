//! Bounded, isolated, reproducible AI self-test. All fixtures are original synthetic data.
mod fixtures;
mod live;
use self::fixtures::{Fixture, revision};
use super::{
    AiIndexManager,
    db_ext::AiAnalysisOutput,
    lmstudio,
    storage::{err, signature},
};
use crate::{
    core::BridgeRegistry,
    plugins::asset_vault::db::{VaultDb, now_rfc3339},
    shared::protocol::{AssetAiConfig, AssetVaultQuery, commands},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Instant,
};

const VERSION: &str = "1.0.0";
#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    Baseline,
    Model,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    vault_id: String,
    mode: Mode,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Case {
    id: String,
    group: String,
    title: String,
    status: &'static str,
    elapsed_ms: u64,
    expected: String,
    actual: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Report {
    suite_version: &'static str,
    mode: Mode,
    started_at: String,
    elapsed_ms: u64,
    cases: Vec<Case>,
    metrics: Value,
}
impl Report {
    fn new(mode: Mode) -> Self {
        Self {
            suite_version: VERSION,
            mode,
            started_at: now_rfc3339(),
            elapsed_ms: 0,
            cases: vec![],
            metrics: json!({}),
        }
    }
    fn push(
        &mut self,
        id: &str,
        group: &str,
        title: &str,
        start: Instant,
        expected: &str,
        status: &'static str,
        actual: String,
        detail: Option<String>,
    ) {
        self.cases.push(Case {
            id: id.into(),
            group: group.into(),
            title: title.into(),
            status,
            elapsed_ms: start.elapsed().as_millis() as u64,
            expected: expected.into(),
            actual,
            detail,
        });
    }
    fn check(
        &mut self,
        id: &str,
        group: &str,
        title: &str,
        start: Instant,
        expected: &str,
        check: Result<(bool, String), String>,
    ) {
        match check {
            Ok((passed, actual)) => self.push(
                id,
                group,
                title,
                start,
                expected,
                if passed { "pass" } else { "fail" },
                actual,
                None,
            ),
            Err(_) => self.push(
                id,
                group,
                title,
                start,
                expected,
                "fail",
                "实际测试操作失败".into(),
                None,
            ),
        }
    }
}

async fn ranked(
    f: &Fixture,
    query: &str,
    mode: &str,
) -> Result<(Vec<String>, Option<Value>, Option<String>), String> {
    let q = AssetVaultQuery {
        query: Some(query.into()),
        search_mode: Some(mode.into()),
        ..Default::default()
    };
    let (r, n, _, _, d) = f.manager.search(f.db.clone(), q).await?;
    Ok((r.items.into_iter().map(|x| x.id).collect(), d, n))
}
fn exact(ids: &[String], expected: &[&str]) -> bool {
    let mut a = ids.iter().map(String::as_str).collect::<Vec<_>>();
    let mut b = expected.to_vec();
    a.sort_unstable();
    b.sort_unstable();
    a == b
}
fn show(ids: &[String]) -> String {
    if ids.is_empty() {
        "无匹配".into()
    } else {
        ids.join(" → ")
    }
}
fn save(
    db: &VaultDb,
    id: &str,
    analysis: &AiAnalysisOutput,
    cfg: &AssetAiConfig,
    tier: &str,
) -> Result<(), String> {
    db.save_ai_analysis(
        id,
        &revision(db, id)?,
        None,
        tier,
        &signature(cfg, tier),
        "self-test",
        analysis,
        cfg,
        &db.get_taxonomy_context()?,
    )
}

async fn lexical_case(
    report: &mut Report,
    f: &Fixture,
    id: &str,
    title: &str,
    query: &str,
    mode: &str,
    expected: &[&str],
) {
    let start = Instant::now();
    let desc = if expected.is_empty() {
        "无匹配".into()
    } else {
        expected.join("、")
    };
    let check = ranked(f, query, mode)
        .await
        .map(|(ids, _, _)| (exact(&ids, expected), show(&ids)));
    report.check(id, "检索与筛选", title, start, &desc, check);
}
async fn baseline(report: &mut Report) -> Result<(), String> {
    let f = Fixture::create(AssetAiConfig::default(), false)?;
    lexical_case(
        report,
        &f,
        "keyword-prefix",
        "中文标题前缀",
        "蓝金",
        "keyword",
        &["banner-wide", "banner-regular"],
    )
    .await;
    lexical_case(
        report,
        &f,
        "keyword-infix",
        "中文标题内部词",
        "会议背景",
        "keyword",
        &["banner-wide"],
    )
    .await;
    lexical_case(
        report,
        &f,
        "hybrid-cjk",
        "中文复合词与同义召回",
        "木质客厅",
        "hybrid",
        &["room"],
    )
    .await;
    lexical_case(
        report,
        &f,
        "hybrid-aspect",
        "实际查询解析：精确尺寸+格式",
        "3840x960 png",
        "hybrid",
        &["banner-wide"],
    )
    .await;
    lexical_case(
        report,
        &f,
        "hybrid-zero",
        "严格尺寸无匹配",
        "2560x1440 png",
        "hybrid",
        &[],
    )
    .await;
    let start = Instant::now();
    let cfg = AssetAiConfig {
        organize_mode: "auto".into(),
        allow_new_tags: true,
        ..Default::default()
    };
    let analysis = lmstudio::parse_ai_json_response(
        r#"{"caption":"实木客厅设计图","ocr_text":"样例","category":"新分组","folder":"未知文件夹","tags":[{"name":"couch","confidence":0.99},{"name":"桌子","confidence":0.92},{"name":"木质","confidence":0.96},{"name":"metal","confidence":1.0},{"name":"自创","confidence":1.0}],"attributes":{"keywords":["材质检索词"]}}"#,
    )?;
    save(&f.db, "room", &analysis, &cfg, "l1")?;
    let (tags, cat, folders, caption) = {
        let c = f.db.connection()?;
        let tags = c
            .prepare("SELECT tag FROM entry_tags WHERE entry_id='room' ORDER BY tag")
            .map_err(err)?
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(err)?;
        let cat: String = c
            .query_row("SELECT category FROM entries WHERE id='room'", [], |r| {
                r.get(0)
            })
            .map_err(err)?;
        let folders: Vec<String> = c
            .prepare("SELECT folder_id FROM entry_folders WHERE entry_id='room' ORDER BY folder_id")
            .map_err(err)?
            .query_map([], |r| r.get(0))
            .map_err(err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(err)?;
        let caption: String = c
            .query_row(
                "SELECT caption FROM entry_ai_index WHERE entry_id='room'",
                [],
                |r| r.get(0),
            )
            .map_err(err)?;
        (tags, cat, folders, caption)
    };
    report.check(
        "taxonomy-tags",
        "分类治理",
        "维度上限、置信度、别名、排除词",
        start,
        "仅人工标签、沙发（couch）",
        Ok((exact(&tags, &["手工标签", "沙发"]), tags.join("、"))),
    );
    let start = Instant::now();
    report.check(
        "taxonomy-category",
        "分类治理",
        "分组与虚拟文件夹白名单",
        start,
        "空分组，保留人工文件夹",
        Ok((
            cat.is_empty() && exact(&folders, &["manual-folder"]),
            format!(
                "分组：{}；文件夹：{}",
                if cat.is_empty() { "无" } else { &cat },
                folders.join("、")
            ),
        )),
    );
    let start = Instant::now();
    report.check(
        "taxonomy-caption",
        "分类治理",
        "自由描述仍保留",
        start,
        "实木客厅设计图",
        Ok((caption == "实木客厅设计图", caption)),
    );
    lexical_case(
        report,
        &f,
        "taxonomy-alias-search",
        "词表别名混合检索",
        "couch",
        "hybrid",
        &["room"],
    )
    .await;
    let start = Instant::now();
    f.db.rollback_ai_writes(Some("self-test"), None)?;
    let tags =
        f.db.connection()?
            .prepare("SELECT tag FROM entry_tags WHERE entry_id='room' ORDER BY tag")
            .map_err(err)?
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(err)?;
    report.check(
        "taxonomy-rollback",
        "分类治理",
        "撤销机器写入，保护人工标签",
        start,
        "手工标签",
        Ok((exact(&tags, &["手工标签"]), tags.join("、"))),
    );
    Ok(())
}

fn local(endpoint: &str) -> bool {
    lmstudio::validate_endpoint(endpoint).is_ok_and(|u| {
        matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
            && u.username().is_empty()
            && u.password().is_none()
    })
}
fn local_models(cfg: &AssetAiConfig) -> bool {
    let primary = !cfg.light_vision_model.is_empty()
        || !cfg.full_vision_model.is_empty()
        || !cfg.embedding_model.is_empty()
        || !cfg.rerank_model.is_empty();
    (!primary || local(&cfg.endpoint))
        && (cfg.image_model.is_empty() || local(super::storage::image_service(cfg).0))
}
async fn run(mode: Mode, cfg: AssetAiConfig) -> Result<Report, String> {
    let start = Instant::now();
    let mut report = Report::new(mode);
    baseline(&mut report).await.map_err(|error| {
        #[cfg(test)]
        eprintln!("synthetic baseline failed: {error}");
        #[cfg(not(test))]
        let _ = error;
        "基础测试库未能完成".to_string()
    })?;
    if mode == Mode::Model {
        if local_models(&cfg) {
            live::run_live(&mut report, cfg).await?;
        } else {
            report.push(
                "model-local-only",
                "真实模型",
                "本机服务保护",
                Instant::now(),
                "所有测试模型均使用本地 loopback",
                "fail",
                "检测到非本机或无效模型地址，未发送测试素材".into(),
                None,
            );
        }
    }
    report.elapsed_ms = start.elapsed().as_millis() as u64;
    report.metrics["caseCount"] = json!(report.cases.len());
    for status in ["pass", "fail", "skip"] {
        report.metrics[status] = json!(report.cases.iter().filter(|x| x.status == status).count());
    }
    Ok(report)
}
struct TestGuard<'a>(&'a AtomicBool);
impl Drop for TestGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release)
    }
}
impl AiIndexManager {
    pub async fn self_test(self: &Arc<Self>, req: Request) -> Result<Value, String> {
        if req.vault_id.is_empty() {
            return Err("请先选择资产库".into());
        }
        self.scoped_db(Some(&req.vault_id))?;
        let _guard = {
            let st = self.job_state.lock().map_err(|_| "任务状态不可用")?;
            if st.running || st.paused {
                return Err("请先完成或取消 AI 索引任务，再运行自测".into());
            }
            if self
                .self_test_running
                .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                .is_err()
            {
                return Err("已有 AI 自测正在运行".into());
            }
            TestGuard(&self.self_test_running)
        };
        // Snapshot only. Never retrieve or mutate real library data, or its active session.
        let cfg = self.get_config();
        serde_json::to_value(run(req.mode, cfg).await?).map_err(|_| "报告序列化失败".into())
    }
}
pub(crate) fn register_self_test(
    bridge: &BridgeRegistry,
    ai: &Arc<AiIndexManager>,
    disposers: &mut Vec<Box<dyn FnOnce() + Send>>,
) {
    let mgr = ai.clone();
    disposers.push(Box::new(bridge.register_typed(
        commands::ASSET_VAULT_AI_SELF_TEST,
        move |req: Request| {
            let mgr = mgr.clone();
            async move { mgr.self_test(req).await }
        },
    )));
}

#[cfg(test)]
mod tests;
