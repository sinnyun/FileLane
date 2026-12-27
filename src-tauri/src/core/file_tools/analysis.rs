use super::*;
use rf_core::{filediff, treemap};
use rf_win::{docs, duplicates};
fn text(p: &Path, limit: u64) -> Result<String> {
    local(p)?;
    let file = fs::File::open(p).map_err(err)?;
    if file.metadata().map_err(err)?.len() > limit {
        return Err("文本过大，已停止读取".into());
    }
    let mut buf = vec![];
    file.take(limit + 1).read_to_end(&mut buf).map_err(err)?;
    let (mut s, _) = rf_core::textload::detect_and_decode(&buf);
    if s.contains(char::REPLACEMENT_CHARACTER) {
        s = rf_win::encoding::decode_text(&buf);
    }
    if s.contains('\0') {
        return Err("无法作为文本预览".into());
    }
    Ok(s)
}
fn preview(p: &Path) -> Result<String> {
    local(p)?;
    let f = fs::File::open(p).map_err(err)?;
    if f.metadata().map_err(err)?.len() > 64 * 1024 * 1024 {
        return Err("预览上限 64 MiB".into());
    }
    let mut head = vec![];
    f.take(1024).read_to_end(&mut head).map_err(err)?;
    let ext = p
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    if let Some(kind) = docs::kind_of(&ext, &head) {
        let s = match docs::read(p, kind, &|s| s.into()).map_err(err)? {
            docs::Doc::Html(s) | docs::Doc::Markdown(s) => s,
        };
        Ok(s.chars().take(500_000).collect())
    } else {
        text(p, 2_097_152)
    }
}
fn scan(root: &Path, j: &Job) -> Result<BTreeMap<PathBuf, Option<u64>>> {
    if !root.is_dir() {
        return Err("请选择目录".into());
    }
    let mut result = BTreeMap::new();
    let mut stack = vec![root.to_owned()];
    while let Some(dir) = stack.pop() {
        j.check()?;
        for f in fs::read_dir(&dir).map_err(err)? {
            let f = f.map_err(err)?;
            let m = f.metadata().map_err(err)?;
            if m.file_attributes() & 0x400 != 0 {
                continue;
            }
            let p = f.path();
            if m.is_dir() {
                stack.push(p.clone())
            }
            result.insert(
                p.strip_prefix(root).map_err(err)?.to_owned(),
                m.is_file().then_some(m.len()),
            );
            if result.len() % 512 == 0 {
                j.check()?;
                j.progress(result.len() as u64, 0, dir.display().to_string())
            }
        }
    }
    Ok(result)
}
fn compare(a: &Path, b: &Path, j: &Job) -> Result<Value> {
    let left = scan(a, j)?;
    let mut right = scan(b, j)?;
    let mut out = vec![];
    let mut same = 0;
    for (n, (rel, size)) in left.iter().enumerate() {
        j.check()?;
        let label = match right.remove(rel) {
            None => "仅左侧",
            Some(other) if *size != other => "大小或类型不同",
            Some(None) => continue,
            _ => {
                let x = a.join(rel);
                let y = b.join(rel);
                if online(&x) || online(&y) {
                    "未校验 · 仅联机"
                } else {
                    let mut l = fs::File::open(&x).map_err(err)?;
                    let mut r = fs::File::open(&y).map_err(err)?;
                    if filediff::first_difference(&mut l, &mut r, &|| j.cancel.load(Relaxed))
                        .map_err(err)?
                        .is_some()
                    {
                        "内容不同"
                    } else {
                        same += 1;
                        "内容一致"
                    }
                }
            }
        };
        out.push(row(label, rel.display()));
        if n % 32 == 0 {
            j.progress(n as u64, left.len() as u64, rel.display().to_string())
        }
    }
    j.check()?;
    out.extend(right.keys().map(|p| row("仅右侧", p.display())));
    out.sort_by_key(|v| v["label"] == "内容一致");
    let count = out.len();
    out.truncate(5000);
    Ok(
        json!({"text":format!("内容一致 {same} 项，共 {count} 条结果，最多显示 5000 条。跳过重解析点。"),"rows":out}),
    )
}
pub(super) fn run(r: &Request, j: &Arc<Job>) -> Result<Value> {
    let p = r.path()?;
    match r.op.as_str() {
        "preview" => Ok(json!({"text":preview(p)?})),
        "ocr" => {
            local(p)?;
            let (w, h) = image::image_dimensions(p).map_err(err)?;
            if u64::from(w) * u64::from(h) > 40_000_000
                || p.metadata().map_err(err)?.len() > 64 * 1024 * 1024
            {
                return Err("图片过大，请先缩小".into());
            }
            let result = rf_win::ocr::recognize_encoded(&fs::read(p).map_err(err)?)
                .map_err(|e| format!("识别失败，请检查 Windows OCR 语言包：{e:?}"))?;
            Ok(json!({"text":result.all()}))
        }
        "compare" => {
            if r.paths.len() != 2 {
                return Err("请选择两个目录或两个文本文件".into());
            }
            let q = &r.paths[1];
            if p.is_dir() {
                return compare(p, q, j);
            }
            let (x, y) = (text(p, 1_048_576)?, text(q, 1_048_576)?);
            let (a, b) = (filediff::split_lines(&x), filediff::split_lines(&y));
            let diff = filediff::diff_lines(&a, &b, &|| j.cancel.load(Relaxed)).ok_or("已取消")?;
            let mut out = vec![];
            for line in diff.rows {
                if matches!(line.kind, filediff::RowKind::Same) {
                    continue;
                }
                if let Some(n) = line.left {
                    out.push(row(format!("− 左 {}", n + 1), a[n as usize]))
                }
                if let Some(n) = line.right {
                    out.push(row(format!("+ 右 {}", n + 1), b[n as usize]))
                }
            }
            Ok(
                json!({"text":format!("移除 {} 行 · 新增 {} 行",diff.removed,diff.added),"rows":out}),
            )
        }
        "duplicates" => {
            let mut groups = HashMap::<u64, Vec<duplicates::Candidate>>::new();
            for (rel, size) in scan(p, j)? {
                if let Some(size) = size.filter(|s| *s > 0) {
                    groups.entry(size).or_default().push(duplicates::Candidate {
                        size,
                        path: p.join(rel),
                    })
                }
            }
            let groups = groups.into_values().filter(|v| v.len() > 1).collect();
            let result = duplicates::find(
                groups,
                duplicates::readers_for(p),
                &j.cancel,
                &Default::default(),
            );
            j.check()?;
            let mut out = vec![];
            let mut waste = 0;
            for (n, g) in result.groups.into_iter().enumerate() {
                waste += g.wasted();
                for f in g.files {
                    out.push(json!({"label":format!("组 {} · {} B · {} 个其他硬链接",n+1,g.size,f.links.len()),"value":f.path,"path":f.path}))
                }
            }
            Ok(
                json!({"text":format!("可节省约 {} · 未校验 {} 项 · 跳过空文件与重解析点",bytes(waste),result.skipped),"rows":out}),
            )
        }
        "usage" => {
            let mut sizes = BTreeMap::<String, u64>::new();
            for (rel, size) in scan(p, j)? {
                if let Some(n) = size {
                    *sizes
                        .entry(
                            rel.components()
                                .next()
                                .unwrap()
                                .as_os_str()
                                .to_string_lossy()
                                .into_owned(),
                        )
                        .or_default() += n
                }
            }
            let mut sizes = sizes.into_iter().collect::<Vec<_>>();
            sizes.sort_by_key(|(_, n)| std::cmp::Reverse(*n));
            if sizes.len() > 40 {
                let tail = sizes.split_off(40);
                sizes.push(("其他条目".into(), tail.iter().map(|(_, n)| n).sum()))
            }
            let rects = treemap::squarify(
                &sizes.iter().map(|(_, s)| *s).collect::<Vec<_>>(),
                treemap::Rect::new(0., 0., 100., 100.),
            );
            Ok(rows(sizes.into_iter().zip(rects).map(|((label,n),b)|json!({"label":label,"value":bytes(n),"rect":[b.x,b.y,b.w,b.h]})).collect()))
        }
        _ => Err("不支持此工具".into()),
    }
}
