//! Filename parsing utilities for L1 deterministic project intelligence.
//!
//! Extracts backup flag, specifications in brackets, material code prefix,
//! processing suffixes, version numbers, core material name, and noise flag.

#[derive(Debug, Clone)]
pub struct ParsedFileName {
    pub stem: String,
    pub base_stem: String,
    pub ext: String,
    pub core: String,
    pub code: Option<String>,
    pub version: u32,
    pub procs: Vec<String>,
    pub spec: Option<String>,
    pub is_backup: bool,
    pub is_noise: bool,
    pub is_package: bool,
    pub is_design: bool,
    pub is_image: bool,
}

const DESIGN_EXTS: &[&str] = &["cdr", "psd", "psb", "ai", "blend", "pdf", "eps"];
const IMAGE_EXTS: &[&str] = &["jpg", "jpeg", "png", "tif", "tiff", "webp", "bmp", "gif"];
const PKG_EXTS: &[&str] = &["zip", "rar", "7z"];
const PROC_TOKENS: &[&str] = &["导出用", "转曲X4", "转曲", "转图", "制作文件", "制作画面", "OCG0用", "OCG用", "OCG"];

pub fn is_design_ext(ext: &str) -> bool {
    DESIGN_EXTS.contains(&ext)
}

pub fn is_image_ext(ext: &str) -> bool {
    IMAGE_EXTS.contains(&ext)
}

pub fn is_package_ext(ext: &str) -> bool {
    PKG_EXTS.contains(&ext)
}

fn split_stem_ext(name: &str) -> (&str, String) {
    match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => (stem, ext.to_ascii_lowercase()),
        _ => (name, String::new()),
    }
}

fn is_blend_backup_ext(ext: &str) -> bool {
    if let Some(rest) = ext.strip_prefix("blend") {
        !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit())
    } else {
        false
    }
}

fn is_noise_stem(base_stem: &str, core: &str) -> bool {
    if core.is_empty() {
        return true;
    }
    let lower = base_stem.to_ascii_lowercase();
    if lower.starts_with("screenshot_")
        || lower.starts_with("wechat_")
        || base_stem.starts_with("新建文本文档")
        || base_stem.starts_with("组 ")
    {
        return true;
    }
    if let Some(rest) = base_stem.strip_prefix("资源") {
        let trimmed = rest.trim_start();
        if trimmed.chars().next().is_some_and(|c| c.is_ascii_digit()) {
            return true;
        }
    }
    false
}

/// Extract the first bracketed specification containing at least one digit,
/// and return the string with all bracketed segments removed.
fn strip_specs(input: &str) -> (String, Option<String>) {
    let mut out = String::with_capacity(input.len());
    let mut first_spec: Option<String> = None;
    let mut depth = 0usize;
    let mut buf = String::new();

    for ch in input.chars() {
        match ch {
            '(' | '（' => {
                if depth == 0 {
                    buf.clear();
                } else {
                    buf.push(ch);
                }
                depth += 1;
            }
            ')' | '）' if depth > 0 => {
                depth -= 1;
                if depth == 0 {
                    if first_spec.is_none() && buf.chars().any(|c| c.is_ascii_digit()) {
                        let trimmed = buf.trim().to_string();
                        if !trimmed.is_empty() {
                            first_spec = Some(trimmed);
                        }
                    }
                } else {
                    buf.push(ch);
                }
            }
            _ => {
                if depth > 0 {
                    buf.push(ch);
                } else {
                    out.push(ch);
                }
            }
        }
    }
    (out, first_spec)
}

/// Extract leading code like `101`, `102-1`, `99` followed by `-`, `_`, ` `, or end.
fn strip_leading_code(input: &str) -> (String, Option<String>) {
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if !(2..=3).contains(&i) {
        return (input.to_string(), None);
    }
    let mut end = i;
    if i < bytes.len() && bytes[i] == b'-' {
        let mut j = i + 1;
        while j < bytes.len() && bytes[j].is_ascii_digit() {
            j += 1;
        }
        let sub_len = j - (i + 1);
        if (1..=2).contains(&sub_len)
            && (j == bytes.len() || matches!(bytes[j], b'-' | b'_' | b' '))
        {
            end = j;
        }
    }
    if end == bytes.len() || matches!(bytes[end], b'-' | b'_' | b' ') {
        let code = input[..end].to_string();
        let rest = input[end..].to_string();
        (rest, Some(code))
    } else {
        (input.to_string(), None)
    }
}

fn trim_edge_delims(s: &str) -> &str {
    s.trim_matches(|c: char| matches!(c, ' ' | '-' | '_'))
}

fn is_cjk(c: char) -> bool {
    ('\u{4e00}'..='\u{9fff}').contains(&c)
}

/// Strip a trailing version suffix (e.g. `-1`, `_2`, `v0.1`, `初稿v2.1`, `拷贝`, `副本 2`, `导出01`).
fn strip_trailing_version(s: &str) -> Option<(&str, u32)> {
    // ` - 副本`
    if let Some(prefix) = s.strip_suffix(" - 副本")
        && !trim_edge_delims(prefix).is_empty()
    {
        return Some((prefix, 1));
    }

    // `拷贝` / `副本` with optional trailing digit
    for marker in ["拷贝", "副本"] {
        if let Some(pos) = s.rfind(marker) {
            let after = s[pos + marker.len()..].trim();
            if after.is_empty() || (after.len() == 1 && after.chars().all(|c| c.is_ascii_digit())) {
                let before = &s[..pos];
                if !trim_edge_delims(before).is_empty() {
                    let v = after.parse::<u32>().unwrap_or(1);
                    return Some((before, v));
                }
            }
        }
    }

    // Trailing `v2.1` / `初稿v0.1`
    let chars: Vec<(usize, char)> = s.char_indices().collect();
    if !chars.is_empty() {
        let mut idx = chars.len();
        // Optional `.digits`
        let mut major_end = idx;
        while idx > 0 && chars[idx - 1].1.is_ascii_digit() {
            idx -= 1;
        }
        if idx < major_end {
            let mut dot_pos = None;
            if idx > 0 && chars[idx - 1].1 == '.' {
                dot_pos = Some(idx - 1);
                idx -= 1;
                major_end = idx;
                while idx > 0 && chars[idx - 1].1.is_ascii_digit() {
                    idx -= 1;
                }
            }
            if idx < major_end && idx > 0 && matches!(chars[idx - 1].1, 'v' | 'V') {
                let v_byte = chars[idx - 1].0;
                let num_start = chars[idx].0;
                let num_end = dot_pos.map(|p| chars[p].0).unwrap_or(s.len());
                let mut cut = v_byte;
                if let Some(before_v) = s[..v_byte].strip_suffix("初稿") {
                    cut = before_v.len();
                }
                let before = trim_edge_delims(&s[..cut]);
                if !before.is_empty() {
                    let v = s[num_start..num_end].parse::<u32>().unwrap_or(1);
                    return Some((before, v));
                }
            }
        }
    }

    // Trailing `-1` / `_2` / ` 3` (1-2 digits)
    let trimmed = s.trim_end();
    let digit_start = trimmed
        .char_indices()
        .rev()
        .take_while(|(_, c)| c.is_ascii_digit())
        .last()
        .map(|(i, _)| i);
    if let Some(ds) = digit_start {
        let digits = &trimmed[ds..];
        if (1..=2).contains(&digits.len()) && ds > 0 {
            let prev_char = trimmed[..ds].chars().last()?;
            if matches!(prev_char, '-' | '_' | ' ') {
                let before = &trimmed[..ds - prev_char.len_utf8()];
                if !trim_edge_delims(before).is_empty() {
                    let v = digits.parse::<u32>().unwrap_or(1);
                    return Some((before, v));
                }
            }
            // CJK followed directly by `01`..`09` (e.g. `能量加油站01`)
            if is_cjk(prev_char) && digits.len() == 2 && digits.starts_with('0') {
                let before = &trimmed[..ds];
                if !trim_edge_delims(before).is_empty() {
                    let v = digits.parse::<u32>().unwrap_or(1);
                    return Some((before, v));
                }
            }
        }
    }

    None
}

fn uppercase_leading_ascii(s: &str) -> String {
    let split = s
        .char_indices()
        .find(|(_, c)| !c.is_ascii_lowercase())
        .map(|(i, _)| i)
        .unwrap_or(s.len());
    if split == 0 {
        s.to_string()
    } else {
        format!("{}{}", s[..split].to_ascii_uppercase(), &s[split..])
    }
}

pub fn parse_file_name(name: &str) -> ParsedFileName {
    let (stem_str, ext) = split_stem_ext(name);
    let stem = stem_str.to_string();

    let mut is_backup = stem.starts_with("Backup_of_")
        || stem.starts_with("~$")
        || is_blend_backup_ext(&ext);

    let base_stem = if let Some(rest) = stem.strip_prefix("Backup_of_") {
        is_backup = true;
        rest.to_string()
    } else if let Some(rest) = stem.strip_prefix("~$") {
        is_backup = true;
        rest.to_string()
    } else {
        stem.clone()
    };

    let (without_specs, spec) = strip_specs(&base_stem);
    let (after_code, code) = strip_leading_code(&without_specs);

    let mut core_ref = after_code.as_str();
    let mut procs = Vec::new();
    let mut version = 0u32;

    loop {
        core_ref = trim_edge_delims(core_ref);
        if let Some((before, v)) = strip_trailing_version(core_ref) {
            if version == 0 {
                version = v;
            }
            core_ref = before;
            continue;
        }
        let upper = core_ref.to_ascii_uppercase();
        let mut matched_proc = false;
        for &tok in PROC_TOKENS {
            let tok_upper = tok.to_ascii_uppercase();
            if upper.ends_with(&tok_upper) && core_ref.len() >= tok.len() {
                let cut = core_ref.len() - tok.len();
                if core_ref.is_char_boundary(cut) {
                    procs.insert(0, tok.to_string());
                    core_ref = &core_ref[..cut];
                    matched_proc = true;
                    break;
                }
            }
        }
        if !matched_proc {
            break;
        }
    }

    let compact: String = trim_edge_delims(core_ref)
        .chars()
        .filter(|c| *c != ' ')
        .collect();
    let core = uppercase_leading_ascii(&compact);
    let is_noise = is_noise_stem(&base_stem, &core);

    ParsedFileName {
        stem,
        base_stem,
        is_design: is_design_ext(&ext),
        is_image: is_image_ext(&ext),
        is_package: is_package_ext(&ext),
        ext,
        core,
        code,
        version,
        procs,
        spec,
        is_backup,
        is_noise,
    }
}

/// If `stem` ends with a trailing numeric sequence index (e.g. `01-12` -> `("01-", 12)`,
/// `42` -> `("", 42)`), return `(prefix, number)`.
pub fn parse_sequence_stem(stem: &str) -> Option<(String, u32)> {
    let digit_start = stem
        .char_indices()
        .rev()
        .take_while(|(_, c)| c.is_ascii_digit())
        .last()
        .map(|(i, _)| i)?;
    let digits = &stem[digit_start..];
    if digits.is_empty() || digits.len() > 6 {
        return None;
    }
    let num = digits.parse::<u32>().ok()?;
    let prefix = &stem[..digit_start];
    if prefix.is_empty() || prefix.ends_with('-') || prefix.ends_with('_') || prefix.ends_with(' ') {
        Some((prefix.to_string(), num))
    } else {
        None
    }
}

/// Check whether `tail` (the suffix after a prefix match) represents a pure version bump.
pub fn is_version_tail(tail: &str) -> bool {
    let t = tail.trim_start_matches(['-', '_', ' ']);
    !t.is_empty() && t.len() <= 2 && t.chars().all(|c| c.is_ascii_digit())
}
