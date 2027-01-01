use super::db_ext::{TaxonomyContext, tag_key};
use crate::plugins::asset_vault::db::VaultDb;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

pub(super) const KEY: &str = "aiTaxonomyV1";
#[derive(Default, Clone, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Policy {
    pub groups: Vec<Group>,
    pub categories: Vec<String>,
    pub excluded: Vec<String>,
    pub use_examples: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Group {
    pub name: String,
    pub description: String,
    pub limit: usize,
    pub minimum: f32,
    pub terms: Vec<String>,
}
impl Group {
    pub fn labels(&self) -> impl Iterator<Item = &str> {
        self.terms
            .iter()
            .filter_map(|s| s.split('=').next())
            .map(str::trim)
    }
}

impl Policy {
    pub fn validate(&self) -> Result<(), String> {
        if self.groups.len() > 32 || self.categories.len() > 512 || self.excluded.len() > 1024 {
            return Err("词表超出上限（32 个维度、512 个分组、1024 个排除词）".into());
        }
        let valid = |s: &str| {
            !s.trim().is_empty()
                && s == s.trim()
                && s.chars().count() <= 100
                && !s.chars().any(char::is_control)
        };
        let mut names = HashSet::new();
        if self
            .categories
            .iter()
            .any(|c| !valid(c) || !names.insert(c.to_lowercase()))
            || self.excluded.iter().any(|t| !valid(t))
        {
            return Err("分组名称必须唯一，词条应为 1–100 字".into());
        }
        names.clear();
        let mut keys = HashMap::new();
        for group in &self.groups {
            if !valid(&group.name)
                || !names.insert(group.name.to_lowercase())
                || group.description.chars().count() > 300
                || !(1..=30).contains(&group.limit)
                || !(0.0..=1.0).contains(&group.minimum)
                || !(1..=1000).contains(&group.terms.len())
            {
                return Err(format!(
                    "请检查维度「{}」的名称、说明、数量上限、阈值和词条（1–1000 个）",
                    group.name
                ));
            }
            for term in &group.terms {
                let mut row = HashSet::new();
                if term.len() > 600 {
                    return Err("单条词及别名过长".into());
                }
                for word in term.split('=').map(str::trim) {
                    if !valid(word) {
                        return Err(format!("无效词条：{term}"));
                    }
                    let key = tag_key(word);
                    if row.insert(key.clone()) && keys.insert(key, term).is_some() {
                        return Err(format!("多个词条使用了同一个名称或别名：{word}"));
                    }
                }
            }
        }
        Ok(())
    }
    pub fn terms(&self) -> impl Iterator<Item = (usize, &str, Vec<&str>)> {
        self.groups.iter().enumerate().flat_map(|(i, g)| {
            g.terms.iter().map(move |s| {
                let mut parts = s.split('=').map(str::trim);
                (i, parts.next().unwrap_or_default(), parts.collect())
            })
        })
    }
}

impl VaultDb {
    pub(super) fn policy(&self) -> Result<Policy, String> {
        let policy = self.get_meta::<Policy>(KEY)?.unwrap_or_default();
        policy.validate()?;
        Ok(policy)
    }
}

impl TaxonomyContext {
    pub(super) fn apply_policy(&mut self, policy: Policy) {
        if !policy.categories.is_empty() {
            self.categories = policy.categories.clone()
        }
        if !policy.groups.is_empty() {
            self.tag_names.clear();
            self.tags.clear();
            for (i, label, aliases) in policy.terms() {
                self.tags.push(label.into());
                for name in std::iter::once(label).chain(aliases) {
                    let key = tag_key(name);
                    self.dimensions.insert(key.clone(), i);
                    self.tag_names.insert(key, label.into());
                }
            }
        }
        for name in &policy.excluded {
            self.excluded.insert(self.canonical(name));
        }
        self.tags.retain(|t| !self.excluded.contains(&tag_key(t)));
        self.policy = policy;
    }

    pub(super) fn canonical(&self, word: &str) -> String {
        let k = tag_key(word);
        self.tag_names.get(&k).map_or(k, |name| tag_key(name))
    }

    pub(super) fn hints(&self, title: &str, examples: &[String]) -> String {
        let context = format!("{} {}", title, examples.join(" ")).to_lowercase();
        let mut rows = vec![];
        for group in &self.policy.groups {
            let mut labels: Vec<_> = group
                .labels()
                .filter(|x| !self.excluded.contains(&tag_key(x)))
                .collect();
            labels.sort_by_key(|x| !context.contains(&x.to_lowercase()));
            labels.truncate(10);
            rows.push(format!(
                "{}（最多{}项）：{}。候选：{}",
                group.name,
                group.limit,
                group.description,
                labels.join("、")
            ));
        }
        if !examples.is_empty() {
            rows.push(format!(
                "相似素材的已确认标注（仅参考，不可照抄）：{}",
                examples.join("；")
            ))
        }
        rows.join("\n")
    }
}
