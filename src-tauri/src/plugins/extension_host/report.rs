//! Shared typed, text-only reports from every non-media capability.
use super::package::{R, err};
use serde::{Deserialize, Serialize};
use serde_json::Value;
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Field {
    pub label: String,
    pub value: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Report {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    pub fields: Vec<Field>,
}
fn clean(s: &str, max: usize) -> bool {
    s.len() <= max
        && !s
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\r' | '\n' | '\t'))
}
impl Report {
    pub fn validate(&self) -> R<()> {
        if self.fields.len() > 128 || self.summary.as_ref().is_some_and(|s| !clean(s, 4096)) {
            return Err("扩展报告超出长度或字段限制".into());
        }
        for f in &self.fields {
            if f.label.trim().is_empty()
                || !clean(&f.label, 128)
                || f.unit.as_ref().is_some_and(|s| !clean(s, 64))
                || match &f.value {
                    Value::String(s) => !clean(s, 8192),
                    Value::Number(_) | Value::Bool(_) | Value::Null => false,
                    _ => true,
                }
            {
                return Err("扩展报告只能使用有界文本、数值、布尔值或空值".into());
            }
        }
        Ok(())
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Reply {
    pub ok: bool,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub report: Option<Report>,
}
pub fn parse(bytes: &[u8], success: bool) -> R<Report> {
    let r: Reply = serde_json::from_slice(bytes).map_err(err)?;
    if !success || !r.ok {
        return Err(r
            .error
            .unwrap_or("扩展运行失败".into())
            .chars()
            .take(1024)
            .collect());
    }
    let report = r.report.ok_or("Worker 未返回报告")?;
    report.validate()?;
    Ok(report)
}
