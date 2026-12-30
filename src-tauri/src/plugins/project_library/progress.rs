use crate::core::EventBus;
use crate::shared::protocol::events;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    collections::HashMap,
    io::{BufReader, Read},
    process::{Command, Stdio},
    sync::{Arc, LazyLock, Mutex, RwLock},
    time::{Instant, SystemTime, UNIX_EPOCH},
};

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct StepProgress {
    pub id: String,
    pub label: String,
    /// "pending" | "active" | "done" | "warning" | "failed" | "skipped"
    pub status: String,
    pub detail: String,
    pub percent: Option<u8>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowCounts {
    pub total: usize,
    pub processed: usize,
    pub protected: usize,
    pub reclaimed: usize,
    pub skipped: usize,
    pub conflicts: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowIssue {
    /// "conflict" | "skipped" | "protected" | "locked" | "error" | "warning"
    pub kind: String,
    pub path: String,
    pub message: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NextActionHint {
    pub message: String,
    pub action: String,
    pub label: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowProgressSnapshot {
    pub task_id: String,
    pub workflow: String,
    pub title: String,
    pub project_name: String,
    pub project_path: String,
    /// "idle" | "running" | "succeeded" | "warning" | "failed"
    pub status: String,
    pub message: String,
    pub current_step: usize,
    pub steps: Vec<StepProgress>,
    pub counts: WorkflowCounts,
    pub issues: Vec<WorkflowIssue>,
    pub next_action: Option<NextActionHint>,
    pub updated_at: u64,
}

#[derive(Clone, Debug, Default)]
pub struct CommandOutput {
    pub stdout_lines: Vec<String>,
}

static MESSAGE: Mutex<String> = Mutex::new(String::new());
static SNAPSHOT: Mutex<Option<WorkflowProgressSnapshot>> = Mutex::new(None);
static SNAPSHOTS_BY_ID: LazyLock<Mutex<HashMap<String, WorkflowProgressSnapshot>>> =
    LazyLock::new(Default::default);
static EVENT_BUS: LazyLock<RwLock<Option<Arc<EventBus>>>> = LazyLock::new(|| RwLock::new(None));
static LAST_THROTTLED_EMIT: LazyLock<Mutex<Option<Instant>>> = LazyLock::new(|| Mutex::new(None));

const MAX_RETAINED_SNAPSHOTS: usize = 32;

pub fn attach_event_bus(bus: Arc<EventBus>) {
    if let Ok(mut guard) = EVENT_BUS.write() {
        *guard = Some(bus);
    }
}

pub fn detach_event_bus() {
    if let Ok(mut guard) = EVENT_BUS.write() {
        *guard = None;
    }
}

fn record_and_emit(message: String, snapshot: Option<WorkflowProgressSnapshot>, throttle: bool) {
    if let Some(ref snap) = snapshot
        && !snap.task_id.is_empty()
        && let Ok(mut map) = SNAPSHOTS_BY_ID.lock()
    {
        if map.len() >= MAX_RETAINED_SNAPSHOTS && !map.contains_key(&snap.task_id) {
            if let Some(oldest_key) = map
                .iter()
                .min_by_key(|(_, v)| v.updated_at)
                .map(|(k, _)| k.clone())
            {
                map.remove(&oldest_key);
            }
        }
        map.insert(snap.task_id.clone(), snap.clone());
    }

    if throttle
        && let Ok(mut last) = LAST_THROTTLED_EMIT.lock()
    {
        if last.is_some_and(|t| t.elapsed().as_millis() < 80) {
            return;
        }
        *last = Some(Instant::now());
    }

    if let Ok(guard) = EVENT_BUS.read()
        && let Some(ref bus) = *guard
    {
        bus.emit(
            events::LIBRARY_PROGRESS,
            &json!({
                "message": message,
                "snapshot": snapshot,
            }),
        );
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub fn set(message: impl Into<String>) {
    let text = message.into();
    *MESSAGE.lock().unwrap() = text.clone();
    let snap_clone = {
        let mut guard = SNAPSHOT.lock().unwrap();
        if let Some(snap) = guard.as_mut() {
            snap.message = text.clone();
            snap.updated_at = now_ms();
            if let Some(step) = snap.steps.get_mut(snap.current_step)
                && step.status == "active"
                && !text.is_empty()
            {
                step.detail = text.clone();
            }
        }
        guard.clone()
    };
    record_and_emit(text, snap_clone, true);
}

pub fn begin_workflow(
    workflow: &str,
    title: &str,
    project_name: &str,
    project_path: &str,
    step_defs: &[(&str, &str)],
) -> String {
    let task_id = format!("wf_{}_{}", workflow, now_ms());
    let steps = step_defs
        .iter()
        .enumerate()
        .map(|(i, (id, label))| StepProgress {
            id: (*id).to_owned(),
            label: (*label).to_owned(),
            status: if i == 0 {
                "active".to_owned()
            } else {
                "pending".to_owned()
            },
            detail: String::new(),
            percent: None,
        })
        .collect::<Vec<_>>();
    let first_msg = steps
        .first()
        .map(|s| s.label.clone())
        .unwrap_or_else(|| title.to_owned());
    *MESSAGE.lock().unwrap() = first_msg.clone();
    let snap = WorkflowProgressSnapshot {
        task_id: task_id.clone(),
        workflow: workflow.to_owned(),
        title: title.to_owned(),
        project_name: project_name.to_owned(),
        project_path: project_path.to_owned(),
        status: "running".to_owned(),
        message: first_msg.clone(),
        current_step: 0,
        steps,
        counts: WorkflowCounts::default(),
        issues: Vec::new(),
        next_action: None,
        updated_at: now_ms(),
    };
    *SNAPSHOT.lock().unwrap() = Some(snap.clone());
    record_and_emit(first_msg, Some(snap), false);
    task_id
}

pub fn activate_step(index: usize, detail: impl Into<String>) {
    let detail = detail.into();
    let snap_clone = {
        let mut guard = SNAPSHOT.lock().unwrap();
        if let Some(snap) = guard.as_mut() {
            for (i, step) in snap.steps.iter_mut().enumerate() {
                if i < index && step.status == "active" {
                    step.status = "done".to_owned();
                    if step.percent.is_some() {
                        step.percent = Some(100);
                    }
                } else if i == index {
                    step.status = "active".to_owned();
                    step.detail = detail.clone();
                }
            }
            snap.current_step = index;
            if !detail.is_empty() {
                snap.message = detail.clone();
            }
            snap.updated_at = now_ms();
        }
        guard.clone()
    };
    if !detail.is_empty() {
        *MESSAGE.lock().unwrap() = detail.clone();
    }
    let msg = snap_clone
        .as_ref()
        .map(|s| s.message.clone())
        .unwrap_or(detail);
    record_and_emit(msg, snap_clone, false);
}

pub fn update_step_progress(percent: Option<u8>, detail: impl Into<String>) {
    let detail = detail.into();
    let snap_clone = {
        let mut guard = SNAPSHOT.lock().unwrap();
        if let Some(snap) = guard.as_mut() {
            if let Some(step) = snap.steps.get_mut(snap.current_step) {
                if let Some(p) = percent {
                    step.percent = Some(p.min(100));
                }
                if !detail.is_empty() {
                    step.detail = detail.clone();
                }
            }
            if !detail.is_empty() {
                snap.message = detail.clone();
            }
            snap.updated_at = now_ms();
        }
        guard.clone()
    };
    if !detail.is_empty() {
        *MESSAGE.lock().unwrap() = detail.clone();
    }
    let msg = snap_clone
        .as_ref()
        .map(|s| s.message.clone())
        .unwrap_or(detail);
    record_and_emit(msg, snap_clone, true);
}

pub fn mark_step_status(index: usize, status: &str, detail: impl Into<String>) {
    let detail = detail.into();
    let snap_clone = {
        let mut guard = SNAPSHOT.lock().unwrap();
        if let Some(snap) = guard.as_mut() {
            if let Some(step) = snap.steps.get_mut(index) {
                step.status = status.to_owned();
                if !detail.is_empty() {
                    step.detail = detail;
                }
                if status == "done" && step.percent.is_some() {
                    step.percent = Some(100);
                }
            }
            snap.updated_at = now_ms();
        }
        guard.clone()
    };
    let msg = snap_clone
        .as_ref()
        .map(|s| s.message.clone())
        .unwrap_or_default();
    record_and_emit(msg, snap_clone, false);
}

pub fn set_counts(counts: WorkflowCounts) {
    let snap_clone = {
        let mut guard = SNAPSHOT.lock().unwrap();
        if let Some(snap) = guard.as_mut() {
            snap.counts = counts;
            snap.updated_at = now_ms();
        }
        guard.clone()
    };
    let msg = snap_clone
        .as_ref()
        .map(|s| s.message.clone())
        .unwrap_or_default();
    record_and_emit(msg, snap_clone, true);
}

pub fn push_issue(kind: &str, path: impl Into<String>, message: impl Into<String>) {
    let snap_clone = {
        let mut guard = SNAPSHOT.lock().unwrap();
        if let Some(snap) = guard.as_mut() {
            if snap.issues.len() < 500 {
                snap.issues.push(WorkflowIssue {
                    kind: kind.to_owned(),
                    path: path.into(),
                    message: message.into(),
                });
            }
            snap.updated_at = now_ms();
        }
        guard.clone()
    };
    let msg = snap_clone
        .as_ref()
        .map(|s| s.message.clone())
        .unwrap_or_default();
    record_and_emit(msg, snap_clone, true);
}

pub fn finish_workflow(
    status: &str,
    message: impl Into<String>,
    next_action: Option<NextActionHint>,
) -> Option<WorkflowProgressSnapshot> {
    let message = message.into();
    *MESSAGE.lock().unwrap() = message.clone();
    let snap_clone = {
        let mut guard = SNAPSHOT.lock().unwrap();
        if let Some(snap) = guard.as_mut() {
            snap.status = status.to_owned();
            snap.message = message.clone();
            snap.next_action = next_action;
            for step in &mut snap.steps {
                if step.status == "active" {
                    step.status = match status {
                        "failed" => "failed".to_owned(),
                        "warning" => "warning".to_owned(),
                        _ => "done".to_owned(),
                    };
                    if step.status == "done" && step.percent.is_some() {
                        step.percent = Some(100);
                    }
                }
            }
            snap.updated_at = now_ms();
        }
        guard.clone()
    };
    record_and_emit(message, snap_clone.clone(), false);
    snap_clone
}

pub fn current_message() -> String {
    MESSAGE.lock().unwrap().clone()
}

pub fn current_snapshot() -> WorkflowProgressSnapshot {
    SNAPSHOT.lock().unwrap().clone().unwrap_or_else(|| {
        WorkflowProgressSnapshot {
            status: "idle".to_owned(),
            ..Default::default()
        }
    })
}

pub fn snapshot_for(task_id: Option<&str>) -> WorkflowProgressSnapshot {
    if let Some(id) = task_id
        && !id.is_empty()
        && let Ok(map) = SNAPSHOTS_BY_ID.lock()
        && let Some(snap) = map.get(id)
    {
        return snap.clone();
    }
    current_snapshot()
}

pub fn parse_percent(line: &str) -> Option<u8> {
    let bytes = line.as_bytes();
    for i in 0..bytes.len() {
        if bytes[i] == b'%' {
            let mut start = i;
            let mut seen_dot = false;
            while start > 0 {
                let c = bytes[start - 1];
                if c.is_ascii_digit() {
                    start -= 1;
                } else if c == b'.' && !seen_dot {
                    seen_dot = true;
                    start -= 1;
                } else {
                    break;
                }
            }
            if start < i
                && let Ok(val) = line[start..i].parse::<f64>()
                && (0.0..=100.0).contains(&val)
            {
                return Some(val.round() as u8);
            }
        }
    }
    None
}

pub fn is_skipped_zpaq_line(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    lower.contains("not archived")
        || lower.contains(": skipped")
        || lower.contains(" skipped") && (lower.contains("cannot") || lower.contains("error"))
        || lower.contains("cannot open")
        || lower.contains("access is denied")
        || lower.contains("permission denied")
        || lower.contains("sharing violation")
        || lower.contains("being used by another process")
}

pub fn extract_bracket_path(line: &str) -> Option<String> {
    let start = line.find("<<")?;
    let rest = &line[start + 2..];
    let end = rest.find(">>")?;
    let inner = rest[..end].trim();
    (!inner.is_empty()).then(|| inner.to_owned())
}

/// Machine-readable stdout must not pass through the lossy, 4 KiB diagnostic
/// tail. Preserve path bytes/whitespace and reject incomplete or undecodable rows.
fn read_listing_stdout(stream: impl Read) -> std::io::Result<Vec<String>> {
    use std::io::{BufRead, Error, ErrorKind};
    // More than enough for the maximum extended Windows path in UTF-8.
    const MAX_ROW: u64 = 256 * 1024;
    let mut reader = BufReader::new(stream);
    let mut rows = Vec::new();
    loop {
        let mut row = String::new();
        let len = reader.by_ref().take(MAX_ROW + 1).read_line(&mut row)?;
        if len == 0 {
            return Ok(rows);
        }
        if len as u64 > MAX_ROW || !row.ends_with('\n') {
            return Err(Error::new(ErrorKind::InvalidData, "归档清单记录过长或输出被截断"));
        }
        row.pop();
        if row.ends_with('\r') {
            row.pop();
        }
        rows.push(row);
    }
}

// Drain both pipes even for long-running operations. zpaq writes progress using CR.
fn drain_stream(stream: impl Read, update_ui: bool) -> Vec<String> {
    let mut lines = Vec::new();
    let mut line = Vec::new();
    let mut flush_line = |buf: &mut Vec<u8>| {
        if buf.is_empty() {
            return;
        }
        let text = String::from_utf8_lossy(buf).trim().to_owned();
        buf.clear();
        if text.is_empty() {
            return;
        }
        if update_ui && text.contains('%') {
            update_step_progress(parse_percent(&text), text.clone());
        }
        if lines.len() >= 40 {
            lines.remove(0);
        }
        lines.push(text);
    };
    for byte in BufReader::new(stream).bytes().map_while(Result::ok) {
        if matches!(byte, b'\n' | b'\r') {
            flush_line(&mut line);
        } else if line.len() < 4096 {
            line.push(byte);
        }
    }
    flush_line(&mut line);
    lines
}

pub fn run_captured(
    cmd: &mut Command,
    reject_skipped: bool,
    capture_all_stdout: bool,
) -> Result<CommandOutput, Box<dyn std::error::Error + Send + Sync>> {
    let action = cmd.get_args().next().unwrap_or_default().to_string_lossy();
    let update_ui = !capture_all_stdout;
    if update_ui {
        set(match action.as_ref() {
            "t" => "校验归档完整性…",
            "backup" | "a" => "写入 ZPAQ 归档分卷…",
            "l" => "读取归档清单…",
            _ => "提取归档文件…",
        });
    }
    let mut child = cmd.stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
    let stderr = child.stderr.take().unwrap();
    let thread = std::thread::spawn(move || drain_stream(stderr, update_ui));
    let stdout = child.stdout.take().unwrap();
    let stdout_lines = if capture_all_stdout {
        read_listing_stdout(stdout)
    } else {
        Ok(drain_stream(stdout, update_ui))
    };
    let status = child.wait()?;
    let stderr_lines = thread.join().map_err(|_| "读取归档引擎诊断输出失败")?;
    let stdout_lines = stdout_lines?;

    let mut skipped_lines = Vec::new();
    let mut skipped_paths = Vec::new();
    if reject_skipped {
        for line in stdout_lines.iter().chain(stderr_lines.iter()) {
            if is_skipped_zpaq_line(line) {
                if !skipped_lines.contains(line) {
                    skipped_lines.push(line.clone());
                }
                if let Some(p) = extract_bracket_path(line)
                    && !skipped_paths.contains(&p)
                {
                    skipped_paths.push(p);
                }
            }
        }
    }

    if !status.success() {
        let tail_err = stderr_lines
            .iter()
            .rev()
            .take(3)
            .cloned()
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join(" | ");
        let tail_out = stdout_lines
            .iter()
            .rev()
            .take(3)
            .cloned()
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join(" | ");
        return Err(format!("ZPAQ 执行失败 (exit={:?}) {tail_err} {tail_out}", status.code()).into());
    }

    if reject_skipped && !skipped_lines.is_empty() {
        for path in &skipped_paths {
            push_issue("skipped", path.clone(), "文件被占用或无法读取，未打入归档");
        }
        let preview = if !skipped_paths.is_empty() {
            skipped_paths
                .iter()
                .take(10)
                .cloned()
                .collect::<Vec<_>>()
                .join("、")
        } else {
            skipped_lines
                .iter()
                .take(5)
                .cloned()
                .collect::<Vec<_>>()
                .join(" | ")
        };
        return Err(format!(
            "检测到 {} 个文件未能打入归档（可能被其他程序占用或无权限），已中止本次操作，源文件未受影响：{preview}",
            skipped_paths.len().max(skipped_lines.len())
        )
        .into());
    }

    Ok(CommandOutput { stdout_lines })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn listing_stdout_preserves_long_utf8_paths_and_rejects_incomplete_capture() {
        let path = "目录".repeat(1500);
        assert_eq!(read_listing_stdout(format!("{path} trailing \r\n").as_bytes()).unwrap(),
            vec![format!("{path} trailing ")]);
        for bytes in [&b"truncated"[..], &b"bad\xff\n"[..]] {
            assert!(read_listing_stdout(bytes).is_err());
        }
        let huge = format!("{}\n", "x".repeat(256 * 1024));
        assert!(read_listing_stdout(huge.as_bytes()).is_err());
    }

    #[test]
    fn detects_zpaq_skipped_and_not_archived_lines() {
        assert!(is_skipped_zpaq_line(
            "WARNING: 2 files/folders NOT archived"
        ));
        assert!(is_skipped_zpaq_line("<<海报/主视觉.psd>>: skipped"));
        assert!(is_skipped_zpaq_line(
            "Cannot open <<data/locked.docx>>: Access is denied"
        ));
        assert!(!is_skipped_zpaq_line("3 +added, 0 -removed"));
        assert_eq!(
            extract_bracket_path("<<海报/主视觉.psd>>: skipped"),
            Some("海报/主视觉.psd".to_owned())
        );
    }

    #[test]
    fn parses_percentage_from_progress_lines() {
        assert_eq!(parse_percent("42.7% 123456 bytes"), Some(43));
        assert_eq!(parse_percent("100% done"), Some(100));
        assert_eq!(parse_percent("no percent here"), None);
    }
}
