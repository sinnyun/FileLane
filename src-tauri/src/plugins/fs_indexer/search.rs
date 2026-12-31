use std::cmp::Reverse;
use std::time::Instant;

use nucleo_matcher::pattern::{CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Config, Matcher, Utf32Str};

use crate::shared::domain::IndexedEntrySummary;
use crate::shared::protocol::{QueryIndexRequest, QueryIndexResponse};

use super::arena::{SharedIndexArena, normalize_dir_key};

pub const DEFAULT_QUERY_LIMIT: usize = 100;

/// Query the in-memory index using either paginated browsing (empty query) or
/// zero-allocation `nucleo-matcher` fuzzy ranking with partial top-K selection.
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

    // Pre-filter allowed parent directory IDs once over DirPool (O(D) vs O(N) path joins).
    let allowed_parents = req
        .root_path
        .as_deref()
        .map(normalize_dir_key)
        .filter(|r| !r.is_empty())
        .map(|root| guard.dir_pool().matching_subtree_ids(&root));

    let query_has_sep = trimmed.contains('/') || trimmed.contains('\\');
    #[cfg(windows)]
    let names = rf_win::search::name_matcher(trimmed);
    #[cfg(windows)]
    let strict = trimmed.contains(['*', '?'])
        || trimmed.split_whitespace().any(|word| word.to_ascii_lowercase().starts_with("ext:"));
    let pattern = Pattern::parse(trimmed, CaseMatching::Smart, Normalization::Smart);
    let mut matcher = Matcher::new(Config::DEFAULT.match_paths());
    let mut utf32_buf = Vec::new();
    let mut scored: Vec<(u32, usize)> = Vec::new();
    let all_entries = guard.entries();

    for (idx, entry) in all_entries.iter().enumerate() {
        if let Some(ref allowed) = allowed_parents {
            if !allowed.contains(&entry.parent_id) {
                continue;
            }
        }

        // Explicit filename filters must never leak fuzzy/path matches.
        #[cfg(windows)]
        if !query_has_sep {
            if names(&entry.name) {
                scored.push((if entry.name.eq_ignore_ascii_case(trimmed) { u32::MAX } else { u32::MAX - 1 }, idx));
                continue;
            }
            if strict {
                continue;
            }
        }

        // Fast zero-allocation name score first; only allocate full path when
        // query contains path separators or name did not match.
        let name_score = pattern.score(Utf32Str::new(&entry.name, &mut utf32_buf), &mut matcher);
        let best = if let Some(ns) = name_score {
            if query_has_sep {
                let full_path = guard.normalized_full_path(entry);
                let ps = pattern.score(Utf32Str::new(&full_path, &mut utf32_buf), &mut matcher);
                Some(ns.saturating_add(16).max(ps.unwrap_or(0)))
            } else {
                Some(ns.saturating_add(16))
            }
        } else {
            let full_path = guard.normalized_full_path(entry);
            pattern.score(Utf32Str::new(&full_path, &mut utf32_buf), &mut matcher)
        };

        if let Some(score) = best {
            scored.push((score, idx));
        }
    }

    let matched = scored.len();
    let top_n = offset.saturating_add(limit);
    let cmp_scored = |a: &(u32, usize), b: &(u32, usize)| {
        Reverse(a.0)
            .cmp(&Reverse(b.0))
            .then_with(|| all_entries[a.1].name.cmp(&all_entries[b.1].name))
    };

    if top_n > 0 && top_n < scored.len() {
        scored.select_nth_unstable_by(top_n, cmp_scored);
        scored.truncate(top_n);
    }
    scored.sort_by(cmp_scored);

    // Materialize IndexedEntrySummary ONLY for the requested page slice.
    let entries: Vec<IndexedEntrySummary> = scored
        .into_iter()
        .skip(offset)
        .take(limit)
        .map(|(_, idx)| guard.entry_to_summary(&all_entries[idx]))
        .collect();

    Ok(QueryIndexResponse {
        entries,
        total_indexed,
        matched,
        elapsed_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
    })
}

#[cfg(windows)]
pub fn windows_search(
    req: crate::shared::protocol::WindowsSearchRequest,
    arena: &SharedIndexArena,
) -> Result<crate::shared::protocol::WindowsSearchResponse, String> {
    use super::arena::{disk_summary, is_ignored_entry_name};
    use crate::shared::protocol::WindowsSearchResponse;
    use rf_win::wsearch;
    use std::path::Path;

    let start = Instant::now();
    let limit = req.limit.unwrap_or(DEFAULT_QUERY_LIMIT).clamp(1, 500);
    let include_hidden = req.include_hidden.unwrap_or(false);
    let query = req.query.trim();
    let root_path = req.root_path.replace('/', "\\");
    let root = Path::new(&root_path);
    if !root.is_absolute() || !root.is_dir() || query.is_empty() || query.contains('\0') {
        return Err("请选择有效的搜索目录并输入关键词".into());
    }
    // Never hold an arena lock during COM calls. An empty successful search
    // is authoritative; only an unavailable index/provider uses local names.
    let mut entries = Vec::new();
    let mut has_more = false;
    let mut fallback = !wsearch::is_indexed(root);
    if !fallback {
        let result = wsearch::search(root, query, limit + 1, &|| false, &mut |batch| {
            for hit in batch {
                let Ok(relative) = hit.path.strip_prefix(root) else { continue };
                if relative.as_os_str().is_empty() || (!include_hidden && (
                    hit.entry.is_hidden() || hit.entry.is_system() ||
                    relative.iter().any(|part| is_ignored_entry_name(&part.to_string_lossy()))
                )) {
                    continue;
                }
                entries.push(disk_summary(&hit.path, hit.entry.is_dir(), hit.entry.size, hit.entry.modified_ms.max(0) as u64));
            }
        });
        match result {
            Ok(count) => {
                has_more = count > limit;
                entries.truncate(limit);
            }
            Err(err) => {
                tracing::debug!(%err, "Windows Search unavailable");
                fallback = true;
            }
        }
    }
    if fallback {
        let local = query_index(QueryIndexRequest {
            query: req.query,
            root_path: Some(root_path),
            offset: None,
            limit: Some(limit),
        }, arena)?;
        has_more = local.matched > limit;
        entries = local.entries;
        // The project index has no Windows attributes. Inspect the bounded result page
        // after releasing the index lock, only for a browser requesting visible files.
        if req.include_hidden == Some(false) {
            entries.retain(|entry| {
                !is_ignored_entry_name(&entry.name)
                    && !std::fs::symlink_metadata(&entry.path)
                        .is_ok_and(|meta| crate::core::fs_walk::hidden_for_browsing(&meta))
            });
        }
    }
    Ok(WindowsSearchResponse {
        entries,
        has_more,
        fallback,
        elapsed_ms: start.elapsed().as_millis() as u64,
    })
}
