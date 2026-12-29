#![cfg(all(
    feature = "plugin-tracedraw-bridge",
    feature = "plugin-review-pdf",
    feature = "plugin-order-pack"
))]

use std::fs;
use std::path::Path;

use filelane_lib::build_headless_kernel;
use filelane_lib::shared::protocol::commands;
use serde_json::{Value, json};
use tempfile::tempdir;

#[tokio::test]
async fn real_tracedraw_mcp_and_full_m1_to_m5_workflow_smoke() {
    let cache = tempdir().unwrap();
    let config = tempdir().unwrap();
    let project = tempdir().unwrap();
    let archive_dir = tempdir().unwrap();

    let kernel = build_headless_kernel(cache.path().to_path_buf(), config.path().to_path_buf())
        .await
        .expect("build headless kernel");

    // 1. M1: detect TraceDraw and ping real MCP server
    let status = kernel
        .bridge()
        .invoke(commands::TRACEDRAW_TOOLS, json!({ "action": "status" }))
        .await
        .expect("tracedraw:tools status");
    println!("TRACEDRAW STATUS: {status}");
    if status["tracedraw"]["installed"] != true {
        println!("TraceDraw not installed on this host, skipping live MCP steps.");
        kernel.shutdown().await;
        return;
    }

    let ping = kernel
        .bridge()
        .invoke(commands::TRACEDRAW_PING, Value::Null)
        .await
        .expect("tracedraw:ping");
    println!("TRACEDRAW PING: {ping}");
    assert_eq!(ping["ok"], true);
    let tools = ping["tools"].as_array().expect("tools array");
    assert!(tools.iter().any(|t| t["name"] == "run_script"));
    assert!(tools.iter().any(|t| t["name"] == "export"));
    assert!(tools.iter().any(|t| t["name"] == "save"));
    assert!(ping["version"].as_str().is_some());

    // 2. M3 + M2: generate a real CDR template & PSD file using batch-generate
    let tpl_path = archive_dir.path().join("master.cdr");
    let tpl_gen = kernel
        .bridge()
        .invoke(
            commands::TRACEDRAW_BATCH_GENERATE,
            json!({
                "projectRoot": archive_dir.path().to_string_lossy(),
                "createDirs": [],
                "rows": [{
                    "id": "tpl-seed",
                    "enabled": true,
                    "outputFormat": "cdr",
                    "outputName": "master",
                    "targetSubdir": "",
                    "values": {},
                    "widthMm": 297,
                    "heightMm": 210,
                    "fitToA3": true,
                    "groupName": "主层",
                    "paletteColors": ["#1d4ed8", "#f59e0b"],
                    "exportPreview": true
                }]
            }),
        )
        .await
        .expect("generate master template cdr");
    println!("MASTER TEMPLATE GEN: {tpl_gen}");
    assert_eq!(tpl_gen["succeeded"], 1, "master template gen failed: {tpl_gen}");
    assert!(tpl_path.is_file(), "master.cdr should exist");
    let master_bytes_before = fs::read(&tpl_path).unwrap();

    // Inspect master.cdr via tracedraw:inspect
    let inspect_cdr = kernel
        .bridge()
        .invoke(
            commands::TRACEDRAW_INSPECT,
            json!({ "path": tpl_path.to_string_lossy() }),
        )
        .await
        .expect("tracedraw:inspect");
    println!("TRACEDRAW INSPECT: {inspect_cdr}");

    // M2: scan template slots via public-archive:inspect-file & persist store
    let pub_inspect = kernel
        .bridge()
        .invoke(
            commands::PUBLIC_ARCHIVE_INSPECT_FILE,
            json!({ "path": tpl_path.to_string_lossy(), "scanTemplate": true }),
        )
        .await
        .expect("public-archive:inspect-file");
    println!("PUBLIC ARCHIVE INSPECT: {pub_inspect}");
    assert_eq!(pub_inspect["exists"], true);
    let scanned_slots = pub_inspect["templateSlots"]
        .as_array()
        .expect("templateSlots array");
    assert!(
        scanned_slots
            .iter()
            .any(|s| s["kind"] == "text" && s["key"] == "主标题"),
        "expected @text:主标题 slot in {scanned_slots:?}"
    );
    assert!(
        scanned_slots
            .iter()
            .any(|s| s["kind"] == "frame" && s["key"] == "画幅"),
        "expected @frame:画幅 slot in {scanned_slots:?}"
    );

    let save_store = kernel
        .bridge()
        .invoke(
            commands::PUBLIC_ARCHIVE_SAVE,
            json!({
                "store": {
                    "version": 1,
                    "storageDir": null,
                    "entries": [{
                        "id": "tpl-1",
                        "kind": "template",
                        "title": "实测母版",
                        "category": "CDR 模板",
                        "tags": ["测试"],
                        "sourcePath": tpl_path.to_string_lossy(),
                        "templateSlots": pub_inspect["templateSlots"],
                        "createdAt": "2026-12-30",
                        "updatedAt": "2026-12-30"
                    }],
                    "updatedAt": "2026-12-30"
                }
            }),
        )
        .await
        .expect("public-archive:save");
    assert_eq!(save_store["saved"], true);

    let loaded_store = kernel
        .bridge()
        .invoke(commands::PUBLIC_ARCHIVE_LOAD, Value::Null)
        .await
        .expect("public-archive:load");
    assert_eq!(loaded_store["store"]["entries"][0]["id"], "tpl-1");

    // 3. M3: batch scaffold project dirs + 2 CDR copies from master + 1 blank PSD
    let batch = kernel
        .bridge()
        .invoke(
            commands::TRACEDRAW_BATCH_GENERATE,
            json!({
                "projectRoot": project.path().to_string_lossy(),
                "createDirs": ["01_资料", "02_平面设计文件", "03_导图", "04_制作文件", "05_下单文件"],
                "rows": [
                    {
                        "id": "r1",
                        "enabled": true,
                        "outputFormat": "cdr",
                        "templatePath": tpl_path.to_string_lossy(),
                        "outputName": "门头拱门_v1",
                        "targetSubdir": "02_平面设计文件",
                        "values": { "主标题": "2026 新品发布会" },
                        "widthMm": 3000,
                        "heightMm": 1200,
                        "fitToA3": true,
                        "exportPreview": true
                    },
                    {
                        "id": "r2",
                        "enabled": true,
                        "outputFormat": "psd",
                        "outputName": "签到墙",
                        "targetSubdir": "02_平面设计文件",
                        "values": {},
                        "widthMm": 120,
                        "heightMm": 80,
                        "dpi": 72
                    }
                ]
            }),
        )
        .await
        .expect("tracedraw:batch-generate");
    println!("BATCH GEN: {batch}");
    assert_eq!(batch["succeeded"], 2);
    assert_eq!(batch["createdDirs"].as_array().unwrap().len(), 5);
    assert_eq!(
        fs::read(&tpl_path).unwrap(),
        master_bytes_before,
        "master.cdr in public archive must NEVER be modified"
    );

    let generated_cdr = batch["results"][0]["outputPath"].as_str().unwrap().to_string();
    let generated_png = batch["results"][0]["previewPath"].as_str().unwrap().to_string();
    let generated_psd = batch["results"][1]["outputPath"].as_str().unwrap().to_string();
    assert!(Path::new(&generated_cdr).is_file());
    assert!(Path::new(&generated_png).is_file());
    assert!(Path::new(&generated_psd).is_file());

    // 4. M4: export A3 PDF (twice to verify _v1 -> _v2 auto-increment)
    let review_dir = project.path().join("03_导图");
    let pdf1 = kernel
        .bridge()
        .invoke(
            commands::REVIEW_EXPORT_PDF,
            json!({
                "outputDir": review_dir.to_string_lossy(),
                "baseName": "客户审阅",
                "pages": [
                    { "path": generated_png, "title": "门头预览" },
                    { "path": generated_cdr, "title": "门头CDR自动导图" }
                ],
                "orientation": "landscape",
                "maxSizeMb": 19,
                "autoVersion": true
            }),
        )
        .await
        .expect("review:export-pdf v1");
    println!("REVIEW PDF v1: {pdf1}");
    assert_eq!(pdf1["version"], 1);
    let pdf1_bytes = fs::read(pdf1["outputPath"].as_str().unwrap()).unwrap();
    assert!(pdf1_bytes.starts_with(b"%PDF-1.4"));
    assert!(pdf1_bytes.len() <= 19 * 1024 * 1024);

    let pdf2 = kernel
        .bridge()
        .invoke(
            commands::REVIEW_EXPORT_PDF,
            json!({
                "outputDir": review_dir.to_string_lossy(),
                "baseName": "客户审阅",
                "pages": [{ "path": generated_png, "title": "门头预览" }],
                "orientation": "landscape",
                "maxSizeMb": 19,
                "autoVersion": true
            }),
        )
        .await
        .expect("review:export-pdf v2");
    assert_eq!(pdf2["version"], 2);

    // 5. M5: inspect dimensions on real PNG, PSD, CDR
    let insp_png = kernel
        .bridge()
        .invoke(commands::ORDER_INSPECT_FILE, json!({ "path": generated_png }))
        .await
        .unwrap();
    let insp_psd = kernel
        .bridge()
        .invoke(commands::ORDER_INSPECT_FILE, json!({ "path": generated_psd }))
        .await
        .unwrap();
    let insp_cdr = kernel
        .bridge()
        .invoke(commands::ORDER_INSPECT_FILE, json!({ "path": generated_cdr }))
        .await
        .unwrap();
    println!("ORDER INSPECT PNG: {insp_png}");
    println!("ORDER INSPECT PSD: {insp_psd}");
    println!("ORDER INSPECT CDR: {insp_cdr}");
    assert!(insp_png["widthPx"].as_u64().unwrap() > 0);
    assert!(insp_psd["widthPx"].as_u64().unwrap() > 0);
    assert_eq!(insp_cdr["widthMm"].as_f64(), Some(297.0));
    assert_eq!(insp_cdr["heightMm"].as_f64(), Some(210.0));
    assert_eq!(insp_cdr["pageCount"].as_u64(), Some(1));

    // 6. M5: execute order pack with copy-only outline/annotation + ZIP + manifest
    let cdr_bytes_before = fs::read(&generated_cdr).unwrap();
    let packed = kernel
        .bridge()
        .invoke(
            commands::ORDER_EXECUTE_PACK,
            json!({
                "projectRoot": project.path().to_string_lossy(),
                "outputSubdir": "05_下单文件",
                "batchName": "端到端实测下单包",
                "recipient": "测试工厂",
                "createZip": true,
                "rows": [{
                    "id": "ord-1",
                    "enabled": true,
                    "name": "门头拱门",
                    "widthMm": 3000,
                    "heightMm": 1200,
                    "quantity": 2,
                    "unit": "套",
                    "material": "户外黑底布",
                    "note": "四周打扣",
                    "productionFiles": [generated_cdr],
                    "previewScreenshots": [generated_png],
                    "convertToCurves": true,
                    "autoAnnotate": true
                }]
            }),
        )
        .await
        .expect("order:execute-pack");
    println!("ORDER PACK: {packed}");
    assert_eq!(packed["copiedFiles"], 2);
    assert!(Path::new(packed["manifestPath"].as_str().unwrap()).is_file());
    assert!(Path::new(packed["zipPath"].as_str().unwrap()).is_file());
    assert_eq!(
        fs::read(&generated_cdr).unwrap(),
        cdr_bytes_before,
        "original production CDR must NEVER be modified"
    );

    // 7. M5: export MCP client config
    let mcp_cfg = kernel
        .bridge()
        .invoke(commands::ORDER_MCP_CONFIG, Value::Null)
        .await
        .expect("order:mcp-config");
    println!("ORDER MCP CONFIG: {mcp_cfg}");
    assert!(mcp_cfg["headlessConfigJson"]
        .as_str()
        .unwrap()
        .contains("tracedraw.exe"));

    kernel.shutdown().await;
}
