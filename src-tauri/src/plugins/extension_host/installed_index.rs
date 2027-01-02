//! Forward-compatible, lossless view over the existing v1 array, not another registry.
use super::package::{Installed, R, err, valid_id};
use crate::core::fs_walk::{check_library_ancestors, existing_library_path};
use serde::Deserialize;
use serde_json::value::RawValue;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{File, OpenOptions},
    io::{Read, Write},
    path::Path,
};

const LIMIT: usize = 4 << 20;
const NAME: &str = "installed.json";

enum Slot {
    Valid(String),
    // Preserve the exact UTF-8 object, even fields/numbers this version cannot decode.
    Isolated {
        raw: Box<RawValue>,
        id: Option<String>,
    },
}

#[derive(Deserialize)]
struct Identity {
    manifest: ManifestId,
}
#[derive(Deserialize)]
struct ManifestId {
    id: String,
}

#[derive(Default)]
pub(super) struct Index {
    slots: Vec<Slot>,
    source: Option<Vec<u8>>,
    blocked: Option<String>,
}

fn read(root: &Path) -> R<Option<Vec<u8>>> {
    let path = root.join(NAME);
    if !existing_library_path(&path).map_err(err)? {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(err)?
        .take((LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(err)?;
    if bytes.len() > LIMIT {
        return Err("安装清单大于 4 MiB".into());
    }
    Ok(Some(bytes))
}

fn write_atomic(root: &Path, name: &str, bytes: &[u8]) -> R<()> {
    let path = root.join(name);
    existing_library_path(&path).map_err(err)?;
    let mut f = tempfile::NamedTempFile::new_in(root).map_err(err)?;
    f.write_all(bytes).map_err(err)?;
    f.flush().map_err(err)?;
    f.as_file().sync_all().map_err(err)?;
    f.persist(path).map_err(err)?;
    Ok(())
}

impl Index {
    pub(super) fn open(root: &Path) -> (Self, Vec<Installed>) {
        match Self::parse(root) {
            Ok(x) => x,
            Err(e) => (
                Self {
                    blocked: Some(format!(
                        "安装清单只读：{e}。原文件未被修改。关闭 FileLane 后备份并修复 extensions-v1/installed.json，或核实后从 installed.previous.json 恢复，再重启。"
                    )),
                    ..Self::default()
                },
                vec![],
            ),
        }
    }

    fn parse(root: &Path) -> R<(Self, Vec<Installed>)> {
        let Some(bytes) = read(root)? else {
            return Ok((Self::default(), vec![]));
        };
        let raw: Vec<Box<RawValue>> = serde_json::from_slice(&bytes).map_err(err)?;
        let ids = raw
            .iter()
            .map(|r| {
                serde_json::from_str::<Identity>(r.get())
                    .ok()
                    .map(|v| v.manifest.id.to_ascii_lowercase())
                    .filter(|id| valid_id(id))
            })
            .collect::<Vec<_>>();
        let mut count = BTreeMap::new();
        for id in ids.iter().flatten() {
            *count.entry(id.clone()).or_insert(0usize) += 1;
        }
        let (mut slots, mut rows) = (vec![], vec![]);
        for (raw, id) in raw.into_iter().zip(ids) {
            if let Some(row) = serde_json::from_str::<Installed>(raw.get())
                .ok()
                .filter(|row| {
                    row.manifest.validate().is_ok()
                        && count.get(&row.manifest.id) == Some(&1)
                        && row.digest.len() == 64
                        && row.digest.bytes().all(|b| b.is_ascii_hexdigit())
                })
            {
                slots.push(Slot::Valid(row.manifest.id.clone()));
                rows.push(row);
            } else {
                slots.push(Slot::Isolated { raw, id });
            }
        }
        Ok((
            Self {
                slots,
                source: Some(bytes),
                blocked: None,
            },
            rows,
        ))
    }

    pub(super) fn notice(&self) -> Option<String> {
        if self.blocked.is_some() {
            return self.blocked.clone();
        }
        let mut n = 0;
        let mut hint = Vec::new();
        for (pos, slot) in self.slots.iter().enumerate() {
            if let Slot::Isolated { id, .. } = slot {
                n += 1;
                if hint.len() < 5 {
                    hint.push(format!(
                        "#{} {}",
                        pos + 1,
                        id.as_deref().unwrap_or("未知 ID")
                    ));
                }
            }
        }
        (n > 0).then(|| format!("已隔离 {n} 条无效、重复或不兼容的安装记录（{}{}），未加载对应扩展。其他扩展可正常管理，原始条目保留在 extensions-v1/installed.json。修复或升级后重新启动 FileLane。",hint.join("；"),if n > hint.len() { "；…" } else { "" }))
    }

    pub(super) fn read_only(&self) -> bool {
        self.blocked.is_some()
    }

    pub(super) fn reserved_ids(&self) -> BTreeSet<String> {
        self.slots
            .iter()
            .filter_map(|s| match s {
                Slot::Isolated { id, .. } => id.clone(),
                _ => None,
            })
            .collect()
    }

    pub(super) fn allow(&self, id: Option<&str>) -> R<()> {
        if let Some(reason) = &self.blocked {
            return Err(reason.clone());
        }
        if id.is_some_and(|id| {
            self.slots
                .iter()
                .any(|s| matches!(s, Slot::Isolated { id: Some(reserved), .. } if reserved == id))
        }) {
            return Err(
                "此 ID 的安装记录已隔离，不能覆盖、启用或删除。请先修复原始清单并重启。".into(),
            );
        }
        Ok(())
    }

    // Hold across reading the old snapshot, changing package files, and publishing the index.
    // A second FileLane process must reopen its own snapshot rather than overwrite a newer one.
    pub(super) fn write_lease(&self, root: &Path) -> R<File> {
        self.allow(None)?;
        check_library_ancestors(root).map_err(err)?;
        let path = root.join("installed.lock");
        existing_library_path(&path).map_err(err)?;
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(path)
            .map_err(err)?;
        lock.try_lock()
            .map_err(|_| "另一实例正在修改扩展安装清单，稍后重试".to_string())?;
        self.check_source(root)?;
        Ok(lock)
    }

    pub(super) fn check_source(&self, root: &Path) -> R<()> {
        if read(root)? != self.source {
            return Err(
                "磁盘上的安装清单已更改，已拒绝覆盖。请重新启动 FileLane 读取最新版本。".into(),
            );
        }
        Ok(())
    }

    pub(super) fn save(&mut self, root: &Path, rows: &[Installed], _lease: &File) -> R<()> {
        self.allow(None)?;
        self.check_source(root)?;
        let mut new = BTreeMap::new();
        for row in rows {
            self.allow(Some(&row.manifest.id))?;
            if new.insert(row.manifest.id.as_str(), row).is_some() {
                return Err("安装清单含重复 ID".into());
            }
        }
        let mut buf = vec![b'['];
        let mut wrote = BTreeSet::new();
        let mut append = |item: &[u8]| -> R<()> {
            if buf.len() + item.len() + 2 > LIMIT {
                return Err("安装清单超过 4 MiB，未保存".into());
            }
            if buf.len() != 1 {
                buf.push(b',');
            }
            buf.extend_from_slice(item);
            Ok(())
        };
        for slot in &self.slots {
            match slot {
                Slot::Valid(id) => {
                    if let Some(row) = new.get(id.as_str()) {
                        append(&serde_json::to_vec(row).map_err(err)?)?;
                        wrote.insert(id.as_str());
                    }
                }
                Slot::Isolated { raw, .. } => append(raw.get().as_bytes())?,
            }
        }
        let mut added = vec![];
        for row in rows {
            if !wrote.contains(row.manifest.id.as_str()) {
                append(&serde_json::to_vec(row).map_err(err)?)?;
                added.push(row.manifest.id.clone());
            }
        }
        buf.push(b']');
        if let Some(old) = &self.source {
            if !self
                .slots
                .iter()
                .any(|s| matches!(s, Slot::Isolated { .. }))
                && *old != buf
            {
                write_atomic(root, "installed.previous.json", old)?;
            }
        }
        write_atomic(root, NAME, &buf)?;
        self.slots
            .retain(|s| !matches!(s, Slot::Valid(id) if !new.contains_key(id.as_str())));
        self.slots.extend(added.into_iter().map(Slot::Valid));
        self.source = Some(buf);
        Ok(())
    }
}

#[cfg(test)]
#[path = "installed_index_tests.rs"]
mod tests;
