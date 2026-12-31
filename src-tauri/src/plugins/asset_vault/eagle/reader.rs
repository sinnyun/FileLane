//! Eagle 3/4 folder libraries and native pack.json exports. Source paths are read-only.
//! Never read a disk path supplied by the manifest: enumerate actual direct children.
use crate::core::fs_walk::check_library_ancestors;
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
};

pub(super) type R<T> = Result<T, String>;
const JSON_LIMIT: u64 = 64 << 20;
const FILE_LIMIT: u64 = 16 << 30;
const TOTAL_LIMIT: u64 = 64 << 30;
const MEMBER_LIMIT: usize = 500_000;
pub(super) fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub(super) fn checked(p: &Path) -> R<()> {
    check_library_ancestors(p).map_err(err)
}
pub(super) struct Item {
    pub raw: Value,
    pub sidecar_conflicts: Option<serde_json::Map<String, Value>>,
    pub rel: Option<PathBuf>,
}
pub(super) struct Inventory {
    pub root: PathBuf,
    pub header: Value,
    pub items: Vec<Item>,
    pub folders: Vec<(String, String, Option<String>, i64)>,
}
fn json(p: &Path) -> R<Value> {
    checked(p)?;
    let mut data = Vec::new();
    File::open(p)
        .map_err(err)?
        .take(JSON_LIMIT + 1)
        .read_to_end(&mut data)
        .map_err(err)?;
    if data.len() as u64 > JSON_LIMIT {
        return Err("Eagle 元数据超过安全上限".into());
    }
    serde_json::from_slice(data.strip_prefix(&[239, 187, 191]).unwrap_or(&data))
        .map_err(|e| format!("Eagle 元数据格式错误 {}：{e}", p.display()))
}
fn safe_part(s: &str) -> bool {
    let upper = s
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    !(s.is_empty()
        || s == "."
        || s == ".."
        || s.ends_with([' ', '.'])
        || s.chars()
            .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
        || matches!(
            upper.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        )
        || (["COM", "LPT"].iter().any(|p| {
            upper
                .strip_prefix(p)
                .is_some_and(|n| n.len() == 1 && n != "0" && n.chars().all(|c| c.is_ascii_digit()))
        })))
}
fn key(v: &Value, k: &str) -> R<String> {
    v.get(k)
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(String::from)
        .ok_or_else(|| format!("Eagle 元数据缺少 {k}"))
}
fn add_folders(
    f: &Value,
    parent: Option<&str>,
    seq: i64,
    seen: &mut HashSet<String>,
    out: &mut Vec<(String, String, Option<String>, i64)>,
) -> R<()> {
    // Password-protected Eagle content is not an import target.
    if f.get("password")
        .is_some_and(|v| !v.is_null() && v.as_str() != Some(""))
    {
        return Err("含受保护的 Eagle 文件夹；请在 Eagle 中导出允许共享的内容".into());
    }
    let id = key(f, "id")?;
    let name = key(f, "name")?;
    if !seen.insert(id.clone()) {
        return Err("Eagle 文件夹 ID 重复".into());
    }
    out.push((id.clone(), name, parent.map(String::from), seq));
    if let Some(cs) = f["children"].as_array() {
        for (n, c) in cs.iter().enumerate() {
            add_folders(c, Some(&id), n as i64, seen, out)?
        }
    }
    Ok(())
}
fn item_dirs(base: &Path) -> R<HashMap<String, PathBuf>> {
    checked(base)?;
    let mut out = HashMap::new();
    for en in fs::read_dir(base).map_err(err)? {
        let en = en.map_err(err)?;
        let name = en
            .file_name()
            .into_string()
            .map_err(|_| "无法读取 Eagle 文件名")?;
        let Some(id) = name.strip_suffix(".info") else {
            continue;
        };
        if !safe_part(id) || !en.file_type().map_err(err)?.is_dir() {
            return Err("Eagle 条目目录不安全或无效".into());
        }
        checked(&en.path())?;
        if out.insert(id.into(), en.path()).is_some() {
            return Err("Eagle 条目目录重复".into());
        }
    }
    Ok(out)
}
fn original(dir: &Path, raw: &Value) -> R<Option<PathBuf>> {
    let name = key(raw, "name")?;
    let ext = raw["ext"].as_str().unwrap_or("");
    let expect = if ext.is_empty() {
        name.clone()
    } else {
        format!("{name}.{ext}")
    };
    let mut possible = vec![];
    for en in fs::read_dir(dir).map_err(err)? {
        let en = en.map_err(err)?;
        let path = en.path();
        let n = en.file_name().to_string_lossy().into_owned();
        if n.eq_ignore_ascii_case("metadata.json") {
            continue;
        }
        checked(&path)?;
        if !en.file_type().map_err(err)?.is_file() {
            continue;
        }
        if n.eq_ignore_ascii_case(&expect) {
            return Ok(Some(path));
        }
        if n.to_lowercase().contains("_thumbnail.") {
            continue;
        }
        if path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .eq_ignore_ascii_case(ext)
        {
            possible.push(path)
        }
    }
    if possible.len() > 1 {
        return Err(format!("Eagle 条目的原文件不明确：{}", dir.display()));
    }
    Ok(possible.pop())
}
pub(super) fn bookmark(raw: &Value) -> bool {
    !raw["url"].as_str().unwrap_or("").is_empty()
        && matches!(
            raw["ext"]
                .as_str()
                .unwrap_or("")
                .to_ascii_lowercase()
                .as_str(),
            "" | "url" | "website" | "webloc" | "bookmark"
        )
}
pub(super) fn read(root: &Path, pack: bool) -> R<Inventory> {
    checked(root)?;
    let header = json(&root.join(if pack { "pack.json" } else { "metadata.json" }))?;
    if !header.is_object()
        || (!pack && !header["folders"].is_array())
        || (pack && !header["images"].is_array())
    {
        return Err("未找到有效的 Eagle 资源库或包清单".into());
    }
    let mut folders = vec![];
    let mut seen = HashSet::new();
    if let Some(fs) = header["folders"].as_array() {
        for (n, f) in fs.iter().enumerate() {
            add_folders(f, None, n as i64, &mut seen, &mut folders)?
        }
    }
    if let Some(f) = header.get("folder").filter(|v| v.is_object()) {
        add_folders(f, None, folders.len() as i64, &mut seen, &mut folders)?
    }
    let base = if !pack || root.join("images").is_dir() {
        root.join("images")
    } else {
        root.into()
    };
    let mut dirs = item_dirs(&base)?;
    let mut items = vec![];
    let mut raw_items = vec![];
    if pack {
        for image in header["images"].as_array().unwrap() {
            let id = key(image, "id")?;
            if image["isDeleted"].as_bool() == Some(true) {
                continue;
            }
            let dir = dirs.remove(&id);
            if dir.is_none() && !bookmark(image) {
                return Err(format!("Eagle 包缺少素材目录：{id}"));
            }
            let mut raw = image.clone();
            let mut conflicts = serde_json::Map::new();
            if let Some(side_path) = dir
                .as_ref()
                .map(|d| d.join("metadata.json"))
                .filter(|p| p.is_file())
            {
                let side = json(&side_path)?;
                if key(&side, "id")? != id {
                    return Err("Eagle 包条目 ID 不一致".into());
                }
                for (k, v) in side.as_object().ok_or("Eagle 条目元数据无效")? {
                    if raw.get(k).is_some_and(|field| field != v) {
                        conflicts.insert(k.clone(), v.clone());
                    }
                    raw.as_object_mut()
                        .ok_or("Eagle 条目无效")?
                        .entry(k)
                        .or_insert_with(|| v.clone());
                }
            }
            raw_items.push((id, dir, raw, (!conflicts.is_empty()).then_some(conflicts)));
        }
    } else {
        for (id, dir) in dirs {
            let raw = json(&dir.join("metadata.json"))?;
            raw_items.push((id, Some(dir), raw, None))
        }
    }
    for (id, dir, raw, sidecar_conflicts) in raw_items {
        if key(&raw, "id")? != id {
            return Err("Eagle 条目与其目录 ID 不一致".into());
        }
        if raw["isDeleted"].as_bool() == Some(true) {
            continue;
        }
        let rel = dir
            .as_deref()
            .map(|d| original(d, &raw))
            .transpose()?
            .flatten()
            .map(|p| p.strip_prefix(root).unwrap().to_path_buf());
        // Missing physical originals in an imported package should not create hollow managed copies.
        if pack && rel.is_none() && !bookmark(&raw) {
            return Err(format!("Eagle 包内缺少原文件：{id}"));
        }
        items.push(Item {
            raw,
            rel,
            sidecar_conflicts,
        });
    }
    items.sort_by(|a, b| a.raw["id"].as_str().cmp(&b.raw["id"].as_str()));
    Ok(Inventory {
        root: root.into(),
        header,
        items,
        folders,
    })
}
pub(super) fn unpack(path: &Path) -> R<tempfile::TempDir> {
    checked(path)?;
    if !path
        .extension()
        .and_then(|s| s.to_str())
        .is_some_and(|s| s.eq_ignore_ascii_case("eaglepack"))
    {
        return Err("请选择 .eaglepack 文件".into());
    }
    let mut zip = zip::ZipArchive::new(File::open(path).map_err(err)?).map_err(err)?;
    if zip.len() > MEMBER_LIMIT {
        return Err("Eagle 包文件数量超过安全上限".into());
    }
    let mut seen = HashSet::new();
    let mut total = 0u64;
    for i in 0..zip.len() {
        let z = zip.by_index(i).map_err(err)?;
        let name = z.name().map_err(err)?;
        let n = name.trim_end_matches('/');
        if n.split('/').any(|s| !safe_part(s))
            || !seen.insert(n.to_lowercase())
            || z.unix_mode()
                .is_some_and(|m| matches!(m & 0o170000, 0o120000 | 0o010000 | 0o020000 | 0o060000))
        {
            return Err("Eagle 包内存在不安全、重复或链接路径".into());
        }
        if z.size() > FILE_LIMIT || name.ends_with(".json") && z.size() > JSON_LIMIT {
            return Err("Eagle 包文件超过安全上限".into());
        }
        total = total
            .checked_add(z.size())
            .filter(|n| *n <= TOTAL_LIMIT)
            .ok_or("Eagle 包解压总量超过安全上限")?;
    }
    let tmp = tempfile::Builder::new()
        .prefix("filelane-eagle-")
        .tempdir()
        .map_err(err)?;
    for i in 0..zip.len() {
        let mut z = zip.by_index(i).map_err(err)?;
        let out = tmp
            .path()
            .join(z.enclosed_name().ok_or("Eagle 包路径无效")?);
        if z.is_dir() {
            fs::create_dir_all(&out).map_err(err)?;
            continue;
        }
        fs::create_dir_all(out.parent().ok_or("Eagle 包路径无效")?).map_err(err)?;
        let mut file = File::create_new(&out).map_err(err)?;
        let size = z.size();
        if io::copy(&mut (&mut z).take(size + 1), &mut file).map_err(err)? != size {
            return Err("Eagle 包成员实际长度不正确".into());
        }
    }
    Ok(tmp)
}
