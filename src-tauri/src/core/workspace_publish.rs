//! Retain the verified temporary file across transient Windows sharing violations.
//! The caller holds the existing project writer lock; reject observed v1/v2 changes
//! instead of forcing permissions / deleting the existing document. External
//! writers that ignore the project lock cannot be made atomic by a rename.
use std::future::Future;
use std::io::ErrorKind;
use std::path::Path;
use std::time::Duration;

use crate::shared::domain::WorkspaceDocument;
use crate::shared::protocol::WorkspaceVersions;

pub(super) async fn check_versions(base: &str, expected: &WorkspaceVersions) -> Result<(), String> {
    let base = base.to_owned();
    let expected = expected.clone();
    tokio::task::spawn_blocking(move || check_versions_now(&base, &expected))
        .await
        .map_err(|err| err.to_string())?
}

fn check_versions_now(base: &str, expected: &WorkspaceVersions) -> Result<(), String> {
    for (file, stamp) in [
        (base.to_owned(), &expected.v1),
        (format!("{base}.v2"), &expected.v2),
    ] {
        let found = match std::fs::read(&file) {
            Ok(bytes) => Some(
                serde_json::from_slice::<WorkspaceDocument>(&bytes)
                    .map_err(|e| e.to_string())?
                    .saved_at,
            ),
            Err(e) if e.kind() == ErrorKind::NotFound => None,
            Err(e) => return Err(e.to_string()),
        };
        if &found != stamp {
            return Err("WORKSPACE_CONFLICT".into());
        }
    }
    Ok(())
}

async fn retryable(err: &std::io::Error, dst: &Path) -> bool {
    if !cfg!(windows) {
        return false;
    }
    match err.raw_os_error() {
        Some(32 | 33) => true,
        // MoveFileEx may report ACCESS_DENIED rather than SHARING_VIOLATION
        // for the same short-lived, non-delete-sharing file reader. Never
        // change permissions or retry a read-only target/directory.
        Some(5) => tokio::fs::metadata(dst)
            .await
            .is_ok_and(|m| m.is_file() && !m.permissions().readonly()),
        _ => false,
    }
}

pub(super) async fn publish(
    tmp: &Path,
    dst: &Path,
    guard: Option<(&str, &WorkspaceVersions)>,
) -> Result<(), String> {
    publish_with_wait(tmp, dst, guard, tokio::time::sleep).await
}

async fn publish_with_wait<F, W>(
    tmp: &Path,
    dst: &Path,
    guard: Option<(&str, &WorkspaceVersions)>,
    mut wait: F,
) -> Result<(), String>
where
    F: FnMut(Duration) -> W,
    W: Future<Output = ()>,
{
    // Only Windows lock errors (including ambiguous 5 on a writable file), not readonly files,
    // bad paths or a version mismatch. No delay on normal successful writes.
    const WAITS: &[u64] = &[30, 60, 120, 240, 400, 650];
    let mut delays = WAITS.iter();
    loop {
        // Check again immediately before *every* publication (including the first).
        // Writing and verifying the temp file can take time after the caller's
        // preflight check. Keep verification and rename in one blocking operation
        // to minimize the scheduler gap. This is not an atomic version CAS for
        // writers that ignore the caller's project lock.
        let input = tmp.to_path_buf();
        let output = dst.to_path_buf();
        let versions = guard.map(|(base, expected)| (base.to_owned(), expected.clone()));
        let attempt = tokio::task::spawn_blocking(move || {
            if let Some((base, expected)) = versions {
                check_versions_now(&base, &expected)?;
            }
            Ok::<_, String>(std::fs::rename(input, output))
        })
        .await
        .map_err(|err| err.to_string())??;

        match attempt {
            Ok(()) => return Ok(()),
            Err(e) => {
                if !retryable(&e, dst).await {
                    return Err(e.to_string());
                }
                let Some(&ms) = delays.next() else {
                    return Err(e.to_string());
                };
                wait(Duration::from_millis(ms)).await;
            }
        }
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::os::windows::fs::OpenOptionsExt;

    fn doc(stamp: &str) -> Vec<u8> {
        serde_json::to_vec(&serde_json::json!({
            "version": 1, "name": "fixture", "rootPath": null, "items": [], "relations": [],
            "savedAt": stamp, "viewport": {"x":0,"y":0,"zoom":1,"width":100,"height":100,
            "bounds":{"minX":0,"minY":0,"maxX":100,"maxY":100}}
        }))
        .unwrap()
    }
    #[tokio::test]
    async fn workspace_publish_retries_a_short_windows_reader_and_preserves_versions() {
        let dir = tempfile::tempdir().unwrap();
        let dst = dir.path().join("workspace.json");
        let tmp = dir.path().join("verified.tmp");
        std::fs::write(&dst, doc("old")).unwrap();
        std::fs::write(&tmp, doc("new")).unwrap();
        let reader = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(3)
            .open(&dst)
            .unwrap();
        let mut reader = Some(reader);
        let expected = WorkspaceVersions {
            v1: Some("old".into()),
            v2: None,
        };
        let mut waits = Vec::new();
        // Release only after two actual failed renames, not after a wall-clock sleep.
        publish_with_wait(
            &tmp,
            &dst,
            Some((dst.to_str().unwrap(), &expected)),
            |delay| {
                waits.push(delay.as_millis());
                assert!(tmp.exists());
                if waits.len() == 2 {
                    drop(reader.take());
                }
                std::future::ready(())
            },
        )
        .await
        .unwrap();
        assert_eq!(waits, [30, 60]);
        assert_eq!(std::fs::read(&dst).unwrap(), doc("new"));
        assert!(!tmp.exists());
    }
    #[tokio::test]
    async fn workspace_publish_refuses_external_edit_during_backoff() {
        let dir = tempfile::tempdir().unwrap();
        let dst = dir.path().join("workspace.json");
        let tmp = dir.path().join("verified.tmp");
        std::fs::write(&dst, doc("before")).unwrap();
        std::fs::write(&tmp, doc("candidate")).unwrap();
        let reader = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(3)
            .open(&dst)
            .unwrap();
        let mut reader = Some(reader);
        let expected = WorkspaceVersions {
            v1: Some("before".into()),
            v2: None,
        };
        let mut waits = 0;
        let rc = publish_with_wait(&tmp, &dst, Some((dst.to_str().unwrap(), &expected)), |_| {
            // The external writer can only run once we know real Windows rename
            // failed. The reader deliberately shares writes but not deletion.
            waits += 1;
            assert!(reader.is_some());
            std::fs::write(&dst, doc("external")).unwrap();
            drop(reader.take());
            std::future::ready(())
        })
        .await;
        assert_eq!(waits, 1);
        assert_eq!(rc, Err("WORKSPACE_CONFLICT".to_owned()));
        assert_eq!(std::fs::read(&dst).unwrap(), doc("external"));
        assert!(tmp.exists());
    }
    #[tokio::test]
    async fn workspace_publish_checks_both_versions_before_first_rename() {
        let dir = tempfile::tempdir().unwrap();
        let dst = dir.path().join("workspace.json");
        let v2 = dir.path().join("workspace.json.v2");
        let tmp = dir.path().join("verified.tmp");
        let base = dst.to_str().unwrap();
        let expected = WorkspaceVersions {
            v1: Some("before".into()),
            v2: None,
        };

        std::fs::write(&dst, doc("before")).unwrap();
        check_versions(base, &expected).await.unwrap();
        std::fs::write(&tmp, doc("candidate")).unwrap();
        std::fs::write(&dst, doc("external")).unwrap();
        assert_eq!(
            publish(&tmp, &dst, Some((base, &expected))).await,
            Err("WORKSPACE_CONFLICT".into()),
        );
        assert_eq!(std::fs::read(&dst).unwrap(), doc("external"));
        assert_eq!(std::fs::read(&tmp).unwrap(), doc("candidate"));

        // Also refuse changes to the sibling v2 document, even when v1 still
        // matches the expected value and there is no conflicting file handle.
        std::fs::write(&dst, doc("before")).unwrap();
        std::fs::write(&v2, doc("external-v2")).unwrap();
        assert_eq!(
            publish(&tmp, &dst, Some((base, &expected))).await,
            Err("WORKSPACE_CONFLICT".into()),
        );
        assert_eq!(std::fs::read(&dst).unwrap(), doc("before"));
        assert_eq!(std::fs::read(&v2).unwrap(), doc("external-v2"));
        assert_eq!(std::fs::read(&tmp).unwrap(), doc("candidate"));
    }
}
