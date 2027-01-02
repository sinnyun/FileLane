//! TraceDraw revision-1 read-only parser. The independent scanner packages this
//! exact source; the built-in fallback and document generation share it.
use super::{TemplateSlotDescriptor, TemplateSlotKind};
use flate2::read::GzDecoder;
use serde_json::Value;
use std::{fs::File, io::{Cursor, Read}, path::Path};

const LIMIT: u64 = 128 << 20;

pub(super) fn load(path: &Path) -> Result<Value, String> {
    if !path
        .extension()
        .is_some_and(|s| s.eq_ignore_ascii_case("tdraw"))
    {
        return Err("请选择 .tdraw 模板".into());
    }
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    let mut magic = [0; 2];
    file.read_exact(&mut magic).map_err(|e| e.to_string())?;
    let stream = Cursor::new(magic).chain(file);
    let reader: Box<dyn Read> = if magic == [31, 139] {
        Box::new(GzDecoder::new(stream))
    } else {
        Box::new(stream)
    };
    let mut data = Vec::new();
    reader
        .take(LIMIT + 1)
        .read_to_end(&mut data)
        .map_err(|e| e.to_string())?;
    if data.len() as u64 > LIMIT {
        return Err("模板解压后超过 128 MiB".into());
    }
    let doc: Value =
        serde_json::from_slice(&data).map_err(|e| format!("无法读取 TraceDraw 模板：{e}"))?;
    if doc["pages"].as_array().is_none_or(Vec::is_empty) {
        return Err("模板缺少页面".into());
    }
    Ok(doc)
}

pub(super) fn field(s: &Value) -> Option<(&str, TemplateSlotKind)> {
    let name = s["name"].as_str()?.trim();
    if s["kind"]["type"] == "bitmap" {
        let key = name.strip_prefix("@image:")?.trim();
        return (!key.is_empty()).then_some((key, TemplateSlotKind::Image));
    }
    if s["kind"]["type"] != "text" {
        return None;
    }
    let key = match name {
        "LF_PAGE_NUMBER" => "序号",
        "LF_PAGE_TITLE" | "$标题" => "主标题",
        "LF_PROJECT_NAME" => "项目名称",
        "LF_MATERIAL_SPEC" => "规格",
        "LF_FIELD_MATERIAL" => "材质",
        "LF_FIELD_CRAFT" => "工艺",
        "LF_FIELD_SIZE" => "尺寸",
        "LF_FIELD_QUANTITY" => "数量",
        "LF_FIELD_NOTE" => "备注",
        _ => name
            .strip_prefix('$')
            .or_else(|| name.strip_prefix("@text:"))?,
    };
    let key = key.trim();
    (!key.is_empty()).then_some((key, TemplateSlotKind::Text))
}

pub(super) fn groups(doc: &Value) -> impl Iterator<Item = (usize, usize, usize, &str)> {
    doc["pages"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
        .flat_map(|(p, page)| {
            page["layers"]
                .as_array()
                .into_iter()
                .flatten()
                .enumerate()
                .flat_map(move |(l, layer)| {
                    layer["shapes"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .enumerate()
                        .filter_map(move |(i, s)| {
                            let name = s["name"].as_str()?;
                            (name.starts_with("TPL_") && s["kind"]["type"] == "group")
                                .then_some((p, l, i, name))
                        })
                })
        })
}

fn scan_shapes(shapes: &[Value], group: &str, page: u32, slots: &mut Vec<TemplateSlotDescriptor>) {
    for s in shapes {
        if let Some((key, kind)) = field(s) {
            slots.push(TemplateSlotDescriptor {
                key: key.into(),
                label: key.into(),
                kind,
                page_index: page,
                layer_name: group.into(),
                default_value: s["kind"]["spans"].as_array().into_iter().flatten()
                    .filter_map(|span| span["text"].as_str()).collect(),
            });
        }
        if let Some(children) = s["kind"]["children"].as_array() {
            scan_shapes(children, group, page, slots)
        }
    }
}

pub fn scan(path: &Path) -> Result<Vec<TemplateSlotDescriptor>, String> {
    let doc = load(path)?;
    let mut slots = Vec::new();
    for (p, l, i, name) in groups(&doc) {
        if slots
            .iter()
            .any(|s: &TemplateSlotDescriptor| s.kind == TemplateSlotKind::Frame && s.key == name)
        {
            return Err(format!("样式组名称重复：{name}"));
        }
        slots.push(TemplateSlotDescriptor {
            key: name.into(),
            kind: TemplateSlotKind::Frame,
            label: name.into(),
            page_index: p as u32 + 1,
            layer_name: name.into(),
            default_value: String::new(),
        });
        scan_shapes(
            &doc["pages"][p]["layers"][l]["shapes"].as_array().unwrap()[i..=i],
            name,
            p as u32 + 1,
            &mut slots,
        );
    }
    if slots.is_empty() {
        for (p, page) in doc["pages"].as_array().unwrap().iter().enumerate() {
            for layer in page["layers"].as_array().into_iter().flatten() {
                if let Some(shapes) = layer["shapes"].as_array() {
                    scan_shapes(shapes, "", p as u32 + 1, &mut slots)
                }
            }
        }
    }
    Ok(slots)
}

