use super::storage::err;
use crate::plugins::asset_vault::{color::oklab_delta_e_sq, db::VaultDb};
use serde_json::Value;
use std::collections::HashSet;

fn features(data: &str, facet: &str) -> HashSet<String> {
    let attrs: Value = serde_json::from_str(data).unwrap_or_default();
    let keys: &[&str] = match facet {
        "subject" => &["subject", "subjects"],
        "materials" => &["materials", "material"],
        "composition" => &["composition", "layout", "negativeSpace", "negative_space"],
        _ => &["style", "styles", "mood", "typography", "lighting"],
    };
    let mut out = HashSet::new();
    for key in keys {
        let value = &attrs[key];
        for word in value
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_else(|| std::slice::from_ref(value))
        {
            if let Some(text) = word.as_str() {
                for part in text.split(['、', '，', ',', '/', ';', '；', '|']) {
                    let normalized = part.trim().to_lowercase();
                    if !matches!(
                        normalized.as_str(),
                        "" | "无" | "未知" | "不适用" | "none" | "unknown"
                    ) {
                        out.insert(super::db_ext::tag_key(&normalized));
                    }
                }
            }
        }
    }
    out
}

type Palette = Vec<[f32; 4]>;
fn distance(a: &Palette, b: &Palette) -> f32 {
    let mut sum = 0.;
    let mut total = 0.;
    for &[l, x, y, w] in a {
        let nearest = b
            .iter()
            .map(|p| oklab_delta_e_sq([l, x, y], [p[0], p[1], p[2]]))
            .fold(f32::INFINITY, f32::min);
        sum += nearest * w.max(0.001);
        total += w.max(0.001);
    }
    sum / total
}

impl VaultDb {
    pub(super) fn facet_hits(
        &self,
        id: &str,
        scope: &HashSet<String>,
        facet: &str,
    ) -> Result<Vec<String>, String> {
        let c = self.connection()?;
        let mut ranked: Vec<(String, f32)> = vec![];
        if facet == "palette" {
            let mut stmt=c.prepare("SELECT entry_id,json_group_array(json_array(l,a,b,weight)) FROM entry_colors GROUP BY entry_id").map_err(err)?;
            let mut palettes = std::collections::HashMap::new();
            for row in stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(err)?
            {
                let (key, data) = row.map_err(err)?;
                if (key == id || scope.contains(&key))
                    && let Ok(p) = serde_json::from_str::<Palette>(&data)
                    && !p.is_empty()
                {
                    palettes.insert(key, p);
                }
            }
            let Some(reference) = palettes.remove(id) else {
                return Err("参考素材暂无配色，请先生成缩略图".into());
            };
            for (key, p) in palettes {
                let d = (distance(&p, &reference) + distance(&reference, &p)) / 2.;
                if d < 0.05 {
                    ranked.push((key, d))
                }
            }
        } else {
            let mut stmt=c.prepare("SELECT entry_id,structured_json FROM entry_ai_index WHERE structured_json IS NOT NULL").map_err(err)?;
            let data = c
                .query_row(
                    "SELECT COALESCE(structured_json,'{}') FROM entry_ai_index WHERE entry_id=?",
                    [id],
                    |r| r.get::<_, String>(0),
                )
                .unwrap_or_default();
            let reference = features(&data, facet);
            if reference.is_empty() {
                return Ok(vec![]);
            }
            for row in stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(err)?
            {
                let (key, attrs) = row.map_err(err)?;
                if key == id || !scope.contains(&key) {
                    continue;
                }
                let candidate = features(&attrs, facet);
                let n = reference.intersection(&candidate).count();
                if n > 0 {
                    ranked.push((
                        key,
                        -(n as f32) / reference.union(&candidate).count() as f32,
                    ))
                }
            }
        }
        ranked.sort_by(|a, b| a.1.total_cmp(&b.1).then_with(|| a.0.cmp(&b.0)));
        Ok(ranked.into_iter().take(500).map(|p| p.0).collect())
    }
}
