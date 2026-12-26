//! Lightweight local material-name normalization suggestions (zero external LLM).
//!
//! Detects likely duplicate/synonym material names using:
//! 1. Suffix containment (e.g. `华为1024食堂桁架` → `食堂桁架`, `游戏画架` → `画架`)
//! 2. Built-in exhibition/event design synonym pairs (e.g. `门头` ↔ `拱门`)
//! 3. High character bigram Dice similarity (≥ 0.65)

use std::collections::HashSet;

use crate::shared::domain::{IntelligenceOverrides, MaterialAliasSuggestion, MaterialSummary};

const SYNONYM_PAIRS: &[(&str, &str)] = &[
    ("门头", "拱门"),
    ("背板", "背景"),
    ("指引牌", "指示牌"),
    ("立牌", "水牌"),
    ("主视觉", "主KV"),
];

fn bigram_dice(a: &str, b: &str) -> f64 {
    let ca: Vec<char> = a.chars().collect();
    let cb: Vec<char> = b.chars().collect();
    if ca.len() < 2 || cb.len() < 2 {
        return 0.0;
    }
    let sa: HashSet<(char, char)> = ca.windows(2).map(|w| (w[0], w[1])).collect();
    let sb: HashSet<(char, char)> = cb.windows(2).map(|w| (w[0], w[1])).collect();
    let inter = sa.intersection(&sb).count() as f64;
    let total = (sa.len() + sb.len()) as f64;
    if total == 0.0 { 0.0 } else { 2.0 * inter / total }
}

pub fn suggest_material_aliases(
    materials: &[MaterialSummary],
    overrides: &IntelligenceOverrides,
) -> Vec<MaterialAliasSuggestion> {
    let ignored: HashSet<&str> = overrides
        .ignored_materials
        .iter()
        .map(String::as_str)
        .collect();

    let names: Vec<&MaterialSummary> = materials
        .iter()
        .filter(|m| {
            !overrides.material_aliases.contains_key(&m.name)
                && !ignored.contains(m.name.as_str())
                && m.name.chars().count() >= 2
        })
        .collect();

    let mut out: Vec<MaterialAliasSuggestion> = Vec::new();
    let mut seen: HashSet<(String, String)> = HashSet::new();

    for i in 0..names.len() {
        for j in (i + 1)..names.len() {
            let a = names[i];
            let b = names[j];
            // Skip explicit sub-material pairs
            if a.sub_materials.contains(&b.name) || b.sub_materials.contains(&a.name) {
                continue;
            }
            // Prefer keeping the shorter or higher-stage name as the canonical target
            let (source, target) = if (a.is_auxiliary, a.name.chars().count())
                > (b.is_auxiliary, b.name.chars().count())
            {
                (&a.name, &b.name)
            } else {
                (&b.name, &a.name)
            };

            // Rule B: built-in synonym pair
            let is_syn = SYNONYM_PAIRS.iter().any(|(x, y)| {
                (source.contains(x) && target.contains(y))
                    || (source.contains(y) && target.contains(x))
            });
            if is_syn && seen.insert((source.clone(), target.clone())) {
                out.push(MaterialAliasSuggestion {
                    source_name: source.clone(),
                    target_name: target.clone(),
                    reason: "常见同义词".to_string(),
                    score: 90,
                });
                continue;
            }

            // Rule A: suffix containment (e.g. `华为1024食堂桁架` → `食堂桁架`)
            let t_chars = target.chars().count();
            if t_chars >= 2
                && source.len() > target.len()
                && source.ends_with(target.as_str())
                && seen.insert((source.clone(), target.clone()))
            {
                out.push(MaterialAliasSuggestion {
                    source_name: source.clone(),
                    target_name: target.clone(),
                    reason: "相同后缀物料名".to_string(),
                    score: 85,
                });
                continue;
            }

            // Rule C: high character bigram similarity
            let sim = bigram_dice(source, target);
            if sim >= 0.65 && seen.insert((source.clone(), target.clone())) {
                out.push(MaterialAliasSuggestion {
                    source_name: source.clone(),
                    target_name: target.clone(),
                    reason: format!("名称高度相似 ({}%)", (sim * 100.0).round() as u8),
                    score: (sim * 100.0).round().clamp(0.0, 99.0) as u8,
                });
            }
        }
    }

    out.sort_by(|x, y| y.score.cmp(&x.score).then_with(|| x.source_name.cmp(&y.source_name)));
    out.truncate(20);
    out
}
