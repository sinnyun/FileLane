use std::collections::{HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Condvar, Mutex};

use crate::shared::domain::{LodLevel, ThumbTaskDescriptor};

type BgDedupKey = (Option<String>, Option<(String, String)>, u64, LodLevel, Option<String>);

fn bg_dedup_key(task: &ThumbTaskDescriptor, silent: bool) -> BgDedupKey {
    let source = task
        .source_path
        .as_deref()
        .map(|p| p.replace('\\', "/").to_lowercase());
    let archive = task
        .archive_source
        .as_ref()
        .map(|a| (a.archive_path.clone(), a.entry_path.clone()));
    // Only silent prewarm has no result consumer. Visible request IDs each need a reply.
    (source, archive, task.mtime_ms, task.target_lod, (!silent).then(|| task.id.clone()))
}

#[derive(Debug, Clone)]
pub struct ThumbJob {
    pub generation: u64,
    pub background: bool,
    pub silent: bool,
    pub project_root: Option<PathBuf>,
    pub project_epoch: u64,
    pub task: ThumbTaskDescriptor,
}

struct QueueState {
    items: VecDeque<ThumbJob>,
    queued_bg_keys: HashSet<BgDedupKey>,
    shutdown: bool,
}

/// LIFO generation-cancelling priority queue for thumbnail generation jobs.
///
/// Updating the viewport generation immediately purges queued work from older
/// generations and places newly visible items at the front of the queue so
/// panning/zooming stays responsive.
pub struct PriorityThumbQueue {
    current_generation: AtomicU64,
    inner: Mutex<QueueState>,
    condvar: Condvar,
}

impl Default for PriorityThumbQueue {
    fn default() -> Self {
        Self::new()
    }
}

impl PriorityThumbQueue {
    pub fn new() -> Self {
        Self {
            current_generation: AtomicU64::new(0),
            inner: Mutex::new(QueueState {
                items: VecDeque::new(),
                queued_bg_keys: HashSet::new(),
                shutdown: false,
            }),
            condvar: Condvar::new(),
        }
    }

    pub fn current_generation(&self) -> u64 {
        self.current_generation.load(Ordering::Acquire)
    }

    pub fn is_stale(&self, generation: u64) -> bool {
        generation < self.current_generation.load(Ordering::Acquire)
    }

    pub fn is_shutdown(&self) -> bool {
        self.inner
            .lock()
            .map(|state| state.shutdown)
            .unwrap_or(true)
    }

    /// Promote a new viewport generation, cancel all older queued jobs, and push
    /// the new visible items to the front so the first visible items pop first.
    pub fn set_priority_viewport(
        &self,
        generation: u64,
        items: Vec<ThumbTaskDescriptor>,
    ) -> usize {
        self.set_priority_viewport_with_context(generation, items, None, 0)
    }

    pub fn set_priority_viewport_with_context(
        &self,
        generation: u64,
        items: Vec<ThumbTaskDescriptor>,
        project_root: Option<PathBuf>,
        project_epoch: u64,
    ) -> usize {
        let mut state = match self.inner.lock() {
            Ok(guard) => guard,
            Err(_) => return 0,
        };
        if state.shutdown {
            return 0;
        }

        let prev = self
            .current_generation
            .fetch_max(generation, Ordering::AcqRel);
        if generation < prev {
            return 0;
        }

        state.items.retain(|job| job.background || job.generation >= generation);

        let accepted = items.len();
        for task in items.into_iter().rev() {
            state.items.push_front(ThumbJob {
                generation,
                background: false,
                silent: false,
                project_root: project_root.clone(),
                project_epoch,
                task,
            });
        }

        if accepted > 0 {
            self.condvar.notify_all();
        }
        accepted
    }

    /// Enqueue a lower-priority background batch of thumbnail requests.
    pub fn enqueue_batch(
        &self,
        generation: Option<u64>,
        items: Vec<ThumbTaskDescriptor>,
    ) -> usize {
        self.enqueue_batch_with_context(generation, items, false, None, 0)
    }

    pub fn enqueue_batch_with_context(
        &self,
        generation: Option<u64>,
        items: Vec<ThumbTaskDescriptor>,
        silent: bool,
        project_root: Option<PathBuf>,
        project_epoch: u64,
    ) -> usize {
        let mut state = match self.inner.lock() {
            Ok(guard) => guard,
            Err(_) => return 0,
        };
        if state.shutdown {
            return 0;
        }

        let current = self.current_generation.load(Ordering::Acquire);
        let is_background = generation.is_none();
        let target_gen = generation.unwrap_or(current);
        if !is_background && target_gen < current {
            return 0;
        }

        if !is_background && target_gen > current {
            self.current_generation
                .store(target_gen, Ordering::Release);
            state
                .items
                .retain(|job| job.background || job.generation >= target_gen);
        }

        let mut queued = 0usize;
        for task in items {
            if is_background {
                let key = bg_dedup_key(&task, silent);
                if !state.queued_bg_keys.insert(key) {
                    continue;
                }
            }
            state.items.push_back(ThumbJob {
                generation: target_gen,
                background: is_background,
                silent: is_background && silent,
                project_root: project_root.clone(),
                project_epoch,
                task,
            });
            queued += 1;
        }

        if queued > 0 {
            self.condvar.notify_all();
        }
        queued
    }

    /// Purge all queued background jobs (e.g. when switching or exiting a project).
    pub fn clear_background(&self) {
        if let Ok(mut state) = self.inner.lock() {
            state.items.retain(|job| !job.background);
            state.queued_bg_keys.clear();
        }
    }

    /// Block until the next non-stale job is available or the queue is shut down.
    pub fn pop_next(&self) -> Option<ThumbJob> {
        let mut state = self.inner.lock().ok()?;
        loop {
            while state.items.is_empty() && !state.shutdown {
                state = self.condvar.wait(state).ok()?;
            }
            if state.shutdown {
                return None;
            }
            if let Some(job) = state.items.pop_front() {
                if job.background {
                    state
                        .queued_bg_keys
                        .remove(&bg_dedup_key(&job.task, job.silent));
                }
                if !job.background && job.generation < self.current_generation.load(Ordering::Acquire)
                {
                    continue;
                }
                return Some(job);
            }
        }
    }

    /// Mark the queue as shut down, drop pending items, and wake all waiting threads.
    pub fn shutdown(&self) {
        if let Ok(mut state) = self.inner.lock() {
            state.shutdown = true;
            state.items.clear();
            state.queued_bg_keys.clear();
            self.condvar.notify_all();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::domain::LodLevel;

    fn make_task(id: &str) -> ThumbTaskDescriptor {
        ThumbTaskDescriptor {
            id: id.to_string(),
            source_path: Some(format!("/tmp/{id}.png")),
            archive_source: None,
            mtime_ms: 1,
            target_lod: LodLevel::Lod0,
        }
    }

    #[test]
    fn silent_prewarm_deduplicates_but_each_visible_request_gets_its_own_reply() {
        let q = PriorityThumbQueue::new();
        let a = make_task("original");
        let mut b = a.clone(); b.id = "replaced-with-same-mtime".to_string();
        assert_eq!(q.enqueue_batch_with_context(None, vec![a.clone(), b.clone()], true, None, 1), 1);
        assert_eq!(q.enqueue_batch(None, vec![a.clone(), a, b]), 2);
        assert!(q.pop_next().unwrap().silent);
        assert_eq!(q.pop_next().unwrap().task.id, "original");
        assert_eq!(q.pop_next().unwrap().task.id, "replaced-with-same-mtime");
    }

    #[test]
    fn newer_generation_cancels_old_and_pops_visible_first() {
        let q = PriorityThumbQueue::new();
        assert_eq!(q.set_priority_viewport(1, vec![make_task("old1"), make_task("old2")]), 2);
        assert_eq!(q.set_priority_viewport(2, vec![make_task("new1"), make_task("new2")]), 2);

        let first = q.pop_next().unwrap();
        let second = q.pop_next().unwrap();
        assert_eq!(first.generation, 2);
        assert_eq!(first.task.id, "new1");
        assert_eq!(second.task.id, "new2");
        assert!(q.is_stale(1));
        assert!(!q.is_stale(2));
    }

    #[test]
    fn ignores_stale_viewport_updates() {
        let q = PriorityThumbQueue::new();
        assert_eq!(q.set_priority_viewport(5, vec![make_task("cur")]), 1);
        assert_eq!(q.set_priority_viewport(3, vec![make_task("stale")]), 0);
        assert_eq!(q.enqueue_batch(Some(4), vec![make_task("stale_batch")]), 0);
        assert_eq!(q.pop_next().unwrap().task.id, "cur");
    }

    #[test]
    fn background_batches_survive_viewport_generation_bumps() {
        let q = PriorityThumbQueue::new();
        assert_eq!(q.enqueue_batch(None, vec![make_task("folder_a_1")]), 1);
        assert_eq!(q.enqueue_batch(None, vec![make_task("folder_b_1")]), 1);
        assert_eq!(q.set_priority_viewport(1, vec![make_task("vp_1")]), 1);
        assert_eq!(q.set_priority_viewport(2, vec![make_task("vp_2")]), 1);

        // Newest viewport item pops first, old viewport item is dropped, and BOTH
        // background folder preview items remain intact.
        let ids: Vec<String> = vec![
            q.pop_next().unwrap().task.id,
            q.pop_next().unwrap().task.id,
            q.pop_next().unwrap().task.id,
        ];
        assert_eq!(ids, vec!["vp_2", "folder_a_1", "folder_b_1"]);
        assert_eq!(q.current_generation(), 2);
    }
}
