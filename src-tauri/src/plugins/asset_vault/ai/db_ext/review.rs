//! Suggestions are drafts. Editing never modifies file metadata; acceptance is explicit.
use super::*;
use rusqlite::{Result as SqlResult, Transaction};
use serde_json::json;

#[derive(serde::Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub vault_id: String,
    pub action: String,
    #[serde(default)]
    pub ids: Vec<i64>,
    pub entry_id: Option<String>,
    pub kind: Option<String>,
    pub min_confidence: Option<f64>,
    pub offset: Option<u32>,
    pub limit: Option<u32>,
    pub edited_value: Option<String>,
}

fn map_db(e: rusqlite::Error) -> String {
    e.to_string()
}
fn names(row: &rusqlite::Row, i: usize) -> SqlResult<Vec<String>> {
    let text: String = row.get(i)?;
    serde_json::from_str(&text).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(i, rusqlite::types::Type::Text, Box::new(e))
    })
}
const FILTER:&str=" FROM ai_suggestions s JOIN entries e ON e.id=s.entry_id
 LEFT JOIN ai_suggestion_scores m ON m.suggestion_id=s.id AND NOT EXISTS(SELECT 1 FROM ai_review_edits x WHERE x.suggestion_id=s.id)
 WHERE e.trashed_at IS NULL AND (?1 IS NULL OR e.id=?1) AND (?2 IS NULL OR s.kind=?2) AND (?3 IS NULL OR m.model_confidence>=?3)";
fn page(tx: &Transaction, req: &Review) -> Result<Value, String> {
    let min = req.min_confidence;
    let total: u64 = tx
        .query_row(
            &format!("SELECT COUNT(*){FILTER}"),
            params![req.entry_id, req.kind, min],
            |r| r.get(0),
        )
        .map_err(map_db)?;
    let sql=format!("SELECT s.id,e.id,e.title,s.kind,s.value,s.label,s.confidence,e.thumb_state,COALESCE(e.thumb_key,e.updated_at),e.category,
      (SELECT json_group_array(tag ORDER BY tag) FROM entry_tags WHERE entry_id=e.id),
      (SELECT json_group_array(f.name ORDER BY f.name,f.id) FROM entry_folders ef JOIN virtual_folders f ON f.id=ef.folder_id WHERE ef.entry_id=e.id),m.model_confidence
      {FILTER} ORDER BY s.id LIMIT ?4 OFFSET ?5");
    let mut stmt = tx.prepare(&sql).map_err(map_db)?;
    let items=stmt.query_map(params![req.entry_id,req.kind,min,req.limit.unwrap_or(100),req.offset.unwrap_or(0)],|r|Ok(json!({
        "id":r.get::<_,i64>(0)?,"entryId":r.get::<_,String>(1)?,"title":r.get::<_,String>(2)?,"kind":r.get::<_,String>(3)?,"value":r.get::<_,String>(4)?,
        "label":r.get::<_,String>(5)?,"confidence":r.get::<_,f32>(6)?,"thumbState":r.get::<_,String>(7)?,"thumbRevision":r.get::<_,Option<String>>(8)?,
        "currentCategory":r.get::<_,String>(9)?,"currentTags":names(r,10)?,"currentFolderLabels":names(r,11)?,"modelConfidence":r.get::<_,Option<f32>>(12)?
    }))).map_err(map_db)?.collect::<SqlResult<Vec<_>>>().map_err(map_db)?;
    let show_choices = items.iter().any(|v| v["kind"] == "folder");
    let mut response = json!({"items":items,"total":total});
    if items.iter().any(|v| v["kind"] == "tag") {
        let mut tags = tx
            .prepare(
                "SELECT DISTINCT t.tag FROM entry_tags t JOIN entries e ON e.id=t.entry_id
          WHERE e.trashed_at IS NULL AND NOT EXISTS (SELECT 1 FROM entry_ai_provenance p
          WHERE p.entry_id=e.id AND p.kind='tag' AND p.value=t.tag)
          UNION SELECT tag FROM tag_group_members
          UNION SELECT j.value FROM vault_meta m,json_each(m.value_json) j
              WHERE m.key='tags' AND j.type='text'
          UNION SELECT trim(substr(t.value,1,instr(t.value||'=','=')-1))
              FROM vault_meta m,json_each(m.value_json,'$.groups') g,json_each(g.value,'$.terms') t
              WHERE m.key='aiTaxonomyV1' AND t.type='text' ORDER BY 1",
            )
            .map_err(map_db)?;
        response["tagChoices"] = json!(
            tags.query_map([], |r| r.get::<_, String>(0))
                .map_err(map_db)?
                .collect::<SqlResult<Vec<_>>>()
                .map_err(map_db)?
        );
    }
    if show_choices {
        let mut stmt = tx
            .prepare("WITH RECURSIVE paths(id,label) AS (
                  SELECT id,name FROM virtual_folders f WHERE f.parent_id IS NULL OR NOT EXISTS (SELECT 1 FROM virtual_folders p WHERE p.id=f.parent_id)
                  UNION ALL
                  SELECT c.id,paths.label || ' / ' || c.name FROM virtual_folders c JOIN paths ON c.parent_id=paths.id
                )
                SELECT f.id,COALESCE(paths.label,f.name || ' (' || f.id || ')') AS display FROM virtual_folders f
                LEFT JOIN paths ON paths.id=f.id ORDER BY display,f.id")
            .map_err(map_db)?;
        let choices = stmt
            .query_map([], |r| {
                Ok(json!({"id":r.get::<_,String>(0)?,"label":r.get::<_,String>(1)?}))
            })
            .map_err(map_db)?
            .collect::<SqlResult<Vec<_>>>()
            .map_err(map_db)?;
        response["folderChoices"] = json!(choices);
    }
    Ok(response)
}
fn folder_name(tx: &Transaction, value: &str) -> Result<String, String> {
    tx.query_row(
        "SELECT name FROM virtual_folders WHERE id=?",
        [value],
        |r| r.get(0),
    )
    .optional()
    .map_err(map_db)?
    .ok_or_else(|| "目标文件夹不存在，请选择当前资产库中的文件夹".into())
}
fn edit(
    tx: &Transaction,
    id: i64,
    entry: &str,
    kind: &str,
    value: &str,
    original: &str,
    new: Option<&str>,
) -> Result<(), String> {
    let new = new.unwrap_or("").trim();
    if new.is_empty() || new.chars().count() > 160 || new.chars().any(char::is_control) {
        return Err("建议不能为空、含控制字符或超过 160 个字符".into());
    }
    let label = if kind == "folder" {
        folder_name(tx, new)?
    } else {
        new.into()
    };
    if value == new {
        return Ok(());
    }
    let duplicate:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM ai_suggestions WHERE entry_id=? AND kind=? AND value=? AND id<>?)",params![entry,kind,new,id],|r|r.get(0)).map_err(map_db)?;
    if duplicate {
        return Err("该建议已存在".into());
    }
    if original == new {
        tx.execute("DELETE FROM ai_review_edits WHERE suggestion_id=?", [id])
            .map_err(map_db)?;
    } else {
        tx.execute(
            "INSERT OR IGNORE INTO ai_review_edits(suggestion_id,original_value) VALUES(?,?)",
            params![id, original],
        )
        .map_err(map_db)?;
    }
    tx.execute(
        "UPDATE ai_suggestions SET value=?,label=? WHERE id=?",
        params![new, label, id],
    )
    .map_err(map_db)?;
    Ok(())
}
fn suppress(
    tx: &Transaction,
    entry: &str,
    kind: &str,
    value: &str,
    now: &str,
) -> Result<(), String> {
    tx.execute(
        "INSERT OR IGNORE INTO entry_ai_suppressed(entry_id,kind,value,created_at) VALUES(?,?,?,?)",
        params![entry, kind, value, now],
    )
    .map_err(map_db)?;
    Ok(())
}
fn apply(tx: &Transaction, entry: &str, kind: &str, v: &str) -> Result<(), String> {
    match kind {
        "tag" => {
            tx.execute(
                "INSERT OR IGNORE INTO entry_tags(entry_id,tag) VALUES(?,?)",
                params![entry, v],
            )
            .map_err(map_db)?;
        }
        "folder" => {
            folder_name(tx, v)?;
            tx.execute(
                "INSERT OR IGNORE INTO entry_folders(entry_id,folder_id) VALUES(?,?)",
                params![entry, v],
            )
            .map_err(map_db)?;
        }
        "category" => {
            let n=tx.execute("UPDATE entries SET category=?2 WHERE id=?1 AND (category='' OR category=?2 OR EXISTS
            (SELECT 1 FROM entry_ai_provenance WHERE entry_id=?1 AND kind='category' AND value=entries.category))",params![entry,v]).map_err(map_db)?;
            if n == 0 {
                return Err("这个文件已有手工分类；建议未应用".into());
            }
        }
        _ => return Err("未知建议类型".into()),
    }
    tx.execute("DELETE FROM entry_ai_provenance WHERE entry_id=? AND kind=? AND (value=? OR kind='category')",params![entry,kind,v]).map_err(map_db)?;
    tx.execute(
        "DELETE FROM entry_ai_suppressed WHERE entry_id=? AND kind=? AND value=?",
        params![entry, kind, v],
    )
    .map_err(map_db)?;
    Ok(())
}
impl VaultDb {
    pub fn review_ai(&self, req: &Review) -> Result<Value, String> {
        if req.vault_id != self.vault_id
            || req.ids.len() > 100
            || !matches!(req.action.as_str(), "list" | "accept" | "reject" | "edit")
            || req
                .kind
                .as_deref()
                .is_some_and(|x| !matches!(x, "tag" | "category" | "folder"))
            || req
                .min_confidence
                .is_some_and(|x| !(0.0..=1.0).contains(&x))
            || req.limit.is_some_and(|n| !(1..=100).contains(&n))
            || (req.action != "list" && req.ids.is_empty())
            || (req.action == "edit" && req.ids.len() != 1)
        {
            return Err("无效的审核请求".into());
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(map_db)?;
        let now = now_rfc3339();
        let mut touched = HashSet::new();
        if req.action != "list" {
            for &id in &req.ids {
                let (entry,k,v,original):(String,String,String,String)=tx.query_row("SELECT s.entry_id,s.kind,s.value,COALESCE(x.original_value,s.value) FROM ai_suggestions s
                    JOIN entries e ON e.id=s.entry_id LEFT JOIN ai_review_edits x ON x.suggestion_id=s.id WHERE s.id=?1 AND e.trashed_at IS NULL AND (?2 IS NULL OR s.entry_id=?2)",
                    params![id,req.entry_id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional().map_err(map_db)?.ok_or("建议已更新，请刷新后重试")?;
                if req.action == "edit" {
                    edit(
                        &tx,
                        id,
                        &entry,
                        &k,
                        &v,
                        &original,
                        req.edited_value.as_deref(),
                    )?;
                    continue;
                }
                if req.action == "reject" {
                    suppress(&tx, &entry, &k, &v, &now)?
                } else {
                    apply(&tx, &entry, &k, &v)?;
                    touched.insert(entry.clone());
                }
                if original != v {
                    suppress(&tx, &entry, &k, &original, &now)?
                }
                tx.execute("INSERT INTO ai_review_history(entry_id,kind,original,value,action,created_at) VALUES(?,?,?,?,?,?)",
                    params![entry,k,original,v,req.action,now]).map_err(map_db)?;
                tx.execute("DELETE FROM ai_suggestions WHERE id=?", [id])
                    .map_err(map_db)?;
            }
        }
        for id in touched {
            tx.execute(
                "UPDATE entries SET updated_at=? WHERE id=?",
                params![now, id],
            )
            .map_err(map_db)?;
            refresh_fts_for_entry(&tx, &id)?;
        }
        let result = page(&tx, req)?;
        tx.commit().map_err(map_db)?;
        Ok(result)
    }
}
