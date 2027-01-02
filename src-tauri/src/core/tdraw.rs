use crate::shared::domain::{TemplateSlotDescriptor, TemplateSlotKind};
use base64::{Engine, engine::general_purpose::STANDARD};
use flate2::{Compression, write::GzEncoder};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    io::{Cursor, Write},
    path::Path,
};

mod read;
use read::{field, groups, load};
pub use read::scan;

// A single roster may repeat the same logo across hundreds of people, twice
// per card. Each distinct path is decoded/embedded once per output document.
type ImageSlots = BTreeMap<String, (usize, u32, u32)>;

fn fill(
    shapes: &mut [Value],
    values: &BTreeMap<String, Value>,
    blobs: &mut Value,
    images: &mut ImageSlots,
) -> Result<(), String> {
    for s in shapes {
        if let Some((key, kind)) = field(s) {
            if let Some(value) = values
                .get(key)
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                if kind == TemplateSlotKind::Image {
                    let (index, width, height) = match images.get(value) {
                        Some(entry) => *entry,
                        None => {
                            let image = image::open(value).map_err(|e| format!("图片槽位 {key} 读取失败：{e}"))?;
                            let mut bytes = Cursor::new(Vec::new());
                            image.write_to(&mut bytes, image::ImageFormat::Png).map_err(|e| e.to_string())?;
                            let list = blobs.as_array_mut().ok_or("模板图片数据异常")?;
                            let entry = (list.len(), image.width(), image.height());
                            list.push(json!(STANDARD.encode(bytes.into_inner())));
                            images.insert(value.to_string(), entry);
                            entry
                        }
                    };
                    s["kind"]["png"] = json!(format!("blob:{index}"));
                    s["kind"]["width_px"] = json!(width);
                    s["kind"]["height_px"] = json!(height);
                } else if let Some(spans) =
                    s["kind"]["spans"].as_array_mut().filter(|a| !a.is_empty())
                {
                    // Preserve rich formatting when an unchanged default was submitted.
                    if spans.iter().filter_map(|s| s["text"].as_str()).collect::<String>() != value {
                        spans.truncate(1);
                        spans[0]["text"] = json!(value);
                    }
                }
            }
        }
        if let Some(children) = s["kind"].get_mut("children").and_then(Value::as_array_mut) {
            fill(children, values, blobs, images)?
        }
    }
    Ok(())
}

mod grid;
pub use grid::Grid;

pub fn generate(
    path: &Path,
    group: &str,
    title: &str,
    values: &BTreeMap<String, Value>,
    output: &Path,
    grid: Option<(&Grid, &[BTreeMap<String, Value>])>,
) -> Result<(), String> {
    let mut doc = load(path)?;
    let selected = groups(&doc)
        .filter(|(_, _, _, name)| *name == group)
        .map(|(p, l, i, _)| (p, l, i))
        .collect::<Vec<_>>();
    if !group.is_empty() || groups(&doc).next().is_some() {
        let [(p, l, i)] = selected.as_slice() else {
            return Err("请选择唯一的 TPL_ 样式组，或重新扫描模板".into());
        };
        let mut page = doc["pages"][*p].take();
        let mut layer = page["layers"][*l].take();
        let shape = layer["shapes"][*i].take();
        layer["shapes"] = Value::Array(vec![shape]);
        page["layers"] = Value::Array(vec![layer]);
        doc["pages"] = Value::Array(vec![page]);
    }
    let mut blobs = doc["blobs"].take();
    if blobs.is_null() {
        blobs = json!([])
    }
    if let Some((options, records)) = grid {
        if group.is_empty() {
            return Err("拼版需要选择 TPL_ 样式组".into());
        }
        grid::arrange(&mut doc, options, records, &mut blobs)?;
    } else {
        let mut images = ImageSlots::new();
        for page in doc["pages"].as_array_mut().unwrap() {
            for layer in page["layers"].as_array_mut().ok_or("缺少图层")? {
                if let Some(shapes) = layer["shapes"].as_array_mut() {
                    fill(shapes, values, &mut blobs, &mut images)?
                }
            }
        }
    }
    doc["blobs"] = blobs;
    doc["title"] = json!(title);
    // Never expose a partial output to indexing/sync or overwrite a colliding file.
    let parent = output.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    let mut encoder = GzEncoder::new(temp.as_file_mut(), Compression::fast());
    serde_json::to_writer(&mut encoder, &doc).map_err(|e| e.to_string())?;
    encoder.finish().and_then(|file| file.flush()).map_err(|e| e.to_string())?;
    temp.persist_noclobber(output).map(|_| ()).map_err(|e| format!("不能保存拼版/画稿（不会覆盖已有文件）：{e}"))
}
