//! Local, field-aware retrieval. Keep candidates inside the caller's filtered scope.
use super::{
    db_ext::attribute_text,
    storage::err,
    taxonomy::Policy,
    vector::{escape_ai_fts_query, rrf_merge},
};
use crate::plugins::asset_vault::{
    color::{oklab_delta_e_sq, parse_hex_color, srgb_to_oklab},
    db::VaultDb,
};
use std::collections::{HashMap, HashSet};

type Reasons = HashMap<String, Vec<String>>;
pub(super) const COLORS: [(&str, &str); 11] = [
    ("蓝色", "#3275cf"),
    ("红色", "#df3939"),
    ("绿色", "#40a456"),
    ("黄色", "#f3d24c"),
    ("橙色", "#ed862d"),
    ("紫色", "#8e52c3"),
    ("粉色", "#f7a8ba"),
    ("黑色", "#111111"),
    ("白色", "#fafafa"),
    ("米白", "#f5efdb"),
    ("灰色", "#909090"),
];

const SYNONYMS: &[&[&str]] = &[
    &["极简", "极简风", "极简主义", "minimalist"],
    &["木质", "实木", "木制", "木纹"],
    &["沙发", "sofa", "couch"],
    &["汽车", "轿车", "car"],
    &["海报", "poster"],
    &["标志", "标识", "logo"],
    &["三维渲染", "3d渲染", "三维渲染图"],
    &["北欧风", "北欧风格"],
    &["室内设计", "室内装潢"],
    &["黑白摄影", "黑白照片"],
    &["扁平风", "扁平化风格"],
];
const DESIGN: &str = "极简风格 现代简约 海报 客厅 卧室 家具 椅子 木材 空间 室内 设计 建筑 外立面 门头 画册 封面 名片 卡片 展板 背景 主体 配色 留白 文字 包装 纸盒 茶叶 瓶子 小瓶 香水 美妆 护肤品 化妆品 饮料 食品 餐饮 咖啡 汽车 发布会 新品 活动 宣传 产品 人物 插画 摄影 金属 玻璃 透明 质感 复古 科技感 科技 商务 风格 国潮 现代 国风 水墨 渐变 扁平 立体 电商 详情页 首页 网页 界面 图标 左侧 右侧 居中 构图 夜景 街景 灯光 暖色 冷色";
fn color(word: &str) -> bool {
    COLORS.iter().any(|(w, _)| *w == word)
}
fn expand(text: &str, policy: &Policy) -> Vec<Vec<String>> {
    let mut dict: HashMap<String, Vec<String>> = HashMap::new();
    for w in DESIGN
        .split_whitespace()
        .chain(COLORS.iter().map(|p| p.0))
        .chain(policy.categories.iter().map(String::as_str))
    {
        dict.insert(w.to_lowercase(), vec![w.to_lowercase()]);
    }
    for list in SYNONYMS {
        for w in *list {
            dict.insert(w.to_string(), list.iter().map(|v| v.to_string()).collect());
        }
    }
    for g in &policy.groups {
        let mut children = vec![g.name.to_lowercase()];
        for row in &g.terms {
            let list: Vec<_> = row.split('=').map(|s| s.trim().to_lowercase()).collect();
            children.push(list[0].clone());
            for w in &list {
                // A standalone governed vocabulary term is not an explicit synonym
                // override. Keep built-in lexical recall; only a user-authored alias
                // list replaces the corresponding lookup set. Tag writing is unchanged.
                if list.len() == 1 {
                    dict.entry(w.clone()).or_insert_with(|| list.clone());
                } else {
                    dict.insert(w.clone(), list.clone());
                }
            }
        }
        let parent = dict.entry(g.name.to_lowercase()).or_default();
        for word in children {
            if !parent.contains(&word) {
                parent.push(word);
            }
        }
    }
    dict.entry("家具".into())
        .or_default()
        .extend(["沙发".into(), "椅子".into(), "茶几".into()]);
    let mut terms = Vec::new();
    let lower = text.to_lowercase();
    if let Some(words) = dict.get(&lower) {
        return vec![words.clone()];
    }
    for part in lower
        .split(|c: char| !c.is_alphanumeric())
        .filter(|p| !p.is_empty())
    {
        if terms.len() >= 12 {
            break;
        }
        if let Some(v) = dict.get(part) {
            terms.push(v.clone());
            continue;
        }
        if part.is_ascii() {
            terms.push(vec![part.to_string()]);
            continue;
        }
        let mut rest = part;
        let mut unknown = String::new();
        let flush = |s: &mut String, out: &mut Vec<Vec<String>>| {
            if !s.is_empty()
                && !matches!(
                    s.as_str(),
                    "的" | "和"
                        | "有"
                        | "带"
                        | "找"
                        | "我要"
                        | "帮我找"
                        | "一张"
                        | "找一张"
                        | "带有"
                        | "以"
                        | "为"
                        | "与"
                        | "及"
                        | "在"
                )
            {
                out.push(vec![std::mem::take(s)]);
            }
            s.clear()
        };
        while !rest.is_empty() && terms.len() < 12 {
            let longest = rest
                .char_indices()
                .take(25)
                .skip(1)
                .map(|(i, _)| i)
                .chain(std::iter::once(rest.len()))
                .filter(|&i| dict.contains_key(&rest[..i]))
                .max();
            if let Some(i) = longest {
                flush(&mut unknown, &mut terms);
                terms.push(dict[&rest[..i]].clone());
                rest = &rest[i..];
            } else {
                let ch = rest.chars().next().unwrap();
                unknown.push(ch);
                rest = &rest[ch.len_utf8()..];
            }
        }
        flush(&mut unknown, &mut terms);
        if terms.len() >= 12 {
            break;
        }
    }
    terms.truncate(12);
    terms
}
fn match_query(terms: &[Vec<String>]) -> Option<String> {
    let parts: Vec<_> = terms
        .iter()
        .map(|group| {
            group
                .iter()
                .take(48)
                .filter_map(|word| escape_ai_fts_query(word))
                .map(|s| format!("({s})"))
                .collect::<Vec<_>>()
        })
        .filter(|p| !p.is_empty())
        .map(|p| format!("({})", p.join(" OR ")))
        .collect();
    (!parts.is_empty()).then(|| parts.join(" AND "))
}
pub(super) fn query_intent(text: &str) -> (&str, bool) {
    for p in ["文字包含", "文字：", "文字:", "ocr:", "OCR:", "OCR："] {
        if let Some(rest) = text.strip_prefix(p) {
            return (
                rest.trim_start_matches([' ', ':', '：', '“'])
                    .trim_end_matches('”'),
                true,
            );
        }
    }
    (text, false)
}

impl VaultDb {
    pub(super) fn rank_hybrid(
        &self,
        text: &str,
        scope: &HashSet<String>,
        vectors: &[String],
        why: &mut Reasons,
    ) -> Result<Vec<String>, String> {
        let (text, ocr_intent) = query_intent(text);
        if text.is_empty() {
            return Ok(vec![]);
        }
        let words = self.ranked_keywords(text, scope)?;
        for id in &words {
            why.entry(id.clone())
                .or_default()
                .push("关键词 / OCR".into());
        }
        let policy = self.policy()?;
        let terms = expand(&text.chars().take(256).collect::<String>(), &policy);
        let has_color = terms.iter().any(|g| color(&g[0]));
        let primary: Vec<_> = terms
            .iter()
            .filter(|g| !color(&g[0]) && !(has_color && g[0] == "背景"))
            .cloned()
            .collect();
        let mut extra = vec![];
        let c = self.connection()?;
        if let Some(query) = match_query(if primary.is_empty() { &terms } else { &primary }) {
            let mut stmt=c.prepare("SELECT entry_id FROM entries_ai_fts WHERE entries_ai_fts MATCH ? ORDER BY rank,entry_id").map_err(err)?;
            for r in stmt
                .query_map([query], |r| r.get::<_, String>(0))
                .map_err(err)?
            {
                let id = r.map_err(err)?;
                if scope.contains(&id) {
                    if !words.contains(&id) {
                        why.entry(id.clone())
                            .or_default()
                            .push("分词 / 同义词".into());
                    }
                    extra.push(id);
                    if extra.len() >= 1000 {
                        break;
                    }
                }
            }
        }
        if has_color && primary.is_empty() && !ocr_intent {
            let mut stmt = c
                .prepare(
                    "SELECT entry_id,MIN((l-?1)*(l-?1)+(a-?2)*(a-?2)+(b-?3)*(b-?3)) AS d
                FROM entry_colors GROUP BY entry_id HAVING d<0.03 ORDER BY d,entry_id",
                )
                .map_err(err)?;
            for (_, hex) in COLORS
                .iter()
                .filter(|(w, _)| terms.iter().any(|g| g[0] == *w))
            {
                let Some((r, g, b)) = parse_hex_color(hex) else {
                    continue;
                };
                for row in stmt
                    .query_map(srgb_to_oklab(r, g, b), |r| r.get::<_, String>(0))
                    .map_err(err)?
                {
                    let id = row.map_err(err)?;
                    if scope.contains(&id) && !extra.contains(&id) {
                        why.entry(id.clone()).or_default().push("配色接近".into());
                        extra.push(id);
                    }
                    if extra.len() >= 1500 {
                        break;
                    }
                }
            }
        }
        // Categories and unconfirmed drafts are not present in the normal FTS table.
        let mut stmt=c.prepare("SELECT id,0 FROM entries WHERE category IN (SELECT value FROM json_each(?1))
           UNION SELECT entry_id,1 FROM ai_suggestions WHERE kind IN ('tag','category') AND value IN (SELECT value FROM json_each(?1)) ORDER BY 2,1").map_err(err)?;
        let mut names = vec![text.to_owned()];
        if terms.len() == 1 {
            names.extend(terms[0].iter().take(48).cloned());
        }
        for row in stmt
            .query_map(
                [serde_json::to_string(&names).map_err(|e| e.to_string())?],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)),
            )
            .map_err(err)?
        {
            let (id, draft) = row.map_err(err)?;
            if !scope.contains(&id) {
                continue;
            }
            why.entry(id.clone()).or_default().push(
                if draft {
                    "待审核建议"
                } else {
                    "分组匹配"
                }
                .into(),
            );
            if !extra.contains(&id) {
                extra.push(id);
            }
            if extra.len() >= 2000 {
                break;
            }
        }
        let lexical = rrf_merge(&words, &extra, 60.);
        let mut ids = rrf_merge(&lexical, vectors, 60.);
        let json = serde_json::to_string(&ids).map_err(|e| e.to_string())?;
        let mut stmt=c.prepare("SELECT e.id, e.title, e.ext, e.category, a.caption, a.ocr_text, a.structured_json,
            (SELECT json_group_array(t.tag) FROM entry_tags t WHERE t.entry_id=e.id AND NOT EXISTS
            (SELECT 1 FROM entry_ai_provenance p WHERE p.entry_id=e.id AND p.kind='tag' AND p.value=t.tag)),
            (SELECT json_group_array(value) FROM entry_ai_provenance p WHERE p.entry_id=e.id AND p.kind='tag'),
            EXISTS(SELECT 1 FROM entry_ai_provenance p WHERE p.entry_id=e.id AND p.kind='category'),
            (SELECT json_group_array(json_array(l,a,b)) FROM entry_colors WHERE entry_id=e.id)
            FROM json_each(?1) hit JOIN entries e ON e.id=hit.value LEFT JOIN entry_ai_index a ON a.entry_id=e.id").map_err(err)?;
        let mut rows = stmt.query([json]).map_err(err)?;
        let mut scores = HashMap::new();
        let needle = text.to_lowercase();
        while let Some(r) = rows.next().map_err(err)? {
            let id: String = r.get(0).map_err(err)?;
            let field = |i: usize| {
                r.get::<_, Option<String>>(i)
                    .unwrap_or_default()
                    .unwrap_or_default()
                    .to_lowercase()
            };
            let title = field(1);
            let group = field(3);
            let caption = field(4);
            let ocr = field(5);
            let manual: Vec<String> = serde_json::from_str(&field(7)).unwrap_or_default();
            let machine: Vec<String> = serde_json::from_str(&field(8)).unwrap_or_default();
            let attrs = attribute_text(Some(&field(6)));
            let colors: Vec<[f32; 3]> = serde_json::from_str(&field(10)).unwrap_or_default();
            let mut score = 0i32;
            let mut reason = "";
            let mut matches = 0;
            for alternatives in &terms {
                let mut weight = 0;
                for word in alternatives {
                    let w = word.as_str();
                    let quality = if manual.iter().any(|s| s.contains(w)) || title.contains(w) {
                        12
                    } else if caption.contains(w) || attrs.contains(w) || group.contains(w) {
                        9
                    } else if machine.iter().any(|s| s.contains(w)) {
                        6
                    } else if ocr.contains(w) {
                        if ocr_intent { 15 } else { 1 }
                    } else if let Some(rgb) = COLORS
                        .iter()
                        .find(|p| p.0 == w)
                        .and_then(|p| parse_hex_color(p.1))
                    {
                        let lab = srgb_to_oklab(rgb.0, rgb.1, rgb.2);
                        if colors.iter().any(|&v| oklab_delta_e_sq(v, lab) < 0.03) {
                            5
                        } else {
                            0
                        }
                    } else {
                        0
                    };
                    weight = weight.max(quality)
                }
                if weight >= 5 {
                    matches += 1
                }
                score += weight;
            }
            if matches > 1 && matches == terms.len() {
                score += 18;
                reason = "多项特征匹配"
            }
            if caption.contains(&needle) || attrs.contains(&needle) {
                score += 14;
                reason = "画面描述"
            }
            if machine.contains(&needle) {
                score += 18;
                reason = "AI 标签"
            }
            if title == needle || title == format!("{}.{}", needle, field(2)) {
                score += 50;
                reason = "名称精确匹配"
            }
            if manual.contains(&needle)
                || (terms.len() == 1 && terms[0].iter().any(|w| manual.contains(w)))
                || (group == needle && !r.get::<_, bool>(9).map_err(err)?)
            {
                score += 60;
                reason = "人工标签 / 分组";
            }
            if ocr.contains(&needle) && ocr_intent {
                score += 120;
                reason = "图片文字"
            }
            if ocr.contains(&needle) && matches == 0 && reason.is_empty() && !ocr_intent {
                score -= 12;
                reason = "仅文字命中"
            }
            if !reason.is_empty() {
                why.entry(id.clone()).or_default().insert(0, reason.into())
            }
            if !ocr_intent || ocr.contains(&needle) {
                scores.insert(id, score);
            }
        }
        if ocr_intent {
            ids.retain(|id| scores.contains_key(id));
            why.retain(|id, _| scores.contains_key(id));
        }
        // Keep the fused order as a prior, then add independent field evidence.
        let mut weighted: Vec<_> = ids
            .drain(..)
            .enumerate()
            .map(|(rank, id)| {
                (
                    scores.get(&id).copied().unwrap_or_default() + 1200 / (40 + rank as i32),
                    id,
                )
            })
            .collect();
        weighted.sort_by_key(|x| std::cmp::Reverse(x.0));
        Ok(weighted.into_iter().map(|(_, id)| id).collect())
    }
}

#[cfg(test)]
mod standalone_vocabulary_tests {
    use super::*;
    #[test]
    fn standalone_policy_preserves_builtin_synonym_but_explicit_alias_overrides() {
        let policy: Policy = serde_json::from_value(serde_json::json!({"groups":[{
            "name":"材质","description":"","limit":2,"minimum":0.5,"terms":["木质"]
        }]}))
        .unwrap();
        let terms = expand("木质客厅", &policy);
        assert!(
            terms
                .iter()
                .any(|row| row.iter().any(|w| w == "木质") && row.iter().any(|w| w == "实木"))
        );
        let explicit: Policy = serde_json::from_value(serde_json::json!({"groups":[{
            "name":"材质","description":"","limit":2,"minimum":0.5,"terms":["木质=原木"]
        }]}))
        .unwrap();
        assert_eq!(
            expand("木质", &explicit),
            vec![vec!["木质".to_string(), "原木".to_string()]]
        );
    }
}
