//! Retain the verified temporary file across transient Windows sharing violations.
//! The caller holds the existing project writer lock; never overwrite a genuinely
//! newer v1/v2 pair or force permissions / delete the existing document.
use std::io::ErrorKind;
use std::path::Path;

use crate::shared::domain::WorkspaceDocument;
use crate::shared::protocol::WorkspaceVersions;

pub(super) async fn check_versions(base: &str, expected: &WorkspaceVersions) -> Result<(), String> {
    for (file, stamp) in [
        (base.to_owned(), &expected.v1),
        (format!("{base}.v2"), &expected.v2),
    ] {
        let found = match tokio::fs::read(&file).await {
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
    // Only Windows lock errors (including ambiguous 5 on a writable file), not readonly files,
    // bad paths or a version mismatch. No delay on normal successful writes.
    const WAITS: &[u64] = &[30, 60, 120, 240, 400, 650];
    let mut delays = WAITS.iter();
    loop {
        match tokio::fs::rename(tmp, dst).await {
            Ok(()) => return Ok(()),
            Err(e) => {
                if !retryable(&e, dst).await {
                    return Err(e.to_string());
                }
                let Some(&ms) = delays.next() else {
                    return Err(e.to_string());
                };
                tokio::time::sleep(std::time::Duration::from_millis(ms)).await;
                if let Some((base, expected)) = guard {
                    check_versions(base, expected).await?;
                }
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
        let releaser = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(145));
            drop(reader);
        });
        let expected = WorkspaceVersions {
            v1: Some("old".into()),
            v2: None,
        };
        publish(&tmp, &dst, Some((dst.to_str().unwrap(), &expected)))
            .await
            .unwrap();
        releaser.join().unwrap();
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
        let other = dst.clone();
        let writer = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(45));
            std::fs::write(other, doc("external")).unwrap();
            drop(reader);
        });
        let expected = WorkspaceVersions {
            v1: Some("before".into()),
            v2: None,
        };
        let rc = publish(&tmp, &dst, Some((dst.to_str().unwrap(), &expected))).await;
        writer.join().unwrap();
        assert_eq!(rc, Err("WORKSPACE_CONFLICT".to_owned()));
        assert_eq!(std::fs::read(&dst).unwrap(), doc("external"));
        assert!(tmp.exists());
    }
}
