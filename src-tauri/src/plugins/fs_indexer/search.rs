use std::cmp::Reverse;
use std::path::Path;
use std::time::Instant;

use nucleo_matcher::pattern::{CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Config, Matcher, Utf32Str};

use crate::shared::domain::IndexedEntrySummary;
use crate::shared::protocol::{QueryIndexRequest, QueryIndexResponse};

use super::arena::{SharedIndexArena, normalize_path_string};

pub const DEFAULT_QUERY_LIMIT: usize = 100;

/// Query the in-memory index using either paginated browsing (empty query) or
/// `nucleo-matcher` fuzzy ranking.
pub fn query_index(
    req: QueryIndexRequest,
    arena: &SharedIndexArena,
) -> Result<QueryIndexResponse, String> {
    let started = Instant::now();
    let limit = req.limit.unwrap_or(DEFAULT_QUERY_LIMIT);
    let offset = req.offset.unwrap_or(0);
    let trimmed = req.query.trim();

    let guard = arena
        .read()
        .map_err(|_| "Index arena read lock poisoned".to_string())?;
    let total_indexed = guard.total_count();

    if trimmed.is_empty() {
        let (entries, matched) = guard.query_slice(req.root_path.as_deref(), offset, limit);
        return Ok(QueryIndexResponse {
            entries,
            total_indexed,
            matched,
            elapsed_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
        });
    }

    let normalized_filter = req
        .root_path
        .as_deref()
        .map(|r| normalize_path_string(Path::new(r)))
        .filter(|r| !r.is_empty());

    let pattern = Pattern::parse(trimmed, CaseMatching::Smart, Normalization::Smart);
    let mut matcher = Matcher::new(Config::DEFAULT.match_paths());
    let mut utf32_buf = Vec::new();
    let mut scored: Vec<(u32, IndexedEntrySummary)> = Vec::new();

    for entry in guard.entries() {
        let full_path = normalize_path_string(&guard.reconstruct_path(entry));
        if let Some(ref root) = normalized_filter {
            let prefix = format!("{}/", root.trim_end_matches('/'));
            if full_path != *root && !full_path.starts_with(&prefix) {
                continue;
            }
        }

        let name_score = pattern.score(Utf32Str::new(&entry.name, &mut utf32_buf), &mut matcher);
        let path_score = pattern.score(Utf32Str::new(&full_path, &mut utf32_buf), &mut matcher);

        let best = match (name_score, path_score) {
            (Some(ns), Some(ps)) => Some(ns.saturating_add(16).max(ps)),
            (Some(ns), None) => Some(ns.saturating_add(16)),
            (None, Some(ps)) => Some(ps),
            (None, None) => None,
        };

        if let Some(score) = best {
            scored.push((
                score,
                IndexedEntrySummary {
                    id: entry.id.clone(),
                    name: entry.name.clone(),
                    path: full_path,
                    kind: entry.kind,
                    size: entry.size,
                    mtime_ms: entry.mtime_ms,
                    mime_type: entry.mime_type.clone(),
                },
            ));
        }
    }

    drop(guard);

    scored.sort_by(|a, b| Reverse(a.0).cmp(&Reverse(b.0)).then_with(|| a.1.name.cmp(&b.1.name)));

    let matched = scored.len();
    let entries = scored
        .into_iter()
        .skip(offset)
        .take(limit)
        .map(|(_, summary)| summary)
        .collect();

    Ok(QueryIndexResponse {
        entries,
        total_indexed,
        matched,
        elapsed_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
    })
}
