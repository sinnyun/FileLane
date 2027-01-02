//! One typed read-only scan through the existing Host/Runtime/Task ownership.
use super::{Host, actions::Selection, package::{self, Kind, R, err}};
use crate::{
    core::{
        bridge::BoxFuture,
        fs_walk::check_library_ancestors,
        services::{TemplateScanProvider, TemplateScanSelection},
        thumb_revision::SourceRevision,
    },
    shared::domain::{TemplateSlotDescriptor, TemplateSlotKind},
};
use serde::Deserialize;
use std::{
    collections::HashSet,
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, Weak, atomic::Ordering},
};

pub(super) const MAX_BYTES: u64 = 4 << 20;
const MAX_SLOTS: usize = 10_000;

pub(super) struct Provider {
    pub host: Weak<Host>,
}

impl TemplateScanProvider for Provider {
    fn scan(&self, selection: TemplateScanSelection, path: PathBuf)
        -> BoxFuture<R<Option<Vec<TemplateSlotDescriptor>>>>
    {
        let weak = self.host.clone();
        Box::pin(async move {
            if !package::valid_id(&selection.id) || selection.capability_id.is_empty()
                || selection.capability_id.len() > 80
                || !selection.capability_id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b,b'-'|b'_')) {
                return Err("模板扫描器选择不合法".into());
            }
            let Some(host) = weak.upgrade() else { return Ok(None) };
            // A stale selection from a disabled, removed, or incompatible
            // package does not replace current data nor choose another worker.
            let Ok(Selection { rt, cap }) = host.select(
                &selection.id, Kind::TemplateScan, Some(&selection.capability_id)
            ).await else { return Ok(None) };
            if !cap.accepts("tdraw") {
                return Ok(None);
            }
            let task = host.actions.task(None, true)?;
            let cancel = task.cancel.clone();
            let id = selection.id;
            let capability = selection.capability_id;
            let revision = SourceRevision::read(&path).ok_or("无法核对模板源文件修订")?;
            let run = rt.clone();
            let input = path.clone();
            let slots = tokio::task::spawn_blocking(move || {
                run.scan_template(&input, &capability, &cancel)
            }).await.map_err(err)??;
            // Verify the exact still-active instance, then publish only this
            // request. Disable/update may have drained the previous runtime.
            let i = host.inner.lock().await;
            Host::check(&i)?;
            if task.cancel.load(Ordering::Acquire)
                || !i.live.get(&id).is_some_and(|active| Arc::ptr_eq(&active.runtime, &rt))
                || rt.check().is_err()
                || SourceRevision::read(&path) != Some(revision)
            {
                return Err("模板扫描器或源文件已切换，旧结果已丢弃".into());
            }
            Ok(Some(slots))
        })
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all="camelCase", deny_unknown_fields)]
struct WireSlot {
    key: String,
    kind: TemplateSlotKind,
    label: String,
    page_index: u32,
    layer_name: String,
    default_value: String,
}

pub(super) fn read_slots(path: &Path) -> R<Vec<TemplateSlotDescriptor>> {
    check_library_ancestors(path).map_err(err)?;
    let file = fs::File::open(path).map_err(err)?;
    let meta = file.metadata().map_err(err)?;
    if !meta.is_file() || meta.len() > MAX_BYTES {
        return Err("模板槽位结果必须为固定的普通 JSON 文件且不超过4MiB".into());
    }
    let mut data = Vec::new();
    file.take(MAX_BYTES + 1).read_to_end(&mut data).map_err(err)?;
    if data.len() as u64 > MAX_BYTES || data.len() as u64 != meta.len() {
        return Err("模板槽位结果超限或发生变化".into());
    }
    parse(&data)
}

fn bounded_name(value: &str) -> bool {
    !value.is_empty() && value.len() <= 4096 && !value.chars().any(char::is_control)
}

fn parse(data: &[u8]) -> R<Vec<TemplateSlotDescriptor>> {
    if data.len() as u64 > MAX_BYTES { return Err("模板槽位结果超过4MiB".into()) }
    let rows: Vec<WireSlot> = serde_json::from_slice(data).map_err(err)?;
    if rows.len() > MAX_SLOTS { return Err("模板槽位数量超过10000".into()) }
    let has_frame = rows.iter().any(|slot| slot.kind == TemplateSlotKind::Frame);
    let mut frames = HashSet::new();
    let mut group: Option<(String,u32)> = None;
    let mut page = 0;
    let mut slots = Vec::with_capacity(rows.len());
    for slot in rows {
        if !bounded_name(&slot.key) || slot.label != slot.key
            || slot.page_index == 0 || slot.page_index < page
            || slot.default_value.len() > 256 << 10
            || !matches!(slot.kind, TemplateSlotKind::Frame | TemplateSlotKind::Text | TemplateSlotKind::Image)
        {
            return Err("模板槽位字段、类型、页码或顺序不合法".into());
        }
        page = slot.page_index;
        if slot.kind == TemplateSlotKind::Frame {
            if !slot.key.starts_with("TPL_") || slot.key != slot.layer_name
                || !slot.default_value.is_empty() || !frames.insert(slot.key.clone()) {
                return Err("样式组名称、归属或内容不合法".into());
            }
            group = Some((slot.key.clone(), page));
        } else if has_frame {
            if !group.as_ref().is_some_and(|(name,p)| name == &slot.layer_name && *p == page) {
                return Err("模板槽位不属于当前样式组与页面".into());
            }
        } else if !slot.layer_name.is_empty() {
            return Err("无样式组模板不能引用不存在的组".into());
        }
        slots.push(TemplateSlotDescriptor {
            key: slot.key, kind: slot.kind, label: slot.label, page_index: slot.page_index,
            layer_name: slot.layer_name, default_value: slot.default_value,
        });
    }
    Ok(slots)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};
    fn row(key: &str, kind: &str, layer: &str, page: u32) -> Value {
        json!({"key":key,"label":key,"kind":kind,"layerName":layer,"pageIndex":page,"defaultValue":""})
    }
    fn value(rows: Vec<Value>) -> Vec<u8> { serde_json::to_vec(&rows).unwrap() }


    #[cfg(windows)]
    #[tokio::test]
    #[ignore = "requires real independently built protocol5 ZIP; set FILELANE_EXTENSION_TEST_TDRAW_ZIP"]
    async fn actual_template_scan_package_and_fallback() {
        use crate::shared::protocol::commands;
        use flate2::{Compression, write::GzEncoder};
        use std::io::Write;
        const SCANNER: &str = "io.filelane.extensions.tdraw-template-scan";
        let zip = PathBuf::from(std::env::var_os("FILELANE_EXTENSION_TEST_TDRAW_ZIP").unwrap());
        assert!(zip.is_file());
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("变量.tdraw");
        let compressed = temp.path().join("变量-压缩.tdraw");
        let empty = temp.path().join("空模板.tdraw");
        let invalid = temp.path().join("损坏模板.tdraw");
        let duplicate = temp.path().join("重复组.tdraw");
        let text = |name: &str, default: &str| json!({
            "name": name, "kind": {"type":"text", "spans":[{"text":default}]}
        });
        let image = json!({"name":"@image:Logo", "kind":{"type":"bitmap"}});
        let group = |name: &str, children: Vec<Value>| json!({
            "name":name, "kind":{"type":"group","children":children}
        });
        let page = |shapes: Vec<Value>| json!({"layers":[{"shapes":shapes}]});
        let fixture = json!({"pages":[
            page(vec![group("TPL_桌卡",vec![text("@text:姓名","名字"),text("$姓名","背面"),image]),
                group("TPL_邀请",vec![text("$公司","公司")])]),
            page(vec![group("TPL_展签",vec![text("LF_PAGE_TITLE","展品")])])
        ]});
        let bytes = serde_json::to_vec(&fixture).unwrap();
        fs::write(&source, &bytes).unwrap();
        let mut gzip = GzEncoder::new(Vec::new(), Compression::fast());
        gzip.write_all(&bytes).unwrap();
        let gzip = gzip.finish().unwrap();
        fs::write(&compressed, &gzip).unwrap();
        fs::write(&empty, b"{\"pages\":[{\"layers\":[]}]}").unwrap();
        fs::write(&invalid, b"not valid JSON").unwrap();
        fs::write(&duplicate, serde_json::to_vec(&json!({"pages":[
            page(vec![group("TPL_重复",vec![]),group("TPL_重复",vec![])])
        ]})).unwrap()).unwrap();
        async fn inspect(kernel: &crate::core::BackendKernel, path: &Path, selected: bool, scan: bool) -> Value {
            let mut req=json!({"path":path,"scanTemplate":scan});
            if selected { req["templateScanner"]=json!({"id":SCANNER,"capabilityId":"tdraw_scan"}); }
            kernel.bridge().invoke(commands::PUBLIC_ARCHIVE_INSPECT_FILE,req).await.unwrap()
        }
        let kernel=crate::build_headless_kernel(temp.path().join("cache"),temp.path().join("config")).await.unwrap();
        let baseline=inspect(&kernel,&source,false,true).await;
        let slots=baseline["templateSlots"].as_array().unwrap();
        assert_eq!(slots.len(),8);
        assert_eq!(slots[1]["key"],"姓名"); assert_eq!(slots[2]["key"],"姓名");
        assert_eq!(slots[3]["kind"],"image");
        let row=kernel.bridge().invoke(commands::EXTENSION_HOST_INSTALL,json!({"path":zip})).await.unwrap();
        assert_eq!(row["manifest"]["id"],SCANNER);
        assert_eq!(row["manifest"]["worker"]["protocolVersion"],5);
        assert_eq!(row["enabled"],false);
        let fallback=inspect(&kernel,&source,true,true).await;
        assert_eq!(fallback["templateSlots"],baseline["templateSlots"]);
        assert!(fallback["scanWarning"].as_str().unwrap().contains("内置扫描器"));
        let enable=kernel.bridge().invoke(commands::EXTENSION_HOST_SET_ENABLED,json!({"id":SCANNER,"enabled":true})).await.unwrap();
        assert_eq!(enable["active"],true);
        for path in [&source,&compressed] {
            let before=fs::read(path).unwrap();
            let scan=inspect(&kernel,path,true,true).await;
            assert_eq!(scan["templateSlots"],baseline["templateSlots"],"{scan}");
            assert!(scan["scanWarning"].is_null(),"{scan}");
            assert_eq!(before,fs::read(path).unwrap());
        }
        let result=inspect(&kernel,&empty,true,true).await;
        assert_eq!(result["templateSlots"],json!([]));
        assert!(result["scanWarning"].is_null(),"{result}");
        for path in [&invalid,&duplicate] {
            let result=inspect(&kernel,path,true,true).await;
            assert!(result["templateSlots"].is_null(),"{result}");
            assert!(result["scanWarning"].as_str().unwrap().contains("外置模板扫描失败"),"{result}");
        }
        assert!(inspect(&kernel,&source,true,false).await["templateSlots"].is_null());
        let disabled=kernel.bridge().invoke(commands::EXTENSION_HOST_SET_ENABLED,json!({"id":SCANNER,"enabled":false})).await.unwrap();
        assert_eq!(disabled["active"],false);
        let fallback=inspect(&kernel,&source,true,true).await;
        assert_eq!(fallback["templateSlots"],baseline["templateSlots"]);
        assert!(fallback["scanWarning"].as_str().unwrap().contains("内置扫描器"));
        kernel.bridge().invoke(commands::EXTENSION_HOST_UNINSTALL,json!({"id":SCANNER})).await.unwrap();
        assert_eq!(inspect(&kernel,&source,true,true).await["templateSlots"],baseline["templateSlots"]);
        assert_eq!(fs::read(&source).unwrap(),bytes);
        assert_eq!(fs::read(&compressed).unwrap(),gzip);
        kernel.shutdown().await;
        println!("real template scan: 8 ordered fields, JSON/gzip parity, valid empty, corrupt/duplicate failure, disable/uninstall fallback, originals unchanged");
    }

    #[test]
    fn preserves_repeated_ordered_fields_and_distinguishes_empty() {
        assert!(parse(b"[]").unwrap().is_empty());
        let slots = parse(&value(vec![
            row("TPL_桌卡","frame","TPL_桌卡",1),row("姓名","text","TPL_桌卡",1),
            row("姓名","text","TPL_桌卡",1),row("Logo","image","TPL_桌卡",1),
            row("TPL_展签","frame","TPL_展签",2),row("名称","text","TPL_展签",2),
        ])).unwrap();
        assert_eq!(slots.len(),6);
        assert_eq!(slots[1],slots[2]);
        assert_eq!(slots[3].kind,TemplateSlotKind::Image);
        assert_eq!(slots[4].page_index,2);
    }
    #[test]
    fn refuses_bad_group_duplicate_frame_page_kind_and_unknown_field() {
        let mut extra=row("姓名","text","",1);extra["untrusted"]=json!("x");
        for rows in [
            vec![row("姓名","text","TPL_missing",1)],
            vec![row("TPL_same","frame","TPL_same",1),row("TPL_same","frame","TPL_same",2)],
            vec![row("TPL_ok","frame","TPL_ok",1),row("姓名","text","TPL_ok",2)],
            vec![row("a","text","",0)],vec![row("a","color","",1)],vec![extra],
            vec![row("","text","",1)],vec![row("a","text","",2),row("b","text","",1)],
        ] { assert!(parse(&value(rows)).is_err()); }
        assert!(parse(b"{\"slots\":[]}").is_err());
    }
    #[test]
    fn rejects_file_and_item_limits_without_partial_results() {
        let dir=tempfile::tempdir().unwrap();
        let result=dir.path().join("slots.json");
        fs::write(&result,vec![b' ';MAX_BYTES as usize+1]).unwrap();
        assert!(read_slots(&result).is_err());
        assert!(parse(&value(vec![row("a","text","",1);MAX_SLOTS+1])).is_err());
    }
}
