//! Targeted regressions for the single-page roster path. No user archive or GUI.
use super::*;
use crate::core::tdraw::Grid;

fn req(out: &Path, source: &Path, logo: &Path) -> BatchGenerateRequest {
    let rows = ["赵宁", "李研", "林言"]
        .iter()
        .enumerate()
        .map(|(i, &name)| BatchGenerateRow {
            id: i.to_string(),
            enabled: true,
            output_format: "tracedraw".into(),
            save_to_project: true,
            template_path: Some(source.to_string_lossy().into()),
            output_name: "来宾桌卡".into(),
            layout: Some("archive".into()),
            group_name: Some("TPL_桌卡".into()),
            values: BTreeMap::from([
                ("人物姓名".into(), json!(name)),
                ("人物公司".into(), json!(format!("单位{i}"))),
                ("Logo".into(), json!(logo)),
            ]),
            ..Default::default()
        })
        .collect();
    BatchGenerateRequest {
        standalone_output_dir: Some(out.to_string_lossy().into()),
        rows,
        grid: Some(Grid {
            columns: 2,
            gap_x: 4.,
            gap_y: 3.,
            margin: 2.,
        }),
        ..Default::default()
    }
}
fn template() -> Value {
    let side = json!({"kind":{"type":"group","children":[
        {"name":"$人物姓名","kind":{"type":"text","spans":[{"text":"示例姓名"}]}},
        {"name":"$人物公司","kind":{"type":"text","spans":[{"text":"示例单位"}]}},
        {"name":"@image:Logo","kind":{"type":"bitmap","png":"blob:0"}}
    ]}});
    json!({"blobs":["master-logo"],"pages":[{"layers":[{"shapes":[
        {"name":"TPL_桌卡","kind":{"type":"group","children":[
            {"name":"LF_BATCH_FRAME","kind":{"type":"rect","rect":{"x0":0,"y0":0,"x1":210,"y1":297}}},
            side.clone(),side
        ]}}
    ]}]}]})
}

#[tokio::test]
async fn roster_grid_writes_all_rows_to_one_file_in_picked_existing_directory() {
    let tmp = tempfile::tempdir().unwrap();
    let out = tmp.path().join("out");
    fs::create_dir(&out).unwrap();
    let source = tmp.path().join("母版.tdraw");
    let original = template().to_string();
    fs::write(&source, &original).unwrap();
    let logo = tmp.path().join("logo.png");
    image::RgbImage::from_pixel(2, 3, image::Rgb([123, 32, 9]))
        .save(&logo)
        .unwrap();
    let logo2 = tmp.path().join("other.png");
    image::RgbImage::from_pixel(3, 2, image::Rgb([9, 32, 123]))
        .save(&logo2)
        .unwrap();
    let existing = out.join("来宾桌卡_拼版.tdraw");
    fs::write(&existing, b"keep").unwrap();
    let mut request = req(&out, &source, &logo);
    request.rows[2].values.insert("Logo".into(), json!(logo2));
    let result = execute_batch_generate(&EventBus::new(), &McpSessionManager::default(), request)
        .await
        .unwrap();
    assert_eq!(
        (result.succeeded, result.failed),
        (3, 0),
        "{:?}",
        result.results
    );
    assert!(result.created_dirs.is_empty());
    let output = result.results[0].output_path.as_deref().unwrap();
    assert!(
        result
            .results
            .iter()
            .all(|r| r.output_path.as_deref() == Some(output))
    );
    let file: Value =
        serde_json::from_reader(flate2::read::GzDecoder::new(File::open(output).unwrap())).unwrap();
    assert_eq!(file["pages"].as_array().unwrap().len(), 1);
    let page = &file["pages"][0];
    assert_eq!(page["size"], json!({"width":428.,"height":601.}));
    let groups = page["layers"][0]["shapes"].as_array().unwrap();
    assert_eq!(groups.len(), 3);
    for (i, (name, x, y, blob)) in [
        ("赵宁", 2., 302., "blob:1"),
        ("李研", 216., 302., "blob:1"),
        ("林言", 2., 2., "blob:2"),
    ]
    .into_iter()
    .enumerate()
    {
        assert_eq!(groups[i]["transform"], json!([1., 0., 0., 1., x, y]));
        for side in [1, 2] {
            let items = &groups[i]["kind"]["children"][side]["kind"]["children"];
            assert_eq!(items[0]["kind"]["spans"][0]["text"], name);
            assert_eq!(items[1]["kind"]["spans"][0]["text"], format!("单位{i}"));
            assert_eq!(items[2]["kind"]["png"], blob);
        }
    }
    assert_eq!(file["blobs"].as_array().unwrap().len(), 3);
    assert_eq!(fs::read(&existing).unwrap(), b"keep");
    assert_eq!(fs::read_to_string(source).unwrap(), original);
    assert_eq!(fs::read_dir(&out).unwrap().count(), 2);
}

#[test]
fn roster_target_limits_and_direct_output_only() {
    let tmp = tempfile::tempdir().unwrap();
    let fresh = || req(tmp.path(), Path::new("master.tdraw"), Path::new("logo.png"));
    let root = |request: &BatchGenerateRequest| {
        batch_output_root(
            request,
            &request
                .rows
                .iter()
                .filter(|r| r.enabled)
                .collect::<Vec<_>>(),
        )
    };
    let mut r = fresh();
    r.create_dirs.push("wrong".into());
    assert!(root(&r).is_err());
    let mut r = fresh();
    r.rows[0].target_subdir = "../escape".into();
    assert!(root(&r).is_err());
    let mut r = fresh();
    r.rows[0].save_to_project = false;
    assert!(root(&r).is_err());
    let mut r = fresh();
    r.grid = None;
    assert!(root(&r).is_err());
    let mut r = fresh();
    r.project_root = tmp.path().to_string_lossy().into();
    assert!(root(&r).is_err());
    let mut r = fresh();
    r.rows.resize(MAX_ROSTER_ROWS, r.rows[0].clone());
    assert!(root(&r).is_ok());
    r.rows.push(r.rows[0].clone());
    assert!(root(&r).is_err());
    for invalid in [
        "relative-output".to_string(),
        tmp.path().join("absent").to_string_lossy().into(),
        tmp.path().join("..").to_string_lossy().into(),
    ] {
        let mut r = fresh();
        r.standalone_output_dir = Some(invalid);
        assert!(root(&r).is_err());
    }
    assert_eq!(fs::read_dir(tmp.path()).unwrap().count(), 0);
}

#[tokio::test]
async fn roster_custom_group_discovers_fields_and_generates_only_its_own_artwork() {
    use crate::shared::domain::TemplateSlotKind;
    let tmp = tempfile::tempdir().unwrap();
    let source = tmp.path().join("物料.tdraw");
    let out = tmp.path().join("结果");
    fs::create_dir(&out).unwrap();
    let bitmap = tmp.path().join("product.png");
    image::RgbImage::new(3, 4).save(&bitmap).unwrap();
    let group = "TPL_仓储标签";
    let shape = json!({"kind":{"type":"group","children":[
        {"name":"LF_BATCH_FRAME","kind":{"type":"rect","rect":{"x0":0,"y0":0,"x1":80,"y1":35}}},
        {"name":"$ 批号","kind":{"type":"text","spans":[{"text":"批次","bold":true},{"text":"ABC","italic":true}]}},
        {"name":"@text:库位","kind":{"type":"text","spans":[{"text":"H-1"}]}},
        {"name":"@image:商品实拍","kind":{"type":"bitmap","png":"blob:0"}},
        {"name":"普通装饰","kind":{"type":"text","spans":[{"text":"仓储"}]}},
        {"name":"$","kind":{"type":"text","spans":[{"text":"美元符号"}]}}
    ]},"name":group});
    let master = json!({"pages":[{"layers":[{"shapes":[
        {"name":"TPL_另一个样式","kind":{"type":"group","children":[{"name":"$无关字段","kind":{"type":"text"}}]}},shape
    ]}]}],"blobs":[]});
    fs::write(&source, master.to_string()).unwrap();
    let slots = crate::core::tdraw::scan(&source).unwrap();
    let vars = slots
        .iter()
        .filter(|s| s.layer_name == group && s.kind != TemplateSlotKind::Frame)
        .collect::<Vec<_>>();
    assert_eq!(
        vars.iter().map(|s| s.key.as_str()).collect::<Vec<_>>(),
        ["批号", "库位", "商品实拍"]
    );
    assert_eq!(vars[0].default_value, "批次ABC");
    assert_eq!(vars[2].kind, TemplateSlotKind::Image);
    let mut request = req(&out, &source, &bitmap);
    for (i, row) in request.rows.iter_mut().enumerate() {
        row.group_name = Some(group.into());
        row.values = BTreeMap::from([
            ("批号".into(), json!("批次ABC")),
            ("库位".into(), json!(format!("区-{i}"))),
            ("商品实拍".into(), json!(bitmap)),
        ]);
    }
    let res = execute_batch_generate(&EventBus::new(), &McpSessionManager::default(), request)
        .await
        .unwrap();
    assert_eq!(res.succeeded, 3);
    let file: Value = serde_json::from_reader(flate2::read::GzDecoder::new(
        File::open(res.results[0].output_path.as_ref().unwrap()).unwrap(),
    ))
    .unwrap();
    let page = &file["pages"][0];
    assert_eq!(page["size"], json!({"width":168.,"height":77.}));
    let shapes = page["layers"][0]["shapes"].as_array().unwrap();
    assert_eq!(shapes.len(), 3);
    for (i, g) in shapes.iter().enumerate() {
        let children = &g["kind"]["children"];
        assert_eq!(children[1]["kind"]["spans"][1]["italic"], true);
        assert_eq!(children[2]["kind"]["spans"][0]["text"], format!("区-{i}"));
        assert_eq!(children[3]["kind"]["png"], "blob:0");
        assert_eq!(children[4]["kind"]["spans"][0]["text"], "仓储");
    }
}

#[test]
fn precise_batch_filename_accepts_unicode_and_rejects_paths_devices_and_oversized_names() {
    assert_eq!(
        batch_file_stem("  全体桌卡-第二批  ").unwrap(),
        "全体桌卡-第二批"
    );
    assert_eq!(batch_file_stem("会议2026.01.TDRAW").unwrap(), "会议2026.01");
    let long = "名".repeat(241);
    for wrong in [
        "",
        " ",
        ".",
        "..",
        ".tdraw",
        "a..tdraw",
        "a/子项",
        r"a\子项",
        r"F:\out",
        "file:stream",
        "COM1",
        "COM².tdraw",
        "LPT3.extra",
        "PRN .tdraw",
        "NUL",
        "CONIN$",
        "no*wild",
        "hello\tthere",
        long.as_str(),
    ] {
        assert!(batch_file_stem(wrong).is_err(), "accepted {wrong:?}");
    }
}

#[tokio::test]
async fn named_batch_uses_independent_filename_in_standalone_and_project_output() {
    let tmp = tempfile::tempdir().unwrap();
    let source = tmp.path().join("母版.tdraw");
    let original = template().to_string();
    fs::write(&source, &original).unwrap();
    let logo = tmp.path().join("logo.png");
    image::RgbImage::new(2, 3).save(&logo).unwrap();
    for standalone in [true, false] {
        let root = tmp.path().join(if standalone { "out" } else { "project" });
        fs::create_dir(&root).unwrap();
        let target = if standalone {
            root.clone()
        } else {
            root.join("设计稿").join("排版")
        };
        fs::create_dir_all(&target).unwrap();
        let existing = target.join("整批名单.tdraw");
        fs::write(&existing, b"old output").unwrap();
        let make = || {
            let mut request = req(&root, &source, &logo);
            request.batch_file_name = Some("整批名单.TDRAW".into());
            // Explicit batch name wins irrespective of row label, including a missing legacy label.
            request.rows[0].output_name.clear();
            if !standalone {
                request.project_root = root.to_string_lossy().into();
                request.standalone_output_dir = None;
                for row in &mut request.rows {
                    row.target_subdir = "设计稿/排版".into();
                }
            }
            request
        };
        let response =
            execute_batch_generate(&EventBus::new(), &McpSessionManager::default(), make())
                .await
                .unwrap();
        assert_eq!(
            (response.succeeded, response.failed),
            (3, 0),
            "{:?}",
            response.results
        );
        for row in &response.results {
            assert_eq!(
                Path::new(row.output_path.as_ref().unwrap()),
                target.join("整批名单_1.tdraw")
            );
        }
        let data: Value = serde_json::from_reader(flate2::read::GzDecoder::new(
            File::open(target.join("整批名单_1.tdraw")).unwrap(),
        ))
        .unwrap();
        assert_eq!(data["title"], "整批名单");
        assert_eq!(data["pages"].as_array().unwrap().len(), 1);
        assert_eq!(
            data["pages"][0]["layers"][0]["shapes"]
                .as_array()
                .unwrap()
                .len(),
            3
        );
        let mut invalid = make();
        invalid.batch_file_name = Some("../outside".into());
        assert!(
            execute_batch_generate(&EventBus::new(), &McpSessionManager::default(), invalid)
                .await
                .is_err()
        );
        assert_eq!(fs::read(&existing).unwrap(), b"old output");
        assert_eq!(fs::read_dir(&target).unwrap().count(), 2);
    }
    assert_eq!(fs::read_to_string(source).unwrap(), original);
    let absent = tmp.path().join("not-created");
    let mut malformed = req(&absent, &tmp.path().join("母版.tdraw"), &logo);
    malformed.standalone_output_dir = None;
    malformed.project_root = absent.to_string_lossy().into();
    malformed.create_dirs = vec!["不应创建".into()];
    malformed.batch_file_name = Some("坏/文件名".into());
    assert!(
        execute_batch_generate(
            &EventBus::new(),
            &McpSessionManager::default(),
            malformed.clone()
        )
        .await
        .is_err()
    );
    malformed.batch_file_name = Some("有效名称".into());
    malformed.grid = None;
    assert!(
        execute_batch_generate(&EventBus::new(), &McpSessionManager::default(), malformed)
            .await
            .is_err()
    );
    assert!(!absent.exists());
}
