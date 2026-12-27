#![cfg(windows)]
use filelane_lib::{build_headless_kernel, shared::protocol::commands};
use serde_json::json;
use std::fs;
use tempfile::tempdir;

#[tokio::test]
async fn windows_tools_read_compare_and_modify_only_selected_files() {
    let root = tempdir().unwrap();
    let left = root.path().join("left");
    let right = root.path().join("right");
    fs::create_dir(&left).unwrap();
    fs::create_dir(&right).unwrap();
    let a = left.join("a.txt");
    let b = left.join("b.txt");
    fs::write(&a, "alpha").unwrap();
    fs::write(&b, "alpha").unwrap();
    fs::write(right.join("a.txt"), "bravo").unwrap();
    let host = build_headless_kernel(root.path().join("cache"), root.path().join("config"))
        .await
        .unwrap();
    let call = |req| host.bridge().invoke(commands::FS_TOOLS, req);
    let invoke = |op: &str, paths: serde_json::Value| call(json!({"op":op,"paths":paths}));
    let completed = call(json!({"op":"complete","query":root.path().join("lef")}))
        .await
        .unwrap();
    assert_eq!(completed["paths"][0], json!(left));
    let size = invoke("size", json!([left])).await.unwrap();
    assert_eq!(
        size["rows"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["label"] == "文件")
            .unwrap()["value"],
        "2"
    );
    let details = invoke("details", json!([a])).await.unwrap();
    assert!(
        details["rows"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["label"] == "磁盘占用")
    );
    let preview = invoke("preview", json!([a])).await.unwrap();
    assert_eq!(preview["text"], "alpha");
    let digest = invoke("hash", json!([a])).await.unwrap();
    assert_eq!(
        digest["rows"][1]["value"],
        "8ed3f6ad685b959ead7022518e1af76cd816f8e8ec7ccdda1ed4018e8f2223f8"
    );
    let result = invoke("compare", json!([left, right])).await.unwrap();
    assert_eq!(result["rows"][0]["label"], "内容不同");
    assert_eq!(result["rows"][1]["label"], "仅左侧");
    assert_eq!(
        invoke("compare", json!([a, right.join("a.txt")]))
            .await
            .unwrap()["rows"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        invoke("duplicates", json!([left])).await.unwrap()["rows"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        invoke("usage", json!([left])).await.unwrap()["rows"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    let transfer = json!({"op":"transfer","mode":"copy","target":right,"paths":[a]});
    assert_eq!(call(transfer.clone()).await.unwrap()["conflict"], true);
    assert_eq!(fs::read_to_string(right.join("a.txt")).unwrap(), "bravo");
    let mut replace = transfer;
    replace["query"] = json!("replace");
    call(replace).await.unwrap();
    assert_eq!(fs::read_to_string(right.join("a.txt")).unwrap(), "alpha");
    let mut rename = json!({"op":"rename","paths":[a,b],"query":"file_{n:03}"});
    let plan = call(rename.clone()).await.unwrap();
    assert!(a.exists() && b.exists());
    rename["op"] = json!("applyRename");
    assert!(call(rename.clone()).await.is_err());
    rename["expected"] = plan["paths"].clone();
    let changed = call(rename).await.unwrap();
    assert_eq!(changed["changes"].as_array().unwrap().len(), 2);
    assert!(left.join("file_001.txt").exists());
    let plan = call(json!({"op":"organize","paths":plan["paths"]}))
        .await
        .unwrap();
    let changed=call(json!({"op":"applyOrganize","paths":[left.join("file_001.txt"),left.join("file_002.txt")],"expected":plan["paths"]})).await.unwrap();
    assert_eq!(changed["changes"].as_array().unwrap().len(), 2);
    assert!(left.join("文档/file_002.txt").exists());
    let moved=call(json!({"op":"transfer","mode":"move","paths":[left.join("文档/file_002.txt")],"target":right})).await.unwrap();
    assert_eq!(moved["changed"], true);
    assert!(right.join("file_002.txt").exists());
    host.shutdown().await;
}
